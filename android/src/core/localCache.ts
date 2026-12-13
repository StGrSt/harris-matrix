/**
 * LOKALE PROJEKT-ABLAGE der App — seit 2026-12-13 der EINZIGE Speicher: es gibt
 * keinen Server mehr, die Dateien auf dem Gerät sind die Wahrheit. Daten wandern
 * nur über die Austauschdatei (`exchangeFile.ts`) auf ein anderes Gerät.
 *
 * Dateien im Dokumente-Verzeichnis der App (expo-file-system, Legacy-API —
 * asynchron, kein Größendeckel wie AsyncStorage):
 *   hma-projects/<id>.json   { snapshot, updatedAt, version, pending }
 *   hma-projects/heads.json  { [id]: { name, updatedAt, suCount, edgeCount, version, pending } }
 * Der Start liest nur `heads.json` (Kopfdaten für die Projekt-Liste); der Inhalt
 * eines Projekts kommt erst beim Öffnen (`readProject`).
 *
 * ALTBESTAND aus der Zeit mit Server-Abgleich (Verzeichnis und Form der Dateien
 * sind dieselben geblieben, jede vorhandene Kopie ist jetzt ein lokales Projekt):
 *   `version` / `pending`  haben keine Bedeutung mehr, werden unverändert mitgeführt;
 *   `<id>.base.json`, `index.json`  werden nicht mehr gelesen und nicht mehr
 *     geschrieben; sie bleiben liegen (`<id>.base.json` geht mit dem Projekt, wenn
 *     es gelöscht wird).
 * Kopfdaten ohne Namen oder Zähler und Projektdateien, die in `heads.json`
 * fehlen, werden beim Start aus den Dateien nachgetragen (`loadProjectList`).
 *
 * Schreibvorgänge je Datei laufen hintereinander (Kette), und eine Projektdatei
 * wird über eine Zwischendatei ersetzt — ein abgebrochener Schreibvorgang lässt
 * die alte Fassung stehen.
 *
 * Kennt Redux NICHT; die Verbindung zum Store macht `projects.ts`.
 */
import { useSyncExternalStore } from 'react';
import * as FS from 'expo-file-system/legacy';

import type { ProjectSnapshot } from '@hma/state/types/domain';

/** Inhalt einer Projektdatei. `snapshot` ist UNGEPRÜFT — der Aufrufer schickt ihn durch `validateProjectSnapshot`. */
export interface StoredProject {
    snapshot: unknown;
    updatedAt: string;
}

/** Ein Projekt in der Liste (Kopfdaten). Zähler fehlen, bis sie aus der Datei nachgetragen sind. */
export interface LocalProject {
    id: string;
    name: string;
    updatedAt: string;
    suCount?: number;
    edgeCount?: number;
}

interface Head {
    name?: string;
    updatedAt: string;
    suCount?: number;
    edgeCount?: number;
    /** Altbestand (Server-Abgleich), ohne Bedeutung. */
    version?: number | null;
    pending?: boolean;
}

const DIR = `${FS.documentDirectory ?? ''}hma-projects/`;
const HEADS = `${DIR}heads.json`;
const fileOf = (id: string) => `${DIR}${encodeURIComponent(id)}.json`;
const baseOf = (id: string) => `${DIR}${encodeURIComponent(id)}.base.json`;
/** Dateien des Verzeichnisses, die kein Projekt sind. */
const isProjectFileName = (name: string) => name.endsWith('.json') && !name.endsWith('.base.json') && name !== 'heads.json' && name !== 'index.json';

let ready: Promise<boolean> | null = null;
/** Verzeichnis anlegen (einmal). false = kein Dateisystem (Web-Vorschau, Test) oder nicht anlegbar. */
function ensureDir(): Promise<boolean> {
    ready ??= (async () => {
        if (!FS.documentDirectory) return false;
        try {
            const info = await FS.getInfoAsync(DIR);
            if (!info.exists) await FS.makeDirectoryAsync(DIR, { intermediates: true });
            return true;
        } catch {
            return false;
        }
    })();
    const attempt = ready;
    // Ein Fehlschlag wird nicht festgehalten: der nächste Zugriff versucht es erneut.
    void attempt.then(ok => {
        if (!ok && ready === attempt) ready = null;
    });
    return attempt;
}

const chains = new Map<string, Promise<void>>();
/** Schreib-/Löschvorgänge je Pfad nacheinander. */
function serialized(path: string, task: () => Promise<void>): Promise<void> {
    const next = (chains.get(path) ?? Promise.resolve()).catch(() => undefined).then(task);
    chains.set(path, next);
    return next;
}

