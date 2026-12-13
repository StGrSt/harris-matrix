import { useSyncExternalStore } from 'react';

/**
 * GEOMETRIEN DES 3D-VIEWERS (2026-11-08, Stufe 2: „Polylinien (schließbar),
 * Geometrien in Layern gruppiert, Auswahl rechts oder in der Wolke, einem
 * Layer zuordnen oder direkt mit einer SU verlinken (eigener Layer), DXF
 * laden"). Löst `cloudMarkers.ts` (localStorage, nur Punkte) ab.
 *
 * Ablage: IndexedDB `hma-cloud`, ein Dokument je Projekt-Id — NICHT im
 * Projekt-Snapshot (DXF-Importe mit tausenden Stützpunkten sprengen
 * localStorage). Koordinaten in Welt (double, Koordinatensystem der Wolke
 * bzw. des DXF, keine Umprojektion). Die Punktwolke selbst wird nicht
 * gespeichert.
 *
 * Verknüpfung mit SUs: `CloudLayer.suId` — ein Layer je SU, Name = SU-Name.
 * Muster wie `geoStore`: Modul-Singleton mit subscribe/getSnapshot.
 */

export type GeometryKind = 'point' | 'polyline';

export interface CloudLayer {
    id: string;
    name: string;
    /** CSS-Farbe (Hex). */
    color: string;
    visible: boolean;
    /** Verknüpfte SU (ein Layer je SU) oder null. */
    suId: string | null;
}

export interface CloudGeometry {
    id: string;
    /** null = ohne Layer. */
    layerId: string | null;
    kind: GeometryKind;
    name: string;
    /** Nur bei polyline: geschlossen (Polygon). */
    closed: boolean;
    /** xyz interleaved, Weltkoordinaten; point hat genau 3 Werte. */
    vertices: number[];
}

export interface CloudDoc {
    layers: CloudLayer[];
    geometries: CloudGeometry[];
    /**
     * Gemerkte SU-Zuordnung je DXF-Layer-Name (2026-11-08: Zuordnung
     * der DXF-Layernamen auf die SE-Namen bzw. -Ids): gilt für künftige Importe gleichnamiger Layer.
     */
    mappings: Record<string, string>;
}

export interface CloudState extends CloudDoc {
    projectId: string | null;
    status: 'idle' | 'loading' | 'ready' | 'error' | 'unsupported';
    error: string | null;
}

export const LAYER_PALETTE = ['#1971c2', '#2f9e44', '#e8590c', '#9c36b5', '#0c8599', '#c2255c', '#e67700', '#5c7cfa'];

const DB_NAME = 'hma-cloud';
const DB_VERSION = 1;
const STORE = 'docs';

const INITIAL: CloudState = { projectId: null, layers: [], geometries: [], mappings: {}, status: 'idle', error: null };
let state: CloudState = INITIAL;
const listeners = new Set<() => void>();

function set(patch: Partial<CloudState>): void {
    state = { ...state, ...patch };
    for (const l of listeners) l();
}

export function subscribeCloud(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
export function getCloud(): CloudState {
    return state;
}
export function useCloudState(): CloudState {
    return useSyncExternalStore(subscribeCloud, getCloud);
}

// ─── IndexedDB ───────────────────────────────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
    dbPromise ??= new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
    return dbPromise;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
    });
}

async function readDoc(projectId: string): Promise<CloudDoc | undefined> {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readonly');
    const raw = await request(tx.objectStore(STORE).get(projectId)) as Partial<CloudDoc> | undefined;
    if (!raw) return undefined;
    return {
        layers: Array.isArray(raw.layers) ? raw.layers : [],
        geometries: Array.isArray(raw.geometries) ? raw.geometries : [],
        mappings: raw.mappings && typeof raw.mappings === 'object' ? raw.mappings : {},
    };
}

async function writeDoc(projectId: string, doc: CloudDoc): Promise<void> {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    await request(tx.objectStore(STORE).put(doc, projectId));
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;
function persist(): void {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
        persistTimer = undefined;
        const { projectId, layers, geometries, mappings } = state;
        if (!projectId) return;
        void writeDoc(projectId, { layers, geometries, mappings }).catch(err => set({ status: 'error', error: err instanceof Error ? err.message : String(err) }));
    }, 300);
}

/** Dokument eines gelöschten Projekts entfernen (2026-11-09; vorher blieben Layer/Geometrien in IndexedDB zurück). */
export async function dropCloudDoc(projectId: string): Promise<void> {
    try {
        const db = await openDb();
        const tx = db.transaction(STORE, 'readwrite');
        await request(tx.objectStore(STORE).delete(projectId));
    } catch { /* kein IndexedDB → nichts zu löschen */ }
    if (state.projectId === projectId) set({ ...INITIAL });
}

