import type { AppDispatch, RootState } from '../store';
import type { ID, ProjectSnapshot } from '../types/domain';
import { replaceAllEdges, setGraphName } from '../slices/graphSlice';
import { replaceAllGroupPhases, replaceAllGroups } from '../slices/groupSlice';
import { replaceAllPeriods, setPeriodsInGraph } from '../slices/periodSlice';
import { deleteProject, isLazyProject, renameProject, saveProject, setActiveProject, touchProject } from '../slices/projectsSlice';
import { replaceAllSameAs } from '../slices/sameAsSlice';
import { replaceAllContemporary, setContemporaryInGraph } from '../slices/contemporarySlice';
import { replaceAllSus } from '../slices/suSlice';
import { replaceAllAttributes } from '../slices/attributeSlice';
import { replaceAllSuTypes, selectAllSuTypes } from '../slices/suTypeSlice';
import type { SuTypeDef } from '../types/domain';
import { legacySuTypes, rememberLegacySuTypes } from '../utils/legacySuTypes';
import { deleteProjectFile, renameProjectFile } from '../fs/workspaceStore';
import { dropPersistedLayout } from '../../features/graph/layout/layoutPersist';
import { dropCloudDoc } from '../../features/cloud/cloudStore';
import { dropGeoLayers } from '../../features/geo/geoStore';

/**
 * Hydrate the working slices from a saved project snapshot and mark it active.
 * Returns true if the snapshot existed.
 */
export const loadProject =
    (id: ID) =>
    (dispatch: AppDispatch, getState: () => RootState): boolean => {
        const snapshot = getState().projects.saved.find(p => p.id === id);
        // Lazy-Eintrag (nur Kopfdaten) nie als Arbeitsstand laden — vorher `ensureProjectSnapshot` (workspaceSync).
        if (!snapshot || isLazyProject(snapshot)) return false;
        dispatch(setActiveProject(id));
        dispatch(replaceAllSus(snapshot.sus));
        dispatch(replaceAllEdges(snapshot.edges));
        dispatch(replaceAllGroups(snapshot.groups));
        dispatch(replaceAllGroupPhases({
            phases: snapshot.groupPhases ?? [],
            contemporary: snapshot.groupPhaseContemporary ?? [],
        }));
        dispatch(replaceAllPeriods(snapshot.periods));
        dispatch(setPeriodsInGraph(snapshot.periodsInGraph !== false));
        dispatch(replaceAllSameAs(snapshot.sameAs ?? []));
        dispatch(replaceAllContemporary(snapshot.contemporary ?? []));
        dispatch(setContemporaryInGraph(snapshot.contemporaryInGraph !== false));
        dispatch(replaceAllAttributes({ defs: snapshot.attributes ?? [], values: snapshot.suAttributes ?? {} }));
        // Typen-Menü des Projekts (2026-11-14). Das bisherige Menü des Geräts wandert vorher in den
        // Altbestand; Projekte ohne Feld nehmen daraus die von ihren SUs benutzten Typen.
        rememberLegacySuTypes(selectAllSuTypes(getState()));
        dispatch(replaceAllSuTypes(snapshot.suTypes ?? usedSuTypes(legacySuTypes(), snapshot)));
        dispatch(setGraphName(snapshot.name));
        // Bedien-Spur für die Projekt-Liste („zuletzt verwendet", 2026-07-27).
        dispatch(touchProject({ id, at: new Date().toISOString(), kind: 'opened' }));
        return true;
    };

/**
 * Bestandsprojekte ohne `suTypes` (vor 2026-11-14): aus dem bisherigen,
 * app-weiten Menü des Geräts die Typen, die die SUs des Projekts benutzen
 * (samt aller ihrer Subtypen). Beim nächsten Speichern stehen sie im Projekt.
 */
export function usedSuTypes(menu: SuTypeDef[], snapshot: ProjectSnapshot): SuTypeDef[] {
    const used = new Set(snapshot.sus.map(s => s.type?.toLowerCase()).filter((t): t is string => !!t));
    return menu.filter(d => used.has(d.name.toLowerCase()));
}

/**
 * Arbeitsstand als Projekt-Schnappschuss — REIN, ohne dispatch. `null`, wenn
 * kein Projekt offen ist. Eine Stelle für beide Nutzer: `saveActiveProject`
 * (Projekt-Liste im Store) und das Autosave auf die Festplatte
 * (`state/fs/workspaceSync.ts`, 2026-09-26).
 */
