/**
 * VORLAGEN LOKAL (2026-12-13; vorher je Organisation auf dem Server). Die
 * Vorlagen des Dialogs „Vorlagen…" (Perioden, Attribute, Typen) gelten für alle
 * Projekte dieses Rechners. Wie bei Theme und Sprache: localStorage ist die
 * Arbeitskopie (wirkt sofort, auch ohne Arbeitsordner), die Einstellungs-Datei
 * des Arbeitsordners (`hma-einstellungen.json › vorlagen.gespeichert`) ist die
 * haltbare Fassung. `workspaceSync.ts` hängt das Schreiben der Datei an
 * (`onTemplatesChanged`) und führt beim Einlesen des Ordners beide Bestände
 * zusammen (`mergeTemplates`).
 *
 * Der Inhalt (`data`) bleibt ungeprüft gespeichert — geprüft wird beim
 * Anwenden (`state/utils/templates.ts › parse*Template`).
 */
import { nanoid } from '@reduxjs/toolkit';

import { cleanStoredTemplates, type StoredTemplate, type TemplateKind } from './settingsFile';

const STORAGE_KEY = 'hma-templates';

/** Bestand der Sitzung; localStorage wird nur beim ersten Zugriff gelesen. */
let cache: StoredTemplate[] | null = null;

function read(): StoredTemplate[] {
    if (cache) return cache;
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        cache = raw ? cleanStoredTemplates(JSON.parse(raw)) : [];
    } catch {
        cache = [];
    }
    return cache;
}

let persist: ((all: StoredTemplate[]) => void) | null = null;

/** Wird nach jeder Änderung mit dem ganzen Bestand gerufen (Einstellungs-Datei schreiben). */
export function onTemplatesChanged(handler: (all: StoredTemplate[]) => void): void {
    persist = handler;
}

function write(all: StoredTemplate[], notify: boolean): void {
    cache = all;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
        // Browser-Speicher voll oder gesperrt — die Einstellungs-Datei hält den Bestand.
    }
    if (notify) persist?.(all);
}

export function getAllTemplates(): StoredTemplate[] {
    return read();
}

/** Vorlagen einer Art, zuletzt gespeicherte zuerst. */
export function listTemplates(kind: TemplateKind): StoredTemplate[] {
    return read()
        .filter(t => t.kind === kind)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Vorlage speichern. Gleicher Name in derselben Art: ohne `overwrite`
 * `'name-taken'` (der Dialog fragt nach), mit `overwrite` wird sie ersetzt.
 */
export function saveTemplate(kind: TemplateKind, name: string, data: unknown, overwrite: boolean): 'ok' | 'name-taken' {
    const all = [...read()];
    const idx = all.findIndex(t => t.kind === kind && sameName(t.name, name));
    if (idx >= 0 && !overwrite) return 'name-taken';
    const entry: StoredTemplate = {
        id: idx >= 0 ? all[idx].id : nanoid(),
        kind,
        name: name.trim(),
        data,
        updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) all[idx] = entry;
    else all.push(entry);
    write(all, true);
    return 'ok';
}

export function removeTemplate(id: string): void {
    write(read().filter(t => t.id !== id), true);
}

/**
 * Bestand der Einstellungs-Datei mit dem des Browsers zusammenführen (Ordner
 * eingelesen): je Art und Name gewinnt die zuletzt gespeicherte Fassung.
 * Liefert den vereinten Bestand und legt ihn in localStorage ab.
 */
export function mergeTemplates(fromFile: StoredTemplate[]): StoredTemplate[] {
    const merged = new Map<string, StoredTemplate>();
    for (const t of [...fromFile, ...read()]) {
        const key = `${t.kind}\n${t.name.toLowerCase()}`;
        const cur = merged.get(key);
        if (!cur || t.updatedAt > cur.updatedAt) merged.set(key, t);
    }
    const all = [...merged.values()];
    write(all, false);
    return all;
}
