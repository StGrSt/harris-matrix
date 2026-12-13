/**
 * React-Hook: führt `computeHarrisLayout` asynchron aus und liefert
 * `{ layout, loading, stage, error, stale, refresh }`.
 *
 * Auto-Neuberechnung (2026-09-04): Ändern sich SUs/Edges/Groups/
 * Perioden/Gleichsetzungen/Zeitgleichheiten im Store, rechnet der Hook NUR
 * bei Graphen unter `AUTO_RELAYOUT_MAX_NODES` Knoten von selbst neu. Größere
 * Graphen bleiben stehen; `stale` wird true, und GraphView markiert den
 * „Neu berechnen"-Knopf (wie bei Parameter-Änderungen). `refresh()` rechnet
 * immer.
 *
 * Der Lauf gehört NICHT der Komponente: er läuft modulweit weiter, wenn der
 * User während des Rechnens durch die App navigiert (Unmount), und beim
 * Zurückkommen hängt sich der Hook an den laufenden Lauf bzw. findet das
 * fertige Ergebnis im Cache. Kein Abbruch, kein Neustart.
 *
 * DAUERHAFT (2026-09-19): jedes fertige Layout geht zusätzlich in IndexedDB
 * (`layout/layoutPersist.ts`). Fehlt der Modul-Cache für das Projekt (neu
 * geladene Seite, Projektwechsel), sieht der Hook dort zuerst nach — passen
 * die aktuellen Daten, wird das Layout ohne Engine-Lauf übernommen, samt
 * seinen Parametern (`restoredOptions` — GraphView übernimmt sie ins Panel).
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { i18n } from '../../i18n';
import type { ContemporaryPair, Edge, Group, GroupPhase, GroupPhaseContemporaryPair, Period, SameAsPair, SU } from '../../state/types/domain';
import { computeHarrisLayout, type LayoutOptions, type LayoutStage } from './layout/layoutEngine';
import { stageDurations, type LayoutProgressInfo } from './layout/layoutProgress';
import { groupPhasesLayoutKey, groupsLayoutKey, periodsLayoutKey } from './layout/liveColors';
import { layoutContentKey, layoutDataKey, loadPersistedLayout, savePersistedLayout, type PersistedImage } from './layout/layoutPersist';
import type { HarrisLayout } from './layout/types';

/** Ab dieser Knotenzahl (des zuletzt gerechneten Layouts) nur noch auf Knopfdruck. */
export const AUTO_RELAYOUT_MAX_NODES = 200;
/**
 * Ab dieser SU-Zahl rechnet auch der ERSTE Lauf (kein Cache, Projektwechsel)
 * nicht von selbst — erst auf Knopfdruck (2026-09-18).
 */
export const MANUAL_FIRST_LAYOUT_MIN_SUS = 1000;

export interface UseHarrisLayoutResult {
    layout: HarrisLayout | null;
    loading: boolean;
    /** Aktuelle Phase während loading (für Fortschritts-Anzeige). */
    stage: LayoutStage | null;
    error: string | null;
    /** Das gezeigte Layout passt nicht mehr zu den Daten — „Neu berechnen" nötig. */
    stale: boolean;
    /**
     * Die Daten, aus denen `layout` GERECHNET wurde. Bei `stale` weichen sie
     * vom Store ab — wer gegen die Geometrie prüft (Prüfbericht), muss diese
     * nehmen, nicht den Store.
     */
    layoutData: Pick<LayoutInputs, 'sus' | 'edges' | 'groups' | 'periods' | 'sameAs' | 'contemporary' | 'groupPhases'> | null;
    /** Die Parameter, mit denen `layout` gerechnet wurde (samt Daten-Schaltern). */
    layoutOptions: LayoutOptions | null;
    /** Laufzeit des gezeigten Layouts (Start des Laufs bis Ergebnis, ms; inkl. Worker-Start). */
    durationMs: number | null;
    /**
     * Kein Lauf, nichts zu zeigen: großer Graph ohne Layout (wartet auf
     * Knopfdruck) oder der Lauf wurde abgebrochen.
     */
    idle: boolean;
    /** Der letzte Lauf für diese Eingaben wurde vom User abgebrochen. */
    cancelled: boolean;
    /** Inhalts-Schlüssel des gezeigten Layouts (layoutPersist) — null ohne Projekt. */
    contentKey: string | null;
    /** Aus IndexedDB mitgeladenes Bild des Graphen (nur direkt nach dem Laden). */
    persistedImage: PersistedImage | null;
    /**
     * Parameter eines aus IndexedDB geladenen Layouts, solange sie von den
     * übergebenen abweichen — der Aufrufer übernimmt sie als angewendete.
     */
    restoredOptions: LayoutOptions | null;
    refresh: () => void;
}

