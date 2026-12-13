import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

import { resources, NAMESPACES } from './resources';

/**
 * MEHRSPRACHIGKEIT (2026-10-14: Schalter für unterschiedliche
 * Sprachen, vorerst Deutsch + Englisch). Deutsch ist die Quellsprache: die
 * englischen Dateien sind per Typ (`typeof de`) an dieselben Schlüssel
 * gebunden — ein fehlender Schlüssel ist ein Typfehler, kein Laufzeit-Loch.
 *
 * Die Wahl liegt hier als kleiner Modul-Zustand (wie das Design-Preset in
 * `state/fs/workspaceSync.ts`): sie wird beim ersten Render gebraucht und kann
 * sich später noch ändern, wenn die Einstellungs-Datei des Arbeitsordners
 * gelesen wird. `workspaceSync` schreibt sie in localStorage + Datei.
 *
 * Außerhalb von React (Thunks, Validierung, Writer): `i18n.t('ns:key')` beim
 * ERZEUGEN des Textes — nie auf Modul-Ebene, sonst bleibt die Startsprache
 * eingefroren.
 */

export type Language = 'de' | 'en';
export const LANGUAGES: readonly { id: Language; label: string }[] = [
    { id: 'de', label: 'Deutsch' },
    { id: 'en', label: 'English' },
];
export const LANGUAGE_STORAGE_KEY = 'hma-language';

export function isLanguage(v: unknown): v is Language {
    return v === 'de' || v === 'en';
}

function initialLanguage(): Language {
    try {
        const raw = globalThis.localStorage?.getItem(LANGUAGE_STORAGE_KEY);
        if (raw) {
            const parsed: unknown = JSON.parse(raw);
            if (isLanguage(parsed)) return parsed;
        }
    } catch {
        // Privates Fenster / Node — Browser-Sprache entscheidet.
    }
    const nav = globalThis.navigator?.language ?? 'de';
    return nav.toLowerCase().startsWith('de') ? 'de' : 'en';
}

export const i18n = i18next.createInstance();
void i18n.use(initReactI18next).init({
    resources,
    lng: initialLanguage(),
    fallbackLng: 'de',
    ns: NAMESPACES,
    defaultNS: 'common',
    // React escaped selbst; HTML-/SVG-Writer escapen das Ergebnis von `t`
    // wie jeden anderen Text.
    interpolation: { escapeValue: false },
    returnNull: false,
    initAsync: false,
});

export function getLanguage(): Language {
    return isLanguage(i18n.language) ? i18n.language : 'de';
}

/** Locale für Zahlen/Datum (`toLocaleString`, `Intl.*`). */
export function getLocale(): string {
    return getLanguage() === 'de' ? 'de-DE' : 'en-GB';
}

const listeners = new Set<() => void>();

export function subscribeLanguage(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Nur Zustand + Anzeige — haltbar machen `workspaceSync.setLanguagePreference`. */
export function applyLanguage(lang: Language): void {
    if (lang === getLanguage()) return;
    void i18n.changeLanguage(lang);
    if (typeof document !== 'undefined') document.documentElement.lang = lang;
    for (const l of listeners) l();
}

if (typeof document !== 'undefined') document.documentElement.lang = getLanguage();

/** Zahl in der Schreibweise der gewählten Sprache. */
export function formatNumber(n: number, options?: Intl.NumberFormatOptions): string {
    return n.toLocaleString(getLocale(), options);
}
