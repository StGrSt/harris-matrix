/**
 * Globales Rückgängig/Wiederherstellen (2026-07-25) über die
 * DOMAIN-Slices (su, graph, group, period, sameAs, contemporary, suType).
 *
 * Funktionsweise:
 * - Die Middleware legt vor der ERSTEN Domain-Action eines Tasks einen
 *   Schnappschuss der Domain-Slice-Referenzen an und committet ihn am
 *   Task-Ende (Microtask) in die History. Dadurch zählt eine ganze
 *   Thunk-Kette (z. B. Perioden-Propagation „alles-oder-nichts",
 *   safeAddGroupMembers, Merge) als EIN Undo-Schritt — Teil-Undos, die
 *   Invarianten verletzen würden, kann es nicht geben.
 * - Schnappschüsse sind nur Referenzen (Immer teilt unveränderte Teile
 *   strukturell) — Speicherkosten pro Schritt sind minimal.
 * - Undo/Redo tauscht die Domain-Slices als Ganzes zurück ('undo/apply'
 *   im Reducer-Wrapper `withUndo`); redux-persist persistiert den
 *   wiederhergestellten Stand ganz normal.
 * - Projektwechsel/-laden ('projects/…' außer Speichern/Umbenennen) und
 *   Rehydrate LEEREN die History und unterdrücken die Aufzeichnung für
 *   den restlichen Task — Undo darf nie Daten eines anderen Projekts in
 *   das aktive zurückspielen.
 * - Die History lebt bewusst im Modul (nicht im Store): sie soll weder
 *   persistiert noch selbst Teil des Undo werden.
 */
import type { Middleware, Reducer, UnknownAction } from '@reduxjs/toolkit';

import { i18n } from '../../i18n';
import type deState from '../../i18n/locales/de/state';

const DOMAIN_KEYS = [
    'su',
    'graph',
    'group',
    'period',
    'sameAs',
    'contemporary',
    'attribute',
    'suType',
] as const;
type DomainKey = (typeof DOMAIN_KEYS)[number];
type DomainSnapshot = Record<DomainKey, unknown>;

const DOMAIN_PREFIXES = DOMAIN_KEYS.map(k => `${k}/`);
/** projects-Actions, die die History NICHT leeren (kein Datenwechsel im Arbeitsstand). */
const PROJECTS_KEEP = new Set([
    'projects/saveProject',
    'projects/renameProject',
    // Bedien-Spur „zuletzt verwendet" (2026-07-27) — reine Metadaten, kein
    // Datenwechsel im Arbeitsstand; sie läuft u. a. bei jedem Speichern mit
    // und dürfte die History sonst leeren.
    'projects/touchProject',
    // Import-Protokoll (2026-10-21) — läuft mit dem Import ins Projekt, dessen
    // Merge selbst ein Undo-Schritt ist; der Eintrag bleibt beim Rückgängig stehen.
    'projects/appendProjectImportLog',
    // Kopfdaten aus dem Arbeitsordner („Ordner neu einlesen", Ordner gewählt):
    // ändern nur die Projekt-Liste, nicht den Arbeitsstand.
    'projects/indexProjects',
    'projects/keepProjects',
]);
// `projects/deleteProject` steht ABSICHTLICH nicht hier (2026-09-26): Löschen
// entfernt auch die Datei im Arbeitsordner und ist damit nicht rückgängig zu
// machen. Eine History, die danach weiterläuft, würde Rückgängig anbieten, das
// den Zustand nur halb wiederherstellt — die Datei bliebe gelöscht.

const MAX_HISTORY = 100;

// ── Was und wo (2026-10-08: wird etwas rückgängig gemacht, während man
// inzwischen in einem anderen Bereich ist, wird das gezeigt) ──
/**
 * Übersetzungs-Schlüssel je Action-Typ (`state:undo.action.*`); unbekannte
 * fallen auf den Bereich des Slice zurück. Übersetzt wird beim Erzeugen des
 * Schritts, nicht auf Modul-Ebene.
 */
