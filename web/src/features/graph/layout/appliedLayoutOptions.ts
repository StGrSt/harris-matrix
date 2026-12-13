/**
 * Zuletzt ANGEWENDETE Layout-Optionen des Graph-Screens (das, womit der
 * sichtbare Graph gerechnet wurde). Modul-Singleton, damit sie den
 * Unmount des Graph-Tabs überleben.
 *
 * JEDER Graph der App rechnet mit ihnen (2026-10-08: Teilgraphen,
 * Minigraphen und alle übrigen Graphen nutzen die Parameter des
 * Graph-Screens): Export-Teilläufe, Nachbarschafts-Minigraph,
 * Relationen-Vorschau, Import-Vorschau. Darum seit 2026-10-08 auch in
 * localStorage (`hma-applied-layout-options`, beim Lesen bereinigt) — sonst
 * rechneten die Minigraphen nach einem Neuladen mit den Standardwerten, bis
 * der Graph-Screen einmal geöffnet war.
 */

import { DEFAULT_LAYOUT_OPTIONS, type LayoutOptions } from './layoutEngine';
import { sanitizeLayoutOptions } from './layoutPresets';

const STORAGE_KEY = 'hma-applied-layout-options';

function load(): LayoutOptions {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
        return raw ? sanitizeLayoutOptions(JSON.parse(raw)) : DEFAULT_LAYOUT_OPTIONS;
    } catch {
        return DEFAULT_LAYOUT_OPTIONS;
    }
}

let applied: LayoutOptions = load();

export function getAppliedLayoutOptions(): LayoutOptions {
    return applied;
}

export function setAppliedLayoutOptions(o: LayoutOptions): void {
    applied = o;
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(o));
    } catch {
        // Speicher voll/gesperrt — dann gilt der Wert nur in dieser Sitzung.
    }
}
