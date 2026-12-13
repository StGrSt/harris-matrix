/**
 * LOKALE PROJEKTE ↔ Redux — Gegenstück zu `web/src/state/fs/workspaceSync.ts`
 * (dort ist der Arbeitsordner die Wahrheit, hier die Ablage der App,
 * `localCache.ts`). Es gibt keinen Server und kein Konto.
 *
 *   Liste     Kopfdaten aus der Ablage (`useLocalProjects`). Der Inhalt eines
 *             Projekts kommt erst beim Öffnen in den Store.
 *   Öffnen    Datei lesen → `validateProjectSnapshot` → `projects.saved` →
 *             `loadProject` (Arbeits-Slices). Immer aus der Datei, nie aus einem
 *             älteren Listeneintrag; vorher wird der Stand des bisher offenen
 *             Projekts geschrieben.
 *   Autosave  gebündelt (Referenz-Vergleich der Slices, 1,5 s) in die Datei des
 *             offenen Projekts; beim Wechsel in den Hintergrund sofort.
 *   Anlegen, Umbenennen, Löschen; Übernehmen eines importierten Stands
 *   (`importProject`, s. `exchangeFile.ts`).
 *
 * `loadedId` = das Projekt, dessen Inhalt in den Arbeits-Slices steht. Nach
 * einem App-Start ist `projects.activeId` noch aus der letzten Sitzung gemerkt,
 * die Slices sind aber leer — geschrieben wird nur, wenn beide übereinstimmen.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { nanoid } from '@reduxjs/toolkit';

import { INITIAL_SU_COUNT } from '@hma/state/config/projectConfig';
import { setGraphName } from '@hma/state/slices/graphSlice';
import { deleteProject as dropListEntry, renameProject as renameListEntry, saveProject } from '@hma/state/slices/projectsSlice';
import { buildProjectSnapshot, loadProject } from '@hma/state/thunks/projectThunks';
import type { ProjectSnapshot } from '@hma/state/types/domain';
import { validateProjectSnapshot } from '@hma/state/utils/importValidation';
import { SU_NUMBER_MAX, initialSuNames } from '@hma/state/utils/suNumbering';

import { tm } from './i18n';
import * as cache from './localCache';
import { notify } from './notify';
import { store } from './store';

const AUTOSAVE_DELAY_MS = 1500;

/** Größte wählbare erste SU-Nummer eines neuen Projekts — der Vorrat muss darüber noch Platz haben. */
export const FIRST_SU_NUMBER_MAX = SU_NUMBER_MAX - INITIAL_SU_COUNT + 1;
export { INITIAL_SU_COUNT };

// ─── Zustand für die Oberfläche ────────────────────────────────────────────

export interface ProjectsStatus {
    /** Die Projekt-Liste ist vollständig gelesen (Start). */
    ready: boolean;
    saving: boolean;
    /** Letzter Schreibversuch gescheitert (Klartext); null = gespeichert bzw. nichts offen. */
    saveError: string | null;
}

let status: ProjectsStatus = { ready: false, saving: false, saveError: null };
const listeners = new Set<() => void>();

function setStatus(patch: Partial<ProjectsStatus>): void {
    status = { ...status, ...patch };
    for (const l of listeners) l();
}

export function useProjectsStatus(): ProjectsStatus {
    return useSyncExternalStore(
        l => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => status,
    );
}

const errorText = (err: unknown): string => (err instanceof Error && err.message ? err.message : String(err));

// ─── Start ─────────────────────────────────────────────────────────────────

let bootstrapPromise: Promise<void> | null = null;

/** App-Start: Autosave anhängen, Projekt-Liste lesen. Idempotent. */
export function bootstrapProjects(): Promise<void> {
    bootstrapPromise ??= (async () => {
        startAutosave();
        try {
            await cache.loadProjectList();
        } catch (err) {
            console.warn('[hma] Projekt-Liste nicht gelesen:', err);
        }
        setStatus({ ready: true });
    })();
    return bootstrapPromise;
}

// ─── Store → Datei (Autosave) ──────────────────────────────────────────────

type Refs = readonly unknown[];
let loadedId: string | null = null;
let lastRefs: Refs | null = null;
let lastProjectId: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/** Der Arbeitsstand des offenen Projekts ist neuer als seine Datei. */
let dirty = false;
let inFlight: Promise<void> = Promise.resolve();
let started = false;

function currentRefs(): Refs {
    const s = store.getState();
    // suType: das Typen-Menü gehört zum Projekt.
    return [s.su, s.graph, s.group, s.period, s.sameAs, s.contemporary, s.attribute, s.suType];
}

function sameRefs(a: Refs | null, b: Refs): boolean {
    if (!a || a.length !== b.length) return false;
    return a.every((v, i) => v === b[i]);
}

