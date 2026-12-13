/**
 * PARAMETERMASKEN (eigene Presets des Graph-Screens) — gelten für alle Projekte
 * dieses Rechners. Wie bei den Vorlagen (`templateStore.ts`): localStorage ist
 * die Arbeitskopie (wirkt sofort, auch ohne Arbeitsordner), die
 * Einstellungs-Datei des Arbeitsordners (`hma-einstellungen.json ›
 * vorlagen.parameter`) ist die haltbare Fassung. `workspaceSync.ts` hängt das
 * Schreiben der Datei an (`onLayoutPresetsChanged`) und führt beim Einlesen
 * des Ordners beide Bestände zusammen (`mergeLayoutPresets`).
 *
 * Gespeichert wird nur die Hülle (Name + einfache Werte); welche Parameter es
 * gibt und welche Werte gelten, prüft der Graph-Screen beim Lesen
 * (`layoutPresets.ts › sanitizeUserPresets`).
 */
import { cleanLayoutPresets, type StoredLayoutPreset } from './settingsFile';

const STORAGE_KEY = 'hma-layout-presets';

/** Bestand der Sitzung; localStorage wird nur beim ersten Zugriff gelesen. */
let cache: StoredLayoutPreset[] | null = null;
const listeners = new Set<() => void>();
let persist: ((all: StoredLayoutPreset[]) => void) | null = null;

function read(): StoredLayoutPreset[] {
    if (cache) return cache;
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        cache = raw ? cleanLayoutPresets(JSON.parse(raw)) : [];
    } catch {
        cache = [];
    }
    return cache;
}

function write(all: StoredLayoutPreset[], notify: boolean): void {
    cache = all;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
        // Browser-Speicher voll oder gesperrt — die Einstellungs-Datei hält den Bestand.
    }
    for (const l of listeners) l();
    if (notify) persist?.(all);
}

/** Wird nach jeder Änderung mit dem ganzen Bestand gerufen (Einstellungs-Datei schreiben). */
export function onLayoutPresetsChanged(handler: (all: StoredLayoutPreset[]) => void): void {
    persist = handler;
}

/** Für `useSyncExternalStore`: meldet jede Änderung des Bestands. */
export function subscribeLayoutPresets(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Aktueller Bestand (gleiches Array, solange sich nichts ändert). */
export function getLayoutPresets(): StoredLayoutPreset[] {
    return read();
}

/** Ganzen Bestand ersetzen (Speichern, Überschreiben, Löschen im Graph-Screen). */
export function saveLayoutPresets(all: StoredLayoutPreset[]): void {
    write(cleanLayoutPresets(all), true);
}

/**
 * Bestand der Einstellungs-Datei mit dem des Browsers zusammenführen (Ordner
 * eingelesen): bei gleichem Namen gilt die Datei, was nur im Browser liegt,
 * kommt dazu. Liefert den vereinten Bestand und legt ihn in localStorage ab.
 */
export function mergeLayoutPresets(fromFile: StoredLayoutPreset[]): StoredLayoutPreset[] {
    const inFile = new Set(fromFile.map(p => p.name.toLowerCase()));
    const all = [...fromFile, ...read().filter(p => !inFile.has(p.name.toLowerCase()))];
    write(all, false);
    return all;
}