interface LayoutInputs {
    projectId: string | null;
    sus: SU[];
    edges: Edge[];
    groups: Group[];
    periods: Period[];
    sameAs: SameAsPair[];
    contemporary: ContemporaryPair[];
    groupPhases: GroupPhase[];
    groupPhaseContemporary: GroupPhaseContemporaryPair[];
    optionsKey: string;
    options: LayoutOptions;
    /**
     * Gruppen/Perioden nur über ihre LAYOUT-RELEVANTEN Felder (2026-09-15):
     * eine Farbänderung ändert die Referenz, aber nicht die Geometrie — sie
     * darf weder ein Re-Layout auslösen noch „Daten geändert" zeigen.
     */
    groupsKey: string;
    periodsKey: string;
    /** Gruppenphasen ebenso nur über ihre layout-relevanten Felder (Farbe löst nichts aus). */
    groupPhasesKey: string;
    /** Schlüssel für den dauerhaften Speicher (null ohne Projekt). */
    dataKey: string | null;
    contentKey: string | null;
}

/**
 * Referenz-Vergleich genügt: die memoisierten Selektoren liefern stabile
 * Referenzen, solange sich der Store nicht ändert; Optionen, Gruppen und
 * Perioden werden als JSON-Key verglichen.
 */
function sameInputs(a: LayoutInputs, b: LayoutInputs): boolean {
    return (
        a.projectId === b.projectId &&
        a.sus === b.sus &&
        a.edges === b.edges &&
        a.groupsKey === b.groupsKey &&
        a.periodsKey === b.periodsKey &&
        a.groupPhasesKey === b.groupPhasesKey &&
        a.sameAs === b.sameAs &&
        a.contemporary === b.contemporary &&
        a.optionsKey === b.optionsKey
    );
}

// ── Modulweiter Zustand (überlebt Unmount/Mount) ─────────────────────────
let layoutCache: {
    inputs: LayoutInputs;
    layout: HarrisLayout;
    durationMs: number;
    image: PersistedImage | null;
    /** Aus IndexedDB geladen (nicht in dieser Sitzung gerechnet). */
    restored: boolean;
} | null = null;
/** Nachsehen in IndexedDB: je Eingaben-Objekt einmal (läuft bzw. erledigt). */
let restore: { inputs: LayoutInputs; done: boolean } | null = null;
let currentRun: { inputs: LayoutInputs; stage: LayoutStage | null; abort: AbortController } | null = null;
let lastError: { inputs: LayoutInputs; message: string } | null = null;
/** Eingaben des vom User abgebrochenen Laufs — für sie startet nichts von selbst neu. */
let cancelledInputs: LayoutInputs | null = null;
let storeVersion = 0;
const listeners = new Set<() => void>();

function notify() {
    storeVersion++;
    for (const l of listeners) l();
}
function subscribe(l: () => void) {
    listeners.add(l);
    return () => { listeners.delete(l); };
}
function getSnapshot() {
    return storeVersion;
}

