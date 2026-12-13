/**
 * BESCHÄFTIGT-ANZEIGE (2026-10-22; zuerst für den Import, auch an
 * anderer Stelle einsetzbar): ein app-weites Overlay mit
 * Text für Arbeiten, die die Oberfläche spürbar anhalten (Dateien lesen,
 * Import-Pipeline, Projekt öffnen). Modul-Zustand wie `renderedLayoutStore`,
 * gelesen von `BusyOverlay` per `useSyncExternalStore`.
 *
 * `runBusy` zeigt das Overlay, wartet ZWEI Frames (damit der Browser es
 * malt — die eigentliche Arbeit ist meist synchron und würde das Malen sonst
 * blockieren), führt die Arbeit aus und blendet erst nach dem NÄCHSTEN
 * gemalten Frame aus, damit auch die neue Ansicht (z. B. nach `navigate`)
 * schon steht. Verschachtelte Aufrufe zählen; der zuletzt gesetzte Text gilt.
 */

export interface BusyState {
    active: boolean;
    label: string;
}

let depth = 0;
let label = '';
let snapshot: BusyState = { active: false, label: '' };
const listeners = new Set<() => void>();

function emit(): void {
    snapshot = { active: depth > 0, label };
    for (const l of listeners) l();
}

export function subscribeBusy(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function getBusy(): BusyState {
    return snapshot;
}

/** Nächster gemalter Frame (zwei rAF: erst Layout/Paint, dann Composite); in Node ein Timer. */
function nextPaint(): Promise<void> {
    return new Promise(resolve => {
        if (typeof requestAnimationFrame === 'undefined') { setTimeout(resolve, 0); return; }
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
}

export async function runBusy<T>(text: string, task: () => T | Promise<T>): Promise<T> {
    depth++;
    label = text;
    emit();
    await nextPaint();
    try {
        return await task();
    } finally {
        await nextPaint();
        depth--;
        if (depth === 0) label = '';
        emit();
    }
}