/** Aktuellen Stand als „geschrieben" vermerken, ohne zu schreiben. */
function captureCurrentState(): void {
    lastRefs = currentRefs();
    lastProjectId = store.getState().projects.activeId;
    dirty = false;
}

/** Arbeitsstand des offenen Projekts in seine Datei schreiben. Wirft nicht — ein Fehler steht in `status.saveError`. */
async function saveActive(): Promise<void> {
    const state = store.getState();
    const id = state.projects.activeId;
    if (!id || id !== loadedId) return;
    const snapshot = buildProjectSnapshot(state);
    if (!snapshot) return;
    const refs = currentRefs();
    setStatus({ saving: true });
    try {
        await cache.writeProject(snapshot);
        // Nur „sauber", wenn seither nichts dazukam und noch dasselbe Projekt offen ist.
        if (loadedId === id && sameRefs(refs, currentRefs())) dirty = false;
        if (status.saveError) setStatus({ saveError: null });
    } catch (err) {
        const message = errorText(err);
        // Einmal melden, nicht bei jedem weiteren Versuch.
        if (!status.saveError) notify(tm('saveFailedTitle'), tm('saveFailedMessage', { message }), 'error');
        setStatus({ saveError: message });
    } finally {
        setStatus({ saving: false });
    }
}

function queueSave(): Promise<void> {
    inFlight = inFlight.then(saveActive);
    return inFlight;
}

function scheduleAutosave(): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = null;
        void queueSave();
    }, AUTOSAVE_DELAY_MS);
}

function cancelAutosave(): void {
    if (timer) clearTimeout(timer);
    timer = null;
}

/**
 * Offene Änderungen sofort schreiben und das Ende abwarten (App in den
 * Hintergrund, vor dem Wechsel des Projekts, vor dem Exportieren).
 * false = der Arbeitsstand ist danach noch nicht in der Datei (Schreibfehler).
 */
export async function flushAutosave(): Promise<boolean> {
    if (timer) {
        cancelAutosave();
        await queueSave();
    } else {
        // Läuft gerade ein Schreibvorgang, genügt er; ist danach noch etwas offen (Fehlschlag), neu versuchen.
        await inFlight;
        if (dirty) await queueSave();
    }
    return !dirty;
}

function startAutosave(): void {
    if (started) return;
    started = true;
    captureCurrentState();
    store.subscribe(() => {
        const activeId = store.getState().projects.activeId;
        // Projektwechsel ist keine Änderung.
        if (activeId !== lastProjectId) {
            captureCurrentState();
            return;
        }
        if (!activeId || activeId !== loadedId) return;
        const refs = currentRefs();
        if (sameRefs(lastRefs, refs)) return;
        lastRefs = refs;
        dirty = true;
        scheduleAutosave();
    });
    AppState.addEventListener('change', next => {
        if (next === 'background' || next === 'inactive') void flushAutosave();
    });
}

// ─── Öffnen, Anlegen, Umbenennen, Löschen ──────────────────────────────────

/** Geprüften Stand in die Liste stellen und als Arbeitsstand laden. */
function adopt(snapshot: ProjectSnapshot): boolean {
    cancelAutosave();
    // Solange geladen wird, gehört der Arbeitsstand zu keinem Projekt (kein Autosave dazwischen).
    loadedId = null;
    store.dispatch(saveProject(snapshot));
    const ok = store.dispatch(loadProject(snapshot.id));
    if (ok) loadedId = snapshot.id;
    captureCurrentState();
    if (status.saveError) setStatus({ saveError: null });
    return ok;
}

/** Name des Projekts, dessen Arbeitsstand sich gerade nicht speichern lässt (für die Meldung). */
function loadedName(): string {
    const s = store.getState();
    return s.projects.saved.find(p => p.id === loadedId)?.name ?? '';
}

export type ProjectResult = { ok: true } | { ok: false; message: string };

const blocked = (): ProjectResult => ({ ok: false, message: tm('unsavedBlocks', { name: loadedName() }) });

/**
 * Projekt öffnen. Ist es schon das offene, bleibt der Arbeitsstand stehen. Sonst
 * wird der Stand des bisherigen Projekts geschrieben — gelingt das nicht, wird
 * NICHT gewechselt (die ungespeicherten Eingaben gingen sonst verloren).
 */
export async function openProject(id: string): Promise<ProjectResult> {
    if (loadedId === id && store.getState().projects.activeId === id) return { ok: true };
    if (!(await flushAutosave())) return blocked();
    const stored = await cache.readProject(id);
    if (!stored) return { ok: false, message: tm('projectUnreadable') };
    const { cleaned, findings } = validateProjectSnapshot(stored.snapshot);
    if (!cleaned || cleaned.id !== id) return { ok: false, message: findings[0]?.message ?? tm('projectUnreadable') };
    return adopt(cleaned) ? { ok: true } : { ok: false, message: tm('projectUnreadable') };
}