export async function loadCloudDoc(projectId: string): Promise<void> {
    if (state.projectId === projectId && state.status === 'ready') return;
    set({ projectId, layers: [], geometries: [], mappings: {}, status: 'loading', error: null });
    try {
        const doc = await readDoc(projectId);
        if (state.projectId !== projectId) return;
        set({ layers: doc?.layers ?? [], geometries: doc?.geometries ?? [], mappings: doc?.mappings ?? {}, status: 'ready' });
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({ status: msg === 'IndexedDB unavailable' ? 'unsupported' : 'error', error: msg });
    }
}

// ─── Hilfen ──────────────────────────────────────────────────────────────────

function uid(): string {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Nächster freier Name mit Präfix (P1…, L1…, Layer 1…): höchste Nummer + 1. */
export function nextName(existing: readonly string[], prefix: string): string {
    return `${prefix}${highestNo(existing, prefix) + 1}`;
}

/** Höchste Nummer unter den Namen „<prefix>n" (0 = keine). */
function highestNo(existing: readonly string[], prefix: string): number {
    const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s?(\\d+)$`);
    let max = 0;
    for (const n of existing) {
        const m = re.exec(n.trim());
        if (m) max = Math.max(max, Number(m[1]));
    }
    return max;
}

export function layerColor(index: number): string {
    return LAYER_PALETTE[index % LAYER_PALETTE.length];
}

// ─── Mutationen ──────────────────────────────────────────────────────────────

export function addLayer(name?: string, suId: string | null = null): CloudLayer {
    const layer: CloudLayer = {
        id: uid(),
        name: name ?? nextName(state.layers.map(l => l.name), 'Layer '),
        color: layerColor(state.layers.length),
        visible: true,
        suId,
    };
    set({ layers: [...state.layers, layer] });
    persist();
    return layer;
}

/**
 * SU-Zuordnung eines Layers setzen oder lösen (Mapping-Dialog, Import).
 * EIN LAYER JE SU (2026-11-10: ist die SU schon mit einem Layer
 * verknüpft, entsteht kein neuer Layer, zugeordnet wird dem vorhandenen): hat ein
 * ANDERER Layer diese SU bereits, wandern die Geometrien dorthin und der
 * Layer entfällt. Rückgabe: in welchem Layer er aufgegangen ist (sonst null).
 */
export function setLayerSu(layerId: string, suId: string | null): { mergedInto: CloudLayer | null } {
    const existing = suId ? state.layers.find(l => l.suId === suId && l.id !== layerId) : undefined;
    if (existing) {
        set({
            geometries: state.geometries.map(g => (g.layerId === layerId ? { ...g, layerId: existing.id } : g)),
            layers: state.layers.filter(l => l.id !== layerId),
        });
        persist();
        return { mergedInto: existing };
    }
    set({ layers: state.layers.map(l => l.id === layerId ? { ...l, suId } : l) });
    persist();
    return { mergedInto: null };
}

/**
 * Wie `setLayerSu` für viele Layer, aber EIN Store-Update (2026-11-12, Import:
 * vorher je Layer ein Update + Neuzeichnen). Reihenfolge-Semantik wie
 * nacheinander aufgerufenes `setLayerSu`.
 */
export function setLayersSu(entries: readonly (readonly [string, string | null])[]): { layerId: string; mergedInto: CloudLayer | null }[] {
    let layers = state.layers;
    const moveTo = new Map<string, string>();
    const out: { layerId: string; mergedInto: CloudLayer | null }[] = [];
    for (const [layerId, suId] of entries) {
        const existing = suId ? layers.find(l => l.suId === suId && l.id !== layerId) : undefined;
        if (existing) {
            for (const [from, to] of moveTo) if (to === layerId) moveTo.set(from, existing.id);
            moveTo.set(layerId, existing.id);
            layers = layers.filter(l => l.id !== layerId);
            out.push({ layerId, mergedInto: existing });
        } else {
            layers = layers.map(l => (l.id === layerId ? { ...l, suId } : l));
            out.push({ layerId, mergedInto: null });
        }
    }
    if (out.length === 0) return out;
    const geometries = moveTo.size === 0 ? state.geometries : state.geometries.map(g => {
        const to = g.layerId ? moveTo.get(g.layerId) : undefined;
        return to ? { ...g, layerId: to } : g;
    });
    set({ layers, geometries });
    persist();
    return out;
}

/** Mehrere Zuordnungen Layer-Name → SU auf einmal merken (null löscht). */
export function rememberMappings(entries: readonly (readonly [string, string | null])[]): void {
    if (entries.length === 0) return;
    const mappings = { ...state.mappings };
    for (const [name, suId] of entries) { if (suId) mappings[name] = suId; else delete mappings[name]; }
    set({ mappings });
    persist();
}

/** Zuordnung Layer-Name → SU merken (null löscht). */
export function rememberMapping(layerName: string, suId: string | null): void {
    const mappings = { ...state.mappings };
    if (suId) mappings[layerName] = suId; else delete mappings[layerName];
    set({ mappings });
    persist();
}

export function updateLayer(id: string, patch: Partial<Pick<CloudLayer, 'name' | 'color' | 'visible'>>): void {
    set({ layers: state.layers.map(l => l.id === id ? { ...l, ...patch } : l) });
    persist();
}

/** Mehrere Layer auf einmal ändern (Sichtbarkeit der Layer-Auswahl, 2026-11-09). */
export function updateLayers(ids: ReadonlySet<string>, patch: Partial<Pick<CloudLayer, 'name' | 'color' | 'visible'>>): void {
    set({ layers: state.layers.map(l => ids.has(l.id) ? { ...l, ...patch } : l) });
    persist();
}

/** Layer entfernen; `withGeometries` löscht ihre Geometrien mit (2026-11-09: Reste alter DXF-Importe), sonst bleiben sie ohne Layer. */
export function removeLayers(ids: ReadonlySet<string>, withGeometries = false): void {
    set({
        layers: state.layers.filter(l => !ids.has(l.id)),
        geometries: withGeometries
            ? state.geometries.filter(g => !g.layerId || !ids.has(g.layerId))
            : state.geometries.map(g => g.layerId && ids.has(g.layerId) ? { ...g, layerId: null } : g),
    });
    persist();
}

export function removeLayer(id: string, withGeometries = false): void {
    removeLayers(new Set([id]), withGeometries);
}

export function addGeometry(kind: GeometryKind, vertices: number[], layerId: string | null, closed = false): CloudGeometry {
    const prefix = kind === 'point' ? 'P' : 'L';
    const g: CloudGeometry = {
        id: uid(),
        layerId,
        kind,
        name: nextName(state.geometries.filter(x => x.kind === kind).map(x => x.name), prefix),
        closed: kind === 'polyline' && closed,
        vertices,
    };
    set({ geometries: [...state.geometries, g] });
    persist();
    return g;
}

export function updateGeometry(id: string, patch: Partial<Pick<CloudGeometry, 'name' | 'closed'>>): void {
    set({ geometries: state.geometries.map(g => g.id === id ? { ...g, ...patch } : g) });
    persist();
}

export function assignLayer(ids: ReadonlySet<string>, layerId: string | null): void {
    set({ geometries: state.geometries.map(g => ids.has(g.id) ? { ...g, layerId } : g) });
    persist();
}

/** Geometrien mit einer SU verlinken: Layer der SU suchen oder anlegen (Name = SU-Name). */
export function linkSu(ids: ReadonlySet<string>, su: { id: string; name: string }): CloudLayer {
    let layer = state.layers.find(l => l.suId === su.id);
    layer ??= addLayer(su.name, su.id);
    assignLayer(ids, layer.id);
    return layer;
}

export function removeGeometries(ids: ReadonlySet<string>): void {
    set({ geometries: state.geometries.filter(g => !ids.has(g.id)) });
    persist();
}

export interface ImportedLayer { name: string; color: string | null }
export interface ImportedGeometry { layer: string; kind: GeometryKind; closed: boolean; vertices: number[]; name: string | null }

/** DXF-Import: Layer nach Namen zusammenführen, Geometrien anhängen. */
export function addImported(layers: readonly ImportedLayer[], geometries: readonly ImportedGeometry[]): { layers: number; geometries: number } {
    const byName = new Map(state.layers.map(l => [l.name, l]));
    const newLayers: CloudLayer[] = [];
    const ensure = (name: string, color: string | null): CloudLayer => {
        let l = byName.get(name);
        if (!l) {
            // gemerkte Zuordnung anwenden
            l = { id: uid(), name, color: color ?? layerColor(byName.size), visible: true, suId: state.mappings[name] ?? null };
            byName.set(name, l);
            newLayers.push(l);
        }
        return l;
    };
    for (const l of layers) ensure(l.name, l.color);
    // Laufende Nummer EINMAL bestimmen und hochzählen (2026-11-12: Import
    // ruckelt/hängt) — vorher `nextName` über alle Namen JE Geometrie = quadratisch.
    const nextNo = {
        point: highestNo(state.geometries.filter(g => g.kind === 'point').map(g => g.name), 'P'),
        polyline: highestNo(state.geometries.filter(g => g.kind === 'polyline').map(g => g.name), 'L'),
    };
    const added: CloudGeometry[] = [];
    for (const g of geometries) {
        const layer = ensure(g.layer, null);
        const name = g.name ?? `${g.kind === 'point' ? 'P' : 'L'}${++nextNo[g.kind]}`;
        added.push({ id: uid(), layerId: layer.id, kind: g.kind, name, closed: g.kind === 'polyline' && g.closed, vertices: g.vertices });
    }
    set({ layers: [...state.layers, ...newLayers], geometries: [...state.geometries, ...added] });
    persist();
    return { layers: newLayers.length, geometries: added.length };
}