/** Offene Schreibvorgänge dieses Pfads abwarten (Lesen sieht dann die neueste Fassung). */
function settled(path: string): Promise<void> {
    return (chains.get(path) ?? Promise.resolve()).catch(() => undefined);
}

async function readJson<T>(path: string): Promise<T | null> {
    try {
        const info = await FS.getInfoAsync(path);
        if (!info.exists) return null;
        return JSON.parse(await FS.readAsStringAsync(path)) as T;
    } catch {
        return null;
    }
}

/** Datei ersetzen: erst daneben schreiben, dann umbenennen. Geht das Umbenennen nicht, direkt schreiben. */
async function writeReplacing(path: string, data: string): Promise<void> {
    const tmp = `${path}.tmp`;
    await FS.writeAsStringAsync(tmp, data);
    try {
        await FS.moveAsync({ from: tmp, to: path });
    } catch {
        await FS.writeAsStringAsync(path, data);
        await FS.deleteAsync(tmp, { idempotent: true }).catch(() => undefined);
    }
}

function asStored(data: unknown): (StoredProject & Pick<Head, 'version' | 'pending'>) | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as Record<string, unknown>;
    if (!d.snapshot || typeof d.snapshot !== 'object') return null;
    return {
        snapshot: d.snapshot,
        updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : '',
        ...(typeof d.version === 'number' || d.version === null ? { version: d.version } : {}),
        ...(typeof d.pending === 'boolean' ? { pending: d.pending } : {}),
    };
}

/** Kopfdaten aus dem Inhalt einer Projektdatei. null = kein Projekt darin. */
function headFrom(stored: ReturnType<typeof asStored>): { id: string; head: Head } | null {
    const s = stored?.snapshot as { id?: unknown; name?: unknown; sus?: unknown; edges?: unknown } | undefined;
    if (!stored || !s || typeof s.id !== 'string') return null;
    return {
        id: s.id,
        head: {
            name: typeof s.name === 'string' ? s.name : undefined,
            updatedAt: stored.updatedAt,
            suCount: Array.isArray(s.sus) ? s.sus.length : 0,
            edgeCount: Array.isArray(s.edges) ? s.edges.length : 0,
            ...(stored.version !== undefined ? { version: stored.version } : {}),
            ...(stored.pending !== undefined ? { pending: stored.pending } : {}),
        },
    };
}

// ─── Kopfdaten und Projekt-Liste ───────────────────────────────────────────

let heads: Record<string, Head> | null = null;
/** Kopfdaten ohne Projektdatei (nicht zu öffnen) — bleiben in `heads.json`, stehen aber nicht in der Liste. */
const withoutFile = new Set<string>();

let list: LocalProject[] = [];
const listeners = new Set<() => void>();

function publish(): void {
    list = Object.entries(heads ?? {})
        .filter(([id]) => !withoutFile.has(id))
        .map(([id, h]) => ({ id, name: h.name || id, updatedAt: h.updatedAt, suCount: h.suCount, edgeCount: h.edgeCount }));
    for (const l of listeners) l();
}

/** Projekte auf diesem Gerät (Kopfdaten), unsortiert. */
export function getLocalProjects(): LocalProject[] {
    return list;
}

export function useLocalProjects(): LocalProject[] {
    return useSyncExternalStore(
        l => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => list,
    );
}

export function hasProject(id: string): boolean {
    return !!heads && id in heads && !withoutFile.has(id);
}

async function loadHeads(): Promise<Record<string, Head>> {
    if (heads) return heads;
    const stored = await readJson<Record<string, Head>>(HEADS);
    heads = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    return heads;
}

function saveHeads(): Promise<void> {
    const data = JSON.stringify(heads ?? {});
    return serialized(HEADS, () => writeReplacing(HEADS, data));
}

/**
 * App-Start: Projekt-Liste aus den Kopfdaten. Gibt die Liste sofort frei und
 * vergleicht sie danach mit dem Verzeichnis: Projektdateien ohne Kopfdaten kommen
 * dazu, Kopfdaten ohne Namen oder Zähler (Altbestand) werden aus ihrer Datei
 * ergänzt — das liest jede betroffene Datei einmal und ist danach erledigt.
 */
