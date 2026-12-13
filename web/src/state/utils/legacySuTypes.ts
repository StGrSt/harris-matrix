/**
 * ALTBESTAND DES APP-WEITEN TYPEN-MENÜS (2026-11-14). Bis dahin war das
 * Typen-Menü je Gerät app-weit (localStorage, Einstellungs-Datei des
 * Arbeitsordners); seither gehört es zum Projekt (Snapshot `suTypes`).
 *
 * Projekte ohne `suTypes` übernehmen beim Öffnen die von ihren SUs benutzten
 * Typen — Quelle muss das VOLLE frühere Menü sein, nicht das Menü des zuletzt
 * geöffneten Projekts (sonst verlöre das zweite alte Projekt Form/Farbe seiner
 * Typen). Darum wird hier jedes Menü gesammelt, das das Gerät vor einem
 * Projektwechsel hatte, plus `vorlagen.suTypes` der Einstellungs-Datei; nur
 * ergänzt (Name, ohne Groß-/Kleinschreibung), in localStorage gehalten.
 * Ohne localStorage (Android, Node) nur für die Laufzeit.
 */
import type { SuTypeDef } from '../types/domain';
import { cleanSuType } from '../fs/settingsFile';

const KEY = 'hma-legacy-su-types';
let cache: SuTypeDef[] | null = null;

function storage(): Storage | null {
    try {
        return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
    } catch {
        return null;
    }
}

function read(): SuTypeDef[] {
    if (cache) return cache;
    cache = [];
    try {
        const raw = storage()?.getItem(KEY);
        if (raw) {
            const list = JSON.parse(raw) as unknown[];
            if (Array.isArray(list)) cache = list.map(cleanSuType).filter((d): d is SuTypeDef => d !== null);
        }
    } catch {
        /* unlesbar — leer beginnen */
    }
    return cache;
}

/** Typen in den Altbestand aufnehmen (nur fehlende Namen). */
export function rememberLegacySuTypes(defs: readonly SuTypeDef[]): void {
    if (defs.length === 0) return;
    const cur = read();
    const names = new Set(cur.map(d => d.name.toLowerCase()));
    let changed = false;
    for (const d of defs) {
        const k = d.name.toLowerCase();
        if (names.has(k)) continue;
        names.add(k);
        cur.push(d);
        changed = true;
    }
    if (!changed) return;
    try {
        storage()?.setItem(KEY, JSON.stringify(cur));
    } catch {
        /* nicht gespeichert — gilt für diese Sitzung */
    }
}

export function legacySuTypes(): SuTypeDef[] {
    return read();
}