// ── Fortschritt des laufenden Laufs (2026-09-15) ─────────────────────────
// EIGENER Store: die Engine meldet je Teilschritt (Sweeps, Iterationen —
// hunderte Meldungen je Lauf); daran hängt nur die Fortschritts-Anzeige,
// nicht GraphView mit dem großen SVG. Der Hauptstore erfährt nur
// PHASEN-Wechsel (`stage`). Meldungen innerhalb einer Phase werden auf
// ~10 Aktualisierungen/s gebündelt.
export interface LayoutRunProgress {
    /** performance.now() beim Start des Laufs. */
    startedAt: number;
    info: LayoutProgressInfo | null;
    /** Beginn jeder erreichten Phase (ms seit Start). */
    stageStart: Partial<Record<LayoutStage, number>>;
    /**
     * Phasendauern des letzten ABGESCHLOSSENEN Laufs desselben Projekts —
     * Grundlage der Restdauer-Schätzung; null ohne Vorlauf.
     */
    reference: Partial<Record<LayoutStage, number>> | null;
}
const PROGRESS_COALESCE_MS = 100;
let runProgress: LayoutRunProgress | null = null;
let lastStageDurations: { projectId: string | null; durations: Partial<Record<LayoutStage, number>> } | null = null;
let progressVersion = 0;
let progressTimer: ReturnType<typeof setTimeout> | null = null;
const progressListeners = new Set<() => void>();

function flushProgress() {
    if (progressTimer !== null) { clearTimeout(progressTimer); progressTimer = null; }
    progressVersion++;
    for (const l of progressListeners) l();
}
function notifyProgress(immediate: boolean) {
    if (immediate) { flushProgress(); return; }
    if (progressTimer === null) progressTimer = setTimeout(flushProgress, PROGRESS_COALESCE_MS);
}
export const layoutProgressStore = {
    subscribe(l: () => void) {
        progressListeners.add(l);
        return () => { progressListeners.delete(l); };
    },
    getSnapshot() {
        return progressVersion;
    },
};
/** Fortschritt des laufenden Laufs (null = kein Lauf). Nach useSyncExternalStore(layoutProgressStore) lesen. */
export function getLayoutRunProgress(): LayoutRunProgress | null {
    return runProgress;
}

/**
 * Startet einen Lauf; ein bereits laufender mit denselben Eingaben wird
 * wiederverwendet (außer `force`).
 */
function startRun(inputs: LayoutInputs, force: boolean) {
    if (!force && currentRun && sameInputs(currentRun.inputs, inputs)) return;
    // Ein neuer Lauf STOPPT den alten (2026-09-05) — der Worker wird
    // beendet, sein Ergebnis wäre ohnehin verworfen worden.
    currentRun?.abort.abort();
    const run = { inputs, stage: null as LayoutStage | null, abort: new AbortController() };
    currentRun = run;
    lastError = null;
    cancelledInputs = null;
    const t0 = performance.now();
    const progress: LayoutRunProgress = {
        startedAt: t0,
        info: null,
        stageStart: {},
        reference: lastStageDurations !== null && lastStageDurations.projectId === inputs.projectId
            ? lastStageDurations.durations
            : null,
    };
    runProgress = progress;
    const { sus, edges, groups, periods, sameAs, contemporary, groupPhases, groupPhaseContemporary, options } = inputs;
    computeHarrisLayout(
        { sus, edges, groups, periods, sameAs, contemporary, groupPhases, groupPhaseContemporary, options },
        p => {
            if (currentRun !== run) return;
            const stageChanged = p.stage !== run.stage;
            if (stageChanged) {
                run.stage = p.stage;
                progress.stageStart[p.stage] ??= performance.now() - t0;
            }
            progress.info = p;
            notifyProgress(stageChanged);
            if (stageChanged) notify();
        },
        run.abort.signal,
    )
        .then(layout => {
            if (currentRun === run) {
                const durationMs = performance.now() - t0;
                layoutCache = { inputs, layout, durationMs, image: null, restored: false };
                if (inputs.projectId !== null && inputs.contentKey !== null && inputs.dataKey !== null) {
                    savePersistedLayout(
                        inputs.projectId,
                        { contentKey: inputs.contentKey, dataKey: inputs.dataKey },
                        inputs.options,
                        layout,
                        durationMs,
                    );
                }
                lastStageDurations = { projectId: inputs.projectId, durations: stageDurations(progress.stageStart, durationMs) };
            }
        })
        .catch(err => {
            if (currentRun === run) {
                lastError = { inputs, message: err instanceof Error ? err.message : String(err) };
            }
        })
        .finally(() => {
            // Ein neuerer Lauf hat diesen ersetzt → sein Ergebnis zählt nicht,
            // er räumt auch nichts auf.
            if (currentRun === run) { currentRun = null; runProgress = null; notify(); notifyProgress(true); }
        });
    notify();
    notifyProgress(true);
}

