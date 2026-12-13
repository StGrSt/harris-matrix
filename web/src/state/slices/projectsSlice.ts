import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../store';
import { IMPORT_LOG_LIMITS, type ID, type ImportLogEntry, type ProjectSnapshot } from '../types/domain';

/**
 * App-lokale Zusatzinfo je Projekt (2026-07-27) — bewusst NICHT im
 * `ProjectSnapshot`: der ist das Austauschformat und
 * bleibt unverändert. Hier landen nur Bedien-Spuren wie „zuletzt geöffnet",
 * die beim Export nichts zu suchen haben.
 */
export interface ProjectMeta {
    /** ISO-Zeitstempel des letzten Öffnens (loadProject). */
    lastOpenedAt?: string;
    /** ISO-Zeitstempel des letzten Speicherns. */
    lastSavedAt?: string;
}

/**
 * LAZY-PROJEKTE (2026-11-09: beim Start weniger laden — der Tab lag bei
 * 555 MB / 100 % CPU, weil beim Start ALLE Schnappschüsse vollständig in die
 * Liste geladen wurden). Ein Listeneintrag trägt nur Kopfdaten (Id, Name,
 * Zähler) und leere Arrays, solange niemand den Inhalt braucht; der Inhalt
 * liegt in der Datei des Arbeitsordners. `ensureProjectSnapshot`
 * (`state/fs/workspaceSync.ts`) ersetzt den Eintrag beim Öffnen durch den
 * vollen, geprüften Schnappschuss (`saveProject`). Nie in Dateien schreiben —
 * `lazy` ist App-intern.
 */
export interface LazyProjectInfo {
    suCount: number;
    edgeCount: number;
}

export type SavedProject = ProjectSnapshot & { lazy?: LazyProjectInfo };

export function lazyProject(head: { id: ID; name: string } & LazyProjectInfo): SavedProject {
    const { id, name, ...lazy } = head;
    return { id, name, sus: [], edges: [], groups: [], periods: [], lazy };
}

export function isLazyProject(p: ProjectSnapshot): p is SavedProject & { lazy: LazyProjectInfo } {
    return !!(p as SavedProject).lazy;
}

/** SU-/Kanten-Zahl eines Listeneintrags — bei Lazy-Einträgen aus den Kopfdaten. */
export function projectCounts(p: ProjectSnapshot): { sus: number; edges: number } {
    const lazy = (p as SavedProject).lazy;
    return lazy ? { sus: lazy.suCount, edges: lazy.edgeCount } : { sus: p.sus.length, edges: p.edges.length };
}

interface ProjectsState {
    saved: SavedProject[];
    activeId: ID | null;
    /** id → Meta; fehlt bei Altständen (kein Persist-Bruch, überall defensiv). */
    meta?: Record<ID, ProjectMeta>;
}

const initialState: ProjectsState = {
    saved: [],
    activeId: null,
    meta: {},
};

const projectsSlice = createSlice({
    name: 'projects',
    initialState,
    reducers: {
        saveProject(state, action: PayloadAction<ProjectSnapshot>) {
            const idx = state.saved.findIndex(p => p.id === action.payload.id);
            if (idx >= 0) {
                state.saved[idx] = action.payload;
            } else {
                state.saved.push(action.payload);
            }
        },
        /**
         * Kopfdaten aus dem Arbeitsordner eintragen: fehlende Projekte als Lazy-
         * Eintrag anlegen, vorhandene Lazy-Einträge auffrischen, VOLL geladene
         * Einträge unangetastet lassen.
         */
        indexProjects(state, action: PayloadAction<SavedProject[]>) {
            for (const entry of action.payload) {
                const idx = state.saved.findIndex(p => p.id === entry.id);
                if (idx < 0) { state.saved.push(entry); continue; }
                if (!state.saved[idx].lazy) continue;
                state.saved[idx] = entry;
            }
        },
        deleteProject(state, action: PayloadAction<ID>) {
            const id = action.payload;
            state.saved = state.saved.filter(p => p.id !== id);
            if (state.activeId === id) state.activeId = null;
            if (state.meta) delete state.meta[id];
        },
        /**
         * Bedien-Spur setzen (Zeitstempel kommt vom Aufrufer — Reducer bleiben
         * rein). `touchProject` läuft beim Öffnen (loadProject) und beim
         * Speichern; die Projekt-Liste sortiert danach.
         */
        touchProject(state, action: PayloadAction<{ id: ID; at: string; kind: 'opened' | 'saved' }>) {
            const { id, at, kind } = action.payload;
            if (!state.meta) state.meta = {};
            const entry = state.meta[id] ?? {};
            if (kind === 'opened') entry.lastOpenedAt = at;
            else entry.lastSavedAt = at;
            state.meta[id] = entry;
        },
        /** Import-Protokoll eines Projekts um einen Eintrag ergänzen (Import ins Projekt, 2026-10-21). */
        appendProjectImportLog(state, action: PayloadAction<{ id: ID; entry: ImportLogEntry }>) {
            const p = state.saved.find(p => p.id === action.payload.id);
            if (p) p.importLog = [...(p.importLog ?? []), action.payload.entry].slice(-IMPORT_LOG_LIMITS.entries);
        },
        renameProject(state, action: PayloadAction<{ id: ID; name: string }>) {
            const p = state.saved.find(p => p.id === action.payload.id);
            if (p) p.name = action.payload.name;
        },
        setActiveProject(state, action: PayloadAction<ID>) {
            const exists = state.saved.some(p => p.id === action.payload);
            if (exists) state.activeId = action.payload;
        },
        clearActiveProject(state) {
            state.activeId = null;
        },
        /**
         * Nur diese Ids behalten: nach dem Einlesen des Arbeitsordners fliegen
         * Lazy-Einträge ohne Datei aus der Liste (Ordner gewechselt, Datei von
         * außen gelöscht) — `workspaceSync.pruneLazyWithoutFile`.
         */
        keepProjects(state, action: PayloadAction<ID[]>) {
            const keep = new Set(action.payload);
            state.saved = state.saved.filter(p => keep.has(p.id));
            if (state.activeId && !keep.has(state.activeId)) state.activeId = null;
        },
    },
});

export const {
    saveProject, indexProjects, deleteProject, renameProject, appendProjectImportLog,
    setActiveProject, clearActiveProject, touchProject, keepProjects,
} = projectsSlice.actions;

const EMPTY_META: Record<ID, ProjectMeta> = {};

export const selectSavedProjects = (s: RootState) => s.projects.saved;
export const selectProjectMeta = (s: RootState): Record<ID, ProjectMeta> =>
    s.projects.meta ?? EMPTY_META;
export const selectActiveProjectId = (s: RootState) => s.projects.activeId;
export const selectActiveProject = (s: RootState): ProjectSnapshot | null => {
    const id = s.projects.activeId;
    if (!id) return null;
    return s.projects.saved.find(p => p.id === id) ?? null;
};

export default projectsSlice.reducer;
