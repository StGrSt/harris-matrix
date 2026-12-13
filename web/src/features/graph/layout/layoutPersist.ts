/**
 * Dauerhafter Layout-Speicher (2026-09-19: das Bild des Graphen
 * mitspeichern, wenn er einmal gerendert wurde und sich an der Datenlage
 * nichts geändert hat — bei großen Graphen erspart das viel Rechenzeit).
 *
 * Je Projekt EIN Eintrag in IndexedDB (`hma-layout-cache`): in `layouts`
 * das zuletzt fertig gerechnete `HarrisLayout` mit dem Inhalts-Schlüssel der
 * Eingaben (`contentKey` = Daten + Parameter, `dataKey` = nur Daten), in `images` — sobald GraphView es erzeugt hat —
 * das Bild des Graphen (SVG-Text) samt Darstellungs-Schlüssel. Getrennte
 * Stores, damit das Nachtragen des Bildes nicht das ganze Layout liest und
 * neu schreibt. Beim Laden passt ein
 * Eintrag, wenn die AKTUELLEN Daten gleich sind (`dataKey`) — die Parameter
 * kommen dann aus dem Eintrag (sie überleben ein Neuladen sonst nicht, das
 * Panel startet mit den Standardwerten); sonst wird wie bisher gerechnet.
 *
 * localStorage reicht nicht (≈ 5 MB, Gross2000-Layout ist größer).
 * Fehler (privates Fenster, Quota) sind nie fatal: dann gibt es eben
 * keinen gespeicherten Stand.
 */

import type { ContemporaryPair, Edge, SameAsPair, SU } from '../../../state/types/domain';
import type { LayoutOptions } from './layoutEngine';
import type { HarrisLayout } from './types';

const DB_NAME = 'hma-layout-cache';
const STORE = 'layouts';
const IMAGES = 'images';
/** Prüfbericht je Projekt (2026-10-23: einmal berechnet, bleibt er erhalten, solange es kein neues Rendering gab). */
const AUDITS = 'audits';
/** 2: Store `audits` (2026-10-23). */
const DB_VERSION = 2;