const ACTION_LABEL: Record<string, UndoActionKey> = {
    'su/addSu': 'addSu',
    'su/updateSu': 'updateSu',
    'su/removeSu': 'removeSu',
    'su/upsertMany': 'upsertSus',
    'graph/addEdge': 'addEdge',
    'graph/removeEdge': 'removeEdge',
    'graph/upsertManyEdges': 'upsertEdges',
    'graph/removeManyEdges': 'upsertEdges',
    'graph/removeDuplicateEdges': 'removeDuplicateEdges',
    'sameAs/addSameAsPair': 'addSameAs',
    'sameAs/removeSameAsPair': 'removeSameAs',
    'sameAs/removeSameAsMember': 'removeSameAs',
    'contemporary/addContemporaryPair': 'addContemporary',
    'contemporary/removeContemporaryPair': 'removeContemporary',
    'contemporary/removeContemporaryMember': 'removeContemporary',
    'attribute/addAttributeDef': 'addAttribute',
    'attribute/updateAttributeDef': 'updateAttribute',
    'attribute/removeAttributeDef': 'removeAttribute',
    'attribute/moveAttributeDef': 'moveAttribute',
    'attribute/renameAttributeGroup': 'updateAttribute',
    'attribute/setSuAttribute': 'setAttributeValue',
    'group/addGroup': 'addGroup',
    'group/updateGroup': 'updateGroup',
    'group/setAllColors': 'updateGroup',
    'group/removeGroup': 'removeGroup',
    'group/addMember': 'addGroupMember',
    'group/addMembers': 'addGroupMember',
    'group/removeMember': 'removeGroupMember',
    'group/addSubgroup': 'addSubgroup',
    'group/removeSubgroup': 'removeSubgroup',
    'group/addGroupPhase': 'addGroupPhase',
    'group/updateGroupPhase': 'updateGroupPhase',
    'group/removeGroupPhase': 'removeGroupPhase',
    'group/moveGroupPhase': 'moveGroupPhase',
    'group/addGroupPhaseMembers': 'addGroupPhaseMember',
    'group/removeGroupPhaseMember': 'removeGroupPhaseMember',
    'period/addPeriod': 'addPeriod',
    'period/updatePeriod': 'updatePeriod',
    'period/removePeriod': 'removePeriod',
    'period/addSubPeriod': 'addSubPeriod',
    'period/removeSubPeriod': 'removeSubPeriod',
    'period/addPeriodMember': 'addPeriodMember',
    'period/addPeriodMembers': 'addPeriodMember',
    'period/removePeriodMember': 'removePeriodMember',
};
type UndoActionKey = keyof typeof deState.undo.action;
function labelOfType(type: string): string {
    const key = ACTION_LABEL[type];
    if (key) return i18n.t(`state:undo.action.${key}`);
    const area = type.split('/')[0] as DomainKey;
    return (DOMAIN_KEYS as readonly string[]).includes(area)
        ? i18n.t('state:undo.changeIn', { area: i18n.t(`state:undo.area.${area}`) })
        : type;
}

/** Beschreibung eines Schritts: Klartext + Ort (Pfad), an dem er entstand. */
export interface UndoStepInfo {
    label: string;
    /** pathname + search beim Entstehen (leer außerhalb des Browsers). */
    path: string;
}
interface Entry {
    snap: DomainSnapshot;
    info: UndoStepInfo;
}

function describe(types: string[]): string {
    // Reine Mitläufer (Kaskade, Propagation) sind Folgen des ersten Schritts.
    const labels: string[] = [];
    for (const t of types) {
        const l = labelOfType(t);
        if (!labels.includes(l)) labels.push(l);
    }
    if (labels.length <= 2) return labels.join(' + ');
    return i18n.t('state:undo.moreChanges', { first: labels[0], count: labels.length - 1 });
}

function currentPath(): string {
    try {
        return typeof window !== 'undefined' ? window.location.pathname + window.location.search : '';
    } catch {
        return '';
    }
}

/** Ereignis nach Undo/Redo — die Oberfläche zeigt, was wo zurückgenommen wurde. */
export type UndoEvent = { kind: 'undo' | 'redo'; info: UndoStepInfo };
const eventListeners = new Set<(e: UndoEvent) => void>();
export function subscribeUndoEvents(listener: (e: UndoEvent) => void): () => void {
    eventListeners.add(listener);
    return () => eventListeners.delete(listener);
}

