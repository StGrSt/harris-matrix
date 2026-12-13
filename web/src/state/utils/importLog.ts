/**
 * IMPORT-PROTOKOLL (2026-10-21: im Export-HTML eine Auflistung, was
 * aus dem originalen Datensatz verändert oder entfernt wurde).
 *
 * Bis dahin wurden die Import-Befunde nirgends im Projekt gespeichert. Jetzt
 * hängt jeder Import die Befunde mit `resolution` 'dropped' oder 'cleared'
 * (= etwas wurde entfernt bzw. eine Zuordnung gelöst/ersetzt) als
 * `ImportLogEntry` an `ProjectSnapshot.importLog`. Befunde mit 'kept' sind
 * Hinweise ohne Datenänderung und bleiben draußen. Rein, ohne Store.
 */

import { IMPORT_LOG_LIMITS, type ImportLogEntry, type ImportLogItem, type ProjectSnapshot } from '../types/domain';
import type { ImportFinding } from './importValidation';

/** Eintrag aus den Befunden eines Imports — null, wenn nichts verworfen/geändert wurde. */
export function importLogEntryFrom(
    findings: readonly ImportFinding[],
    kind: ImportLogEntry['kind'],
    source: string,
    at: Date = new Date(),
): ImportLogEntry | null {
    const items: ImportLogItem[] = [];
    for (const f of findings) {
        if (f.resolution !== 'dropped' && f.resolution !== 'cleared') continue;
        items.push({
            severity: f.severity,
            code: f.code,
            resolution: f.resolution,
            message: f.message,
            ...(f.details && f.details.length > 0 ? { details: [...f.details] } : {}),
        });
    }
    if (items.length === 0) return null;
    return sanitizeImportLog([{ at: at.toISOString(), kind, source, items }])[0] ?? null;
}

/** Eintrag anhängen (ältester zuerst, höchstens `IMPORT_LOG_LIMITS.entries`). */
export function appendImportLog(log: readonly ImportLogEntry[] | undefined, entry: ImportLogEntry | null): ImportLogEntry[] | undefined {
    if (!entry) return log ? [...log] : undefined;
    return [...(log ?? []), entry].slice(-IMPORT_LOG_LIMITS.entries);
}

/** Snapshot mit angehängtem Eintrag (unverändert, wenn es nichts anzuhängen gibt). */
export function withImportLog(snapshot: ProjectSnapshot, entry: ImportLogEntry | null): ProjectSnapshot {
    if (!entry) return snapshot;
    return { ...snapshot, importLog: appendImportLog(snapshot.importLog, entry) };
}

const SEVERITIES = new Set(['error', 'warning', 'info']);
const RESOLUTIONS = new Set(['dropped', 'cleared']);
const KINDS = new Set(['import', 'merge', 'open']);

function text(v: unknown, max: number = IMPORT_LOG_LIMITS.text): string | null {
    if (typeof v !== 'string') return null;
    // Steuerzeichen raus (außer Zeilenumbruch/Tab), Länge begrenzen.
    // eslint-disable-next-line no-control-regex
    const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    return s.length === 0 ? null : s.slice(0, max);
}

/**
 * Protokoll aus einer Datei bereinigen (untrusted): nur
 * bekannte Felder und Werte, Längen- und Mengengrenzen; Kaputtes fällt weg.
 */
export function sanitizeImportLog(raw: unknown): ImportLogEntry[] {
    if (!Array.isArray(raw)) return [];
    const out: ImportLogEntry[] = [];
    for (const e of raw.slice(-IMPORT_LOG_LIMITS.entries)) {
        if (!e || typeof e !== 'object') continue;
        const r = e as Record<string, unknown>;
        const at = text(r.at, 40);
        if (!at || Number.isNaN(Date.parse(at))) continue;
        const kind = typeof r.kind === 'string' && KINDS.has(r.kind) ? (r.kind as ImportLogEntry['kind']) : null;
        if (!kind) continue;
        const items: ImportLogItem[] = [];
        for (const it of Array.isArray(r.items) ? r.items.slice(0, IMPORT_LOG_LIMITS.items) : []) {
            if (!it || typeof it !== 'object') continue;
            const i = it as Record<string, unknown>;
            const message = text(i.message);
            const code = text(i.code, 100);
            if (!message || !code) continue;
            if (typeof i.severity !== 'string' || !SEVERITIES.has(i.severity)) continue;
            if (typeof i.resolution !== 'string' || !RESOLUTIONS.has(i.resolution)) continue;
            const details = Array.isArray(i.details)
                ? i.details.slice(0, IMPORT_LOG_LIMITS.details).map(d => text(d, 500)).filter((d): d is string => d !== null)
                : [];
            items.push({
                severity: i.severity as ImportLogItem['severity'],
                code,
                resolution: i.resolution as ImportLogItem['resolution'],
                message,
                ...(details.length > 0 ? { details } : {}),
            });
        }
        if (items.length === 0) continue;
        out.push({ at, kind, source: text(r.source, 500) ?? '', items });
    }
    return out;
}