/** Gespeichertes Layout aus IndexedDB übernehmen, wenn es zu den Eingaben passt. */
function startRestore(inputs: LayoutInputs) {
    const entry = { inputs, done: false };
    restore = entry;
    const { projectId, dataKey } = inputs;
    const finish = () => {
        entry.done = true;
        notify();
    };
    if (projectId === null || dataKey === null) { finish(); return; }
    loadPersistedLayout(projectId, dataKey).then(
        found => {
            // Inzwischen gerechnet oder anderes Projekt geladen → nichts überschreiben.
            if (found && restore === entry && currentRun === null
                && (layoutCache === null || layoutCache.inputs.projectId !== projectId)) {
                // Eingaben mit den GESPEICHERTEN Parametern — der Aufrufer
                // übernimmt sie (restoredOptions), danach passt der Vergleich.
                layoutCache = {
                    inputs: { ...inputs, options: found.options, optionsKey: JSON.stringify(found.options), contentKey: found.contentKey },
                    layout: found.layout,
                    durationMs: found.durationMs,
                    image: found.image,
                    restored: true,
                };
            }
            finish();
        },
        finish,
    );
}

/**
 * Bricht den laufenden Lauf ab (Knopf in der Fortschritts-Anzeige,
 * 2026-09-18). Die Library hat keine Stopp-Funktion — abgebrochen wird über
 * das AbortSignal, `computeHarrisLayout` beendet den Worker. Der
 * Main-Thread-Rückfall ist synchron und nicht abbrechbar. Ein vorhandenes
 * Layout bleibt stehen (dann `stale`), automatisch neu gerechnet wird für
 * dieselben Eingaben nicht.
 */
export function cancelLayoutRun() {
    const run = currentRun;
    if (!run) return;
    currentRun = null;
    runProgress = null;
    cancelledInputs = run.inputs;
    run.abort.abort();
    notify();
    notifyProgress(true);
}

const EMPTY_SAME_AS: SameAsPair[] = [];
const EMPTY_CONTEMPORARY: ContemporaryPair[] = [];
const EMPTY_GROUP_PHASES: GroupPhase[] = [];
const EMPTY_GROUP_PHASE_PAIRS: GroupPhaseContemporaryPair[] = [];

// ── Zugriff von außen: der GERENDERTE Graph (Export-Bereich, 2026-09-05) ─
// Der Export rendert den Graphen nicht neu, sondern nimmt den aktuell
// gerenderten; auf zwischenzeitliche Änderungen der Datenstruktur wird
// hingewiesen.

export type RenderedLayoutStatus =
    | { kind: 'none' }
    | {
        kind: 'ready';
        layout: HarrisLayout;
        /** Datenteile, die sich seit dem Rendern geändert haben (leer = aktuell). */
        changed: string[];
        /** Läuft gerade eine Neuberechnung? */
        running: boolean;
    };

/** Für useSyncExternalStore in anderen Komponenten (Cache-Änderungen mitbekommen). */
export const renderedLayoutStore = { subscribe, getSnapshot };

/**
 * Das zuletzt gerenderte Layout des aktiven Projekts samt Abgleich gegen
 * den aktuellen Store-Stand. Der Vergleich ist ein Referenz-Vergleich der
 * memoisierten Selektor-Ergebnisse — genau derselbe, den der Hook für
 * `stale` benutzt.
 */