export function buildProjectSnapshot(state: RootState): ProjectSnapshot | null {
    const activeId = state.projects.activeId;
    if (!activeId) return null;
    const existing = state.projects.saved.find(p => p.id === activeId);
    if (!existing) return null;
    return {
        id: activeId,
        name: existing.name,
        sus: state.su.allIds.map(id => state.su.byId[id]),
        edges: state.graph.edgeIds.map(id => state.graph.edgesById[id]),
        groups: state.group.allIds.map(id => state.group.byId[id]),
        periods: state.period.allIds.map(id => state.period.byId[id]),
        sameAs: state.sameAs.pairs,
        contemporary: state.contemporary.pairs,
        groupPhases: state.group.phaseIds.map(id => state.group.phasesById[id]),
        groupPhaseContemporary: state.group.phaseContemporary,
        // Import-Protokoll lebt nur am Listen-Eintrag (kein eigener Slice) — mitnehmen.
        ...(existing.importLog && existing.importLog.length > 0 ? { importLog: existing.importLog } : {}),
        // Graph-Schalter (2026-10-29): nur schreiben, wenn aus.
        ...(state.period.inGraph === false ? { periodsInGraph: false } : {}),
        ...(state.contemporary.inGraph === false ? { contemporaryInGraph: false } : {}),
        // Freie Attribute (2026-10-31): nur schreiben, wenn vorhanden.
        ...(state.attribute.defIds.length > 0
            ? { attributes: state.attribute.defIds.map(id => state.attribute.defsById[id]) }
            : {}),
        ...(Object.keys(state.attribute.values).length > 0 ? { suAttributes: state.attribute.values } : {}),
        // Typen-Menü des Projekts (2026-11-14): nur schreiben, wenn vorhanden.
        ...(state.suType.allIds.length > 0 ? { suTypes: selectAllSuTypes(state) } : {}),
    };
}

/**
 * Projekt UMBENENNEN (2026-09-26). Drei Dinge hängen daran und müssen
 * zusammen laufen, sonst weichen Liste, Graph-Titel und Dateiname voneinander
 * ab:
 *   1. der Eintrag in der Projekt-Liste,
 *   2. der Graph-Name des Arbeitsstands, falls es das offene Projekt ist
 *      (`loadProject` zieht ihn aus dem Schnappschuss),
 *   3. die Datei im Arbeitsordner — Dateiname UND der Name im Dateiinhalt
 *      (`renameProjectFile`; der Scan liest den Namen aus dem Inhalt).
 */
export const renameProjectEverywhere =
    (id: ID, rawName: string) =>
    (dispatch: AppDispatch, getState: () => RootState): boolean => {
        const name = rawName.trim();
        if (!name) return false;
        const state = getState();
        if (!state.projects.saved.some(p => p.id === id)) return false;
        dispatch(renameProject({ id, name }));
        if (state.projects.activeId === id) dispatch(setGraphName(name));
        void renameProjectFile(id, name);
        return true;
    };

/**
 * Projekt LÖSCHEN (2026-09-26). Räumt Liste, Arbeitsordner und
 * Layout-Cache auf. Die Sicherungskopien (`.bak`) im Ordner bleiben
 * ABSICHTLICH liegen — ein Fehlgriff soll nicht die letzte Fassung mitnehmen;
 * der Nutzer sieht sie im Ordner und kann sie selbst entfernen.
 *
 * Ist es das offene Projekt, wird es geschlossen; der Arbeitsstand in den
 * Slices bleibt stehen, wird aber ohne `activeId` nicht mehr gespeichert
 * (`buildProjectSnapshot` liefert dann null), und `RequireActiveProject`
 * schickt zur Übersicht.
 */
export const deleteProjectEverywhere =
    (id: ID) =>
    (dispatch: AppDispatch, getState: () => RootState): boolean => {
        if (!getState().projects.saved.some(p => p.id === id)) return false;
        void deleteProjectFile(id);
        void dropPersistedLayout(id);
        void dropCloudDoc(id);
        void dropGeoLayers(id);
        dispatch(deleteProject(id));
        return true;
    };

/**
 * Snapshot the current working state back to the active project entry.
 * Returns true if there was an active project to save into.
 */
export const saveActiveProject =
    () =>
    (dispatch: AppDispatch, getState: () => RootState): boolean => {
        const snapshot = buildProjectSnapshot(getState());
        if (!snapshot) return false;
        dispatch(saveProject(snapshot));
        dispatch(touchProject({ id: snapshot.id, at: new Date().toISOString(), kind: 'saved' }));
        return true;
    };