export const UNDO_ACTION = { type: 'undo/undo' } as const;
export const REDO_ACTION = { type: 'undo/redo' } as const;
export const UNDO_APPLY = 'undo/apply';

let past: Entry[] = [];
let future: Entry[] = [];
let pending: DomainSnapshot | null = null;
/** Action-Typen + Ort des offenen Tasks. */
let pendingTypes: string[] = [];
let pendingPath = '';
let suppressTask = false;

// ── Status für die UI (useSyncExternalStore-kompatibel) ──────────────────
export type UndoStatus = { canUndo: boolean; canRedo: boolean };
let status: UndoStatus = { canUndo: false, canRedo: false };
const listeners = new Set<() => void>();

export function subscribeUndoStatus(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function getUndoStatus(): UndoStatus {
    return status;
}

function updateStatus() {
    const next = { canUndo: past.length > 0, canRedo: future.length > 0 };
    if (next.canUndo === status.canUndo && next.canRedo === status.canRedo) return;
    status = next;
    listeners.forEach(l => l());
}

// ── Kern ─────────────────────────────────────────────────────────────────
function takeSnapshot(state: Record<string, unknown>): DomainSnapshot {
    const snap = {} as DomainSnapshot;
    for (const k of DOMAIN_KEYS) snap[k] = state[k];
    return snap;
}

function sameSnapshot(a: DomainSnapshot, b: DomainSnapshot): boolean {
    return DOMAIN_KEYS.every(k => a[k] === b[k]);
}

function clearHistory() {
    past = [];
    future = [];
    pending = null;
    pendingTypes = [];
    suppressTask = true;
    queueMicrotask(() => {
        suppressTask = false;
    });
    updateStatus();
}

export const undoMiddleware: Middleware = store => next => action => {
    const type = typeof (action as UnknownAction).type === 'string'
        ? (action as UnknownAction).type
        : '';

    if (type === UNDO_ACTION.type || type === REDO_ACTION.type) {
        const source = type === UNDO_ACTION.type ? past : future;
        const target = type === UNDO_ACTION.type ? future : past;
        const entry = source.pop();
        if (!entry) return undefined; // nichts (mehr) rückgängig zu machen
        target.push({ snap: takeSnapshot(store.getState() as Record<string, unknown>), info: entry.info });
        // Ein evtl. offener Schnappschuss desselben Tasks wäre nach dem
        // Tausch inkonsistent — verwerfen.
        pending = null;
        pendingTypes = [];
        updateStatus();
        const result = next({ type: UNDO_APPLY, payload: entry.snap });
        const ev: UndoEvent = { kind: type === UNDO_ACTION.type ? 'undo' : 'redo', info: entry.info };
        eventListeners.forEach(l => l(ev));
        return result;
    }

    if (type.startsWith('persist/') || (type.startsWith('projects/') && !PROJECTS_KEEP.has(type))) {
        clearHistory();
        return next(action);
    }

    if (!suppressTask && DOMAIN_PREFIXES.some(p => type.startsWith(p))) {
        if (pending === null) {
            pending = takeSnapshot(store.getState() as Record<string, unknown>);
            pendingTypes = [];
            pendingPath = currentPath();
            queueMicrotask(() => {
                const snap = pending;
                const types = pendingTypes;
                pending = null;
                pendingTypes = [];
                if (!snap) return;
                const now = takeSnapshot(store.getState() as Record<string, unknown>);
                if (sameSnapshot(snap, now)) return; // Action ohne Wirkung
                past.push({ snap, info: { label: describe(types), path: pendingPath } });
                if (past.length > MAX_HISTORY) past.shift();
                future = [];
                updateStatus();
            });
        }
        pendingTypes.push(type);
    }

    return next(action);
};

/**
 * Reducer-Wrapper: tauscht bei 'undo/apply' die Domain-Slices gegen den
 * Schnappschuss; alle anderen Actions laufen unverändert durch.
 */
export function withUndo<S extends Record<string, unknown>>(reducer: Reducer<S>): Reducer<S> {
    return (state, action) => {
        if (action.type === UNDO_APPLY && state) {
            // payload = Schnappschuss der Domain-Slices
            return { ...state, ...(action as unknown as { payload: DomainSnapshot }).payload };
        }
        return reducer(state, action);
    };
}