export function getRenderedLayoutStatus(current: {
    projectId: string | null;
    sus: SU[];
    edges: Edge[];
    groups: Group[];
    periods: Period[];
    sameAs: SameAsPair[];
    contemporary: ContemporaryPair[];
    groupPhases?: GroupPhase[];
    groupPhaseContemporary?: GroupPhaseContemporaryPair[];
}): RenderedLayoutStatus {
    const cached = layoutCache;
    if (cached === null || cached.inputs.projectId !== current.projectId) return { kind: 'none' };
    const i = cached.inputs;
    const changed: string[] = [];
    // Klartext beim Erzeugen übersetzt (Anzeige im Export-Bereich).
    if (i.sus !== current.sus) changed.push(i18n.t('graphParts:renderedStatus.sus'));
    if (i.edges !== current.edges) changed.push(i18n.t('graphParts:renderedStatus.relations'));
    if (i.groups !== current.groups && i.groupsKey !== groupsLayoutKey(current.groups)) changed.push(i18n.t('graphParts:renderedStatus.groups'));
    if (i.periods !== current.periods && i.periodsKey !== periodsLayoutKey(current.periods)) changed.push(i18n.t('graphParts:renderedStatus.periods'));
    if (i.sameAs !== current.sameAs) changed.push(i18n.t('graphParts:renderedStatus.sameAs'));
    if (i.contemporary !== current.contemporary) changed.push(i18n.t('graphParts:renderedStatus.contemporary'));
    if (i.groupPhasesKey !== groupPhasesLayoutKey(current.groupPhases ?? [], current.groupPhaseContemporary ?? [])) {
        changed.push(i18n.t('graphParts:renderedStatus.groupPhases'));
    }
    return { kind: 'ready', layout: cached.layout, changed, running: currentRun !== null };
}