export async function loadProjectList(): Promise<void> {
    if (!(await ensureDir())) return;
    const h = await loadHeads();
    publish();

    let names: string[];
    try {
        names = await FS.readDirectoryAsync(DIR);
    } catch {
        return;
    }
    // Das Verzeichnis nennt eine Datei je nach Zeichen der Id im Klartext oder kodiert (`fileOf`).
    const onDisk = new Set(names.filter(isProjectFileName).map(name => name.slice(0, -'.json'.length)));
    const known = new Set(Object.keys(h).flatMap(id => [id, encodeURIComponent(id)]));
    withoutFile.clear();
    for (const id of Object.keys(h)) {
        if (onDisk.has(id) || onDisk.has(encodeURIComponent(id))) continue;
        // Nicht in der Auflistung gefunden: die Datei selbst fragen, bevor das Projekt aus der Liste fällt.
        const info = await FS.getInfoAsync(fileOf(id)).catch(() => null);
        if (!info?.exists) withoutFile.add(id);
    }

    const incomplete = (head: Head) => !head.name || head.suCount === undefined || head.edgeCount === undefined;
    const toRead = [
        ...[...onDisk].filter(id => !known.has(id)),
        ...Object.entries(h).filter(([id, head]) => !withoutFile.has(id) && incomplete(head)).map(([id]) => id),
    ];
    if (withoutFile.size > 0) publish();
    if (toRead.length === 0) return;

    let changed = false;
    for (const id of toRead) {
        const path = fileOf(id);
        await settled(path);
        const found = headFrom(asStored(await readJson<unknown>(path)));
        // Nur Dateien, die unter dem Namen ihrer eigenen Projekt-Id liegen (sonst wären sie nicht zu öffnen).
        if (!found || found.id !== id) continue;
        const current = h[found.id];
        // Inzwischen vollständig geschrieben (Autosave während des Einlesens)? Dann gilt das.
        if (current && !incomplete(current)) continue;
        h[found.id] = { ...current, ...found.head, updatedAt: current?.updatedAt || found.head.updatedAt };
        changed = true;
        publish();
    }
    if (changed) await saveHeads().catch(() => undefined);
}

// ─── Projektdateien ────────────────────────────────────────────────────────

/** Projektdatei lesen. null = keine Datei, nicht lesbar oder kein Projekt darin. */
export async function readProject(id: string): Promise<StoredProject | null> {
    if (!(await ensureDir())) return null;
    const path = fileOf(id);
    await settled(path);
    const stored = asStored(await readJson<unknown>(path));
    return stored ? { snapshot: stored.snapshot, updatedAt: stored.updatedAt } : null;
}

/** Projekt schreiben (anlegen oder ersetzen). Wirft, wenn es nicht geschrieben werden konnte. */
export async function writeProject(snapshot: ProjectSnapshot): Promise<void> {
    if (!(await ensureDir())) throw new Error('local storage unavailable');
    const id = snapshot.id;
    const path = fileOf(id);
    const h = await loadHeads();
    const updatedAt = new Date().toISOString();
    const legacy = { version: h[id]?.version ?? null, pending: h[id]?.pending ?? false };
    const data = JSON.stringify({ snapshot, ...legacy, updatedAt });
    await serialized(path, () => writeReplacing(path, data));
    h[id] = { ...legacy, name: snapshot.name, updatedAt, suCount: snapshot.sus.length, edgeCount: snapshot.edges.length };
    withoutFile.delete(id);
    publish();
    await saveHeads();
}

/** Projektnamen in Datei und Kopfdaten ändern. false = kein lesbares Projekt unter dieser Id; wirft, wenn die Datei nicht geschrieben werden konnte. */
export async function renameProject(id: string, name: string): Promise<boolean> {
    if (!(await ensureDir())) throw new Error('local storage unavailable');
    const path = fileOf(id);
    const h = await loadHeads();
    const updatedAt = new Date().toISOString();
    let written = false;
    await serialized(path, async () => {
        const raw = await readJson<Record<string, unknown>>(path);
        if (!asStored(raw)) return;
        const next = { ...raw, snapshot: { ...(raw!.snapshot as object), name }, updatedAt };
        await writeReplacing(path, JSON.stringify(next));
        written = true;
    });
    if (!written) return false;
    h[id] = { ...h[id], name, updatedAt };
    publish();
    await saveHeads();
    return true;
}

/** Projekt vom Gerät löschen (Datei, Kopfdaten und ein Ausgangsstand aus dem Altbestand). */
export async function removeProject(id: string): Promise<void> {
    if (!(await ensureDir())) return;
    const path = fileOf(id);
    const h = await loadHeads();
    await serialized(path, async () => {
        await FS.deleteAsync(path, { idempotent: true });
        await FS.deleteAsync(baseOf(id), { idempotent: true }).catch(() => undefined);
    });
    delete h[id];
    withoutFile.delete(id);
    publish();
    await saveHeads();
}