/**
 * Neues Projekt anlegen und öffnen — wie in der Web-App mit dem ganzen SU-Vorrat,
 * durchnummeriert ab `firstSuNumber`. Wirft, wenn die Datei nicht geschrieben werden konnte.
 */
export async function createProject(rawName: string, firstSuNumber = 1): Promise<ProjectResult> {
    const name = rawName.trim();
    if (!name) return { ok: false, message: tm('nameMissing') };
    if (!(await flushAutosave())) return blocked();
    const snapshot: ProjectSnapshot = {
        id: nanoid(),
        name,
        sus: initialSuNames(firstSuNumber, INITIAL_SU_COUNT).map(suName => ({ id: nanoid(), name: suName })),
        edges: [],
        groups: [],
        periods: [],
    };
    await cache.writeProject(snapshot);
    adopt(snapshot);
    return { ok: true };
}

/** Projekt umbenennen: Datei, Kopfdaten, Listeneintrag und — beim offenen Projekt — der Name im Arbeitsstand. */
export async function renameProject(id: string, rawName: string): Promise<boolean> {
    const name = rawName.trim();
    if (!name) return false;
    await flushAutosave();
    if (!(await cache.renameProject(id, name))) return false;
    store.dispatch(renameListEntry({ id, name }));
    if (loadedId === id) store.dispatch(setGraphName(name));
    return true;
}

/** Projekt vom Gerät löschen. Ist es das offene, wird es geschlossen. */
export async function deleteProject(id: string): Promise<void> {
    await flushAutosave();
    await cache.removeProject(id);
    if (loadedId === id) {
        cancelAutosave();
        loadedId = null;
        dirty = false;
        if (status.saveError) setStatus({ saveError: null });
    }
    store.dispatch(dropListEntry(id));
}

// ─── Austausch ─────────────────────────────────────────────────────────────

/**
 * Stand eines Projekts für die Austauschdatei: beim offenen Projekt der
 * Arbeitsstand (auch wenn er sich gerade nicht speichern lässt), sonst der
 * Inhalt der Datei — unverändert, wenn er die Form hat, die „Öffnen" der
 * Web-App verlangt (sie prüft dann selbst und meldet Befunde), sonst die
 * bereinigte Fassung. null = nicht lesbar.
 */
export async function snapshotForExport(id: string): Promise<ProjectSnapshot | null> {
    await flushAutosave();
    const state = store.getState();
    if (loadedId === id && state.projects.activeId === id) return buildProjectSnapshot(state);
    const stored = await cache.readProject(id);
    if (!stored) return null;
    const s = stored.snapshot as Partial<ProjectSnapshot>;
    const complete = typeof s.id === 'string' && typeof s.name === 'string' && [s.sus, s.edges, s.groups, s.periods].every(Array.isArray);
    return complete ? (s as ProjectSnapshot) : validateProjectSnapshot(stored.snapshot).cleaned;
}

/** Gibt es dieses Projekt schon auf dem Gerät? Mit Kopfdaten für die Rückfrage. */
export function findLocalProject(id: string): cache.LocalProject | undefined {
    return cache.hasProject(id) ? cache.getLocalProjects().find(p => p.id === id) : undefined;
}

/**
 * Importierten (bereits geprüften) Stand als lokales Projekt ablegen.
 *   'keep'  unter seiner Id — ersetzt ein vorhandenes Projekt derselben Id;
 *   'copy'  als eigenes Projekt mit neuer Id und dem Zusatz „(Kopie)" im Namen.
 * Wird das offene Projekt ersetzt, steht danach der importierte Stand im
 * Arbeitsstand. Wirft, wenn die Datei nicht geschrieben werden konnte.
 */
export async function importProject(snapshot: ProjectSnapshot, mode: 'keep' | 'copy'): Promise<ProjectSnapshot> {
    const project: ProjectSnapshot = mode === 'copy' ? { ...snapshot, id: nanoid(), name: tm('copyName', { name: snapshot.name }) } : snapshot;
    await flushAutosave();
    const replacesLoaded = loadedId === project.id;
    // Der bisherige Arbeitsstand darf den importierten nicht mehr überschreiben.
    if (replacesLoaded) {
        cancelAutosave();
        loadedId = null;
    }
    try {
        await cache.writeProject(project);
    } catch (err) {
        if (replacesLoaded) loadedId = project.id;
        throw err;
    }
    if (replacesLoaded) adopt(project);
    return project;
}