export interface PersistedImage {
    /** Schlüssel der Darstellung (Render-Optionen, Typ-Formen/-Farben, Live-Farben). */
    renderKey: string;
    svg: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

interface PersistedEntry {
    projectId: string;
    contentKey: string;
    dataKey: string;
    options: LayoutOptions;
    layout: HarrisLayout;
    durationMs: number;
}

interface PersistedImageEntry {
    projectId: string;
    contentKey: string;
    image: PersistedImage;
}

interface PersistedAuditEntry {
    projectId: string;
    /** `auditKey` des Layouts (Inhalts-Schlüssel + Knotennamen) — passt nur zu genau diesem Layout. */
    auditKey: string;
    report: unknown;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
    dbPromise ??= new Promise(resolve => {
        try {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                for (const name of [STORE, IMAGES, AUDITS]) {
                    if (!req.result.objectStoreNames.contains(name)) {
                        req.result.createObjectStore(name, { keyPath: 'projectId' });
                    }
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
    return dbPromise;
}

async function readEntry<T>(store: string, projectId: string): Promise<T | null> {
    const db = await openDb();
    if (!db) return null;
    return new Promise(resolve => {
        try {
            const req = db.transaction(store, 'readonly').objectStore(store).get(projectId);
            req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function writeEntry(store: string, entry: PersistedEntry | PersistedImageEntry | PersistedAuditEntry): Promise<void> {
    const db = await openDb();
    if (!db) return;
    await new Promise<void>(resolve => {
        try {
            const tx = db.transaction(store, 'readwrite');
            tx.objectStore(store).put(entry);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
        } catch {
            resolve();
        }
    });
}

/**
 * Gespeichertes Layout und Bild eines Projekts wegwerfen (2026-09-26) — beim
 * Löschen eines Projekts, damit für eine neu angelegte Id mit gleichem Namen
 * nichts Altes stehenbleibt und der Speicher nicht zuwächst. Fehler sind hier
 * nie fatal: es ist nur ein Cache.
 */
export async function dropPersistedLayout(projectId: string): Promise<void> {
    const db = await openDb();
    if (!db) return;
    for (const store of [STORE, IMAGES, AUDITS]) {
        await new Promise<void>(resolve => {
            try {
                const tx = db.transaction(store, 'readwrite');
                tx.objectStore(store).delete(projectId);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
                tx.onabort = () => resolve();
            } catch {
                resolve();
            }
        });
    }
}

/** 53-Bit-Hash (cyrb53) — Schlüssel, kein Kryptografie-Zweck. */
export function hashString(str: string): string {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + ':' + str.length.toString(36);
}

/**
 * Daten-Schlüssel der Layout-Eingaben. SUs gehen nur mit Id + Name ein
 * (der Name bestimmt die Knotenbreite; Typ, Beschreibung usw. wirken erst
 * beim Zeichnen); Gruppen/Perioden über ihre Layout-Keys (liveColors.ts).
 */
export function layoutDataKey(inputs: {
    sus: SU[];
    edges: Edge[];
    groupsKey: string;
    periodsKey: string;
    sameAs: SameAsPair[];
    contemporary: ContemporaryPair[];
    /** `groupPhasesLayoutKey`; '' = keine Gruppenphasen. */
    groupPhasesKey?: string;
}): string {
    const parts: unknown[] = [
        // `sameAsLabel` und seit 2026-10-22 auch `name` bewusst NICHT: die
        // Beschriftung kommt live (liveColors.ts) — ein Umbenennen im
        // Relationen-Screen lässt das gespeicherte Layout gültig. (Alle vor
        // dem 2026-10-22 gespeicherten Schlüssel passen damit einmalig nicht
        // mehr → ein Neu-Rechnen je Projekt.)
        // Datierungsschranken (Engine ≥ 2.11.0) nur, wenn vorhanden.
        inputs.sus.map(s => (s.youngerOrEqualPeriodId || s.olderOrEqualPeriodId
            ? [s.id, s.youngerOrEqualPeriodId ?? '', !!s.youngerBoundStrict, s.olderOrEqualPeriodId ?? '', !!s.olderBoundStrict]
            : s.id)),
        inputs.edges.map(e => [e.id, e.from, e.to]),
        inputs.groupsKey,
        inputs.periodsKey,
        inputs.sameAs.map(p => [p.a, p.b]),
        inputs.contemporary.map(p => [p.a, p.b]),
    ];
    // Nur anhängen, wenn vorhanden — gespeicherte Layouts von Projekten ohne
    // Gruppenphasen behalten ihren Schlüssel.
    if (inputs.groupPhasesKey) parts.push(inputs.groupPhasesKey);
    return hashString(JSON.stringify(parts));
}

/** Inhalts-Schlüssel = Daten + Parameter (Bild und Eintrag gehören dazu). */
export function layoutContentKey(dataKey: string, optionsKey: string): string {
    return dataKey + '|' + hashString(optionsKey);
}

/** Gespeichertes Layout des Projekts, wenn es zu den Daten (`dataKey`) passt. */
export async function loadPersistedLayout(
    projectId: string,
    dataKey: string,
): Promise<{ layout: HarrisLayout; durationMs: number; options: LayoutOptions; contentKey: string; image: PersistedImage | null } | null> {
    const [e, img] = await Promise.all([
        readEntry<PersistedEntry>(STORE, projectId),
        readEntry<PersistedImageEntry>(IMAGES, projectId),
    ]);
    if (!e || e.dataKey !== dataKey) return null;
    return {
        layout: e.layout,
        durationMs: e.durationMs,
        options: e.options,
        contentKey: e.contentKey,
        image: img?.contentKey === e.contentKey ? img.image : null,
    };
}

/** Zuletzt gespeichertes Graph-Bild des Projekts, unabhängig vom Daten-Stand (Vorschau, 2026-11-18). */
export async function loadLatestPersistedImage(projectId: string): Promise<PersistedImage | null> {
    const img = await readEntry<PersistedImageEntry>(IMAGES, projectId);
    return img?.image ?? null;
}

/** Frisch gerechnetes Layout ablegen (ersetzt den Eintrag des Projekts; ein altes Bild passt dann nicht mehr). */
export function savePersistedLayout(
    projectId: string,
    keys: { contentKey: string; dataKey: string },
    options: LayoutOptions,
    layout: HarrisLayout,
    durationMs: number,
): void {
    void writeEntry(STORE, { projectId, ...keys, options, layout, durationMs });
}

/** Bild zum Layout mit `contentKey` ablegen. */
export function savePersistedImage(projectId: string, contentKey: string, image: PersistedImage): void {
    void writeEntry(IMAGES, { projectId, contentKey, image });
}

/**
 * Fassung des Bericht-INHALTS: hochzählen, wenn der Prüf-Worker neue Felder
 * liefert, die ein gespeicherter Bericht nicht hat (v2 2026-10-24: `path`/
 * `enginePaths` der Fehllesungen; v3 2026-10-24: Lesemodell Regel 15 — parallele
 * Linien nur unter 4 px eins, Junction an der nächsten Linie; v4 2026-10-26:
 * keine Berühr-Toleranz mehr, Schräg-Filter; v5 2026-10-26: Regel 4 erlaubt
 * jedes Band, das das Datierungs-Intervall schneidet; v6 2026-11-12: Rückfall-
 * Kanten aus Regel 2/3, eigener Hinweis) — sonst bliebe der alte
 * Bericht stehen.
 */
// v7 2026-11-18: Zeitgleich-Klassen, die den Relationen widersprechen, sind Hinweis statt FEHLER 10.
const AUDIT_REPORT_VERSION = 7;

/**
 * Schlüssel des Prüfberichts: Inhalts-Schlüssel des Layouts (Daten +
 * Parameter) plus die Knotennamen (sie stehen in den Meldungen; der
 * Inhalts-Schlüssel enthält seit dem Umbenennen keine Namen mehr).
 */
export function auditKeyOf(contentKey: string, layout: Pick<HarrisLayout, 'nodes'>): string {
    return `v${AUDIT_REPORT_VERSION}|${contentKey}|${hashString(layout.nodes.map(n => n.name).join('\u0001'))}`;
}

/** Gespeicherter Prüfbericht des Projekts, wenn er zu `auditKey` passt. */
export async function loadPersistedAudit<T>(projectId: string, auditKey: string): Promise<T | null> {
    const e = await readEntry<PersistedAuditEntry>(AUDITS, projectId);
    return e && e.auditKey === auditKey ? (e.report as T) : null;
}

/** Fertigen Prüfbericht ablegen (ersetzt den Eintrag des Projekts). */
export function savePersistedAudit(projectId: string, auditKey: string, report: unknown): void {
    void writeEntry(AUDITS, { projectId, auditKey, report });
}