export function useHarrisLayout(
    sus: SU[],
    edges: Edge[],
    groups: Group[],
    options: LayoutOptions,
    /** Geordnet (0 = jüngste); leer = keine Perioden-Bänder. */
    periods: Period[] = [],
    /** Gleichsetzungen — Klassen werden als ein Knoten gezeichnet. */
    sameAs: SameAsPair[] = EMPTY_SAME_AS,
    /** Zeitgleichheiten — Klassen nebeneinander mit Verbindungslinie. */
    contemporary: ContemporaryPair[] = EMPTY_CONTEMPORARY,
    /** Aktives Projekt — ein Wechsel rechnet immer (kein fremdes Layout stehen lassen). */
    projectId: string | null = null,
    /** Gruppenphasen (je Gruppe jung → alt) — Bänder im Gruppenrahmen. */
    groupPhases: GroupPhase[] = EMPTY_GROUP_PHASES,
    /** Zeitgleich gesetzte Gruppenphasen — nur geprüft, nicht gezeichnet. */
    groupPhaseContemporary: GroupPhaseContemporaryPair[] = EMPTY_GROUP_PHASE_PAIRS,
): UseHarrisLayoutResult {
    const optionsKey = JSON.stringify(options);
    const groupsKey = useMemo(() => groupsLayoutKey(groups), [groups]);
    const periodsKey = useMemo(() => periodsLayoutKey(periods), [periods]);
    const groupPhasesKey = useMemo(
        () => groupPhasesLayoutKey(groupPhases, groupPhaseContemporary),
        [groupPhases, groupPhaseContemporary],
    );
    const inputs = useMemo<LayoutInputs>(
        () => {
            const dataKey = projectId === null
                ? null
                : layoutDataKey({ sus, edges, groupsKey, periodsKey, sameAs, contemporary, groupPhasesKey });
            return {
                projectId, sus, edges, groups, periods, sameAs, contemporary, groupPhases, groupPhaseContemporary,
                optionsKey, options, groupsKey, periodsKey, groupPhasesKey,
                dataKey,
                contentKey: dataKey === null ? null : layoutContentKey(dataKey, optionsKey),
            };
        },
        // `options` nur über den Key — das Objekt darf je Render neu sein;
        // Gruppen/Perioden nur über ihre Layout-Keys (Farben lösen nichts aus).
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [projectId, sus, edges, groupsKey, periodsKey, groupPhasesKey, sameAs, contemporary, optionsKey],
    );

    useSyncExternalStore(subscribe, getSnapshot);

    const cached = layoutCache;
    const hit = cached !== null && sameInputs(cached.inputs, inputs);
    const running = currentRun !== null && sameInputs(currentRun.inputs, inputs);
    const errored = lastError !== null && sameInputs(lastError.inputs, inputs);
    const cancelled = cancelledInputs !== null && sameInputs(cancelledInputs, inputs);
    // Ohne eigenes Layout erst im dauerhaften Speicher nachsehen.
    const ownCached = cached !== null && cached.inputs.projectId === projectId;
    const restoreDone = restore !== null && sameInputs(restore.inputs, inputs) && restore.done;
    const restoring = restore !== null && sameInputs(restore.inputs, inputs) && !restore.done;
    const needsRestore = !ownCached && !running && projectId !== null && !restoreDone && !restoring;
    // Auto nur bei kleinem Graphen. Ohne Cache oder nach Projektwechsel wird
    // gerechnet — außer bei mehr als MANUAL_FIRST_LAYOUT_MIN_SUS SUs, dann
    // erst auf Knopfdruck (2026-09-18).
    const autoRun =
        cached === null || cached.inputs.projectId !== projectId
            ? sus.length <= MANUAL_FIRST_LAYOUT_MIN_SUS
            : cached.layout.nodes.length < AUTO_RELAYOUT_MAX_NODES;

    // `forceSeq` ist ein reiner Trigger — Inkrement zwingt zum Neulauf, auch
    // ohne Datenänderung und auch, wenn derselbe Lauf gerade läuft.
    const [forceSeq, setForceSeq] = useState(0);
    const handledForce = useRef(0);

    useEffect(() => {
        const force = forceSeq !== handledForce.current;
        handledForce.current = forceSeq;
        // Der Aufrufer hat die Parameter des geladenen Layouts übernommen —
        // `restoredOptions` gibt es nur EINMAL. Sonst gälte jede spätere
        // Parameter-Änderung („Neu berechnen") wieder als Abweichung vom
        // geladenen Layout: das Panel spränge auf die gespeicherten Werte
        // zurück, während der Lauf mit den neuen rechnet.
        if (hit && layoutCache?.restored) layoutCache = { ...layoutCache, restored: false };
        if (force) { startRun(inputs, true); return; }
        if (hit || running || errored || cancelled) return;
        if (needsRestore) { startRestore(inputs); return; }
        if (restoring) return;
        if (autoRun) startRun(inputs, false);
    }, [inputs, hit, running, errored, cancelled, autoRun, forceSeq, needsRestore, restoring]);

    const refresh = useCallback(() => setForceSeq(v => v + 1), []);

    // Fremdes Projekt nie zeigen — dann lieber der Ladebalken.
    const own = cached !== null && cached.inputs.projectId === projectId ? cached : null;
    return {
        layout: own?.layout ?? null,
        loading: currentRun !== null,
        stage: currentRun?.stage ?? null,
        error: errored ? lastError!.message : null,
        stale: cached !== null && !hit && !running,
        layoutData: own?.inputs ?? null,
        layoutOptions: own?.inputs.options ?? null,
        durationMs: own?.durationMs ?? null,
        idle: own === null && currentRun === null && !errored && !restoring && !needsRestore && (!autoRun || cancelled),
        cancelled,
        contentKey: own?.inputs.contentKey ?? null,
        persistedImage: own?.image ?? null,
        restoredOptions: own?.restored && own.inputs.optionsKey !== inputs.optionsKey ? own.inputs.options : null,
        refresh,
    };
}
