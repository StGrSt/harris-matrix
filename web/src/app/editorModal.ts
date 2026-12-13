import { createContext, useSyncExternalStore } from 'react';

/**
 * EDITOREN ALS DIALOG (2026-12-01): die Editoren für Gruppen, Perioden,
 * zeitgleich, gleich, Attribute und Typen erscheinen als Dialog,
 * unabhängig vom gerade gezeigten Screen; Verlinkungen öffnen den Dialog,
 * springen in den betreffenden Abschnitt und heben ihn kurz hervor.
 *
 * Modulweiter Zustand: welcher Editor offen ist (`id` = Feature-Id eines
 * Features mit `modal: true`) und welcher Abschnitt gezeigt werden soll
 * (`focus` = Id der Gruppe/Periode …; `seq` zählt je Wunsch hoch, damit
 * derselbe Abschnitt mehrfach angesprungen werden kann). Gezeichnet wird der
 * Dialog von `components/EditorModalHost` in der AppShell; überall sonst
 * genügt `openEditor('groups', gruppenId)`.
 */
export interface EditorModalState {
    id: string | null;
    focus: string | null;
    seq: number;
}

let state: EditorModalState = { id: null, focus: null, seq: 0 };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());
const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
};
const getSnapshot = () => state;

export function openEditor(id: string, focus?: string | null) {
    state = { id, focus: focus ?? null, seq: state.seq + 1 };
    emit();
}

export function closeEditor() {
    if (state.id === null) return;
    state = { id: null, focus: null, seq: state.seq };
    emit();
}

export function useEditorModal(): EditorModalState {
    return useSyncExternalStore(subscribe, getSnapshot);
}

/** Im Editor: der gewünschte Abschnitt (null = keiner) samt Zähler des Wunschs. */
export function useEditorFocus(id: string): { focus: string | null; seq: number } {
    const s = useSyncExternalStore(subscribe, getSnapshot);
    return s.id === id ? { focus: s.focus, seq: s.seq } : { focus: null, seq: 0 };
}

/** true innerhalb des Editor-Dialogs (der Seitenkopf lässt dort die Überschrift weg — sie steht im Dialog-Titel). */
export const EditorModalContext = createContext(false);

/** Dauer des Kurz-Highlights eines angesprungenen Abschnitts (ms). */
export const EDITOR_FLASH_MS = 2200;

/**
 * Abschnitt anspringen: hinscrollen (im Dialog) und kurz hervorheben. `selector`
 * findet das Element des Abschnitts; versucht über einige Bilder, weil der
 * Dialog beim Öffnen noch einblendet bzw. die Karte erst aufklappt.
 */
export function flashEditorSection(selector: string): () => void {
    let frame = 0;
    let tries = 0;
    let timer = 0;
    let el: HTMLElement | null = null;
    const tick = () => {
        el = document.querySelector<HTMLElement>(selector);
        if (!el) {
            if (++tries < 40) frame = requestAnimationFrame(tick);
            return;
        }
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.setAttribute('data-editor-flash', '');
        timer = window.setTimeout(() => el?.removeAttribute('data-editor-flash'), EDITOR_FLASH_MS);
    };
    frame = requestAnimationFrame(tick);
    return () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        el?.removeAttribute('data-editor-flash');
    };
}
