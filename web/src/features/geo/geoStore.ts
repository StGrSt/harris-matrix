import { useSyncExternalStore } from 'react';

import type { SU } from '../../state/types/domain';
import type { GpkgFeatureLayer, GpkgFeatureRow, GpkgSrs } from './geopackageRead';

/**
 * KARTEN-EBENEN (2026-11-03) — Geometrien aus GeoPackages für den Karten-
 * Viewer unter „Auswerten › Karte". Liegen NICHT im Projekt-Snapshot (der
 * geht durch redux-persist/localStorage und .hma.json — ein
 * Grabungsplan mit tausenden Polygonen sprengt localStorage), sondern in
 * IndexedDB DIESES Browsers, je Projekt-Id. Auf einem anderen Rechner
 * lädt der Nutzer sein GeoPackage neu.
 *
 * Verknüpfung Feature ↔ SU: eine Schlüssel-Spalte der Ebene (`joinColumn`)
 * gegen `SU.externalId` oder `SU.name` (`joinTarget`), zur Laufzeit
 * (`joinLayer`) — nichts wird ins Projekt geschrieben.
 *
 * Muster wie `workspaceStore`: Modul-Singleton mit subscribe/getSnapshot.
 */

export type JoinTarget = 'externalId' | 'name';

export interface GeoLayer {
    id: string;
    projectId: string;
    /** Anzeigename (gpkg_contents.identifier). */
    name: string;
    tableName: string;
    fileName: string;
    geometryType: string;
    srs: GpkgSrs | null;
    columns: string[];
    joinColumn: string | null;
    joinTarget: JoinTarget;
    visible: boolean;
    features: GpkgFeatureRow[];
    createdAt: string;
}

export interface GeoState {
    projectId: string | null;
    layers: GeoLayer[];
    status: 'idle' | 'loading' | 'ready' | 'error' | 'unsupported';
    error: string | null;
}

const DB_NAME = 'hma-geo';
const DB_VERSION = 1;
const STORE = 'layers';

const INITIAL: GeoState = { projectId: null, layers: [], status: 'idle', error: null };
let state: GeoState = INITIAL;
const listeners = new Set<() => void>();

function set(patch: Partial<GeoState>): void {
    state = { ...state, ...patch };
    for (const l of listeners) l();
}

export function subscribeGeo(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
export function getGeo(): GeoState {
    return state;
}
export function useGeoState(): GeoState {
    return useSyncExternalStore(subscribeGeo, getGeo);
}

// ─── IndexedDB ───────────────────────────────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
    dbPromise ??= new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) {
                db.createObjectStore(STORE, { keyPath: 'id' }).createIndex('projectId', 'projectId', { unique: false });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
    return dbPromise;
}

function request<T>(r: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
    });
}

async function readAll(projectId: string): Promise<GeoLayer[]> {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readonly');
    const rows = await request(tx.objectStore(STORE).index('projectId').getAll(projectId));
    return (rows as GeoLayer[]).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function write(layer: GeoLayer): Promise<void> {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    await request(tx.objectStore(STORE).put(layer));
}

async function remove(id: string): Promise<void> {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    await request(tx.objectStore(STORE).delete(id));
}

// ─── Aktionen ────────────────────────────────────────────────────────────────

/** Ebenen des Projekts laden (idempotent; wechselt das Projekt, wird neu gelesen). */
export async function loadGeoLayers(projectId: string): Promise<void> {
    if (state.projectId === projectId && state.status !== 'idle' && state.status !== 'error') return;
    set({ projectId, layers: [], status: 'loading', error: null });
    try {
        const layers = await readAll(projectId);
        if (state.projectId !== projectId) return;
        set({ layers, status: 'ready' });
    } catch (err) {
        set({ status: typeof indexedDB === 'undefined' ? 'unsupported' : 'error', error: err instanceof Error ? err.message : String(err) });
    }
}

function newId(): string {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Schlüssel-Spalte raten: Spalten, die wie eine SU-Kennung heißen. */
export function guessJoinColumn(columns: string[]): string | null {
    const lower = columns.map(c => c.toLowerCase());
    const tokens = [/^external_id$/, /^su_name$/, /^su$/, /^su_?id$/, /^se$/, /^befund/, /^kontext/, /^context/, /^name$/, /^label$/, /^bezeich/, /^id$/, /^fid$/, /^nr$/, /^nummer$/];
    for (const re of tokens) {
        const i = lower.findIndex(c => re.test(c));
        if (i >= 0) return columns[i];
    }
    return columns[0] ?? null;
}

export async function addGeoLayer(
    projectId: string,
    fileName: string,
    src: GpkgFeatureLayer,
    join: { joinColumn?: string | null; joinTarget?: JoinTarget } = {},
): Promise<GeoLayer> {
    const layer: GeoLayer = {
        id: newId(),
        projectId,
        name: src.identifier,
        tableName: src.tableName,
        fileName,
        geometryType: src.geometryType,
        srs: src.srs,
        columns: src.columns,
        joinColumn: join.joinColumn !== undefined ? join.joinColumn : guessJoinColumn(src.columns),
        joinTarget: join.joinTarget ?? 'externalId',
        visible: true,
        features: src.rows,
        createdAt: new Date().toISOString(),
    };
    await write(layer);
    if (state.projectId === projectId) set({ layers: [...state.layers, layer] });
    return layer;
}

export async function updateGeoLayer(id: string, patch: Partial<Pick<GeoLayer, 'joinColumn' | 'joinTarget' | 'visible' | 'name'>>): Promise<void> {
    const current = state.layers.find(l => l.id === id);
    if (!current) return;
    const next = { ...current, ...patch };
    set({ layers: state.layers.map(l => (l.id === id ? next : l)) });
    await write(next);
}

/** Alle Ebenen eines gelöschten Projekts entfernen (2026-11-09; vorher blieben GeoPackage-Features in IndexedDB zurück). */
export async function dropGeoLayers(projectId: string): Promise<void> {
    try {
        const db = await openDb();
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const keys = await request(store.index('projectId').getAllKeys(projectId));
        for (const k of keys) store.delete(k);
        await new Promise<void>(resolve => { tx.oncomplete = () => resolve(); tx.onerror = () => resolve(); tx.onabort = () => resolve(); });
    } catch { /* kein IndexedDB → nichts zu löschen */ }
    if (state.projectId === projectId) set({ ...INITIAL });
}

export async function removeGeoLayer(id: string): Promise<void> {
    set({ layers: state.layers.filter(l => l.id !== id) });
    await remove(id);
}

// ─── Verknüpfung ─────────────────────────────────────────────────────────────

export interface LayerJoin {
    /** fid → SU-Id */
    suOfFeature: Map<number, string>;
    /** SU-Id → fids (mehrere Flächen je SU möglich) */
    featuresOfSu: Map<string, number[]>;
    joined: number;
}

function normKey(s: string): string {
    return s.trim().toLowerCase();
}

/** Zur Laufzeit: Schlüssel-Spalte gegen externe Kennung bzw. SU-Name (exakt vor Groß/Klein). */
export function joinLayer(layer: GeoLayer, sus: SU[]): LayerJoin {
    const suOfFeature = new Map<number, string>();
    const featuresOfSu = new Map<string, number[]>();
    if (!layer.joinColumn) return { suOfFeature, featuresOfSu, joined: 0 };
    const exact = new Map<string, string>();
    const loose = new Map<string, string>();
    for (const su of sus) {
        const key = layer.joinTarget === 'externalId' ? su.externalId : su.name;
        if (!key) continue;
        if (!exact.has(key)) exact.set(key, su.id);
        const n = normKey(key);
        if (!loose.has(n)) loose.set(n, su.id);
    }
    for (const f of layer.features) {
        const raw = f.props[layer.joinColumn];
        if (!raw) continue;
        const suId = exact.get(raw) ?? exact.get(raw.trim()) ?? loose.get(normKey(raw));
        if (!suId) continue;
        suOfFeature.set(f.fid, suId);
        const list = featuresOfSu.get(suId);
        if (list) list.push(f.fid); else featuresOfSu.set(suId, [f.fid]);
    }
    return { suOfFeature, featuresOfSu, joined: suOfFeature.size };
}
