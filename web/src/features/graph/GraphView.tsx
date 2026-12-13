/**
 * SVG-Renderer für das berechnete Layout mit cursor-anchored Wheel-Zoom.
 *
 * Das Layout (Platzierung + Routing) kommt aus `layout/layoutEngine.ts`.
 * Diese Datei macht nur:
 *   - Layout aus dem Hook ziehen
 *   - Status (loading / empty / error) anzeigen
 *   - Inhalt in einer Zoomable-Canvas rendern (Zoom, Auswahl, Menüs, Flüge)
 */

import {
    Accordion, ActionIcon, Alert, Anchor, Badge, Box, Button, ColorSwatch, Divider, Group, Menu, Modal, NumberInput, Paper, Portal, ScrollArea, SegmentedControl, Select, Slider, Stack, Switch, Text, TextInput, Tooltip, UnstyledButton } from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import { MOTION_EASE_OUT, MOTION_MS, easeInOutCubic } from '../../app/motion';
import { notifications } from '@mantine/notifications';
import { IconAdjustments, IconArrowRight, IconArrowsLeftRight, IconArrowsVertical, IconBinaryTree, IconChevronDown, IconChevronRight, IconCube, IconDeviceFloppy, IconEqual, IconFileExport, IconLink, IconMap, IconPlus, IconRefresh, IconTrash, IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { GROUP_COLORS, colorWithOpacity, nodeFillHex, readableTextColor } from '../../state/config/groupColors';
import { shapePathD, shapePolygonPoints } from '../../state/config/suTypeShapes';
import { useAppDispatch, useAppSelector, useAppStore } from '../../state/hooks/redux';
import { addEdge, selectEdges } from '../../state/slices/graphSlice';
import { addGroup, addSubgroup, canAddSubgroup, removeGroupPhaseMember, removeMember, removeSubgroup, setAllVisible, selectAllGroupPhases, selectAllGroups, selectGroupPhaseContemporary } from '../../state/slices/groupSlice';
import { bandAtPoint, directGroupMap, dropWarnings, groupAtPoint, groupChain, groupHandleAtPoint, groupInsideBand, groupPhaseBandAtPoint, groupSubtree, linkAtPoint, planClassDrop, planGroupDrop, planPeriodDrop, planPhaseDrop, type ClassDropPlan, type GroupDropPlan, type PeriodDropPlan, type PhaseDropPlan } from './groupDrag';
import { GroupDropConfirmModal, type GroupDropConfirmData } from './GroupDropConfirmModal';
import { susLeavingClasses, trialHasIssues, tryDrop, withoutRejected, type DropParts } from './dropTrial';
import dragCss from './GroupDrag.module.css';
import { MorphStyles, NodeMorphLayer } from './NodeMorphLayer';
import { useNodeMorph } from './useNodeMorph';
import { GraphMinimap } from './GraphMinimap';
import { GraphRasterLayer } from './GraphRasterLayer';
import { safeAddGroupPhaseMembers } from '../../state/thunks/groupPhaseThunks';
import { useEdgeValidation } from '../../state/hooks/useEdgeValidation';
import { addToVirtualGroup, planGroupMembers, safeAddGroupMembers, type GroupMemberPlan } from '../../state/thunks/groupThunks';
import { convertSubgroupsToPhases, planSubgroupsToPhases } from '../../state/thunks/groupPhaseThunks';
import { describeRejectedAssignments, safeAddPeriodMembers, safeRemovePeriodMember } from '../../state/thunks/periodThunks';
import { GroupAssignConfirmModal, type AssignConfirmData } from '../groups/GroupAssignConfirmModal';
import { selectAllPeriods, selectPeriodChronology } from '../../state/slices/periodSlice';
import { selectActiveProject, selectActiveProjectId } from '../../state/slices/projectsSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { removeContemporaryMember, removeContemporaryPair, selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { addEdgeIfValid } from '../../state/thunks/relationThunks';
import { selectAllSus, updateSu } from '../../state/slices/suSlice';
import { selectAttributeDefs, selectAttributeValues } from '../../state/slices/attributeSlice';
import { attributeRings } from '../../state/utils/attributes';
import { useAddToClass } from '../sameAs/useAddToClass';
import { useSameAsTypeConfirm } from '../sameAs/useSameAsTypeConfirm';
import { assignSuSubtype, setSuTypeForClass } from '../../state/thunks/suTypeThunks';
import { CtxMenuItem, CtxSection } from './CtxMenu';
import { invalidEdgeReason } from './edgeReason';
import { colorOfTypeName, selectAllSuTypes, shapeOfTypeName } from '../../state/slices/suTypeSlice';
import { buildSameAsRep } from '../../state/utils/sameAs';
import { contemporaryClassOf } from '../../state/utils/contemporary';
import { openEditor } from '../../app/editorModal';
import { NeighborhoodModal } from './NeighborhoodModal';
import { PeriodBoundModal } from './PeriodBoundModal';
import { RelationConfirmModal, type RelationPlan } from './RelationConfirmModal';
import { SubgroupsToPhasesModal, type PhaseOffer } from './SubgroupsToPhasesModal';
import { LayoutAuditModal } from './LayoutAuditReport';
import type { AuditReport } from './layout/layoutAudit';
import { AUDIT_ABORTED, computeAuditReport, type AuditWorkerArgs } from './layout/auditRunner';
import { AUTO_RELAYOUT_MAX_NODES, MANUAL_FIRST_LAYOUT_MIN_SUS, useHarrisLayout } from './useHarrisLayout';
import { auditKeyOf, hashString, loadPersistedAudit, savePersistedAudit, savePersistedImage, type PersistedImage } from './layout/layoutPersist';
import { SVG_FONT, layoutToSvg, roundedLoop } from '../export/formats/svgWriter';
import { edgeDrawItems, type CrossingRender } from './layout/edgePath';
import { getAppliedLayoutOptions, setAppliedLayoutOptions } from './layout/appliedLayoutOptions';
import { toPanelOptions, withGraphFlags } from './layout/layoutPresets';
import { selectPeriodsInGraph, setPeriodsInGraph } from '../../state/slices/periodSlice';
import { selectContemporaryInGraph, setContemporaryInGraph } from '../../state/slices/contemporarySlice';
import { DEFAULT_LAYOUT_OPTIONS, type LayoutOptions } from './layout/layoutEngine';
import { LayoutProgress } from './LayoutProgress';
import { layoutSusView, withLiveColors, withLiveSameAsLabels } from './layout/liveColors';
import { describePendingChanges, diffLayoutData, pendingMarks, type PendingChange, type PendingData, type PendingMark } from './layout/pendingChanges';
import { BUILT_IN_PRESETS, PRESET_NAME_MAX_LEN, applyPreset, isBuiltInPresetName, matchingPresetName, presetLabel, presetParamsOf, sanitizeUserPresets, type LayoutPreset } from './layout/layoutPresets';
import { getLayoutPresets, saveLayoutPresets, subscribeLayoutPresets } from '../../state/fs/presetStore';
import { DEFAULT_RENDER_CONFIG, edgeStrokeColor, edgeStrokeHex, getCurrentRenderConfig, setCurrentRenderConfig, type RenderConfig } from './layout/renderConfig';
import { GROUP_LABEL_BAND, GROUP_LABEL_FONT, GROUP_LABEL_PAD, fitLabel, fittedFontSize } from './layout/nodeLabel';
import type { HarrisLayout, PeriodBand, PlacedNode } from './layout/types';
import { GROUP_NAME_MAX_LEN, type ContemporaryPair, type Period, type SuTypeShape } from '../../state/types/domain';
import { formatNumber, i18n } from '../../i18n';
import { SuInspector } from '../su/SuInspector';
import { GraphActions, SelectionInspector, type GraphActionRel, type GraphActionsProps, type SelectionEdge, type SelectionUnit } from './SelectionInspector';
import { LayoutPreview } from './LayoutPreview';
import { GraphEmptyState } from './GraphEmptyState';
import { INSPECTOR_W } from '../../app/layouts/viewSize';
import { isCurrentSuAuto, setCurrentSuId, useCurrentSuId } from '../su/currentSu';

// Stabile Referenz — sonst triggert der Layout-Effekt bei jedem Render neu.
const EMPTY_PERIODS: Period[] = [];
const EMPTY_CONTEMPORARY: ContemporaryPair[] = [];
/** Höchstens so viele Zeilen in der Liste der noch nicht gerenderten Änderungen. */
const PENDING_LIST_MAX = 200;

// Panel-Einstellungen überleben den Unmount (Tab-Wechsel) — zusammen mit dem
// Layout-Cache in useHarrisLayout heißt das: zurück zum Graph-Tab ohne
// Neu-Layout, solange sich nichts geändert hat.
// (Darstellung: Modul-Singleton in renderConfig.ts, auch für den Minigraph.)
// Start = zuletzt angewendete Parameter (seit 2026-10-08 über das Neuladen
// hinweg gespeichert) — sonst meldete das Panel nach einem Reload „geändert".
let persistedLayoutOptions: LayoutOptions = getAppliedLayoutOptions();
// Die ANGEWENDETEN Optionen (womit der sichtbare Graph gerechnet wurde)
// liegen seit 2026-09-05 in layout/appliedLayoutOptions.ts — der Export-
// Bereich rechnet seine Bilder mit denselben Parametern.

let persistedShowInspector = true;
// Modus-Umschalter (Ansehen/Bearbeiten/Layout/Prüfen) 2026-11-17 entfernt
// (hier wird ohnehin nur angesehen und bearbeitet); Parameter und
// „Neu berechnen" sind immer sichtbar. Inspektor und Parameter-Panel teilen
// sich die rechte Spalte — eines schließt das andere.
let persistedShowConfig = false;
function rememberShowInspector(v: boolean) { persistedShowInspector = v; }
function rememberShowConfig(v: boolean) { persistedShowConfig = v; }

export function GraphView() {
    const { t } = useTranslation(['graph', 'common']);
    const sus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const groups = useAppSelector(selectAllGroups);
    const periods = useAppSelector(selectAllPeriods);
    // Render-Optionen wirken sofort (kein Layout nötig); Layout-Optionen
    // gehen in den Hook und lösen ein Re-Layout aus.
    const [renderConfig, setRenderConfigState] = useState<RenderConfig>(getCurrentRenderConfig);
    const setRenderConfig = useCallback((c: RenderConfig) => {
        setCurrentRenderConfig(c);
        setRenderConfigState(c);
    }, []);
    // BEARBEITETE Layout-Optionen (Panel) vs. ANGEWENDETE (das, womit der
    // sichtbare Graph gerechnet wurde). Nur die angewendeten gehen in den
    // Hook — ein Parameter-Dreh löst kein Re-Layout aus, er wird im Panel
    // markiert und erst mit „Neu berechnen" übernommen (2026-07-28,
    // bestätigt 2026-09-03).
    const [layoutOptions, setLayoutOptionsState] = useState<LayoutOptions>(persistedLayoutOptions);
    const [appliedOptions, setAppliedOptionsState] = useState<LayoutOptions>(getAppliedLayoutOptions);
    const setLayoutOptions = useCallback((o: LayoutOptions) => {
        persistedLayoutOptions = o;
        setLayoutOptionsState(o);
    }, []);
    /** Geänderte, aber noch nicht gerechnete Parameter. */
    const pendingKeys = useMemo(() => {
        const out = new Set<keyof LayoutOptions>();
        const keys = new Set([
            ...Object.keys(DEFAULT_LAYOUT_OPTIONS),
            ...Object.keys(layoutOptions),
            ...Object.keys(appliedOptions),
        ]) as Set<keyof LayoutOptions>;
        for (const k of keys) {
            if (JSON.stringify(layoutOptions[k] ?? null) !== JSON.stringify(appliedOptions[k] ?? null)) out.add(k);
        }
        return out;
    }, [layoutOptions, appliedOptions]);
    const [showConfig, setShowConfigState] = useState(persistedShowConfig);
    // SU-Inspektor rechts (2026-11-16, Design-Konzept); Wahl bleibt modulweit.
    const [showInspector, setShowInspectorState] = useState(() => persistedShowInspector && !persistedShowConfig);
    const setShowInspector = (v: boolean) => {
        rememberShowInspector(v);
        setShowInspectorState(v);
        if (v) { rememberShowConfig(false); setShowConfigState(false); }
    };
    // AUSWAHL-INSPEKTOR (2026-11-30): bei mehr als EINEM markierten Knoten bzw.
    // markierten Kanten zeigt die Spalte statt des SU-Inspektors die Aktionen
    // für die Auswahl — ZoomableCanvas rendert sie per Portal in diesen Platz.
    const [selectionSlot, setSelectionSlot] = useState<HTMLDivElement | null>(null);
    const [multiSelection, setMultiSelection] = useState(false);
    /** Platz des Tabs „Aktionen" im SU-Inspektor (Funktionen des Kontextmenüs). */
    const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
    const setShowConfig = (u: boolean | ((v: boolean) => boolean)) => {
        const v = typeof u === 'function' ? u(showConfig) : u;
        rememberShowConfig(v);
        setShowConfigState(v);
        if (v) { rememberShowInspector(false); setShowInspectorState(false); }
    };
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);
    // Daten-Schalter aus den Editoren (2026-10-29): Perioden-Editor und
    // Zeitgleich-Editor entscheiden, ob Bänder bzw. Zeitgleich-Klassen in den
    // Graph gehen; das Panel kennt nur noch die Darstellungsmethode.
    const periodsInGraph = useAppSelector(selectPeriodsInGraph);
    const contemporaryInGraph = useAppSelector(selectContemporaryInGraph);
    const effectiveOptions = useMemo(
        () => withGraphFlags(appliedOptions, { periods: periodsInGraph, contemporary: contemporaryInGraph }),
        [appliedOptions, periodsInGraph, contemporaryInGraph],
    );
    const groupPhases = useAppSelector(selectAllGroupPhases);
    const groupPhaseContemporary = useAppSelector(selectGroupPhaseContemporary);
    const projectId = useAppSelector(selectActiveProjectId);
    // Daten-Änderungen (Relationen, Gruppen, Perioden …) rechnen nur bei
    // Graphen unter AUTO_RELAYOUT_MAX_NODES Knoten von selbst neu; darüber
    // wird `stale` true und der „Neu berechnen"-Knopf markiert
    // (2026-09-04). Der Lauf überlebt Navigation weg vom Graph-Tab.
    const { layout: cachedLayout, loading, error, stale, layoutData, layoutOptions: computedOptions, durationMs, idle, cancelled, contentKey, persistedImage, restoredOptions, refresh } = useHarrisLayout(
        // Beschriftung gleichgesetzter Knoten ist KEINE Layout-Änderung (2026-10-08).
        layoutSusView(sus), edges, groups, effectiveOptions,
        effectiveOptions.periodBands ? periods : EMPTY_PERIODS,
        sameAsPairs,
        // Auch bei „Zeitgleich aus" (2026-11-12): der Adapter braucht die Paare,
        // damit SUs nur mit Zeitgleich-Partner nicht als unverbunden entfallen;
        // an die Engine gehen sie bei zg 'off' nicht.
        contemporaryPairs,
        projectId,
        groupPhases,
        groupPhaseContemporary,
    );
    // Farben von Rahmen und Bändern LIVE aus dem Store (2026-09-15): eine
    // Farbänderung ist keine Layout-Änderung — kein Re-Layout, kein „Daten
    // geändert"; das gecachte Layout bekommt die aktuellen Farben übergezogen.
    // Aus IndexedDB geladenes Layout (2026-09-19): seine Parameter werden die
    // angewendeten und stehen im Panel — sonst gälte es als veraltet.
    if (restoredOptions) {
        // Ohne die Daten-Schalter-Werte — die kommen aus den Editoren (2026-10-29).
        const panel = toPanelOptions(restoredOptions);
        setAppliedLayoutOptions(panel);
        setAppliedOptionsState(panel);
        setLayoutOptions(panel);
    }
    const layout = useMemo(
        () => (cachedLayout
            ? withLiveSameAsLabels(withLiveColors(cachedLayout, groups, periods, groupPhases), sus, sameAsPairs)
            : null),
        [cachedLayout, groups, periods, groupPhases, sus, sameAsPairs],
    );
    const needsRecompute = stale || pendingKeys.size > 0;
    // NOCH NICHT GERENDERTE ÄNDERUNGEN (2026-12-01): steht das Layout,
    // obwohl sich die Daten geändert haben (großer Graph bzw. abgebrochener
    // Lauf), werden die Unterschiede zum gerechneten Stand im Graphen orange
    // markiert und im Aufklapp-Menü von „Neu berechnen" aufgelistet. Kleine
    // Graphen rechnen von selbst neu — dort wäre es nur ein Aufblitzen.
    const pendingActive = stale && !loading && cachedLayout !== null && layoutData !== null
        && (cancelled || cachedLayout.nodes.length >= AUTO_RELAYOUT_MAX_NODES);
    const pending = useMemo(() => {
        const changes: PendingChange[] = [];
        let marks: PendingMark[] = [];
        let prev: PendingData | null = null;
        let cur: PendingData | null = null;
        if (pendingActive && layoutData && cachedLayout) {
            prev = layoutData;
            cur = {
                sus: layoutSusView(sus), edges, groups,
                periods: effectiveOptions.periodBands ? periods : EMPTY_PERIODS,
                sameAs: sameAsPairs, contemporary: contemporaryPairs, groupPhases,
            };
            const periodsFlag = computedOptions !== null && computedOptions.periodBands !== effectiveOptions.periodBands;
            const zgFlag = computedOptions !== null && (computedOptions.zg === 'off') !== (effectiveOptions.zg === 'off');
            if (periodsFlag) changes.push({ kind: 'flag', flag: 'periods', on: effectiveOptions.periodBands });
            if (zgFlag) changes.push({ kind: 'flag', flag: 'contemporary', on: effectiveOptions.zg !== 'off' });
            changes.push(...diffLayoutData(prev, cur, periodsFlag));
            marks = pendingMarks(cachedLayout, changes, prev);
        }
        const dataCount = changes.length;
        for (const key of pendingKeys) changes.push({ kind: 'param', key });
        const shown = changes.slice(0, PENDING_LIST_MAX);
        const empty: PendingData = { sus: [], edges: [], groups: [], periods: [], sameAs: [], contemporary: [], groupPhases: [] };
        return {
            marks,
            lines: describePendingChanges(shown, prev ?? empty, cur ?? empty),
            total: changes.length,
            /** Daten geändert, aber nichts davon benennbar (z. B. nur Zeitgleichheit von Gruppenphasen). */
            unnamed: pendingActive && dataCount === 0,
        };
    }, [pendingActive, layoutData, cachedLayout, computedOptions, effectiveOptions, sus, edges, groups, periods, sameAsPairs, contemporaryPairs, groupPhases, pendingKeys]);
    // ── PRÜFBERICHT (2026-07-30, als exaktes Analysewerkzeug) ─────
    // Läuft NUR bei geöffnetem Modal bzw. beim Snapshot — die Kreuzungs-
    // Prüfung ist O(E²) und soll nicht bei jedem Re-Layout mitlaufen.
    // Bleibt neben der Prüffunktion der neuen Library bestehen
    // (2026-09-03: beide werden verwendet).
    const [auditOpen, setAuditOpen] = useState(false);
    // Klick auf einen betroffenen Knoten im Bericht: Modal zu, hinfliegen +
    // aufblinken. `seq` zählt hoch — derselbe Knoten darf mehrfach
    // angesprungen werden. Alternativ ein PUNKT in Welt-Koordinaten.
    // `path` (2026-10-24): Linienzug einer FEHLLESUNG aus dem Prüfbericht —
    // der Graph zeichnet ihn rot (bis Esc / neues Layout).
    const [flyRequest, setFlyRequest] = useState<{ id?: string; pt?: { x: number; y: number }; path?: { x: number; y: number }[]; seq: number } | null>(null);
    const jumpToSu = useCallback((id: string, path?: { x: number; y: number }[]) => {
        setAuditOpen(false);
        setFlyRequest(prev => ({ id, path, seq: (prev?.seq ?? 0) + 1 }));
    }, []);
    const jumpToPoint = useCallback((pt: { x: number; y: number }, path?: { x: number; y: number }[]) => {
        setAuditOpen(false);
        setFlyRequest(prev => ({ pt, path, seq: (prev?.seq ?? 0) + 1 }));
    }, []);
    // Geprüft wird gegen die Daten, aus denen das Layout GERECHNET wurde
    // (`layoutData`), nicht gegen den Store: bei stehendem Layout (stale)
    // wären sonst Verstöße gemeldet, die nur aus der Daten-Differenz kommen.
    const auditArgs = useMemo(
        (): AuditWorkerArgs | null => layout && layoutData
            ? {
                layout,
                direction: 'DOWN',
                sus: layoutData.sus,
                edges: layoutData.edges,
                groups: layoutData.groups,
                periods: layoutData.periods,
                sameAs: layoutData.sameAs,
                // Zeitgleich aus: Paare gehen nur noch zur Knotenauswahl in den
                // Hook (2026-11-12), der Prüfbericht rechnet wie bisher ohne sie.
                contemporary: layout.contemporaryOff ? EMPTY_CONTEMPORARY : layoutData.contemporary,
            }
            : null,
        [layout, layoutData],
    );
    // Bericht AUTOMATISCH nach jedem Layout im Worker rechnen
    // (2026-09-16: Fehler sollen sofort sichtbar sein) und je
    // (layout, layoutData) MODULWEIT behalten — Tab-Wechsel und Öffnen des
    // Modals rechnen nicht neu, erst ein neu gezeichneter Graph. Ein neues
    // Layout bricht den laufenden Prüf-Worker ab.
    // Schlüssel des Berichts (2026-10-23: einmal berechnet, bleibt er erhalten,
    // solange nicht neu gerendert wurde): das Layout-Objekt wechselt
    // bei jeder Live-Farbe/Beschriftung und nach jedem Neuladen — der Bericht
    // gilt aber für den INHALT (contentKey + Knotennamen). Darum zusätzlich
    // ein Cache nach Schlüssel und der gespeicherte Bericht aus IndexedDB.
    const auditKey = contentKey && layout ? auditKeyOf(contentKey, layout) : null;
    const cachedAudit = auditArgs
        ? (readAuditCache(auditArgs) ?? (auditKey ? auditMemo.get(auditKey) ?? null : null))
        : null;
    const [auditState, setAuditState] = useState<{ args: AuditWorkerArgs; report: AuditReport } | null>(null);
    const auditReport = cachedAudit ?? (auditState && auditState.args === auditArgs ? auditState.report : null);
    // Die Regeln rechnet das Engine-Modul: fällt die Prüfung aus, zeigt die
    // Plakette das und wiederholt sie auf Klick — vorher blieb sie auf „Prüfung…" stehen.
    const [auditFailure, setAuditFailure] = useState<{ args: AuditWorkerArgs; message: string } | null>(null);
    const [auditAttempt, setAuditAttempt] = useState(0);
    const auditError = auditReport === null && auditFailure && auditFailure.args === auditArgs ? auditFailure.message : null;
    const auditPending = auditArgs !== null && auditReport === null && auditError === null;
    const retryAudit = useCallback(() => {
        setAuditFailure(null);
        setAuditAttempt(n => n + 1);
    }, []);
    // Laufende Prüfung von außen abbrechbar (2026-10-23:„Neu berechnen"
    // soll einen laufenden Regelcheck abbrechen — das Ergebnis gälte dem alten Layout).
    const auditAbortRef = useRef<AbortController | null>(null);
    useEffect(() => {
        if (!auditArgs) return;
        const memoHit = readAuditCache(auditArgs) ?? (auditKey ? auditMemo.get(auditKey) : undefined);
        if (memoHit) { writeAuditCache(auditArgs, memoHit); return; }
        const ctrl = new AbortController();
        auditAbortRef.current = ctrl;
        const keep = (report: AuditReport) => {
            writeAuditCache(auditArgs, report);
            if (auditKey) { auditMemo.clear(); auditMemo.set(auditKey, report); }
            setAuditState({ args: auditArgs, report });
        };
        const compute = () => computeAuditReport(auditArgs, ctrl.signal).then(
            report => {
                keep(report);
                if (projectId && auditKey) savePersistedAudit(projectId, auditKey, report);
            },
            (err: unknown) => {
                if (err instanceof Error && err.message === AUDIT_ABORTED) return;
                console.error('Prüfbericht fehlgeschlagen', err);
                setAuditFailure({ args: auditArgs, message: err instanceof Error ? err.message : String(err) });
            },
        );
        // Erst der gespeicherte Bericht (Neuladen, Projektwechsel), sonst rechnen.
        if (projectId && auditKey) {
            void loadPersistedAudit<AuditReport>(projectId, auditKey).then(found => {
                if (ctrl.signal.aborted) return;
                if (found) keep(found); else void compute();
            });
        } else {
            void compute();
        }
        return () => {
            ctrl.abort();
            if (auditAbortRef.current === ctrl) auditAbortRef.current = null;
        };
    }, [auditArgs, auditKey, projectId, auditAttempt]);
    const openAudit = useCallback(() => setAuditOpen(true), []);
    const engineViolations = layout?.engine?.violations.length ?? 0;
    const engineWarnings = layout?.engine?.warnings?.length ?? 0;
    const activeProject = useAppSelector(selectActiveProject);
    /** Layout-Id → Anzeigename für die klickbaren Knoten im Bericht. */
    const auditSuNames = useMemo(
        () => new Map((layout?.nodes ?? []).map(n => [n.id, n.name])),
        [layout],
    );
    /** Layout-Id → Knoten-Mitte: Sortier-Position der Fehler-Zeilen ohne Zeig-Punkt (Bericht nach Position, 2026-10-24). */
    const auditSuPositions = useMemo(
        () => new Map((layout?.nodes ?? []).map(n => [n.id, { x: n.x + n.width / 2, y: n.y + n.height / 2 }])),
        [layout],
    );
    /** „Neu berechnen": offene Panel-Änderungen übernehmen und rechnen. */
    const [recomputeSeq, setRecomputeSeq] = useState(0);
    const recompute = useCallback(() => {
        auditAbortRef.current?.abort();
        setRecomputeSeq(n => n + 1);
        setAppliedLayoutOptions(persistedLayoutOptions);
        setAppliedOptionsState(persistedLayoutOptions);
        refresh();
    }, [refresh]);

    // ?su=<id> → SU im Graph zentrieren + hervorheben (kommt z. B. aus dem
    // Relationen-Screen). Der Param wird beim Mount konsumiert (Lazy-Init)
    // und aus dem URL geräumt; während GraphView gemountet ist, kann kein
    // neuer ?su ankommen (Navigation dorthin remountet die View).
    // ?group=/?period= (2026-08-01):„Im Graph anzeigen" aus
    // dem Gruppen- bzw. Perioden-Editor — Flug auf Gruppen-Geometrie/Band.
    const [searchParams, setSearchParams] = useSearchParams();
    // ?su=/?group=/?period= auch bei OFFENEM Graphen (2026-11-18: Suche
    // oben findet Gruppen/Perioden; nach einer SU-Suche im Graph-Screen wurde
    // nicht hingezoomt): jeder neue Wunsch zählt `seq` hoch, die Flug-Effekte
    // fliegen je Wunsch einmal — auch zweimal hintereinander zum selben Ziel.
    // Übernahme beim Rendern (abgeleiteter Zustand), Aufräumen der URL im Effekt.
    const readReq = () => ({ su: searchParams.get('su'), group: searchParams.get('group'), period: searchParams.get('period') });
    const [focusReq, setFocusReq] = useState(() => ({ ...readReq(), seq: 0 }));
    const spKey = searchParams.toString();
    const [seenSpKey, setSeenSpKey] = useState(spKey);
    if (spKey !== seenSpKey) {
        setSeenSpKey(spKey);
        const next = readReq();
        if (next.su || next.group || next.period) setFocusReq(r => ({ ...next, seq: r.seq + 1 }));
    }
    // ?audit=1 (2026-12-01: der Knopf „Prüfbericht" steht in der Projekt-Übersicht) öffnet den Bericht.
    const wantsAudit = searchParams.get('audit') !== null;
    const [auditWanted, setAuditWanted] = useState(false);
    if (wantsAudit !== auditWanted) {
        setAuditWanted(wantsAudit);
        if (wantsAudit) setAuditOpen(true);
    }
    const requestedSuId = focusReq.su;
    const requestedGroupId = focusReq.group;
    const requestedPeriodId = focusReq.period;
    useEffect(() => {
        if (searchParams.get('su') || searchParams.get('group') || searchParams.get('period') || searchParams.get('audit') !== null) {
            setSearchParams({}, { replace: true });
        }
    }, [searchParams, setSearchParams]);
    // Gleichgesetzte SUs sind im Layout zu einem Repräsentanten kollabiert —
    // die Ziel-SU ggf. auf ihren Klassen-Knoten umlenken.
    const focusSuId = useMemo(() => {
        if (!requestedSuId || sameAsPairs.length === 0) return requestedSuId;
        return buildSameAsRep(sameAsPairs, sus.map(s => s.id)).get(requestedSuId) ?? requestedSuId;
    }, [requestedSuId, sameAsPairs, sus]);

    if (error) {
        return (
            <Stack gap="xs">
                <Group justify="flex-end">
                    <Button
                        variant="default"
                        leftSection={<IconRefresh size={14} />}
                        onClick={recompute}
                        loading={loading}
                    >
                        {t('header.recompute')}
                    </Button>
                </Group>
                <Alert color="red" title={t('header.layoutError')}>
                    {error}
                </Alert>
            </Stack>
        );
    }

    if (!layout && idle) {
        // Großer Graph ohne Layout oder Lauf abgebrochen (2026-09-18):
        // Kopfzeile + Parameter-Panel wie sonst, damit VOR dem ersten Lauf
        // Parameter eingestellt werden können; gerechnet wird erst mit
        // „Neu berechnen".
        return (
            <Stack gap="xs">
                <Group justify="space-between" align="center" wrap="nowrap">
                    <Text size="xs" c="dimmed" truncate style={{ flex: 1, minWidth: 0 }}>
                        {t('header.notComputedCount', { n: sus.length })}
                    </Text>
                    <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
                        <RecomputeSplit
                            label={pendingKeys.size > 0 ? t('header.recomputeChanged', { n: pendingKeys.size }) : t('header.recompute')}
                            highlight
                            onRecompute={recompute}
                            paramsOpen={showConfig}
                            onToggleParams={() => setShowConfig(v => !v)}
                            pendingLines={pending.lines}
                            pendingTotal={pending.total}
                            pendingUnnamed={pending.unnamed}
                        />
                    </Group>
                </Group>
                <Group align="flex-start" wrap="nowrap" gap="xs">
                    <Box style={{ flex: 1, minWidth: 0 }}>
                        <Alert color="orange" title={cancelled ? t('header.cancelledTitle') : t('header.notComputedTitle')}>
                            {cancelled
                                ? t('header.cancelledText')
                                : t('header.notComputedText', { n: sus.length, min: MANUAL_FIRST_LAYOUT_MIN_SUS })}
                        </Alert>
                    </Box>
                    {showConfig && (
                        <Box style={{ width: 280, flexShrink: 0 }}>
                            <OptionsPanel
                                render={renderConfig}
                                onRenderChange={setRenderConfig}
                                layoutOptions={layoutOptions}
                                onLayoutOptionsChange={setLayoutOptions}
                                pendingKeys={pendingKeys}
                                hasPeriods={periods.some(p => p.members.length > 0)}
                            />
                        </Box>
                    )}
                </Group>
            </Stack>
        );
    }

    if (!layout) {
        return (
            <LayoutPreview projectId={projectId}>
                <LayoutProgress />
            </LayoutPreview>
        );
    }

    if (layout.nodes.length === 0) {
        return <GraphEmptyState />;
    }

    return (
        // position relative: Bezugsrahmen für das Problem-Notiz-Overlay
        // (2026-07-29) — es legt sich über die beiden Kopfzeilen.
        <Stack gap="xs" style={{ position: 'relative', flex: 1, minHeight: 0 }}>
            {/* KEINE KOPFZEILE MEHR (2026-12-01: der Graph nimmt den gesamten vertikalen
                Bereich ein): die Knöpfe schweben oben rechts IN der Ansicht, die
                Prüf-Plakette steht in der Statuszeile unten links. */}
            <LayoutAuditModal
                opened={auditOpen}
                onClose={() => setAuditOpen(false)}
                report={auditReport}
                engine={layout.engine}
                projectName={activeProject?.name}
                suNames={auditSuNames}
                suPositions={auditSuPositions}
                onJumpToSu={jumpToSu}
                onJumpToPoint={jumpToPoint}
            />
            {/* Canvas links, Parameter-Panel als Seitenleiste rechts daneben */}
            <Group align="stretch" wrap="nowrap" gap="sm" style={{ flex: 1, minHeight: 0 }}>
                <Box style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
                    <ZoomableCanvas
                        layout={layout}
                        showArrowheads={renderConfig.showArrowheads}
                        showVirtualFrames={renderConfig.showVirtualFrames !== false}
                        showPortDots={renderConfig.showPortDots}
                        crossingStyle={renderConfig.crossingStyle}
                        contemporaryStyle={renderConfig.contemporaryStyle}
                        periodBandStyle={renderConfig.periodBandStyle}
                        edgeTone={renderConfig.edgeTone ?? DEFAULT_RENDER_CONFIG.edgeTone}
                        focusNodeId={focusSuId}
                        focusGroupId={requestedGroupId}
                        focusPeriodId={requestedPeriodId}
                        focusSeq={focusReq.seq}
                        flyRequest={flyRequest}
                        recomputeSeq={recomputeSeq}
                        pendingMarks={pending.marks}
                        projectId={projectId}
                        contentKey={contentKey}
                        persistedImage={persistedImage}
                        inspectorSlot={showInspector ? selectionSlot : null}
                        actionsSlot={showInspector && !multiSelection ? actionsSlot : null}
                        onMultiSelection={setMultiSelection}
                        onCloseInspector={() => setShowInspector(false)}
                    />
                    {/* Deckender Grund: der aktive Inspektor-Knopf (`light`) wäre über dem Graphen sonst durchscheinend. */}
                    <Group gap="xs" wrap="nowrap" style={{ position: 'absolute', top: 8, right: 8, zIndex: 6, padding: 3, borderRadius: 'var(--mantine-radius-default)', background: 'var(--mantine-color-body)' }}>
                        <Button
                            variant={showInspector ? 'light' : 'default'}
                            onClick={() => setShowInspector(!showInspector)}
                        >
                            {t('common:inspector.toggle')}
                        </Button>
                        {/* Offene Panel-Änderungen werden erst mit „Neu berechnen" wirksam — der Knopf
                            zeigt an, wie viele warten. Bei großen Graphen gilt dasselbe für
                            Daten-Änderungen (stale). „Parameter" sitzt im Aufklapp-Pfeil. */}
                        <RecomputeSplit
                            label={pendingKeys.size > 0
                                ? t('header.recomputeChanged', { n: pendingKeys.size })
                                : cancelled ? t('header.recomputeCancelled')
                                : stale ? t('header.recomputeStale')
                                : t('header.recompute')}
                            highlight={needsRecompute}
                            loading={loading}
                            onRecompute={recompute}
                            paramsOpen={showConfig}
                            onToggleParams={() => setShowConfig(v => !v)}
                            pendingLines={pending.lines}
                            pendingTotal={pending.total}
                            pendingUnnamed={pending.unnamed}
                        />
                    </Group>
                    {/* Statuszeile unten links. KREUZUNGEN und DAUER als eigene, gut
                        lesbare Marken vorweg (2026-11-19: sollen im Graphen
                        sichtbar sein — vorher gingen beide in der blassen Zeile unter). */}
                    <Group
                        gap={6}
                        wrap="nowrap"
                        style={{
                            position: 'absolute',
                            left: 10,
                            bottom: 10,
                            zIndex: 4,
                            maxWidth: 'calc(100% - 280px)',
                            padding: '3px 8px',
                            borderRadius: 'var(--mantine-radius-default)',
                            background: 'color-mix(in srgb, var(--mantine-color-body) 85%, transparent)',
                            pointerEvents: 'none',
                        }}
                    >
                    {/* Prüf-Plakette (grün/orange/rot, Klick öffnet den Prüfbericht) — seit 2026-12-01 hier
                        statt in einer Kopfzeile. Die Zeile selbst lässt Klicks durch, die Plakette nicht. */}
                    <Box style={{ pointerEvents: 'auto', flexShrink: 0, display: 'flex' }}>
                        <AuditStatusBadge
                            report={auditReport}
                            pending={auditPending}
                            error={auditError}
                            onRetry={retryAudit}
                            engineViolations={engineViolations}
                            engineWarnings={engineWarnings}
                            onClick={openAudit}
                        />
                    </Box>
                    {/* Kreuzungen (`stats.crossPts`) und Dauer als schlichter Text, nicht
                        fett, keine farbige Marke (2026-11-19). */}
                    {typeof layout.engine?.stats?.crossPts === 'number' && (
                        <Text size="xs" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
                            {t('header.crossingsBadge', { n: formatNumber(layout.engine.stats.crossPts) })}
                        </Text>
                    )}
                    {/* Laufzeit des gezeigten Layouts (2026-09-15) */}
                    {durationMs !== null && (
                        <Text size="xs" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
                            {t('header.durationBadge', { duration: formatDuration(durationMs) })}
                        </Text>
                    )}
                    <Text size="xs" c="dimmed" truncate>
                    {t('header.stats', { nodes: layout.nodes.length, edges: layout.edges.length })}
                    {loading && t('header.recomputing')}
                    {!loading && cancelled && t('header.cancelledShowingPrevious')}
                    {!loading && !cancelled && stale && t('header.staleHint', { max: AUTO_RELAYOUT_MAX_NODES })}
                    </Text>
                    </Group>
                    {/* Re-Layout-Fortschritt: alter Graph bleibt sichtbar
                        (Engine im Worker), das Overlay zeigt Phasen,
                        Teilschritt, Laufzeit und Restdauer-Schätzung
                        (LayoutProgress.tsx, eigener Fortschritts-Store). */}
                    {loading && (
                        <Box
                            style={{
                                position: 'absolute',
                                top: 12,
                                left: '50%',
                                transform: 'translateX(-50%)',
                                zIndex: 10,
                                background: 'var(--mantine-color-body)',
                                border: '1px solid var(--mantine-color-default-border)',
                                borderRadius: 'var(--mantine-radius-default)',
                                padding: '10px 18px',
                                boxShadow: 'var(--mantine-shadow-md)',
                            }}
                        >
                            <LayoutProgress />
                        </Box>
                    )}
                </Box>
                {showInspector && !multiSelection && <SuInspector view="graph" width={INSPECTOR_W} onClose={() => setShowInspector(false)} actionsSlot={setActionsSlot} />}
                {showInspector && (
                    <div
                        ref={setSelectionSlot}
                        style={{ display: multiSelection ? 'flex' : 'none', width: INSPECTOR_W, flexShrink: 0, minHeight: 0 }}
                    />
                )}
                {showConfig && (
                    <Box style={{ width: INSPECTOR_W, flexShrink: 0, overflowY: 'auto' }}>
                        <OptionsPanel
                            render={renderConfig}
                            onRenderChange={setRenderConfig}
                            layoutOptions={layoutOptions}
                            onLayoutOptionsChange={setLayoutOptions}
                            pendingKeys={pendingKeys}
                            hasPeriods={periods.some(p => p.members.length > 0)}
                        />
                    </Box>
                )}
            </Group>
        </Stack>
    );
}

/** Laufzeit kurz: „0,8 s", „12 s", „5:38 min". */
function formatDuration(ms: number): string {
    const s = ms / 1000;
    if (s < 10) return i18n.t('graph:duration.seconds', { n: formatNumber(s, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
    if (s < 60) return i18n.t('graph:duration.seconds', { n: formatNumber(Math.round(s)) });
    const m = Math.floor(s / 60), r = Math.round(s - m * 60);
    return i18n.t('graph:duration.minutes', { n: `${m}:${String(r).padStart(2, '0')}` });
}

const INITIAL_PADDING = 16;
const ZOOM_STEP = 1.1;
/** Absolute Untergrenze — greift nur, falls der Fit-Zoom noch kleiner wäre. */
const MIN_ZOOM_FLOOR = 0.02;
const MAX_ZOOM = 10;
/** Dauer der „Gehe zu"-Flug-Animation (ms) — gemeinsamer Bewegungsstil. */
const FLY_MS = MOTION_MS.slow;
/**
 * Seitliche Einrückung je Schachtelungsstufe der Perioden-Bänder
 * (2026-07-29). Klein halten: die Bänder tragen keine
 * Aussage über x — die Einrückung dient allein dazu, den Umriss der
 * Mutter-Periode neben ihren Phasen sichtbar zu lassen.
 */
const BAND_INSET = 10;
/**
 * Beschriftungs-Streifen LINKS NEBEN den Bändern (2026-07-29).
 * Der Name steht in einem eigenen kleinen Rahmen
 * außerhalb des Bandes — im Band selbst lag er über der Zeichnung und
 * konkurrierte mit Knoten und Kanten.
 *
 * Die Kästchen liegen bei NEGATIVEN x. Damit sie nicht am linken Rand
 * abgeschnitten werden, rechnen der Start-Ausschnitt und die
 * Zoom-Untergrenze diesen Streifen mit ein (`bandLabelGutter`).
 */
const BAND_LABEL_W = 36;
/** Abstand Kästchen ↔ Bandkante. */
const BAND_LABEL_GAP = 6;

/**
 * Zoom-Untergrenze: so weit herauszoomen, dass der GANZE Graph in den
 * Container passt (mit etwas Luft: ×0,9) — aber nicht viel weiter. Kleine
 * Graphen: nie unter 100 % (schon alles sichtbar).
 *
 * Bewusst auf MODUL-Ebene und nicht als Hook: außer dem Wheel-Zoom und den
 * Flügen braucht sie auch der Rechtstasten-Zoom, dessen Handler weiter oben
 * im Komponenten-Körper steht — ein Zugriff auf ein später deklariertes
 * useCallback wäre eine Referenz in die temporale Todzone.
 */
function fitMinZoom(
    container: HTMLDivElement | null,
    layout: HarrisLayout,
    /** Beschriftungs-Streifen links — gehört zum Bild, sonst schneidet
     *  „ganzer Graph sichtbar" die Perioden-Namen ab. */
    leftGutter: number,
): number {
    const rect = container?.getBoundingClientRect();
    if (!rect || layout.width <= 0 || layout.height <= 0) return MIN_ZOOM_FLOOR;
    const fit = Math.min(
        rect.width / (layout.width + leftGutter + 2 * INITIAL_PADDING),
        rect.height / (layout.height + 2 * INITIAL_PADDING),
    );
    return Math.max(MIN_ZOOM_FLOOR, Math.min(1, fit * 0.9));
}

/** Breite des Beschriftungs-Streifens links des Graphen (0 = keine Bänder). */
function bandLabelGutter(layout: HarrisLayout): number {
    let maxDepth = -1;
    for (const b of layout.periodBands) {
        if (b.kind === 'period') maxDepth = Math.max(maxDepth, b.depth);
    }
    if (maxDepth < 0) return 0;
    // Das oberste Band greift am weitesten nach links, sein Kästchen also auch.
    return maxDepth * BAND_INSET + BAND_LABEL_GAP + BAND_LABEL_W;
}
interface NodeMenuState {
    x: number;
    y: number;
    /** Knoten, auf dem das Menü geöffnet wurde — null beim Rechtsklick auf
     *  die freie Fläche bei bestehender Markierung (2026-11-07): dann gilt
     *  das Menü für die GESAMTE Markierung und zeigt keine Einzel-Info. */
    node: PlacedNode | null;
    /** Rechtsklick auf einen Gruppen-Rahmen (2026-11-07): Gruppen-Kopf
     *  (Mitglieder, Minigraph, Export, Editor) über den Markierungs-Aktionen. */
    group?: { id: string; name: string };
}

// Zoom/Pan überlebt den Unmount (Tab-Wechsel) — Modul-Singleton wie die Config.
const persistedView = { scale: 1, tx: INITIAL_PADDING, ty: INITIAL_PADDING };
/** Anker der Kamerafahrt nach „Neu berechnen": Knoten, die vorher relevant waren. */
let recomputeAnchor: { baseLayout: HarrisLayout; ids: string[] } | null = null;
/** Abonnenten der Live-Ansicht (Minikarte, 2026-11-17) — ohne React-Render je Frame. */
const viewListeners = new Set<() => void>();
function notifyView() { for (const fn of viewListeners) fn(); }
const subscribeView = (fn: () => void) => { viewListeners.add(fn); return () => { viewListeners.delete(fn); }; };
const getPersistedView = () => persistedView;

/** Bild des zuletzt gezeigten Layouts je Inhalts-Schlüssel (überlebt Tab-Wechsel). */
const imageMemo = new Map<string, PersistedImage>();
/** Zeichen-Version des Graph-Bildes — erhöhen, wenn sich die Zeichnung ändert (gespeicherte Bilder verfallen). */
const GRAPH_IMAGE_VERSION = 6; // 6: Rahmen-Linien und Beschriftungen über den Kanten (2026-11-18)
/** Schrift des Graph-Bildes — Auswahl-Knoten darüber müssen gleich aussehen. */
const GRAPH_IMAGE_FONT = SVG_FONT;

/** CSS-Transform der Welt-Ebene (Ursprung oben links, s. `previewView`). */
function viewTransform(v: { scale: number; tx: number; ty: number }): string {
    return `translate(${v.tx}px, ${v.ty}px) scale(${v.scale})`;
}


/**
 * Dauer des Kurz-Highlights (2026-08-01): ~35 % voll sichtbar, danach
 * weiches Ausfaden — Keyframes `hmaFlashFade` in den SVG-defs.
 * 2026-08-01 nachm. von 1600 auf 2800 ms verlängert.
 */
const FLASH_MS = 2800;

/**
 * Modulweiter Cache des Prüfberichts je Layout (2026-09-16): der Bericht
 * gehört zum Layout-Objekt UND zu den Daten, aus denen es gerechnet wurde
 * (`layoutData`, Referenzen). Überlebt den Unmount wie der Layout-Cache —
 * Tab-Wechsel und Öffnen des Modals rechnen nicht neu.
 */
const auditCache = new WeakMap<HarrisLayout, { key: readonly unknown[]; report: AuditReport }>();
/** Bericht nach `auditKey` (nur der des zuletzt geprüften Layouts) — überlebt neue Layout-Objekte gleichen Inhalts. */
const auditMemo = new Map<string, AuditReport>();
const auditDataKey = (a: AuditWorkerArgs): readonly unknown[] => [a.sus, a.edges, a.groups, a.periods, a.sameAs, a.contemporary];
function readAuditCache(a: AuditWorkerArgs): AuditReport | null {
    const hit = auditCache.get(a.layout);
    if (!hit) return null;
    const key = auditDataKey(a);
    return hit.key.every((v, i) => v === key[i]) ? hit.report : null;
}
function writeAuditCache(a: AuditWorkerArgs, report: AuditReport): void {
    auditCache.set(a.layout, { key: auditDataKey(a), report });
}

/**
 * Kurzstatus der Prüfung in der Kopfzeile (2026-09-16: Verstöße
 * oberhalb des Graphen einsehbar, ohne den Prüfbericht zu öffnen).
 * Rot bei TABU- oder Engine-Verstößen, orange bei REGEL, grün sonst;
 * Klick öffnet den Bericht.
 */
/**
 * „Neu berechnen" + Aufklapp-Pfeil mit „Parameter" (2026-12-01: der Parameter-Knopf
 * sitzt im Knopf „Neu berechnen").
 */
function RecomputeSplit({ label, highlight, loading = false, onRecompute, paramsOpen, onToggleParams, pendingLines, pendingTotal, pendingUnnamed }: {
    /** Noch nicht gerenderte Änderungen (Zeilen, gedeckelt) und ihre Gesamtzahl. */
    pendingLines: string[];
    pendingTotal: number;
    /** Daten geändert, ohne dass sich eine einzelne Änderung benennen lässt. */
    pendingUnnamed: boolean;
    label: string;
    /** Orange: es gibt etwas neu zu rechnen. */
    highlight: boolean;
    loading?: boolean;
    onRecompute: () => void;
    paramsOpen: boolean;
    onToggleParams: () => void;
}) {
    const { t } = useTranslation('graph');
    return (
        <Button.Group>
            <Button
                variant={highlight ? 'filled' : 'default'}
                color={highlight ? 'orange' : undefined}
                leftSection={<IconRefresh size={14} />}
                onClick={onRecompute}
                loading={loading}
            >
                {label}
            </Button>
            <Menu position="bottom-end" withArrow>
                <Menu.Target>
                    <Button
                        variant={paramsOpen ? 'light' : highlight ? 'filled' : 'default'}
                        color={highlight && !paramsOpen ? 'orange' : undefined}
                        px={6}
                        aria-label={t('header.parameters')}
                    >
                        <IconChevronDown size={14} />
                    </Button>
                </Menu.Target>
                <Menu.Dropdown>
                    <Menu.Item leftSection={<IconAdjustments size={14} />} onClick={onToggleParams}>
                        {t('header.parameters')}
                    </Menu.Item>
                    {/* Was „Neu berechnen" übernehmen würde (2026-12-01) — dieselben Änderungen
                        sind im Graphen orange markiert. */}
                    {(pendingTotal > 0 || pendingUnnamed) && (
                        <>
                            <Menu.Divider />
                            <Menu.Label>{t('pending.title', { n: pendingTotal })}</Menu.Label>
                            <ScrollArea.Autosize mah={320} type="auto">
                                <Stack gap={2} px="sm" pb={6} maw={340}>
                                    {pendingUnnamed && <Text size="xs">{t('pending.unnamed')}</Text>}
                                    {pendingLines.map((line, i) => (
                                        <Text key={i} size="xs" style={{ overflowWrap: 'anywhere' }}>
                                            <Text span c="orange" fw={700}>● </Text>{line}
                                        </Text>
                                    ))}
                                    {pendingTotal > pendingLines.length && (
                                        <Text size="xs" c="dimmed">{t('pending.more', { n: pendingTotal - pendingLines.length })}</Text>
                                    )}
                                </Stack>
                            </ScrollArea.Autosize>
                        </>
                    )}
                </Menu.Dropdown>
            </Menu>
        </Button.Group>
    );
}

function AuditStatusBadge({ report, pending, error, onRetry, engineViolations, engineWarnings = 0, onClick }: {
    report: AuditReport | null;
    pending: boolean;
    /** Meldung einer ausgefallenen Prüfung (Modul nicht ladbar o. Ä.); Klick wiederholt sie. */
    error?: string | null;
    onRetry?: () => void;
    engineViolations: number;
    /** Warnungen der Engine (layer-engine ≥ 3.15.0, R12): orange wie REGEL, nie rot. */
    engineWarnings?: number;
    onClick: () => void;
}) {
    const { t } = useTranslation('graph');
    if (error) {
        return (
            <Tooltip label={error} withArrow multiline maw={360}>
                <Button size="compact-xs" variant="filled" color="orange" onClick={onRetry}>
                    {t('audit.failed')}
                </Button>
            </Tooltip>
        );
    }
    if (pending || !report) {
        return <Button size="compact-xs" variant="default" disabled>{t('audit.checking')}</Button>;
    }
    const { tabu, regel, hinweis } = report.counts;
    const color = tabu > 0 || engineViolations > 0 ? 'red' : regel > 0 || engineWarnings > 0 ? 'orange' : 'green';
    const parts: string[] = [];
    if (tabu > 0) parts.push(t('audit.errors', { n: tabu }));
    if (regel > 0) parts.push(t('audit.rules', { n: regel }));
    if (engineViolations > 0) parts.push(t('audit.engine', { n: engineViolations }));
    if (engineWarnings > 0) parts.push(t('audit.engineWarnings', { n: engineWarnings }));
    if (parts.length === 0) parts.push(t('audit.none'));
    if (hinweis > 0) parts.push(t('audit.notes', { n: hinweis }));
    return (
        <Tooltip label={t('audit.open')} withArrow>
            {/* Knopf-Form wie alle anderen (2026-12-01: Formen angeglichen) — vorher eine Pillen-Plakette. */}
            <Button size="compact-xs" variant="filled" color={color} onClick={onClick}>
                {parts.join(' · ')}
            </Button>
        </Tooltip>
    );
}

/**
 * Klartext-Grund für eine abgelehnte Kante — identisch zur Meldung im
 * Relationen-Screen (Zyklus mit Namens-Pfad, Dublette, gleiche Einheit).
 */
// ── PORT-GRIFFE (2026-11-18: nicht die vertikale Richtung der
// gezogenen Strecke entscheidet, sondern von wo am Knoten weggezogen und wo beim
// anderen Knoten angekommen wird — oben oder unten; beim Überfahren hervorgehoben,
// auch wenn Port-Punkte fürs Rendering ausgeschaltet sind). Je Knoten zwei
// Griffe, oben und unten mittig (Welt-Koordinaten). Unten weggezogen = die SU
// liegt ÜBER dem Ziel (jünger) und dockt an dessen OBEREM Port an; oben
// weggezogen = liegt darunter, dockt am UNTEREN Port an. Die Lage der Knoten
// im Bild spielt keine Rolle.
type PortSide = 'top' | 'bottom';
const PORT_R = 4;
/** Höchstens so viele Leinen/Griffe beim Mehrfach-Ziehen (wie die Leinen der Gruppen-Ablage). */
const MULTI_DRAG_MAX = 60;
/** Zustand einer gezogenen Kante: noch nicht geprüft · anlegbar · transitiv redundant · abgelehnt. */
type RelLineStatus = 'idle' | 'ok' | 'redundant' | 'invalid';
// Ablage-Zone „Neue Gruppe" (2026-11-28): feste Stelle unten mittig in der
// Ansicht (Container-Koordinaten), außerhalb des Rand-Rollens (40 px).
const NEW_ZONE_W = 250;
const NEW_ZONE_H = 72;
const NEW_ZONE_BOTTOM = 60;
const NO_DROP_PLAN: GroupDropPlan = { kind: 'none', targetId: null, moves: [], attach: [], detach: [], sourceIds: [] };
function portPoint(n: PlacedNode, side: PortSide): { x: number; y: number } {
    return { x: n.x + n.width / 2, y: side === 'top' ? n.y : n.y + n.height };
}
/** Fangradius in Welt-Einheiten: mindestens ~10 Bildschirm-Pixel. */
function portTolerance(scale: number): number {
    return Math.max(PORT_R + 3, 10 / scale);
}
/** Port unter dem Zeiger (nächster innerhalb des Fangradius) oder null. */
function portAtPoint(nodes: PlacedNode[], wx: number, wy: number, scale: number): { node: PlacedNode; side: PortSide } | null {
    const tol = portTolerance(scale);
    let best: { node: PlacedNode; side: PortSide; d: number } | null = null;
    for (const n of nodes) {
        if (wx < n.x - tol || wx > n.x + n.width + tol || wy < n.y - tol || wy > n.y + n.height + tol) continue;
        for (const side of ['top', 'bottom'] as const) {
            const p = portPoint(n, side);
            const d = Math.hypot(wx - p.x, wy - p.y);
            if (d <= tol && (!best || d < best.d)) best = { node: n, side, d };
        }
    }
    return best ? { node: best.node, side: best.side } : null;
}

function ZoomableCanvas({
    layout,
    showArrowheads,
    showVirtualFrames,
    showPortDots,
    crossingStyle,
    periodBandStyle,
    contemporaryStyle,
    edgeTone,
    focusNodeId,
    focusGroupId,
    focusPeriodId,
    focusSeq,
    flyRequest,
    recomputeSeq,
    pendingMarks: pendingMarkList,
    projectId,
    contentKey,
    persistedImage,
    inspectorSlot,
    actionsSlot,
    onMultiSelection,
    onCloseInspector,
}: {
    layout: HarrisLayout;
    /** Tab „Aktionen" des SU-Inspektors (null = nicht sichtbar). */
    actionsSlot: HTMLElement | null;
    /** Platz in der rechten Spalte für den Auswahl-Inspektor (null = Inspektor zu). */
    inspectorSlot: HTMLElement | null;
    /** Meldet, ob mehr als EIN Knoten bzw. Kanten markiert sind (dann zeigt die Spalte den Auswahl-Inspektor). */
    onMultiSelection: (multi: boolean) => void;
    onCloseInspector: () => void;
    /** Aktives Projekt (Ablage des Graph-Bildes). */
    projectId: string | null;
    /** Inhalts-Schlüssel des Layouts (useHarrisLayout › contentKey). */
    contentKey: string | null;
    /** Mit dem Layout aus IndexedDB geladenes Bild (sonst null). */
    persistedImage: PersistedImage | null;
    /** Grauwert der Kanten 0–100 (RenderConfig.edgeTone). */
    edgeTone: number;
    /** Zeitgleich-Verbinder bei exklusiver Zeile (zg 'cell'). */
    contemporaryStyle: RenderConfig['contemporaryStyle'];
    /** Pfeilspitzen an den Ziel-Enden zeichnen. */
    showArrowheads: boolean;
    /** Virtuelle Gruppen als blassen Rahmen zeichnen (RenderConfig.showVirtualFrames). */
    showVirtualFrames: boolean;
    /** Punkt am Schnittpunkt Kante/Knotenrand (Anschluss-Ports). */
    showPortDots: boolean;
    /** Kreuzungs-Darstellung: 'ARCS' | 'GAPS' | 'DOTS' | 'NONE'. */
    crossingStyle: string;
    /** Perioden-/Phasen-Bänder: 'FILL' (eingefärbt) | 'OUTLINE' (nur Rahmen). */
    periodBandStyle: string;
    /** SU zentrieren + hervorheben (aus ?su=, z. B. „Im Graph anzeigen"). */
    focusNodeId: string | null;
    /** Gruppe anfliegen (aus ?group=, „Im Graph anzeigen" im Gruppen-Editor). */
    focusGroupId: string | null;
    /** Perioden-/Phasen-Band anfliegen (aus ?period=, Perioden-Editor). */
    focusPeriodId: string | null;
    /** Zähler der Flug-Wünsche (?group=/?period=), s. GraphView. */
    focusSeq: number;
    /**
     * Imperativer Flug-Wunsch aus dem PRÜFBERICHT (2026-07-31): Klick auf
     * einen betroffenen Knoten schließt das Modal und fliegt hin. `seq`
     * zählt hoch, damit derselbe Knoten mehrfach angeflogen werden kann.
     * Alternativ ein PUNKT in Welt-Koordinaten (2026-08-02 — klickbare
     * Koordinaten-Angaben im Bericht): Flug dorthin + Punkt-Highlight.
     */
    flyRequest: { id?: string; pt?: { x: number; y: number }; path?: { x: number; y: number }[]; seq: number } | null;
    /** Zählt bei jedem „Neu berechnen" hoch (Kamerafahrt danach). */
    recomputeSeq: number;
    /** Noch nicht gerenderte Änderungen als Markierungen in Layout-Koordinaten. */
    pendingMarks: PendingMark[];
}) {
    const { t } = useTranslation(['graph', 'common']);
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    const containerRef = useRef<HTMLDivElement>(null);
    // Gleit-Übergang zwischen Layouts (2026-11-17, UX Punkt 1).
    const { morph, fadeKey } = useNodeMorph(layout);

    // Domain-Daten fürs Node-Kontextmenü (Nachbarn/Periode/Gruppen).
    // Bewusst die Store-Edges (inkl. redundanter) — das Menü zeigt die
    // fachliche Wahrheit, nicht die gefilterte Layout-Sicht.
    const domainEdges = useAppSelector(selectEdges);
    const allSus = useAppSelector(selectAllSus);
    const allPeriods = useAppSelector(selectAllPeriods);
    // Perioden-Baum (Phasen, 2026-07-27) — für die eingerückte Auswahl
    // im Knoten-Menü und die Beschriftung der Bänder.
    const periodChronology = useAppSelector(selectPeriodChronology);
    const allGroups = useAppSelector(selectAllGroups);
    const groupPhases = useAppSelector(selectAllGroupPhases);
    // Gleichsetzungen/Zeitgleichheiten fürs Knoten-Menü (2026-07-29):
    // gleichgesetzte SUs haben im Graphen keine eigene Box, zeitgleiche nur
    // eine dünne Verbindungslinie — beides gehört in die Info-Karte.
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);

    // Breite des Beschriftungs-Streifens links der Bänder (2026-07-29): die
    // Kästchen liegen bei negativem x und wären sonst außerhalb des
    // Start-Ausschnitts.
    const leftGutter = useMemo(() => bandLabelGutter(layout), [layout]);

    // ANSICHT (Zoom/Pan) — seit 2026-09-19 zweistufig (ein großer Graph war
    // kaum bewegbar, im Snapshot-HTML ging es schnell). Vorher setzte jedes
    // mousemove/wheel React-State und renderte die ganze GraphView samt aller
    // Knoten/Striche neu, dazu malte der Browser das SVG je Frame neu.
    // Jetzt: `persistedView` ist die LIVE-Ansicht; während einer Geste
    // schreibt `previewView` nur sie + den CSS-Transform der Welt-Ebene
    // (eigene Compositing-Ebene, `will-change: transform` — der Browser
    // verschiebt/skaliert die fertige Rasterung wie ein Bild, ohne neu zu
    // malen). React-State (`view`) folgt erst am Gesten-Ende bzw. 150 ms nach
    // dem letzten Scrollrad-Schritt (`commitView`). Der State steuert nur
    // noch die Zoom-Anzeige und den Transform beim Rendern.
    const [view, setViewState] = useState(() => {
        // Beim ERSTEN Aufbau (unverschobene Ansicht) den Streifen mit
        // einblenden; eine gemerkte Verschiebung bleibt unangetastet.
        if (persistedView.tx === INITIAL_PADDING) persistedView.tx = INITIAL_PADDING + leftGutter;
        return { ...persistedView };
    });
    const { scale } = view;
    const worldLayerRef = useRef<HTMLDivElement>(null);
    /**
     * BILD-EBENE (2026-11-30): das gezeichnete Graph-Bild liegt in einer EIGENEN
     * Ebene unter der Welt-Ebene, mit demselben Transform. Die Welt-Ebene löst
     * nach jedem Zoom kurz ihr `will-change` auf (Schärfe des SVG darüber) —
     * die Leinwände des Bilds sollen diesen Umbau nicht mitmachen (sonst
     * blitzen beim Zoomen Graph-Fragmente auf).
     */
    const rasterLayerRef = useRef<HTMLDivElement>(null);
    const commitTimerRef = useRef<number | null>(null);
    /** Maßstab, in dem die Welt-Ebene zuletzt scharf gerastert wurde. */
    const rasterScaleRef = useRef(view.scale);
    const commitView = useCallback((v: { scale: number; tx: number; ty: number }) => {
        if (commitTimerRef.current !== null) {
            window.clearTimeout(commitTimerRef.current);
            commitTimerRef.current = null;
        }
        persistedView.scale = v.scale;
        persistedView.tx = v.tx;
        persistedView.ty = v.ty;
        setViewState({ scale: v.scale, tx: v.tx, ty: v.ty });
        notifyView();
    }, []);
    const previewView = useCallback((v: { scale: number; tx: number; ty: number }, commitAfterMs?: number) => {
        persistedView.scale = v.scale;
        persistedView.tx = v.tx;
        persistedView.ty = v.ty;
        const transform = viewTransform(v);
        if (worldLayerRef.current) worldLayerRef.current.style.transform = transform;
        if (rasterLayerRef.current) rasterLayerRef.current.style.transform = transform;
        notifyView();
        if (commitAfterMs !== undefined) {
            if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
            commitTimerRef.current = window.setTimeout(() => {
                commitTimerRef.current = null;
                commitView(persistedView);
            }, commitAfterMs);
        }
    }, [commitView]);
    useEffect(() => () => {
        if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    }, []);
    // SCHÄRFE nach dem Zoomen: eine will-change-Ebene behält den Raster-
    // Maßstab, mit dem sie angelegt wurde (hineingezoomt wirkt sie sonst
    // unscharf). Nach einem übernommenen Zoom die Ebene kurz auflösen und
    // neu anlegen — EIN Neu-Malen je Zoom-Geste, nicht je Frame.
    useEffect(() => {
        const el = worldLayerRef.current;
        if (!el || rasterScaleRef.current === scale) return;
        rasterScaleRef.current = scale;
        el.style.willChange = 'auto';
        let raf2 = 0;
        const raf1 = requestAnimationFrame(() => {
            raf2 = requestAnimationFrame(() => { el.style.willChange = 'transform'; });
        });
        return () => {
            cancelAnimationFrame(raf1);
            cancelAnimationFrame(raf2);
            el.style.willChange = 'transform';
        };
    }, [scale]);
    const [menu, setMenu] = useState<NodeMenuState | null>(null);
    // AUSWAHL (seit 2026-11-30): ein Klick auf Knoten, Kante, Gruppen-
    // Rahmen oder Gruppenphase ERSETZT die Auswahl. Mehrfachauswahl nur mit
    // gedrückter Shift-Taste (Klick nimmt dazu/heraus) oder per Kästchen.
    // Die Kanten ALLER ausgewählten SUs werden hervorgehoben; Rechtsklick
    // ordnet die Auswahl zu. Hintergrund-Klick/Escape hebt die Auswahl auf.
    // (2026-07-25 bis 2026-11-30: jeder Klick nahm additiv auf.)
    const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
    /** Markierte KANTEN (Layout-Kanten-Ids) — anklickbar seit 2026-11-30. */
    const [selectedEdgeIds, setSelectedEdgeIds] = useState<Set<string>>(() => new Set());
    /** Zeiger über einer Kante (nur für den Cursor). */
    const [hoverEdge, setHoverEdge] = useState(false);
    // SU-INSPEKTOR (2026-11-16): genau EIN gewählter Knoten wird die global
    // gewählte SU; umgekehrt wählt ein Wechsel im Inspektor (Klick auf eine
    // verknüpfte SU, SU-Wähler) den Knoten hier — nur Wechsel NACH dem Mount.
    // SEIT 2026-12-01 fliegt die
    // Ansicht dabei zum Knoten; ein Klick im Graphen selbst löst keinen Flug aus
    // (der Knoten ist dann schon die Auswahl). Gleichgesetzte ohne eigenen Knoten:
    // Flug zum Knoten ihrer Klasse, OHNE die Auswahl zu ändern (sonst spränge der
    // Inspektor auf den Vertreter).
    const currentSuId = useCurrentSuId();
    const [inspectorFly, setInspectorFly] = useState<{ id: string; seq: number } | null>(null);
    useEffect(() => {
        if (selectedIds.size !== 1) return;
        const [only] = selectedIds;
        setCurrentSuId(only);
    }, [selectedIds]);
    const [prevCurrentSuId, setPrevCurrentSuId] = useState(currentSuId);
    if (currentSuId !== prevCurrentSuId) {
        setPrevCurrentSuId(currentSuId);
        if (currentSuId
            && !isCurrentSuAuto()
            && !(selectedIds.size === 1 && selectedIds.has(currentSuId))) {
            if (layout.nodes.some(n => n.id === currentSuId)) {
                setSelectedIds(new Set([currentSuId]));
                if (selectedEdgeIds.size > 0) setSelectedEdgeIds(new Set());
                setInspectorFly(f => ({ id: currentSuId, seq: (f?.seq ?? 0) + 1 }));
            } else {
                const repId = buildSameAsRep(sameAsPairs, allSus.map(x => x.id)).get(currentSuId);
                if (repId && !selectedIds.has(repId) && layout.nodes.some(n => n.id === repId)) {
                    setInspectorFly(f => ({ id: repId, seq: (f?.seq ?? 0) + 1 }));
                }
            }
        }
    }
    // Nachbarschafts-Stufen fürs Kanten-Highlight: 1 = direkte Nachbarn.
    // Strg+Scrollrad erhöht/senkt die Stufe bei aktiver Auswahl (normales
    // Scrollrad zoomt wie immer); leere Auswahl setzt auf 1 zurück.
    const [highlightDepth, setHighlightDepth] = useState(1);
    // Kästchen-Auswahl (Rubber-Band): Linksklick-Ziehen auf freier Fläche
    // spannt ein Rechteck (Container-Koordinaten); beim Loslassen werden
    // alle vollständig enthaltenen Knoten der Auswahl HINZUGEFÜGT.
    const [rubber, setRubber] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
    /** Knoten unter dem Zeiger (Port-Griffe zeigen) und ggf. der gefasste Port. */
    const [hoverPort, setHoverPort] = useState<{ id: string; side: PortSide | null } | null>(null);
    /** Verschieben läuft (Scrollrad-Taste oder Leertaste + linke Taste; nur für den Cursor). */
    const [panning, setPanning] = useState(false);
    // Rechtsklick auf einen Gruppen-Rahmen bzw. ein Perioden-Band:
    // kleines Navigations-Menü („Gehe zu Gruppen-/Perioden-Editor").
    const [navMenu, setNavMenu] = useState<{
        x: number;
        y: number;
        kind: 'group' | 'period';
        /** Original-Gruppen-id (Split-Teile `<gid>@@<zone>` bereits gestrippt). */
        id: string;
        name: string;
    } | null>(null);
    const [newGroupOpen, setNewGroupOpen] = useState(false);
    // Nachbarschafts-Minigraph (2026-07-29): Ausschnitt um die Ziel-SUs,
    // exportierbar als SVG/PNG. null = geschlossen.
    const [neighborhoodIds, setNeighborhoodIds] = useState<string[] | null>(null);
    // Zeitliche Einordnung zwischen zwei Perioden/Phasen (Schranken).
    const [boundIds, setBoundIds] = useState<string[] | null>(null);
    const [newGroupName, setNewGroupName] = useState('');
    // ZIEHEN MARKIERTER KNOTEN IN/AUS GRUPPEN (2026-11-15): Zeiger in
    // Container-Koordinaten, Zielgruppe unter dem Zeiger (null = außerhalb
    // aller Rahmen), Vorschau-Plan, Neigung der Karte nach der Bewegung.
    const [nodeDrag, setNodeDrag] = useState<{
        x: number;
        y: number;
        tilt: number;
        targetId: string | null;
        plan: GroupDropPlan;
        /** Gezogener Gruppen-Rahmen (Griff = Namensstreifen), sonst Markierung. */
        groupId?: string;
        /** Periode/Phase, die das Ablegen zuweist (2026-11-28), samt ihrem Band; null = keine Änderung. */
        period: PeriodDropPlan | null;
        band: PeriodBand | null;
        /** Zeitgleich-Klassen, denen die Ablage beitritt bzw. die sie verlässt (2026-11-29). */
        cls: ClassDropPlan | null;
        /** Gruppenphase der Ablagestelle bzw. gelöste Gruppenphasen (2026-11-29). */
        phase: PhaseDropPlan | null;
        /** Ablage-Zone „Neue Gruppe": nicht angeboten · sichtbar · Zeiger darüber. */
        zone: 'off' | 'idle' | 'over';
    } | null>(null);
    const [dropConfirm, setDropConfirm] = useState<{ data: GroupDropConfirmData; parts: DropParts } | null>(null);
    // Für den Probelauf der Ablage (dropTrial): der Stand im Moment des Ablegens.
    const appStore = useAppStore();
    /**
     * Rest der Ablage (Gruppenphase, Zeitgleich-Beitritt), der erst NACH der
     * Gruppen-Zuweisung laufen kann — braucht die einen eigenen Dialog
     * (Zwischen-SUs), wartet er hier bis zu dessen Bestätigung.
     */
    const afterGroupRef = useRef<(() => void) | null>(null);
    /** Das Modal legt eine VIRTUELLE Gruppe an (2026-11-06). */
    const [newGroupVirtual, setNewGroupVirtual] = useState(false);
    const [newGroupColor, setNewGroupColor] = useState<string>(GROUP_COLORS[0]);
    // Zwischen-Knoten-Konflikt-Dialog (2026-07-26): planGroupMembers meldet
    // Zwischen-SUs in fremden Gruppen (conflicts) bzw. gebrochene fremde
    // Rahmen (breaks) — Zuweisung erst nach Bestätigung.
    const [assignConfirm, setAssignConfirm] = useState<{
        data: AssignConfirmData;
        groupId: string | null; // null → neue Gruppe anlegen
        newName?: string;
        newColor?: string;
        suIds: string[];
        /** Ganze markierte Gruppen → Untergruppen der neuen Gruppe (2026-11-07). */
        subgroupIds?: string[];
        conflictIds: string[];
    } | null>(null);
    // Nach einer Gruppen-Zuweisung fliegt die Ansicht zur Gruppe — aber erst,
    // wenn das NEUE Layout da ist (prevLayout-Vergleich; das alte Layout
    // bleibt während des Re-Layouts sichtbar).
    const pendingFlyRef = useRef<{ groupId: string; suIds: string[]; prevLayout: HarrisLayout } | null>(null);
    // Laufende „Gehe zu"-Animation (requestAnimationFrame-Handle).
    const flyRef = useRef<number | null>(null);
    const stopFly = useCallback(() => {
        if (flyRef.current === null) return;
        cancelAnimationFrame(flyRef.current);
        flyRef.current = null;
        // Abgebrochener Flug: erreichte Zwischen-Ansicht übernehmen.
        commitView(persistedView);
    }, [commitView]);
    useEffect(() => stopFly, [stopFly]);

    // Infos zur angeklickten SU: direkte jüngere/ältere Nachbarn (Edge-
    // Konvention: from = jünger, to = älter), Periode, Gruppen.
    //
    // GLEICHGESETZTE + ZEITGLEICHE (2026-07-29): Der Knoten ist
    // bei einer Gleichsetzung der REPRÄSENTANT seiner Klasse — die übrigen
    // Mitglieder haben im Graphen gar keine eigene Box und wären sonst
    // nirgends ablesbar. Zeitgleiche Partner hängen an der ganzen Klasse,
    // nicht nur am Repräsentanten, deshalb die Suche über alle Mitglieder.
    const menuInfo = useMemo(() => {
        if (!menu?.node) return null;
        const id = menu.node.id;
        const nameOf = new Map(allSus.map(s => [s.id, s.name]));
        // same-as-Klasse des Knotens (der Knoten selbst ist der Repräsentant).
        const rep = buildSameAsRep(sameAsPairs, allSus.map(s => s.id));
        const repOf = (sid: string) => rep.get(sid) ?? sid;
        const classIds = allSus.map(s => s.id).filter(sid => repOf(sid) === id);
        const inClass = new Set(classIds.length > 0 ? classIds : [id]);
        // Nachbarn als EINHEIT (2026-10-13: bei gleichgesetzten Knoten
        // fehlten Jüngere/Ältere — es zählten nur die Relationen des
        // Repräsentanten): Relationen ALLER Mitglieder, Nachbarn unter dem
        // Namen ihres Knotens im Graphen („2=38"), je Einheit einmal.
        const nodeName = new Map(layout.nodes.map(n => [n.id, n.name]));
        const unitName = (sid: string) => nodeName.get(repOf(sid)) ?? nameOf.get(sid) ?? sid;
        // Nachbarn mit Knoten-Id (2026-10-22: Namen anklickbar → hinfliegen).
        const neighbors = (pick: (e: { from: string; to: string }) => string | null) => {
            const seen = new Set<string>();
            const out: { id: string; name: string }[] = [];
            for (const e of domainEdges) {
                const other = pick(e);
                if (other === null || inClass.has(other)) continue;
                const u = repOf(other);
                if (seen.has(u)) continue;
                seen.add(u);
                out.push({ id: u, name: unitName(other) });
            }
            return out.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
        };
        const younger = neighbors(e => (inClass.has(e.to) ? e.from : null));
        const older = neighbors(e => (inClass.has(e.from) ? e.to : null));
        const period = allPeriods.find(p => p.members.some(m => inClass.has(m))) ?? null;
        const memberGroups = allGroups.filter(g => g.members.some(m => inClass.has(m)));
        const su = allSus.find(s => s.id === id);
        const typed = allSus.find(s => inClass.has(s.id) && s.type) ?? su;
        const youngSu = allSus.find(s => inClass.has(s.id) && s.youngerOrEqualPeriodId);
        const oldSu = allSus.find(s => inClass.has(s.id) && s.olderOrEqualPeriodId);
        const sameAsNames = classIds.filter(sid => sid !== id).map(sid => nameOf.get(sid) ?? sid);
        // Zeitgleich: transitive Klasse über alle Gleichgesetzten hinweg, als Einheiten.
        const contempUnits = new Map<string, string>();
        for (const seed of inClass) {
            for (const partner of contemporaryClassOf(contemporaryPairs, seed)) {
                if (!inClass.has(partner)) contempUnits.set(repOf(partner), unitName(partner));
            }
        }
        const contemporaryNames = [...contempUnits.values()].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
        const pName = (pid?: string) =>
            pid ? allPeriods.find(p => p.id === pid)?.name ?? pid : undefined;
        return {
            younger, older, period, memberGroups,
            typeName: typed?.type, subtype: typed?.subtype,
            sameAsNames, contemporaryNames,
            youngerBound: pName(youngSu?.youngerOrEqualPeriodId),
            olderBound: pName(oldSu?.olderOrEqualPeriodId),
            youngerStrict: !!youngSu?.youngerBoundStrict,
            olderStrict: !!oldSu?.olderBoundStrict,
        };
    }, [menu, domainEdges, allSus, allPeriods, allGroups, sameAsPairs, contemporaryPairs, layout]);

    /**
     * Gruppen, aus denen die Ziel-SUs entfernt werden können (2026-07-29).
     * Der Single-Group-Constraint erlaubt je SU höchstens eine Gruppe; bei einer
     * Mehrfach-Auswahl können es mehrere sein, deshalb eine Liste mit der
     * Zahl der betroffenen SUs.
     */
    const removableGroups = useMemo(() => {
        if (!menu) return [];
        const ids = selectedIds.size > 0 ? [...selectedIds] : menu.node ? [menu.node.id] : [];
        return allGroups
            .map(g => ({ group: g, count: ids.filter(id => g.members.includes(id)).length }))
            .filter(x => x.count > 0)
            .sort((a, b) => byGroupName(a.group, b.group));
    }, [menu, selectedIds, allGroups]);

    // Gruppen-Listen im Menü alphabetisch/numerisch (2026-11-07).
    const sortedRealGroups = useMemo(
        () => allGroups.filter(g => !g.virtual).sort(byGroupName),
        [allGroups],
    );
    const sortedVirtualGroups = useMemo(
        () => allGroups.filter(g => g.virtual).sort(byGroupName),
        [allGroups],
    );
    /** Typ, dessen Subtypen im Menü aufgeklappt sind (Akkordeon, 2026-11-07). */
    const [openTypeId, setOpenTypeId] = useState<string | null>(null);

    // Namen der markierten SUs (Auswahl-Fenster + Menü-Kopf, 2026-11-07),
    // numerisch sortiert — aus dem Layout, weil die Knoten bei
    // Gleichsetzungen den Sammelnamen („103=104") tragen.
    const selectedNames = useMemo(() => {
        if (selectedIds.size === 0) return [] as { id: string; name: string }[];
        return layout.nodes
            .filter(n => selectedIds.has(n.id))
            .map(n => ({ id: n.id, name: n.name }))
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    }, [selectedIds, layout]);

    // MARKIERUNG MIT GRUPPEN (2026-11-07: das Auswahl-Fenster zeigt
    // auch die Gruppen): Gruppen, deren Mitglieder (rekursiv)
    // vollständig markiert sind, erscheinen als EIN Eintrag — davon nur die
    // obersten (keine Untergruppe einer ebenfalls vollen Gruppe). Die übrigen
    // markierten Knoten stehen einzeln. Virtuelle Gruppen nur, wenn ihre
    // Rahmen gezeichnet werden.
    const selectionSummary = useMemo(() => {
        const byId = new Map(allGroups.map(g => [g.id, g]));
        // Mitglieder rekursiv (wie groupMemberIds — hier lokal, damit das
        // Memo nur von Daten abhängt).
        const membersOf = (rootId: string): string[] => {
            const out = new Set<string>();
            const stack = [rootId];
            const seen = new Set<string>();
            while (stack.length) {
                const cur = stack.pop()!;
                if (seen.has(cur)) continue;
                seen.add(cur);
                const g = byId.get(cur);
                if (!g) continue;
                for (const id of g.members) out.add(id);
                for (const sub of g.subgroupIds ?? []) stack.push(sub);
            }
            return [...out];
        };
        const full = allGroups.filter(g => {
            if (g.virtual && !showVirtualFrames) return false;
            const ids = membersOf(g.id);
            return ids.length > 0 && ids.every(id => selectedIds.has(id));
        });
        const nested = new Set<string>();
        for (const g of full) {
            const stack = [...(g.subgroupIds ?? [])];
            while (stack.length) {
                const cur = stack.pop()!;
                if (nested.has(cur)) continue;
                nested.add(cur);
                for (const s of byId.get(cur)?.subgroupIds ?? []) stack.push(s);
            }
        }
        const groups = full
            .filter(g => !nested.has(g.id))
            .map(g => ({ id: g.id, name: g.name, color: g.color, virtual: !!g.virtual, memberIds: membersOf(g.id) }))
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        const covered = new Set(groups.flatMap(g => g.memberIds));
        const nodes = selectedNames.filter(n => !covered.has(n.id));
        return { groups, nodes };
    }, [allGroups, selectedIds, selectedNames, showVirtualFrames]);

    // ── AUSWAHL-INSPEKTOR (2026-11-30) ───────────────────────────────────
    /** Markierte Kanten, die es im gezeigten Layout gibt. */
    const selectedEdges = useMemo((): SelectionEdge[] => {
        if (selectedEdgeIds.size === 0) return [];
        const nameOf = new Map(layout.nodes.map(n => [n.id, n.name]));
        return layout.edges
            .filter(e => selectedEdgeIds.has(e.id))
            .map(e => ({ id: e.id, fromId: e.fromId, toId: e.toId, fromName: nameOf.get(e.fromId) ?? e.fromId, toName: nameOf.get(e.toId) ?? e.toId }));
    }, [selectedEdgeIds, layout]);
    /** Ganz markierte Gruppenphasen und Zeitgleich-Klassen (Anzeige im Inspektor). */
    const selectedUnits = useMemo(() => {
        const phases: SelectionUnit[] = [];
        const classes: SelectionUnit[] = [];
        if (selectedIds.size < 2) return { phases, classes };
        for (const p of groupPhases) {
            if (p.members.length === 0 || !p.members.every(id => selectedIds.has(id))) continue;
            const g = allGroups.find(x => x.id === p.groupId);
            phases.push({ id: p.id, label: g ? `${g.name} · ${p.name}` : p.name, color: p.color ?? g?.color, count: p.members.length });
        }
        const nameOf = new Map(layout.nodes.map(n => [n.id, n.name]));
        for (const l of layout.contemporaryLinks ?? []) {
            if (!l.memberIds || l.memberIds.length < 2 || !l.memberIds.every(id => selectedIds.has(id))) continue;
            classes.push({ id: l.id, label: l.memberIds.map(id => nameOf.get(id) ?? id).join(' ~ '), count: l.memberIds.length });
        }
        return { phases, classes };
    }, [selectedIds, groupPhases, allGroups, layout]);
    const multiSelection = selectedNames.length > 1 || selectedEdges.length > 0;
    /** Gruppen, in denen markierte SUs direkt liegen („aus Gruppe entfernen" im Inspektor). */
    const selectionRemovableGroups = useMemo(() => {
        if (selectedIds.size === 0) return [];
        return allGroups
            .map(g => ({ id: g.id, name: g.name, color: g.color, count: g.members.filter(id => selectedIds.has(id)).length }))
            .filter(x => x.count > 0)
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    }, [selectedIds, allGroups]);
    useEffect(() => { onMultiSelection(multiSelection); }, [multiSelection, onMultiSelection]);
    useEffect(() => () => onMultiSelection(false), [onMultiSelection]);

    // Zeichenform + Füllfarbe je SU (Typen-Menü, 2026-07-24; Farben
    // 2026-07-25): 'Deposit'/unbekannt → Rechteck, 'Interface' → Ellipse,
    // eigene Typen nach ihrer Definition; Typ-Farbe tönt die Knoten-Füllung.
    // Für same-as-kollabierte Knoten zählt der Repräsentant (Node-id = SU).
    const suTypeDefs = useAppSelector(selectAllSuTypes);
    // SEIT 2026-08-01 über die GANZE same-as-Klasse aufgelöst (Fehler:
    // das Design eines eigenen Typs wurde im Graph nicht übernommen — weißes
    // Standard-Kästchen): der Layout-Knoten trägt die Id des KLASSEN-
    // Repräsentanten; ein Typ, der einer ANDEREN gleichgesetzten SU der
    // Klasse zugewiesen wurde (z. B. im Relationen-Screen), war vorher am
    // Knoten unsichtbar. Der Repräsentant selbst gewinnt bei Konflikt.
    const nodeShape = useMemo(() => {
        const rep = buildSameAsRep(sameAsPairs, allSus.map(s => s.id));
        const m = new Map<string, SuTypeShape>();
        for (const s of allSus) {
            const shape = shapeOfTypeName(suTypeDefs, s.type, s.subtype);
            if (shape === 'RECT') continue;
            const key = rep.get(s.id) ?? s.id;
            if (s.id === key || !m.has(key)) m.set(key, shape);
        }
        return m;
    }, [allSus, suTypeDefs, sameAsPairs]);
    const nodeFillColor = useMemo(() => {
        const rep = buildSameAsRep(sameAsPairs, allSus.map(s => s.id));
        const m = new Map<string, string>();
        for (const s of allSus) {
            const color = colorOfTypeName(suTypeDefs, s.type, s.subtype);
            if (!color) continue;
            const key = rep.get(s.id) ?? s.id;
            if (s.id === key || !m.has(key)) m.set(key, color);
        }
        return m;
    }, [allSus, suTypeDefs, sameAsPairs]);

    // Virtuelle Gruppen (2026-11-06): blasser Rahmen, nur mit Schalter; Split-
    // Teile `<gid>@@<zone>` über die Basis-Id erkannt.
    const virtualGroupIds = useMemo(() => new Set(allGroups.filter(g => g.virtual).map(g => g.id)), [allGroups]);
    const isVirtualGroup = useCallback((id: string) => virtualGroupIds.has(id.split('@@')[0]), [virtualGroupIds]);

    // Gruppen mit display 'NODE_BORDER': kein Rahmen — die Mitglieds-Knoten
    // tragen ihren Rand in der Gruppenfarbe (first-wins bei Mehrfachfarbe
    // kann nicht auftreten: Single-Group-Constraint).
    const nodeBorderColor = useMemo(() => {
        const m = new Map<string, string>();
        for (const g of allGroups) {
            if ((g.display ?? 'FRAME') !== 'NODE_BORDER' || g.visible === false) continue;
            for (const id of g.members) {
                if (!m.has(id)) m.set(id, g.color);
            }
        }
        return m;
    }, [allGroups]);
    // Umrandungen freier Attribute (2026-10-31): je Knoten die Farben der
    // Definitionen mit „Im Graph", deren Wert an einem Klassen-Mitglied
    // gesetzt ist — nur Darstellung, kein Re-Layout (geht in den Bildschlüssel).
    const attrDefs = useAppSelector(selectAttributeDefs);
    const attrValues = useAppSelector(selectAttributeValues);
    const nodeRings = useMemo(
        () => attributeRings(attrDefs, attrValues, allSus, sameAsPairs),
        [attrDefs, attrValues, allSus, sameAsPairs],
    );
    const { request: requestTypeChange, modal: typeConfirmModal } = useSameAsTypeConfirm();

    // Gehighlightete Umgebung der Auswahl: ZWEI getrennte, GERICHTETE
    // Multi-Source-BFS über die Layout-Kanten bis highlightDepth — eine
    // aufwärts (zu den Jüngeren), eine abwärts (zu den Älteren). So werden
    // nur MONOTONE Ketten hervorgehoben (Vorfahren/Nachfahren der Auswahl);
    // Seitenäste wie „andere Kinder eines erreichten Eltern-Knotens" bleiben
    // draußen (2026-07-25). edgeIds = hervorzuhebende Kanten,
    // nodeDist = erreichte Knoten mit Stufen-Abstand, canGrow = eine weitere
    // Stufe brächte noch neue Kanten (deckelt das Hochschalten).
    const highlight = useMemo(() => {
        if (selectedIds.size === 0) return null;
        // Kanten-Konvention: from = jünger (oben), to = älter (unten).
        const up = new Map<string, { other: string; edgeId: string }[]>();
        const down = new Map<string, { other: string; edgeId: string }[]>();
        const push = (
            m: Map<string, { other: string; edgeId: string }[]>,
            a: string, b: string, edgeId: string,
        ) => {
            let list = m.get(a);
            if (!list) { list = []; m.set(a, list); }
            list.push({ other: b, edgeId });
        };
        for (const e of layout.edges) {
            push(down, e.fromId, e.toId, e.id);
            push(up, e.toId, e.fromId, e.id);
        }
        const nodeDist = new Map<string, number>();
        const edgeIds = new Set<string>();
        let canGrow = false;
        for (const adj of [up, down]) {
            const dist = new Map<string, number>();
            let frontier = [...selectedIds];
            for (const id of frontier) dist.set(id, 0);
            for (let level = 0; level < highlightDepth && frontier.length > 0; level++) {
                const next: string[] = [];
                for (const id of frontier) {
                    for (const { other, edgeId } of adj.get(id) ?? []) {
                        edgeIds.add(edgeId);
                        if (!dist.has(other)) {
                            dist.set(other, level + 1);
                            next.push(other);
                        }
                    }
                }
                frontier = next;
            }
            if (frontier.some(id => (adj.get(id) ?? []).some(n => !edgeIds.has(n.edgeId)))) {
                canGrow = true;
            }
            for (const [id, d] of dist) {
                const prev = nodeDist.get(id);
                if (prev === undefined || d < prev) nodeDist.set(id, d);
            }
        }
        return { edgeIds, nodeDist, canGrow };
    }, [selectedIds, highlightDepth, layout]);

    // Auswahl aufheben setzt auch die Stufen zurück — die nächste Auswahl
    // startet wieder bei den direkten Nachbarn.
    const clearSelection = useCallback(() => {
        setSelectedIds(new Set());
        setSelectedEdgeIds(prev => (prev.size > 0 ? new Set() : prev));
        setHighlightDepth(1);
    }, []);

    /** Auswahl ERSETZEN: nur diese Knoten, keine Kanten. */
    const selectOnly = useCallback((ids: Iterable<string>) => {
        setSelectedIds(new Set(ids));
        setSelectedEdgeIds(prev => (prev.size > 0 ? new Set() : prev));
        setHighlightDepth(1);
    }, []);

    /** Shift-Klick: Knoten dazunehmen — sind schon alle markiert, wieder herausnehmen. */
    const toggleNodes = useCallback((ids: string[]) => {
        if (ids.length === 0) return;
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (ids.every(id => prev.has(id))) for (const id of ids) next.delete(id);
            else for (const id of ids) next.add(id);
            return next;
        });
    }, []);

    /** Klick auf Knoten/Rahmen/Gruppenphase: ersetzt die Auswahl, mit Shift additiv. */
    const pickNodes = useCallback((ids: string[], additive: boolean) => {
        if (additive) toggleNodes(ids);
        else selectOnly(ids);
    }, [toggleNodes, selectOnly]);

    // ── KANTEN ANKLICKEN (2026-11-30)──────────────────────────────
    // Die Kanten stehen im Bild, nicht als SVG-Elemente — getroffen wird
    // geometrisch über die Linienzüge je Kante. Auf einem geteilten Stamm
    // liegen mehrere Kanten übereinander: der Klick wählt sie alle.
    const edgeBoxes = useMemo(
        () => layout.edges.map(e => {
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const p of e.points) {
                if (p.x < x0) x0 = p.x;
                if (p.x > x1) x1 = p.x;
                if (p.y < y0) y0 = p.y;
                if (p.y > y1) y1 = p.y;
            }
            return { x0, y0, x1, y1 };
        }),
        [layout],
    );
    const edgesAtClient = useCallback((clientX: number, clientY: number): string[] => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return [];
        const { scale: s, tx, ty } = persistedView;
        const wx = (clientX - rect.left - tx) / s;
        const wy = (clientY - rect.top - ty) / s;
        const tol = Math.max(2.5, 5 / s); // 5 Bildschirm-Pixel
        let best = Infinity;
        const hits: { id: string; d: number }[] = [];
        layout.edges.forEach((e, i) => {
            // Rückfall-Kanten haben keinen gezeichneten Linienzug.
            if (e.fallback || e.points.length < 2) return;
            const b = edgeBoxes[i];
            if (wx < b.x0 - tol || wx > b.x1 + tol || wy < b.y0 - tol || wy > b.y1 + tol) return;
            let d = Infinity;
            for (let k = 1; k < e.points.length; k++) {
                const a = e.points[k - 1];
                const c = e.points[k];
                const dx = c.x - a.x;
                const dy = c.y - a.y;
                const len2 = dx * dx + dy * dy;
                const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((wx - a.x) * dx + (wy - a.y) * dy) / len2));
                const dist = Math.hypot(wx - (a.x + u * dx), wy - (a.y + u * dy));
                if (dist < d) d = dist;
            }
            if (d > tol) return;
            hits.push({ id: e.id, d });
            if (d < best) best = d;
        });
        // Nur die nächstliegende Linie (samt allem, was genau auf ihr läuft).
        return hits.filter(h => h.d <= best + 0.75).map(h => h.id);
    }, [layout, edgeBoxes]);

    /** SUs aus der Markierung nehmen (Auswahl-Fenster); die letzte → Auswahl aufheben. */
    const deselectMany = useCallback((ids: string[]) => {
        setSelectedIds(prev => {
            if (!ids.some(id => prev.has(id))) return prev;
            const next = new Set(prev);
            for (const id of ids) next.delete(id);
            if (next.size === 0) setHighlightDepth(1);
            return next;
        });
    }, []);

    // KURZ-HIGHLIGHT MIT AUSFADEN (2026-08-01: das Ausfaden gilt für jede
    // kurzfristige Hervorhebung):
    // EIN gemeinsamer Mechanismus für alle transienten Hervorhebungen —
    // ?su=-Flug, Prüfbericht-Sprung, frisch angelegte Relationen (Knoten
    // UND Kanten). Ersetzt das alte pulseNodeId (blauer Rand, der nach
    // 1,2 s hart verschwand). Gezeichnet als Overlay ÜBER den Knoten/
    // Kanten mit CSS-Animation `hmaFlashFade` (kurz voll sichtbar, dann
    // weich ausblenden); `seq` als Render-Key erzwingt den Neustart der
    // Animation, wenn dieselben Elemente erneut geflasht werden.
    const [flash, setFlash] = useState<{
        nodeIds: string[];
        edgeIds: string[];
        /** Freie Welt-Punkte (2026-08-02): Ring an einer Koordinate ohne Knoten (Prüfbericht-Kreuzungen). */
        pts: { x: number; y: number }[];
        seq: number;
    } | null>(null);
    const flashTimerRef = useRef<number | null>(null);
    // FEHLLESUNG ROT (2026-10-24: die falsche Kante im Graphen rot
    // einfärben): der Linienzug aus dem Prüfbericht (Regel 15) bleibt
    // stehen — kein Ausfaden —, bis Esc gedrückt wird oder ein anderes
    // Layout gezeichnet ist (`layout`-Referenz gemerkt, kein Effekt nötig).
    const [misread, setMisread] = useState<{ path: { x: number; y: number }[]; layout: object } | null>(null);
    useEffect(() => {
        if (!misread) return;
        function onKey(e: KeyboardEvent) {
            if (e.key === 'Escape') setMisread(null);
        }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [misread]);
    const triggerFlash = useCallback((
        nodeIds: string[],
        edgeIds: string[] = [],
        pts: { x: number; y: number }[] = [],
    ) => {
        if (nodeIds.length === 0 && edgeIds.length === 0 && pts.length === 0) return;
        setFlash(prev => ({ nodeIds, edgeIds, pts, seq: (prev?.seq ?? 0) + 1 }));
        if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = window.setTimeout(() => setFlash(null), FLASH_MS + 200);
    }, []);

    // ── RELATION SETZEN aus dem Kontextmenü (2026-07-31;
    // Mehrfachauswahl-Fluss umgebaut 2026-08-01) ─────────────────────────
    // Zwei Wege, beide über DIESELBE Validierung wie der Relationen-Screen
    // (useEdgeValidation: Zyklen gesperrt, Dubletten gesperrt, Redundanz
    // erlaubt aber gemeldet; Kanten-Konvention from = jünger):
    //  1. Mehrere SUs ausgewählt → „Auswahl ist jünger/älter als: SUs
    //     wählen": Ziel-Anklick-Modus für EIN ODER MEHRERE ältere/jüngere
    //     SUs (Klick wählt/abwählt, orange markiert), dann Batch-Validierung
    //     (auch Zyklen ÜBER mehrere Kandidaten hinweg) und Bestätigungs-
    //     dialog mit Mini-Graph der zu erstellenden Relationen — angelegt
    //     wird erst nach Bestätigung, alle Kanten in EINEM Undo-Schritt.
    //  2. Ohne Auswahl → Ziel-anklicken-Modus: der nächste Knoten-Klick
    //     öffnet DENSELBEN Bestätigungsdialog für die eine Relation
    //     (2026-08-01 — vorher Sofort-Anlegen), Escape bricht ab.
    const { validate: validateEdgeInput, validateMany: validateEdgesBatch } = useEdgeValidation();
    // Zeitgleich / Gleichsetzen (2026-11-10, auch im Kontextmenü): dieselben
    // beiden Modi; statt Kanten entsteht eine Klasse (useAddToClass, wie 2D/3D).
    type DraftRel = 'juenger' | 'aelter' | 'contemporary' | 'sameAs';
    const classActions = useAddToClass();
    const [relationDraft, setRelationDraft] = useState<{
        sourceId: string;
        sourceName: string;
        /** Die QUELLE ist … als das anzuklickende Ziel. */
        rel: DraftRel;
    } | null>(null);
    // Mehrfach-Modus: die AUSWAHL ist … als die noch anzuklickenden Ziele.
    // sourceIds ist eine Kopie der Auswahl beim Start — die Auswahl selbst
    // bleibt unangetastet (und blau), die Ziele werden orange markiert.
    const [multiDraft, setMultiDraft] = useState<{
        sourceIds: string[];
        rel: DraftRel;
        targetIds: string[];
    } | null>(null);
    // Validierter Plan für den Bestätigungsdialog (null = Dialog zu).
    const [relationPlan, setRelationPlan] = useState<RelationPlan | null>(null);
    // Angebot „Untergruppen → Gruppenphasen" nach dem Einhängen ganzer Gruppen (2026-11-08).
    const [phaseOffer, setPhaseOffer] = useState<PhaseOffer | null>(null);

    // ── Node-Klick → Auswahl; Node-Rechtsklick → Kontextmenü ─────────────
    // Jeder Klick nimmt den Knoten in die Auswahl auf, ein Klick auf einen
    // bereits ausgewählten entfernt ihn wieder — keine Modifier-Taste nötig.
    function onNodeClick(e: React.MouseEvent, node: PlacedNode) {
        e.stopPropagation();
        if (didRubberRef.current) return; // Drag-Ende, kein echter Klick
        // MEHRFACH-RELATION-MODUS: Klick wählt Ziel-SUs an/ab (orange);
        // bestätigt wird über den Knopf in der Kopfzeile.
        if (multiDraft) {
            if (multiDraft.sourceIds.includes(node.id)) {
                notifications.show({
                    color: 'yellow',
                    message: t('canvas.targetIsSource', { name: node.name }),
                });
                return;
            }
            setMultiDraft(prev =>
                prev && {
                    ...prev,
                    targetIds: prev.targetIds.includes(node.id)
                        ? prev.targetIds.filter(id => id !== node.id)
                        : [...prev.targetIds, node.id],
                },
            );
            return;
        }
        // RELATION-MODUS: der Klick wählt das ZIEL statt auszuwählen. Auch
        // hier (2026-08-01) KEIN Sofort-Anlegen mehr, sondern
        // derselbe Bestätigungsdialog mit Mini-Graph wie im Mehrfach-Modus.
        if (relationDraft) {
            const d = relationDraft;
            setRelationDraft(null);
            completeRelation(d, node);
            return;
        }
        // Klick ersetzt die Auswahl, Shift-Klick nimmt dazu/heraus (2026-11-30).
        pickNodes([node.id], e.shiftKey);
    }

    /** Klick auf eine Kante: ersetzt die Auswahl, mit Shift additiv. */
    function pickEdges(ids: string[], additive: boolean) {
        if (additive) {
            setSelectedEdgeIds(prev => {
                const next = new Set(prev);
                if (ids.every(id => prev.has(id))) for (const id of ids) next.delete(id);
                else for (const id of ids) next.add(id);
                return next;
            });
            return;
        }
        setSelectedIds(prev => (prev.size > 0 ? new Set() : prev));
        setSelectedEdgeIds(new Set(ids));
        setHighlightDepth(1);
    }

    /**
     * Liegt unter dem Klick eine Kante, wird sie gewählt (true). Kanten laufen
     * über Rahmen und Bänder — deren Klickflächen fragen hier zuerst nach.
     */
    function tryEdgeClick(e: React.MouseEvent): boolean {
        if (relationDraft || multiDraft) return false;
        const ids = edgesAtClient(e.clientX, e.clientY);
        if (ids.length === 0) return false;
        pickEdges(ids, e.shiftKey);
        return true;
    }

    /** Klick auf Rahmen/Gruppenphase: Mitglieder wählen (in den Relations-Modi ohne Wirkung). */
    function pickMembers(e: React.MouseEvent, ids: string[]) {
        if (relationDraft || multiDraft) return;
        pickNodes(ids, e.shiftKey);
    }

    /** Ziel einer Relation gewählt (Klick im Relations-Modus oder Ziehen): Plan → Bestätigungsdialog. */
    function completeRelation(d: { sourceId: string; sourceName: string; rel: DraftRel }, node: PlacedNode) {
        {
            if (node.id === d.sourceId) {
                notifications.show({ color: 'yellow', message: t('canvas.relationCancelledSource') });
                return;
            }
            if (d.rel === 'contemporary' || d.rel === 'sameAs') {
                finishClass(d.rel, d.sourceId, [node.id]);
                return;
            }
            const fromId = d.rel === 'juenger' ? d.sourceId : node.id;
            const toId = d.rel === 'juenger' ? node.id : d.sourceId;
            const fromName = d.rel === 'juenger' ? d.sourceName : node.name;
            const toName = d.rel === 'juenger' ? node.name : d.sourceName;
            const res = validateEdgeInput(fromId, toId);
            const plan: RelationPlan = { rel: d.rel, planned: [], skipped: [] };
            if (res.valid) {
                plan.planned.push({ fromId, fromName, toId, toName, redundant: res.redundant });
            } else {
                plan.skipped.push({ fromName, toName, reason: invalidEdgeReason(res), ...(!res.valid && res.reason === 'contemporary' && res.contemporary ? { dissolve: { fromId: fromId, toId: toId, pairIds: res.contemporary.pairIds } } : {}) });
            }
            setRelationPlan(plan);
        }
    }

    // ── DIREKT IM GRAPH ARBEITEN (2026-11-17, UX Punkt 2) ─────────
    // Relation per Ziehen an einem PORT-GRIFF (s. portAtPoint): unterer Port
    // = Quelle liegt über dem Ziel (jünger) → Ziel-Port oben; oberer Port =
    // darunter → Ziel-Port unten; Alt = zeitgleich. Ergebnis läuft durch
    // denselben Bestätigungsdialog wie das Kontextmenü (Validierung).
    const [relDrag, setRelDrag] = useState<{
        x: number; y: number;
        /**
         * Je Quelle eine Leine. MEHRFACH-ZIEHEN (2026-11-28): ist der
         * gefasste Knoten Teil einer Markierung, ziehen ALLE markierten SUs
         * vom selben Port zum selben Ziel; redundante Kanten gelb gestrichelt.
         */
        lines: { sx: number; sy: number; status: RelLineStatus }[];
        count: number;
        redundant: number;
        invalid: number;
        sourceName: string;
        target: { x: number; y: number; w: number; h: number; name: string } | null;
        /** Andock-Port des Ziels (Bildschirm), nur bei jünger/älter. */
        tp: { x: number; y: number } | null;
        rel: DraftRel | null;
    } | null>(null);
    function startRelationDrag(e: React.MouseEvent, rect: DOMRect, src: PlacedNode, side: PortSide) {
        stopFly();
        setMenu(null);
        const start = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        let active = false;
        let result: { node: PlacedNode; rel: DraftRel } | null = null;
        // Quellen: der gefasste Knoten — oder die ganze Markierung, wenn er dazugehört.
        const sources = selectedIds.size > 1 && selectedIds.has(src.id)
            ? [src, ...layout.nodes.filter(n => n.id !== src.id && selectedIds.has(n.id))]
            : [src];
        const sourceIds = new Set(sources.map(n => n.id));
        // Live-Prüfung (anlegbar / redundant / abgelehnt): erst wenn der Zeiger
        // kurz auf dem Ziel ruht — die Prüfung ist bei großen Projekten nicht
        // gratis. Reihenfolge der Ergebnisse = `sources`.
        let statuses: RelLineStatus[] = sources.map(() => 'idle');
        let statusKey = '';
        let statusTimer: number | null = null;
        let last = { x: start.x, y: start.y, alt: false };
        const check = (key: string, tgt: PlacedNode, rel: DraftRel) => {
            statusTimer = null;
            if (!active || key !== statusKey) return;
            const pairs = sources.map(n => (rel === 'juenger' ? { from: n.id, to: tgt.id } : { from: tgt.id, to: n.id }));
            statuses = validateEdgesBatch(pairs, { finalRedundancy: true })
                .map(r => (!r.valid ? 'invalid' : r.redundant ? 'redundant' : 'ok'));
            evaluate(last.x, last.y, last.alt);
        };
        const evaluate = (cx: number, cy: number, alt: boolean) => {
            last = { x: cx, y: cy, alt };
            const { scale: sc, tx, ty } = persistedView;
            const wx = (cx - tx) / sc;
            const wy = (cy - ty) / sc;
            // Ziel: Knoten unter dem Zeiger oder dessen Andock-Port im Fangradius.
            const dockSide: PortSide = side === 'bottom' ? 'top' : 'bottom';
            const tol = portTolerance(sc);
            const tgt = layout.nodes.find(n => !sourceIds.has(n.id) && (
                (wx >= n.x && wx <= n.x + n.width && wy >= n.y && wy <= n.y + n.height)
                || (!alt && Math.hypot(wx - portPoint(n, dockSide).x, wy - portPoint(n, dockSide).y) <= tol)
            )) ?? null;
            const rel: DraftRel | null = !tgt ? null
                : alt ? 'contemporary'
                : side === 'bottom' ? 'juenger' : 'aelter';
            result = tgt && rel ? { node: tgt, rel } : null;
            const key = tgt && rel && rel !== 'contemporary' ? `${tgt.id}|${rel}` : '';
            if (key !== statusKey) {
                statusKey = key;
                statuses = sources.map(() => 'idle');
                if (statusTimer !== null) window.clearTimeout(statusTimer);
                statusTimer = key && tgt && rel && sources.length <= MULTI_DRAG_MAX
                    ? window.setTimeout(() => check(key, tgt, rel), 120)
                    : null;
            }
            const dock = tgt && rel !== 'contemporary' ? portPoint(tgt, dockSide) : null;
            setRelDrag({
                lines: sources.slice(0, MULTI_DRAG_MAX).map((n, i) => {
                    const sp = portPoint(n, side);
                    return { sx: sp.x * sc + tx, sy: sp.y * sc + ty, status: statuses[i] };
                }),
                count: sources.length,
                redundant: statuses.filter(x => x === 'redundant').length,
                invalid: statuses.filter(x => x === 'invalid').length,
                x: dock ? dock.x * sc + tx : cx,
                y: dock ? dock.y * sc + ty : cy,
                sourceName: src.name,
                target: tgt ? { x: tgt.x * sc + tx, y: tgt.y * sc + ty, w: tgt.width * sc, h: tgt.height * sc, name: tgt.name } : null,
                tp: dock ? { x: dock.x * sc + tx, y: dock.y * sc + ty } : null,
                rel,
            });
        };
        const onMove = (ev: MouseEvent) => {
            const cur = { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
            if (!active && Math.hypot(cur.x - start.x, cur.y - start.y) < 5) return;
            active = true;
            evaluate(cur.x, cur.y, ev.altKey);
        };
        const finish = (drop: boolean) => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            window.removeEventListener('keydown', onKey, true);
            if (statusTimer !== null) window.clearTimeout(statusTimer);
            if (!active) return; // Klick → onNodeClick
            active = false;
            didRubberRef.current = true;
            window.setTimeout(() => { didRubberRef.current = false; }, 0);
            setRelDrag(null);
            const r = result as { node: PlacedNode; rel: DraftRel } | null;
            if (!drop || !r) return;
            if (sources.length === 1) {
                completeRelation({ sourceId: src.id, sourceName: src.name, rel: r.rel }, r.node);
                return;
            }
            // Mehrfach: derselbe Weg wie „Auswahl ist jünger/älter als …" im Menü.
            const ids = sources.map(n => n.id);
            if (r.rel === 'contemporary' || r.rel === 'sameAs') finishClass(r.rel, ids[0], [...ids.slice(1), r.node.id]);
            else showRelationPlan(ids, [r.node.id], r.rel);
        };
        const onUp = () => finish(true);
        const onKey = (ev: KeyboardEvent) => {
            if (ev.key !== 'Escape' || !active) return;
            ev.preventDefault();
            ev.stopPropagation();
            finish(false);
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        window.addEventListener('keydown', onKey, true);
    }

    // Umbenennen per Doppelklick: Eingabefeld direkt über dem Knoten.
    const [rename, setRename] = useState<{ id: string; value: string; x: number; y: number; w: number } | null>(null);
    const renameError = useMemo(() => {
        if (!rename) return null;
        const v = rename.value.trim();
        if (!v) return t('common:suHeader.renameEmpty');
        const clash = allSus.find(x => x.id !== rename.id && x.name.trim().toLowerCase() === v.toLowerCase());
        return clash ? t('common:suHeader.renameDuplicate', { name: clash.name }) : null;
    }, [rename, allSus, t]);
    function onNodeDoubleClick(e: React.MouseEvent, node: PlacedNode) {
        e.stopPropagation();
        if (relationDraft || multiDraft) return;
        const su = allSus.find(x => x.id === node.id);
        if (!su || su.name !== node.name) {
            notifications.show({ color: 'yellow', message: t('direct.renameClass') });
            return;
        }
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const { scale: sc, tx, ty } = persistedView;
        selectOnly([node.id]);
        setRename({
            id: node.id,
            value: su.name,
            x: node.x * sc + tx,
            y: (node.y + node.height / 2) * sc + ty,
            w: Math.max(140, node.width * sc),
        });
    }
    function commitRename() {
        if (!rename) return;
        if (renameError) { setRename(null); return; }
        const v = rename.value.trim();
        const su = allSus.find(x => x.id === rename.id);
        if (su && v !== su.name) dispatch(updateSu({ id: rename.id, changes: { name: v } }));
        setRename(null);
    }

    // Rechtsklick auf einen Knoten: Knoten (falls neu) zur Auswahl nehmen
    // und das vereinheitlichte Knoten-Menü (Info + Aktionen) an der
    // Mausposition öffnen. Öffnen NUR per Rechtsklick (Hover-Öffnen
    // 2026-07-26 wieder entfernt); schließen per Klick
    // daneben, Escape oder Menü-Aktion.
    function onNodeContext(e: React.MouseEvent, node: PlacedNode) {
        e.preventDefault();
        e.stopPropagation();
        if (rightZoomRef.current) return; // war ein Rechtstasten-Zoom
        // Knoten außerhalb der Markierung: er ERSETZT sie (2026-11-30).
        if (!selectedIds.has(node.id)) selectOnly([node.id]);
        setMenu({ x: e.clientX + 4, y: e.clientY + 4, node });
    }

    // Ziel-SUs der Menü-Aktionen: die Auswahl, falls vorhanden — sonst der
    // Knoten, auf dem das Menü geöffnet wurde.
    function menuTargetIds(): string[] {
        if (selectedIds.size > 0) return [...selectedIds];
        return menu?.node ? [menu.node.id] : [];
    }

    // Rechtsklick auf Gruppen-Rahmen/Perioden-Band → Navigations-Menü.
    // Knoten stoppen die Propagation (eigenes Menü), Bänder liegen als
    // Geschwister hinter den Gruppen — es feuert nur das direkt getroffene
    // Element.
    // Rechtsklick auf einen Gruppen-Rahmen (2026-11-07: Zuordnung zu
    // neuer Gruppe per Kontextmenü auch, wenn nur Gruppen ausgewählt sind):
    // nimmt die Mitglieder (falls neu) in die Markierung und öffnet das
    // vereinheitlichte Menü mit Gruppen-Kopf UND Markierungs-Aktionen. Eine
    // leere Gruppe bekommt weiter das reine Navigations-Menü.
    function onGroupContext(e: React.MouseEvent, groupId: string, name: string) {
        e.preventDefault();
        e.stopPropagation();
        if (rightZoomRef.current) return; // war ein Rechtstasten-Zoom
        const memberIds = groupMemberIds(groupId);
        if (memberIds.length === 0) {
            setMenu(null);
            setNavMenu({ x: e.clientX, y: e.clientY, kind: 'group', id: groupId, name });
            return;
        }
        // Gruppe außerhalb der Markierung: sie ERSETZT sie (2026-11-30).
        if (!memberIds.every(id => selectedIds.has(id))) selectOnly(memberIds);
        setNavMenu(null);
        setMenu({ x: e.clientX + 4, y: e.clientY + 4, node: null, group: { id: groupId, name } });
    }

    function onNavContext(e: React.MouseEvent, kind: 'group' | 'period', id: string, name: string) {
        e.preventDefault();
        e.stopPropagation();
        if (rightZoomRef.current) return; // war ein Rechtstasten-Zoom
        setMenu(null);
        setNavMenu({ x: e.clientX, y: e.clientY, kind, id, name });
    }

    // Mitglieder der Gruppe/Periode fürs Navigations-Menü (sortierte
    // SU-Namen; bei Gruppen die DIREKTEN Mitglieder aus dem Store).
    const navMenuMembers = useMemo(() => {
        if (!navMenu) return null;
        const ids =
            navMenu.kind === 'group'
                ? allGroups.find(g => g.id === navMenu.id)?.members ?? []
                : allPeriods.find(p => p.id === navMenu.id)?.members ?? [];
        const nameOf = new Map(allSus.map(s => [s.id, s.name]));
        return ids
            .map(id => nameOf.get(id) ?? id)
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }, [navMenu, allGroups, allPeriods, allSus]);

    // Navigations-Menü: Klick irgendwohin oder Escape schließt.
    useEffect(() => {
        if (!navMenu) return;
        function onDown() { setNavMenu(null); }
        function onKey(e: KeyboardEvent) {
            if (e.key === 'Escape') setNavMenu(null);
        }
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [navMenu]);

    // ── Kästchen-Auswahl (Rubber-Band) ───────────────────────────────────
    // Linksklick-Ziehen (auch von einem Knoten aus gestartet) spannt ein
    // Auswahlrechteck; beim Loslassen werden alle VOLLSTÄNDIG enthaltenen
    // Knoten der Auswahl hinzugefügt. Erst ab 4 px Bewegung gilt die Geste
    // als Ziehen — darunter bleibt es ein normaler Klick.
    const draggingRef = useRef(false);
    // Unterdrückt das Klick-Event, das der Browser nach dem mouseup eines
    // Drags noch feuert (sonst würde es die frische Auswahl gleich wieder
    // ändern bzw. aufheben).
    const didRubberRef = useRef(false);
    /**
     * Es lief gerade ein Rechtstasten-ZOOM (2026-07-29). Unterdrückt das
     * Kontextmenü, das der Browser beim Loslassen der rechten Taste auslöst.
     */
    const rightZoomRef = useRef(false);

    // ── VERSCHIEBEN MIT DER LINKEN TASTE (2026-09-17, Trackpad) ────
    // Ein Trackpad hat keine mittlere Maustaste, und die rechte ist hier
    // doppelt belegt (Ziehen = Zoom, Klick = Kontextmenü) — Verschieben
    // passt dort nicht mehr dazu. Darum wie in Grafik-Programmen üblich:
    // LEERTASTE halten schaltet die linke Taste aufs Verschieben um
    // (Cursor „grab"). Auswahl und Rubber-Band bleiben
    // unverändert, sie laufen nur ohne gedrückte Leertaste.
    const [spaceHeld, setSpaceHeld] = useState(false);
    const spaceHeldRef = useRef(false);
    // STRG = KANTEN-MODUS (2026-11-29: Andockstellen und das Ziehen von
    // Kanten nur bei gedrückter Strg-Taste sichtbar/möglich): ohne Strg zeigt
    // das Überfahren keine Griffe, und ein Zug am Knotenrand startet keine
    // Relation. Der Zustand folgt den Tasten und gleicht sich bei jeder
    // Mausbewegung ab (verpasstes keyup nach Fenster-Wechsel).
    const [ctrlHeld, setCtrlHeld] = useState(false);
    useEffect(() => {
        function onKey(e: KeyboardEvent) {
            if (e.key === 'Control') setCtrlHeld(e.type === 'keydown');
        }
        function onBlur() { setCtrlHeld(false); }
        document.addEventListener('keydown', onKey);
        document.addEventListener('keyup', onKey);
        window.addEventListener('blur', onBlur);
        return () => {
            document.removeEventListener('keydown', onKey);
            document.removeEventListener('keyup', onKey);
            window.removeEventListener('blur', onBlur);
        };
    }, []);
    useEffect(() => {
        const setHeld = (v: boolean) => { spaceHeldRef.current = v; setSpaceHeld(v); };
        // In Eingabefeldern ist die Leertaste ein Leerzeichen, auf einem
        // fokussierten Knopf löst sie ihn aus — dort nicht abfangen. Gültig
        // ist die Taste nur, solange der Fokus nirgends hängt (body) oder im
        // Graph-Container steht.
        function isTypingTarget(t: EventTarget | null) {
            const el = t as HTMLElement | null;
            if (!el || typeof el.tagName !== 'string') return false;
            const tag = el.tagName.toLowerCase();
            return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
        }
        function onKeyDown(e: KeyboardEvent) {
            if (e.code !== 'Space' || e.repeat) return;
            const t = e.target;
            if (isTypingTarget(t)) return;
            if (t instanceof HTMLElement && t !== document.body && !containerRef.current?.contains(t)) return;
            e.preventDefault(); // sonst scrollt die Seite
            setHeld(true);
        }
        function onKeyUp(e: KeyboardEvent) {
            if (e.code === 'Space') setHeld(false);
        }
        // Fenster-Wechsel mit gedrückter Taste: das keyup kommt nie an.
        function onBlur() { setHeld(false); }
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('keyup', onKeyUp);
        window.addEventListener('blur', onBlur);
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('blur', onBlur);
        };
    }, []);

    /**
     * Ansicht verschieben — gemeinsame Geste für die mittlere Taste und für
     * Leertaste + linke Taste. `suppressClick` schluckt den Klick, den die
     * LINKE Taste nach dem Loslassen noch feuert (er würde sonst die
     * Auswahl ändern bzw. aufheben); die mittlere Taste feuert keinen.
     */
    function startPan(e: React.MouseEvent, suppressClick: boolean) {
        if (!containerRef.current) return;
        e.preventDefault(); // mittlere Taste: kein Auto-Scroll; linke: keine Text-Selektion
        stopFly();
        const startX = e.clientX, startY = e.clientY;
        const from = { tx: persistedView.tx, ty: persistedView.ty };
        setPanning(true);
        const onMove = (ev: MouseEvent) => {
            previewView({
                scale: persistedView.scale,
                tx: from.tx + (ev.clientX - startX),
                ty: from.ty + (ev.clientY - startY),
            });
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            commitView(persistedView);
            setPanning(false);
            if (suppressClick) {
                didRubberRef.current = true;
                window.setTimeout(() => { didRubberRef.current = false; }, 0);
            }
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }

    function onCanvasMouseDown(e: React.MouseEvent) {
        // RECHTE Maustaste gedrückt + Maus rauf/runter = ZOOMEN
        // (2026-07-29; rauf = rein, runter = raus, wie beim
        // Scrollrad). Anker ist der Punkt, auf dem die Taste gedrückt wurde —
        // er bleibt unter dem Cursor stehen.
        //
        // Konflikt mit den Kontextmenüs: Der Browser feuert `contextmenu`
        // erst beim Loslassen. Wurde gezoomt, merkt sich `rightZoomRef` das
        // und die Menü-Handler (Knoten, Gruppe, Band) schlucken das Ereignis
        // — ein Rechtsklick OHNE Bewegung öffnet weiterhin ganz normal das
        // Menü.
        if (e.button === 2) {
            const rect0 = containerRef.current?.getBoundingClientRect();
            if (!rect0) return;
            stopFly();
            const mx = e.clientX - rect0.left;
            const my = e.clientY - rect0.top;
            const startY = e.clientY;
            // MAUSZEIGER EINFRIEREN (2026-07-31: der
            // Mauszeiger bleibt während des Rechtsklicks an derselben Position
            // stehen): Pointer Lock fängt den Zeiger — während des Zooms
            // ist er ausgeblendet, die Bewegung kommt als movementY-Deltas,
            // und beim Loslassen steht er wieder da, wo der Lock griff.
            // BEWUSST ERST AB DER BEWEGUNGS-SCHWELLE angefordert, nicht schon
            // beim mousedown: sonst blitzte bei JEDEM Rechtsklick (Kontext-
            // menü!) der Cursor weg. Verweigert der Browser den Lock, läuft
            // der alte clientY-Pfad weiter — der Zeiger wandert dann wie
            // bisher mit.
            const lockTarget = containerRef.current;
            let lockedDy = 0;
            const base = { scale: persistedView.scale, tx: persistedView.tx, ty: persistedView.ty };
            const onMove = (ev: MouseEvent) => {
                const locked = document.pointerLockElement === lockTarget;
                // Unter Pointer Lock friert clientY ein — dort zählen die
                // movementY-Deltas (rauf = negativ → Vorzeichen drehen).
                if (locked) lockedDy -= ev.movementY;
                const dy = locked ? lockedDy : startY - ev.clientY;
                if (!rightZoomRef.current && Math.abs(dy) < 4) return;
                if (!rightZoomRef.current) {
                    // Ab hier ist es ein Zoom, kein Klick → Zeiger einfrieren.
                    // Bis hierher gelaufener Weg wird angerechnet, damit der
                    // Zoom-Faktor beim Umschalten nicht springt.
                    lockedDy = startY - ev.clientY;
                    try {
                        const p = lockTarget?.requestPointerLock?.() as unknown as Promise<void> | undefined;
                        p?.catch?.(() => { /* Fallback: clientY-Pfad */ });
                    } catch { /* Fallback: clientY-Pfad */ }
                }
                rightZoomRef.current = true;
                // 40 px Mausweg = eine Zoom-Stufe (wie ein Rasterschritt des
                // Scrollrads) — feinfühlig genug zum Dosieren.
                const factor = Math.pow(ZOOM_STEP, dy / 40);
                const floor = fitMinZoom(containerRef.current, layout, leftGutter);
                const newScale = Math.max(floor, Math.min(MAX_ZOOM, base.scale * factor));
                const ratio = newScale / base.scale;
                previewView({
                    scale: newScale,
                    tx: mx - ratio * (mx - base.tx),
                    ty: my - ratio * (my - base.ty),
                });
            };
            const onUp = () => {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
                if (document.pointerLockElement === lockTarget) document.exitPointerLock();
                if (rightZoomRef.current) commitView(persistedView);
                // Flag erst NACH dem contextmenu-Ereignis zurücksetzen.
                if (rightZoomRef.current) {
                    window.setTimeout(() => { rightZoomRef.current = false; }, 0);
                }
            };
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
            return;
        }
        // MITTLERE Maustaste (gedrücktes Scrollrad) = Verschieben
        // (2026-07-26). Läuft an der Auswahl vorbei: kein
        // Rubber-Band, keine Klick-Unterdrückung nötig.
        if (e.button === 1) { startPan(e, false); return; }
        if (e.button !== 0) return;
        // LEERTASTE + linke Taste = Verschieben (2026-09-17, Trackpad).
        // VOR dem Rubber-Band: die Geste gilt überall, auch
        // wenn sie auf einem Knoten oder in einem Rahmen beginnt.
        if (spaceHeldRef.current) { startPan(e, true); return; }
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        e.preventDefault(); // keine Text-Selektion während des Ziehens

        // PORT-GRIFF (2026-11-18): Relation ziehen — vor allen anderen Gesten.
        // Seit 2026-11-29 nur mit gedrückter Strg-Taste.
        if (e.ctrlKey && !e.shiftKey && !relationDraft && !multiDraft) {
            const { scale: s0, tx: tx0, ty: ty0 } = persistedView;
            const port = portAtPoint(layout.nodes, (e.clientX - rect.left - tx0) / s0, (e.clientY - rect.top - ty0) / s0, s0);
            if (port) {
                setHoverPort(null);
                startRelationDrag(e, rect, port.node, port.side);
                return;
            }
        }

        // ZIEHEN MARKIERTER KNOTEN (2026-11-15): beginnt die Geste auf einem
        // MARKIERTEN Knoten, wird die Markierung gezogen (Ablage in/aus
        // Gruppen) statt ein Rubber-Band zu spannen. Shift erzwingt das
        // Rubber-Band; in den Relations-Modi bleibt alles wie gehabt.
        // SEIT 2026-11-30 auch auf einem NICHT markierten Knoten: der
        // wird dann allein gezogen und dabei zur Markierung.
        if (!e.shiftKey && !relationDraft && !multiDraft) {
            const { scale: s0, tx: tx0, ty: ty0 } = persistedView;
            const wx = (e.clientX - rect.left - tx0) / s0;
            const wy = (e.clientY - rect.top - ty0) / s0;
            const hit = layout.nodes.find(n => wx >= n.x && wx <= n.x + n.width && wy >= n.y && wy <= n.y + n.height);
            if (hit) {
                startNodeDrag(e, rect, undefined, selectedIds.has(hit.id) ? undefined : [hit.id]);
                return;
            }
            // GANZE ZEITGLEICH-KLASSE (2026-11-30): am Verbinder gefasst
            // wandert die Klasse als Einheit (planClassDrop lässt sie bestehen).
            const link = linkAtPoint(layout, wx, wy, 4);
            if (link?.memberIds && link.memberIds.length > 0) {
                const members = link.memberIds;
                startNodeDrag(e, rect, undefined, members.every(id => selectedIds.has(id)) ? undefined : members);
                return;
            }
        }

        // GRUPPE IN GRUPPE ZIEHEN (2026-11-17): Griff am Namensstreifen
        // eines Rahmens → die ganze Gruppe wird Untergruppe des Ziel-Rahmens
        // bzw. außerhalb aller Rahmen aus ihrer Muttergruppe gelöst.
        if (!e.shiftKey && !relationDraft && !multiDraft) {
            const { scale: s0, tx: tx0, ty: ty0 } = persistedView;
            const wx = (e.clientX - rect.left - tx0) / s0;
            const wy = (e.clientY - rect.top - ty0) / s0;
            const onNode = layout.nodes.some(n => wx >= n.x && wx <= n.x + n.width && wy >= n.y && wy <= n.y + n.height);
            const gid = onNode ? null : groupHandleAtPoint(layout, wx, wy, GROUP_LABEL_BAND, isDropTarget);
            if (gid) {
                // Ist die gefasste Gruppe GANZ MARKIERT, wird die Markierung
                // gezogen (mehrere markierte Gruppen zusammen, auch auf die
                // Zone „Neue Gruppe") — sonst nur diese Gruppe.
                const members = groupMemberIds(gid);
                const marked = members.length > 0 && members.every(id => selectedIds.has(id));
                startNodeDrag(e, rect, marked ? undefined : gid, undefined, marked);
                return;
            }
        }

        const start = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        let cur = start;
        // Kästchen mit Shift ERGÄNZT die Auswahl, ohne Shift ersetzt es sie (2026-11-30).
        const additive = e.shiftKey;
        const onMove = (ev: MouseEvent) => {
            cur = { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
            if (!draggingRef.current && Math.hypot(cur.x - start.x, cur.y - start.y) < 4) return;
            draggingRef.current = true;
            setRubber({ x0: start.x, y0: start.y, x1: cur.x, y1: cur.y });
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            if (!draggingRef.current) return;
            draggingRef.current = false;
            didRubberRef.current = true;
            window.setTimeout(() => { didRubberRef.current = false; }, 0);
            setRubber(null);
            // Screen- → Welt-Koordinaten (Zoom/Pan herausrechnen). Über das
            // stets aktuelle persistedView statt der Closure-Werte — falls
            // während des Ziehens gezoomt wurde.
            const { scale: s, tx: px, ty: py } = persistedView;
            const wx0 = (Math.min(start.x, cur.x) - px) / s;
            const wy0 = (Math.min(start.y, cur.y) - py) / s;
            const wx1 = (Math.max(start.x, cur.x) - px) / s;
            const wy1 = (Math.max(start.y, cur.y) - py) / s;
            // BERÜHREN reicht (2026-11-07): ein Knoten zählt,
            // sobald sich sein Rechteck mit dem gezogenen überschneidet —
            // vorher musste er komplett umschlossen sein.
            const hits = layout.nodes.filter(n =>
                n.x < wx1 && n.x + n.width > wx0 && n.y < wy1 && n.y + n.height > wy0,
            );
            if (!additive) {
                selectOnly(hits.map(n => n.id));
                return;
            }
            if (hits.length === 0) return;
            setSelectedIds(prev => {
                const next = new Set(prev);
                for (const n of hits) next.add(n.id);
                return next;
            });
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }

    /**
     * Tiefstes Perioden-Band (0 = keine Phasen). Bezugsgröße der
     * Band-Einrückung: das tiefste Band deckt genau die Graph-Breite ab,
     * jede Ebene darüber greift weiter hinaus (s. Band-Rendering).
     */
    const maxBandDepth = useMemo(
        () => layout.periodBands.reduce((m, b) => Math.max(m, b.depth), 0),
        [layout],
    );

    // ── Markierte Knoten in/aus Gruppen ziehen (2026-11-15) ──────────────
    const groupById = useMemo(() => new Map(allGroups.map(g => [g.id, g])), [allGroups]);
    /** Ablage-Ziel nur echte, sichtbare Rahmen-Gruppen (keine virtuellen, kein NODE_BORDER). */
    const isDropTarget = useCallback((rootId: string) => {
        const g = groupById.get(rootId);
        return !!g && !g.virtual && (g.display ?? 'FRAME') === 'FRAME' && g.visible !== false;
    }, [groupById]);
    const groupNameOf = useCallback((id: string) => groupById.get(id)?.name ?? id, [groupById]);

    /** Kurzer Satz zur Wirkung eines Ablage-Plans (Karte am Zeiger + Dialog). */
    function describeDrop(plan: GroupDropPlan): string {
        const from = plan.sourceIds.map(groupNameOf).join(', ');
        const target = plan.targetId ? groupNameOf(plan.targetId) : '';
        switch (plan.kind) {
            case 'add': return t('groupDrag.add', { target });
            case 'move': return t('groupDrag.move', { from, target });
            case 'remove': return t('groupDrag.remove', { from });
            default: return t('groupDrag.none');
        }
    }

    function startNodeDrag(e: React.MouseEvent, rect: DOMRect, dragGroupId?: string, dragIds?: string[], markedHandle = false) {
        stopFly();
        setMenu(null);
        const direct = directGroupMap(allGroups);
        let ids = [...selectedIds];
        let whole: { id: string; name: string; memberIds: string[] }[] = selectionSummary.groups.filter(g => !g.virtual);
        let eligible: (rootId: string) => boolean = isDropTarget;
        if (dragGroupId) {
            // Ganze Gruppe als einzige Last; Ziel weder sie selbst noch eine
            // ihrer Untergruppen (Zyklus-Wächter wie canAddSubgroup).
            const memberIds = groupMemberIds(dragGroupId);
            const subtree = groupSubtree(allGroups, dragGroupId);
            ids = memberIds;
            whole = [{ id: dragGroupId, name: groupNameOf(dragGroupId), memberIds }];
            eligible = rootId => isDropTarget(rootId) && !subtree.has(rootId);
        } else if (dragIds) {
            // Nicht markierter Knoten bzw. nicht markierte Zeitgleich-Klasse:
            // nur diese SUs — wie nach einem Klick darauf (Gruppen, die ganz
            // darin liegen, gelten als ganz markiert).
            ids = dragIds;
            const inDrag = new Set(dragIds);
            const full = allGroups
                .filter(g => !g.virtual)
                .map(g => ({ id: g.id, name: g.name, memberIds: groupMemberIds(g.id) }))
                .filter(g => g.memberIds.length > 0 && g.memberIds.every(id => inDrag.has(id)));
            whole = full.filter(g => !full.some(o => o.id !== g.id && groupSubtree(allGroups, o.id).has(g.id)));
        } else if (markedHandle) {
            // Am Rahmen-Griff einer ganz markierten Gruppe gefasst: die
            // Markierung ist die Last; Ziel keine der markierten Gruppen und
            // keine ihrer Untergruppen (wie beim Rahmen-Griff).
            const own = new Set(whole.flatMap(g => [...groupSubtree(allGroups, g.id)]));
            eligible = rootId => isDropTarget(rootId) && !own.has(rootId);
        }
        let selectedOnStart = false;
        const start = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        let cur = start;
        let active = false;
        let lastX = start.x;
        let tilt = 0;
        let raf: number | null = null;
        let settle: number | null = null;
        let lastKey: string | undefined;
        let plan: GroupDropPlan | null = null;
        // PERIODE PER ABLAGE (2026-11-28): das tiefste Band unter dem Zeiger wird
        // zugewiesen — nur beim Ziehen der Markierung, nicht beim Rahmen-Griff.
        const periodsOn = !dragGroupId && !markedHandle && layout.periodBands.some(b => b.kind === 'period');
        let period: PeriodDropPlan | null = null;
        let band: PeriodBand | null = null;
        // ZEITGLEICH PER ABLAGE (2026-11-29): Verbinder unter dem Zeiger = Beitritt,
        // Klasse räumlich verlassen = Austritt — nur beim Ziehen der Markierung.
        const classesOn = !dragGroupId && !markedHandle && (layout.contemporaryLinks ?? []).some(l => l.memberIds && l.height !== undefined);
        let cls: ClassDropPlan | null = null;
        // GRUPPENPHASE PER ABLAGE (2026-11-29): Band der Zielgruppe (oder einer
        // Muttergruppe) unter dem Zeiger; im Rahmen ohne Band = Gruppenphase lösen.
        const drawnPhases = new Set((layout.groupPhaseBands ?? []).map(b => b.id));
        const phasesOn = !dragGroupId && !markedHandle && drawnPhases.size > 0;
        let phase: PhaseDropPlan | null = null;
        // ZONE „NEUE GRUPPE" (2026-11-28; seit 2026-12-01 auch bei EINEM Knoten);
        // nicht beim Rahmen-Griff einer NICHT markierten Gruppe.
        const zoneOn = !dragGroupId && ids.length > 0;
        let overZone = false;
        const evaluate = () => {
            const { scale: s, tx, ty } = persistedView;
            const zx = (rect.width - NEW_ZONE_W) / 2;
            const zy = rect.height - NEW_ZONE_BOTTOM - NEW_ZONE_H;
            overZone = zoneOn && cur.x >= zx && cur.x <= zx + NEW_ZONE_W && cur.y >= zy && cur.y <= zy + NEW_ZONE_H;
            const wx = (cur.x - tx) / s;
            const wy = (cur.y - ty) / s;
            const targetId = overZone ? null : groupAtPoint(layout, wx, wy, eligible);
            const hitBand = overZone || !periodsOn ? null : bandAtPoint(layout, wx, wy, maxBandDepth, BAND_INSET);
            const hitLink = overZone || !classesOn ? null : linkAtPoint(layout, wx, wy, 4);
            const chain = overZone || !phasesOn ? [] : groupChain(allGroups, targetId);
            const hitPhase = chain.length > 0 ? groupPhaseBandAtPoint(layout, wx, wy, chain) : null;
            const key = `${overZone}|${targetId ?? ''}|${hitBand?.id ?? ''}|${hitLink?.id ?? ''}|${hitPhase?.id ?? ''}`;
            if (key !== lastKey || !plan) {
                lastKey = key;
                plan = overZone ? NO_DROP_PLAN : planGroupDrop(ids, targetId, allGroups, whole, direct);
                // Band unter dem Zeiger → dessen Periode; KEIN Band → Periode fällt weg (2026-11-29).
                const skip = overZone || !periodsOn;
                period = skip ? null
                    : planPeriodDrop(ids, hitBand, allPeriods, !!hitBand && !!targetId && groupInsideBand(layout, targetId, hitBand));
                band = period ? hitBand : null;
                cls = overZone || !classesOn ? null : planClassDrop(ids, hitLink, layout);
                phase = chain.length > 0 ? planPhaseDrop(ids, hitPhase, chain, groupPhases, drawnPhases) : null;
            }
            setNodeDrag({
                x: cur.x, y: cur.y, tilt, targetId, plan, groupId: dragGroupId,
                period, band, cls, phase, zone: !zoneOn ? 'off' : overZone ? 'over' : 'idle',
            });
        };
        // Rand-Rollen: Zeiger nahe am Canvas-Rand → die Ansicht wandert mit,
        // damit auch entfernte Rahmen erreichbar sind.
        const EDGE = 40;
        const speed = (d: number) => Math.min(1, Math.max(0, d) / EDGE) * 16;
        const edgePan = () => {
            raf = null;
            if (!active || overZone) return;
            const dx = speed(EDGE - cur.x) - speed(cur.x - (rect.width - EDGE));
            const dy = speed(EDGE - cur.y) - speed(cur.y - (rect.height - EDGE));
            if (dx === 0 && dy === 0) return;
            previewView({ scale: persistedView.scale, tx: persistedView.tx + dx, ty: persistedView.ty + dy });
            evaluate();
            raf = requestAnimationFrame(edgePan);
        };
        const onMove = (ev: MouseEvent) => {
            cur = { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
            if (!active && Math.hypot(cur.x - start.x, cur.y - start.y) < 5) return;
            active = true;
            // Gezogene Gruppe markieren (Leinen, Geister-Knoten wie bei der Markierung).
            if ((dragGroupId || dragIds) && !selectedOnStart) {
                selectedOnStart = true;
                selectOnly(ids);
            }
            // Karte neigt sich in Zugrichtung und richtet sich in Ruhe wieder auf.
            tilt = Math.max(-9, Math.min(9, tilt * 0.6 + (cur.x - lastX) * 0.6));
            lastX = cur.x;
            if (settle !== null) window.clearTimeout(settle);
            settle = window.setTimeout(() => { tilt = 0; if (active) evaluate(); }, 110);
            evaluate();
            if (raf === null) raf = requestAnimationFrame(edgePan);
        };
        const finish = (drop: boolean) => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            window.removeEventListener('keydown', onKey, true);
            if (raf !== null) cancelAnimationFrame(raf);
            if (settle !== null) window.clearTimeout(settle);
            // Ohne Bewegung war es ein Klick — den behandelt onNodeClick.
            if (!active) return;
            active = false;
            didRubberRef.current = true;
            window.setTimeout(() => { didRubberRef.current = false; }, 0);
            commitView(persistedView);
            setNodeDrag(null);
            if (drop && overZone) openNewGroupModal(false);
            else if (drop && plan) handleGroupDrop(plan, period, cls, phase);
        };
        const onUp = () => finish(true);
        const onKey = (ev: KeyboardEvent) => {
            if (ev.key !== 'Escape' || !active) return;
            ev.preventDefault();
            ev.stopPropagation(); // Escape bricht NUR das Ziehen ab, Markierung bleibt
            finish(false);
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        window.addEventListener('keydown', onKey, true);
    }

    /** Ablage: validieren, bei Folgen erst bestätigen lassen. */
    function handleGroupDrop(
        plan: GroupDropPlan,
        period: PeriodDropPlan | null = null,
        cls: ClassDropPlan | null = null,
        phase: PhaseDropPlan | null = null,
    ) {
        if (plan.kind === 'none' && !period && !cls && !phase) {
            notifications.show({ color: 'gray', message: t('groupDrag.noneHint') });
            return;
        }
        const warnings = plan.kind === 'none' ? [] : dropWarnings(plan, allGroups, domainEdges, groupPhases);
        // Rückfrage nur bei Folgen — oder wenn die Zielgruppe ganz in der Periode
        // liegt (die Periode träfe dann zwangsläufig mit, 2026-11-28).
        // Wer eine Zeitgleich-Klasse verlässt, bekommt immer die Rückfrage (2026-11-29).
        const leaving = (cls?.leaveLinkIds ?? []).flatMap(linkId => {
            const members = layout.contemporaryLinks?.find(l => l.id === linkId)?.memberIds ?? [];
            const gone = members.filter(id => cls!.leave.includes(id));
            return gone.length > 0 ? [{ linkId, gone, rest: members.filter(id => !gone.includes(id)) }] : [];
        });
        // PROBELAUF (2026-11-29): alle Stufen auf einer Kopie des Stands — was
        // nicht geht, sieht der User VOR dem Ausführen und kann alles lassen.
        const trial = tryDrop(appStore.getState(), { plan, period, cls, phase });
        const rest = withoutRejected({ plan, period, cls, phase }, trial);
        if (warnings.length === 0 && !period?.ask && leaving.length === 0 && !trialHasIssues(trial)) {
            applyDrop(plan, period, cls, phase);
            return;
        }
        const phaseName = new Map(groupPhases.map(p => [p.id, p.name]));
        const periodName = period?.periodId ? (allPeriods.find(p => p.id === period.periodId)?.name ?? period.periodId) : '';
        const suName = new Map<string, string>(allSus.map(s => [s.id, s.name]));
        for (const n of layout.nodes) if (!suName.has(n.id)) suName.set(n.id, n.name);
        const names = (ids: string[]) =>
            ids.map(id => suName.get(id) ?? id).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(', ');
        const nodeName = (id: string) => suName.get(id) ?? id;
        const classLabel = (cls?.targetLinkId ? layout.contemporaryLinks?.find(l => l.id === cls.targetLinkId)?.memberIds ?? [] : [])
            .map(nodeName).join(' ~ ');
        const issues: GroupDropConfirmData['issues'] = [];
        if (trial.periodRejected.length > 0) {
            issues.push({ key: 'period', title: t('groupDrag.issuePeriod', { period: periodName }), text: describeRejectedAssignments(trial.periodRejected, nodeName) });
        }
        if (trial.periodKept.length > 0) {
            issues.push({ key: 'period-keep', title: t('groupDrag.periodRemoveBlockedTitle', { count: trial.periodKept.length }), text: t('groupDrag.periodRemoveBlocked', { names: names(trial.periodKept) }) });
        }
        if (trial.phaseRejected.length > 0 && phase?.phaseId) {
            issues.push({
                key: 'phase',
                title: t('groupDrag.issuePhase', { phase: phaseName.get(phase.phaseId) ?? phase.phaseId }),
                text: trial.phaseRejected.map(r => `${nodeName(r.suId)}: ${r.message}`).join(' · '),
            });
        }
        if (trial.classRejected.length > 0) {
            issues.push({
                key: 'class',
                title: t('groupDrag.issueClass', { names: classLabel }),
                text: trial.classRejected.map(r => `${nodeName(r.suId)}: ${classActions.reasonText(r.result)}`).join(' · '),
            });
        }
        setDropConfirm({
            // „Rest übernehmen" führt die Ablage OHNE das Abgelehnte aus.
            parts: rest,
            data: {
                issues,
                nothingLeft: rest.plan.kind === 'none' && !rest.period && !rest.cls && !rest.phase,
                extra: [
                    ...(rest.phase?.phaseId ? [t('groupDrag.phaseSummary', { phase: phaseName.get(rest.phase.phaseId) ?? rest.phase.phaseId, count: rest.phase.suIds.length })] : []),
                    ...(rest.phase && rest.phase.remove.length > 0 ? [t('groupDrag.phaseRemoveSummary', { count: rest.phase.remove.length })] : []),
                    ...(rest.cls && rest.cls.join.length > 0 ? [t('groupDrag.classJoinSummary', { count: rest.cls.join.length })] : []),
                ],
                notices: leaving.map(l => ({
                    key: `zg-${l.linkId}`,
                    title: t('groupDrag.warnClassTitle', { count: l.gone.length }),
                    text: t('groupDrag.warnClassText', {
                        count: l.gone.length,
                        names: l.gone.map(nodeName).join(', '),
                        rest: l.rest.map(nodeName).join(' ~ '),
                    }),
                })),
                summary: plan.kind === 'none' ? null : `${describeDrop(plan)} · ${t('groupDrag.counts', { sus: plan.moves.length, groups: plan.attach.length + plan.detach.length })}`,
                period: !rest.period ? null : {
                    summary: rest.period.periodId
                        ? t('groupDrag.periodSummary', { period: periodName, count: rest.period.suIds.length })
                        : t('groupDrag.periodRemoveSummary', { count: rest.period.suIds.length }),
                    question: rest.period.ask && plan.targetId
                        ? t('groupDrag.periodAsk', { group: groupNameOf(plan.targetId), period: periodName, count: rest.period.suIds.length })
                        : null,
                },
                warnings: warnings.map((w, i) => {
                    if (w.kind === 'gap') {
                        return {
                            key: `gap-${i}`,
                            color: 'orange' as const,
                            title: t('groupDrag.warnGapTitle', { group: groupNameOf(w.groupId) }),
                            text: t('groupDrag.warnGapText', { names: names(w.suIds), count: w.suIds.length }),
                        };
                    }
                    if (w.kind === 'empty') {
                        return {
                            key: `empty-${i}`,
                            color: 'yellow' as const,
                            title: t('groupDrag.warnEmptyTitle', { group: groupNameOf(w.groupId) }),
                            text: t('groupDrag.warnEmptyText'),
                        };
                    }
                    return {
                        key: `phase-${i}`,
                        color: 'red' as const,
                        title: t('groupDrag.warnPhaseTitle', { phase: phaseName.get(w.phaseId) ?? w.phaseId }),
                        text: t('groupDrag.warnPhaseText', { names: names(w.suIds) }),
                    };
                }),
            },
        });
    }

    /**
     * Ausführung. Hineinziehen läuft über `assignToGroup` — dieselbe
     * Validierung wie im Kontextmenü (Lücken-Kaskade, Konflikt-Dialog,
     * ganze Gruppen als Untergruppen). Herausziehen löst SUs aus ihrer
     * direkten Gruppe bzw. ganze Gruppen aus ihrer Muttergruppe — alle
     * Dispatches in einem Task (ein Undo-Schritt).
     */
    /**
     * Ablage ausführen: erst die Periode (ohne Rückfrage-Dialoge), dann die
     * Gruppen — im selben Task, also EIN Undo-Schritt, solange die Gruppen-
     * Zuweisung keinen eigenen Dialog braucht.
     */
    function applyDrop(
        plan: GroupDropPlan,
        period: PeriodDropPlan | null,
        cls: ClassDropPlan | null = null,
        phase: PhaseDropPlan | null = null,
    ) {
        // Reihenfolge: alte Zeitgleich-Klasse verlassen (sonst zöge die
        // Perioden-Zuweisung die bisherigen Zeitgleichen mit) → Periode →
        // Gruppe → Gruppenphase (verlangt die Gruppen-Mitgliedschaft) →
        // neuer Zeitgleich-Klasse beitreten (prüft gegen Periode und Gruppenphase).
        if (cls && cls.leave.length > 0) leaveContemporary(cls.leave);
        if (period?.periodId) assignPeriodTo(period.periodId, period.suIds);
        else if (period) removePeriodOf(period.remove);
        const after = () => {
            if (phase) applyPhaseDrop(phase);
            if (cls?.anchorId && cls.join.length > 0) {
                const added = classActions.addContemporary(cls.anchorId, cls.join);
                if (added > 0) notifications.show({ color: 'teal', title: t('canvas.contemporaryDone', { count: added }), message: t('canvas.classHint') });
            }
        };
        if (plan.kind === 'none') {
            after();
            clearSelection();
            return;
        }
        if (applyGroupDrop(plan) === 'dialog') afterGroupRef.current = after;
        else after();
    }

    /** Gruppenphase der Ablagestelle zuordnen bzw. lösen (2026-11-29). */
    function applyPhaseDrop(phase: PhaseDropPlan) {
        for (const r of phase.remove) dispatch(removeGroupPhaseMember({ phaseId: r.phaseId, suId: r.suId }));
        if (phase.remove.length > 0) notifications.show({ message: t('groupDrag.phaseRemoved', { count: phase.remove.length }) });
        if (phase.phaseId && phase.suIds.length > 0) assignSusToGroupPhase(phase.phaseId, phase.suIds);
    }

    /**
     * Knoten verlassen ihre Zeitgleich-Klasse (2026-11-29). Ein Knoten kann
     * eine Gleichsetzungs-Klasse sein — die Paare hängen dann an irgendeinem
     * ihrer Mitglieder, darum für alle SUs des Knotens.
     */
    function leaveContemporary(nodeIds: string[]) {
        for (const id of susLeavingClasses(nodeIds, allSus.map(s => s.id), sameAsPairs, contemporaryPairs)) {
            dispatch(removeContemporaryMember(id));
        }
        notifications.show({ message: t('groupDrag.classLeft', { count: nodeIds.length }) });
    }

    /**
     * Ablage außerhalb aller Bänder (2026-11-29): die Zuweisung fällt
     * weg — über denselben Thunk wie im Perioden-Editor (Zeitgleich-Klasse
     * geht mit; was datierte Nachbarn festlegen, bleibt und wird gemeldet).
     */
    function removePeriodOf(items: { suId: string; periodId: string }[]) {
        const nameOf = new Map(allSus.map(s => [s.id, s.name]));
        const blocked: string[] = [];
        let removed = 0;
        for (const it of items) {
            if (dispatch(safeRemovePeriodMember(it.periodId, it.suId)).valid) removed++;
            else blocked.push(nameOf.get(it.suId) ?? it.suId);
        }
        if (removed > 0) notifications.show({ color: 'teal', message: t('groupDrag.periodRemoved', { count: removed }) });
        if (blocked.length > 0) {
            notifications.show({
                color: 'orange',
                title: t('groupDrag.periodRemoveBlockedTitle', { count: blocked.length }),
                message: t('groupDrag.periodRemoveBlocked', { names: blocked.join(', ') }),
                autoClose: 12000,
            });
        }
    }

    function applyGroupDrop(plan: GroupDropPlan): 'done' | 'dialog' {
        // Nur ganze Gruppen hinein (Rahmen gezogen bzw. nur volle Gruppen
        // markiert): direkt einhängen — addSubgroup löst sie aus der alten
        // Muttergruppe, ihre SUs bleiben in ihr.
        if (plan.targetId && plan.moves.length === 0 && plan.attach.length > 0) {
            const targetId = plan.targetId;
            for (const childId of plan.attach) dispatch(addSubgroup({ parentId: targetId, childId }));
            offerPhases(targetId, groupNameOf(targetId), plan.attach);
            notifications.show({
                message: t('canvas.subgroupsAssigned', { group: groupNameOf(targetId), count: plan.attach.length, names: plan.attach.map(groupNameOf).join(', ') }),
            });
            pendingFlyRef.current = { groupId: targetId, suIds: plan.attach.flatMap(groupMemberIds), prevLayout: layout };
            clearSelection();
            return 'done';
        }
        if (plan.targetId) return assignToGroup(plan.targetId);
        for (const d of plan.detach) dispatch(removeSubgroup({ parentId: d.parentId, childId: d.childId }));
        for (const m of plan.moves) if (m.from) dispatch(removeMember({ groupId: m.from, suId: m.suId }));
        notifications.show({
            message: t('groupDrag.removed', {
                count: plan.moves.length + plan.detach.length,
                from: plan.sourceIds.map(groupNameOf).join(', '),
            }),
        });
        clearSelection();
        return 'done';
    }

    function gotoRelations(suId: string) {
        // Über ?su=<id> ist die Ziel-SU im URL sichtbar; SuPanelForm
        // konsumiert den Param beim Mount und räumt ihn dann auf.
        navigate(`/app/project/relations?su=${encodeURIComponent(suId)}`);
        setMenu(null);
    }

    // Klick irgendwohin (außerhalb des Menüs — das Menü-Paper stoppt die
    // Propagation) oder Escape schließt das Menü.
    useEffect(() => {
        if (!menu) return;
        function onDown() { setMenu(null); }
        function onKey(e: KeyboardEvent) {
            if (e.key === 'Escape') setMenu(null);
        }
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [menu]);

    // Escape bricht den Relation-Modus ab (vor der Auswahl-Leerung — beides
    // auf einer Taste wäre sonst ein Doppel-Effekt in einem Druck).
    useEffect(() => {
        if (!relationDraft) return;
        function onKey(e: KeyboardEvent) {
            if (e.key !== 'Escape') return;
            e.stopImmediatePropagation();
            setRelationDraft(null);
            notifications.show({ color: 'yellow', message: t('canvas.relationModeCancelled') });
        }
        document.addEventListener('keydown', onKey, { capture: true });
        return () => document.removeEventListener('keydown', onKey, { capture: true });
    }, [relationDraft, t]);

    // Escape bricht den MEHRFACH-Relation-Modus ab — außer der
    // Bestätigungsdialog ist offen (dort schließt Escape nur das Modal,
    // der Anklick-Modus bleibt zum Nachbessern bestehen).
    useEffect(() => {
        if (!multiDraft || relationPlan) return;
        function onKey(e: KeyboardEvent) {
            if (e.key !== 'Escape') return;
            e.stopImmediatePropagation();
            setMultiDraft(null);
            notifications.show({ color: 'yellow', message: t('canvas.relationModeCancelled') });
        }
        document.addEventListener('keydown', onKey, { capture: true });
        return () => document.removeEventListener('keydown', onKey, { capture: true });
    }, [multiDraft, relationPlan, t]);

    // Escape leert die Mehrfachauswahl — außer das Neue-Gruppe-Modal ist
    // offen (dort schließt Escape nur das Modal, die Auswahl bleibt).
    useEffect(() => {
        if ((selectedIds.size === 0 && selectedEdgeIds.size === 0) || newGroupOpen) return;
        function onKey(e: KeyboardEvent) {
            if (e.key === 'Escape') clearSelection();
        }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [selectedIds, selectedEdgeIds, newGroupOpen, clearSelection]);

    // ── Auswahl → Gruppe ─────────────────────────────────────────────────
    // Lücken-Kaskade im Thunk: bei Rahmen-Gruppen werden SUs auf Pfaden
    // zwischen zwei Mitgliedern mit aufgenommen (nur gruppenfreie).
    const notifyCascade = useCallback((cascaded: string[]) => {
        if (cascaded.length === 0) return;
        const nameOf = new Map(allSus.map(s => [s.id, s.name]));
        const names = cascaded
            .map(id => nameOf.get(id) ?? id)
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        notifications.show({
            message: t('canvas.cascaded', { count: cascaded.length, names: names.join(', ') }),
        });
    }, [allSus, t]);

    // Plan → Dialog-Daten (Namen auflösen).
    const planToData = useCallback((plan: GroupMemberPlan, targetName: string): AssignConfirmData => {
        const suName = new Map(allSus.map(s => [s.id, s.name]));
        const grpName = new Map(allGroups.map(g => [g.id, g.name]));
        return {
            targetName,
            conflicts: plan.conflicts.map(c => ({
                suName: suName.get(c.suId) ?? c.suId,
                groupName: grpName.get(c.groupId) ?? c.groupId,
            })),
            breaks: plan.breaks.map(b => ({
                suName: suName.get(b.suId) ?? b.suId,
                groupName: grpName.get(b.groupId) ?? b.groupId,
            })),
        };
    }, [allSus, allGroups]);

    /**
     * Nach dem Einhängen MEHRERER ganzer Gruppen als Untergruppen
     * (2026-11-08): fragen, ob sie Gruppenphasen der Mutter werden sollen —
     * mit dem Plan aus `planSubgroupsToPhases` (die Gruppen sind in diesem
     * Moment schon Untergruppen, der Plan liest den aktuellen Store).
     */
    function offerPhases(parentId: string, parentName: string, subgroupIds: string[]) {
        if (subgroupIds.length < 2) return;
        const plan = dispatch(planSubgroupsToPhases(parentId, subgroupIds));
        const groups = subgroupIds.map(id => {
            const g = allGroups.find(x => x.id === id);
            return { id, name: g?.name ?? id, color: g?.color ?? '#868e96' };
        });
        setPhaseOffer({ parentId, parentName, groups, plan });
    }

    function doAssign(groupId: string, suIds: string[], extra: string[] = []) {
        pendingFlyRef.current = { groupId, suIds, prevLayout: layout };
        notifyCascade(dispatch(safeAddGroupMembers(groupId, [...suIds, ...extra])));
        clearSelection();
        setMenu(null);
    }

    /** Gruppenphase zuordnen (2026-11-10): Ziel-SUs müssen in der Gruppe der Phase liegen — der Thunk prüft Chronologie und lehnt ab. */
    function assignToGroupPhase(phaseId: string) {
        const suIds = menuTargetIds();
        setMenu(null);
        if (suIds.length === 0) return;
        if (assignSusToGroupPhase(phaseId, suIds) > 0) clearSelection();
    }

    /** Zuordnung samt Meldungen — auch für die Ablage im Gruppenphasen-Band (2026-11-29); liefert die Zahl der zugeordneten SUs. */
    function assignSusToGroupPhase(phaseId: string, suIds: string[]): number {
        const outcome = dispatch(safeAddGroupPhaseMembers(phaseId, suIds));
        const nameOf = new Map(layout.nodes.map(n => [n.id, n.name]));
        const names = (ids: string[]) => ids.map(id => nameOf.get(id) ?? id).join(', ');
        const phase = groupPhases.find(p => p.id === phaseId);
        if (outcome.added.length > 0) {
            notifications.show({ message: t('canvas.groupPhaseAssigned', { count: outcome.added.length, phase: phase?.name ?? '', names: names(outcome.added) }) });
        }
        if (outcome.cascaded.length > 0) {
            notifications.show({ message: t('canvas.groupPhaseCascaded', { count: outcome.cascaded.length, names: names(outcome.cascaded) }) });
        }
        if (outcome.rejected.length > 0) {
            notifications.show({
                color: 'red',
                title: t('canvas.groupPhaseRejected', { count: outcome.rejected.length }),
                message: outcome.rejected.map(r => `${nameOf.get(r.suId) ?? r.suId}: ${r.message}`).join(' · '),
                autoClose: 15000,
            });
        }
        return outcome.added.length;
    }

    function assignToGroup(groupId: string): 'done' | 'dialog' {
        // GANZE markierte Gruppen werden UNTERGRUPPEN der Zielgruppe
        // (2026-11-07: vorher wanderten
        // nur die SUs und die alte Gruppe blieb leer zurück — ohne Rahmen
        // „verschwunden"). Nur Gruppen, die der Zyklus-Wächter zulässt
        // (nicht die Zielgruppe selbst, kein Vorfahr); ihre SUs bleiben.
        const subgroups = selectionSummary.groups.filter(
            g => !g.virtual && canAddSubgroup(allGroups, groupId, g.id),
        );
        const covered = new Set(subgroups.flatMap(g => g.memberIds));
        const suIds = menuTargetIds().filter(id => !covered.has(id));
        if (suIds.length === 0 && subgroups.length === 0) return 'done';
        for (const g of subgroups) dispatch(addSubgroup({ parentId: groupId, childId: g.id }));
        offerPhases(groupId, allGroups.find(g => g.id === groupId)?.name ?? groupId, subgroups.map(g => g.id));
        if (suIds.length === 0) {
            const gname = allGroups.find(g => g.id === groupId)?.name ?? groupId;
            notifications.show({
                message: t('canvas.subgroupsAssigned', { group: gname, count: subgroups.length, names: subgroups.map(g => g.name).join(', ') }),
            });
            pendingFlyRef.current = { groupId, suIds: subgroups.flatMap(g => g.memberIds), prevLayout: layout };
            clearSelection();
            setMenu(null);
            return 'done';
        }
        // Zwischen-Knoten-Prüfung (2026-07-26): Zwischen-SUs in fremden
        // Gruppen bzw. gebrochene fremde Rahmen → erst der Dialog.
        const plan = dispatch(planGroupMembers(groupId, suIds));
        if (plan.conflicts.length > 0 || plan.breaks.length > 0) {
            const gname = allGroups.find(g => g.id === groupId)?.name ?? groupId;
            setAssignConfirm({
                data: planToData(plan, gname),
                groupId,
                suIds,
                conflictIds: plan.conflicts.map(c => c.suId),
            });
            setMenu(null);
            return 'dialog';
        }
        doAssign(groupId, suIds);
        return 'done';
    }

    /**
     * Ziel-SUs aus einer Gruppe ENTFERNEN (2026-07-29).
     *
     * Bewusst OHNE Gegenstück zur Lücken-Kaskade: die Kaskade nimmt beim
     * Hinzufügen dazwischenliegende SUs mit auf, damit der Rahmen nicht
     * löchrig wird — beim Entfernen ist das Gegenteil richtig, denn welche
     * der mitgenommenen SUs jetzt noch dazugehören, ist eine fachliche
     * Entscheidung des Users und keine Ableitung. Entfernt wird deshalb
     * exakt, was ausgewählt ist; ein dadurch löchriger Rahmen ist sichtbar
     * und korrigierbar. Alle Dispatches laufen in EINEM Task → ein
     * Undo-Schritt.
     */
    function removeFromGroup(groupId: string) {
        const suIds = menuTargetIds();
        if (suIds.length === 0) return;
        const group = allGroups.find(g => g.id === groupId);
        const affected = suIds.filter(id => group?.members.includes(id));
        for (const suId of affected) dispatch(removeMember({ groupId, suId }));
        if (affected.length > 0) {
            notifications.show({
                message: t('canvas.removedFromGroup', { group: group?.name ?? groupId, count: affected.length }),
            });
        }
        clearSelection();
        setMenu(null);
    }

    function openNewGroupModal(virtual = false) {
        // Ziel-SUs fürs Modal fixieren: Hover ohne Auswahl → dieser Knoten
        // wird zur Auswahl (createGroupFromSelection liest selectedIds).
        if (selectedIds.size === 0 && menu?.node) setSelectedIds(new Set([menu.node.id]));
        const n = allGroups.filter(g => !!g.virtual === virtual).length + 1;
        setNewGroupName(t(virtual ? 'canvas.newVirtualDefaultName' : 'canvas.newGroupDefaultName', { n }));
        setNewGroupColor(GROUP_COLORS[allGroups.length % GROUP_COLORS.length]);
        setNewGroupVirtual(virtual);
        setMenu(null);
        setNewGroupOpen(true);
    }

    /** Meldung nach dem Füllen einer virtuellen Gruppe (direkte SUs + eingehängte Gruppen). */
    function notifyVirtual(groupId: string, res: { direct: string[]; subgroups: string[] }) {
        const group = allGroups.find(g => g.id === groupId);
        notifications.show({
            message: t('canvas.virtualAssigned', { group: group?.name ?? groupId, direct: res.direct.length, subgroups: res.subgroups.length }),
        });
    }

    /** Auswahl in eine bestehende VIRTUELLE Gruppe (Obergruppen-Regel in addToVirtualGroup). */
    function assignToVirtualGroup(groupId: string) {
        const suIds = menuTargetIds();
        if (suIds.length === 0) return;
        pendingFlyRef.current = { groupId, suIds, prevLayout: layout };
        notifyVirtual(groupId, dispatch(addToVirtualGroup(groupId, suIds)));
        clearSelection();
        setMenu(null);
    }

    function createVirtualGroupFromSelection() {
        const name = newGroupName.trim();
        const suIds = [...selectedIds];
        if (!name || suIds.length === 0) return;
        const created = dispatch(addGroup({ name, color: newGroupColor, visible: true, virtual: true }));
        pendingFlyRef.current = { groupId: created.payload.id, suIds, prevLayout: layout };
        const res = dispatch(addToVirtualGroup(created.payload.id, suIds));
        notifications.show({
            message: t('canvas.virtualAssigned', { group: name, direct: res.direct.length, subgroups: res.subgroups.length }),
        });
        clearSelection();
        setNewGroupOpen(false);
    }

    function doCreateGroup(name: string, color: string, suIds: string[], extra: string[] = [], subgroupIds: string[] = []) {
        // addGroup erzeugt die id im prepare — die dispatchte Action trägt sie.
        const created = dispatch(addGroup({ name, color, visible: true }));
        // Ganze markierte Gruppen werden UNTERGRUPPEN (2026-11-07) — ihre SUs
        // bleiben, wo sie sind.
        for (const childId of subgroupIds) dispatch(addSubgroup({ parentId: created.payload.id, childId }));
        offerPhases(created.payload.id, name, subgroupIds);
        pendingFlyRef.current = {
            groupId: created.payload.id,
            suIds: [...suIds, ...subgroupIds.flatMap(groupMemberIds)],
            prevLayout: layout,
        };
        if (suIds.length + extra.length > 0) {
            notifyCascade(dispatch(safeAddGroupMembers(created.payload.id, [...suIds, ...extra])));
        }
        clearSelection();
        setNewGroupOpen(false);
    }

    function createGroupFromSelection() {
        const name = newGroupName.trim();
        // Ganze markierte (echte) Gruppen werden Untergruppen der neuen
        // Gruppe (2026-11-07: auch möglich, wenn nur Gruppen
        // ausgewählt sind); direkte Mitglieder werden nur die übrigen SUs.
        const realGroups = selectionSummary.groups.filter(g => !g.virtual);
        const subgroupIds = realGroups.map(g => g.id);
        const covered = new Set(realGroups.flatMap(g => g.memberIds));
        const suIds = [...selectedIds].filter(id => !covered.has(id));
        if (!name || (suIds.length === 0 && subgroupIds.length === 0)) return;
        if (suIds.length === 0) {
            doCreateGroup(name, newGroupColor, [], [], subgroupIds);
            return;
        }
        // Zwischen-Knoten-Prüfung (2026-07-26) — genau der Fall „Gruppe 17
        // aus 12/18/19 mitten in C" (Snapshots 09-02-02/10-46-45): die
        // neuen Mitglieder liegen zwischen Mitgliedern einer fremden
        // Gruppe → deren Rahmen bricht → erst der Dialog.
        const plan = dispatch(planGroupMembers(null, suIds));
        if (plan.conflicts.length > 0 || plan.breaks.length > 0) {
            setAssignConfirm({
                data: planToData(plan, name),
                groupId: null,
                newName: name,
                newColor: newGroupColor,
                suIds,
                subgroupIds,
                conflictIds: plan.conflicts.map(c => c.suId),
            });
            setNewGroupOpen(false);
            return;
        }
        doCreateGroup(name, newGroupColor, suIds, [], subgroupIds);
    }

    // ── Auswahl → PERIODE (2026-07-26)──────────────────────
    // Dritter Zuweisungs-Pfad neben Perioden-Editor und Relationen-Screen.
    // Läuft über denselben Thunk: harte Validierung (Perioden-Schranken),
    // Lücken-Kaskade und Zeitgleich-Propagation gelten unverändert;
    // abgelehnte SUs werden gemeldet statt still verworfen.
    function assignPeriod(periodId: string) {
        const suIds = menuTargetIds();
        if (suIds.length === 0) return;
        assignPeriodTo(periodId, suIds);
        clearSelection();
        setMenu(null);
    }

    /** Zuweisung samt Meldungen — auch für die Ablage im Band (2026-11-28); lässt die Markierung stehen. */
    function assignPeriodTo(periodId: string, suIds: string[]) {
        const result = dispatch(safeAddPeriodMembers(periodId, suIds));
        const nameOf = new Map(allSus.map(s => [s.id, s.name]));
        const pName = allPeriods.find(p => p.id === periodId)?.name ?? periodId;
        const accepted = suIds.length - result.rejected.length;
        if (result.rejected.length > 0) {
            notifications.show({
                color: 'orange',
                title: accepted > 0 ? t('canvas.assignPartial') : t('canvas.assignImpossible'),
                message: describeRejectedAssignments(result.rejected, id => nameOf.get(id) ?? id),
            });
        }
        if (accepted > 0) {
            const extras = [
                ...result.cascaded.map(id => nameOf.get(id) ?? id),
                ...result.propagated.map(id => nameOf.get(id) ?? id),
            ];
            notifications.show({
                color: 'teal',
                message:
                    t('canvas.periodAssigned', { name: pName, count: accepted }) +
                    (extras.length > 0 ? t('canvas.periodAssignedExtras', { names: extras.join(', ') }) : ''),
            });
        }
    }

    // ── Auswahl → SU-Typ ─────────────────────────────────────────────────
    // Typ aus dem Typen-Menü für alle ausgewählten SUs setzen (bestimmt die
    // Zeichenform). Wie im SU-Panel gilt die Zuweisung pro SU — bei
    // same-as-Klassen also für den Repräsentanten-Knoten.
    // Seit 2026-10-31 für die GANZE Gleichsetzungs-Klasse (gleichgesetzte
    // SEs müssen in allem übereinstimmen); bei weiteren Mitgliedern erst Rückfrage.
    function assignType(typeName: string) {
        const suIds = menuTargetIds();
        if (suIds.length === 0) return;
        clearSelection();
        setMenu(null);
        requestTypeChange(suIds, targets => {
            dispatch(setSuTypeForClass(targets, typeName, undefined));
            notifications.show({
                message: t('canvas.typeAssigned', { name: typeName, count: targets.length }),
            });
        });
    }

    /** Typ + Subtyp aus dem Akkordeon (2026-11-07) — gleicher Klassen-Dialog wie beim Typ. */
    function assignSubtype(typeName: string, subtypeName: string) {
        const suIds = menuTargetIds();
        if (suIds.length === 0) return;
        clearSelection();
        setMenu(null);
        requestTypeChange(suIds, targets => {
            dispatch(assignSuSubtype(targets, typeName, subtypeName));
            notifications.show({
                message: t('canvas.typeAssigned', { name: `${typeName} · ${subtypeName}`, count: targets.length }),
            });
        });
    }

    // ── Auswahl → Relationen zu anzuklickenden Ziel-SUs (2026-08-01,
    // ersetzt das direkte „Auswahl ist … als diese SU" vom
    // 2026-07-31, dessen Sofort-Anlegen ohne Vorschau nicht gefiel) ───────
    /** Aus dem Inspektor (2026-11-30): Ziel-Anklick-Modus für die Markierung — eine SU direkt, mehrere mit Bestätigung. */
    function beginRelation(rel: GraphActionRel) {
        if (selectedNames.length === 0) return;
        setMenu(null);
        if (selectedNames.length === 1) {
            setRelationDraft({ sourceId: selectedNames[0].id, sourceName: selectedNames[0].name, rel });
            return;
        }
        setMultiDraft({ sourceIds: selectedNames.map(n => n.id), rel, targetIds: [] });
    }

    /** Übrige Funktionen des Kontextmenüs für die Inspektoren — wirken auf die Markierung. */
    const graphActions: GraphActionsProps = {
        count: selectedNames.length,
        onRelation: beginRelation,
        onNeighborhood: () => setNeighborhoodIds(menuTargetIds()),
        onExport: () => navigate(`/app/project/export?sus=${encodeURIComponent(menuTargetIds().join(','))}`),
        onNewVirtualGroup: () => openNewGroupModal(true),
        virtualGroups: sortedVirtualGroups.map(g => ({ id: g.id, name: g.name })),
        onAssignVirtualGroup: assignToVirtualGroup,
        groupPhases: groupPhases.map(p => {
            const g = allGroups.find(x => x.id === p.groupId);
            return { id: p.id, label: g ? `${g.name} · ${p.name}` : p.name };
        }),
        onAssignGroupPhase: assignToGroupPhase,
        removableGroups: selectionRemovableGroups,
        onRemoveFromGroup: removeFromGroup,
        onBetweenPeriods: allPeriods.length > 0 ? () => setBoundIds(menuTargetIds()) : undefined,
    };

    /** Mehrfach-Modus starten: die AUSWAHL ist … als die noch zu wählenden Ziele. */
    function startMultiRelationDraft(rel: DraftRel) {
        if (!menu) return;
        const sourceIds = new Set(selectedIds);
        if (menu.node) sourceIds.add(menu.node.id); // Rechtsklick nimmt den Knoten ohnehin auf
        setMultiDraft({ sourceIds: [...sourceIds], rel, targetIds: [] });
        setMenu(null);
    }

    // Batch-Validierung (Quelle × Ziele) → Bestätigungsdialog. validateMany
    // prüft sequenziell MIT den bereits akzeptierten Kandidaten — zwei
    // einzeln gültige Kanten können erst zusammen einen Zyklus schließen.
    /** Zeitgleich/Gleichsetzen anlegen: Anker = erste Quelle, Rest + Ziele werden angehängt (wie 2D/3D). */
    function finishClass(kind: 'contemporary' | 'sameAs', anchor: string, others: string[]) {
        if (kind === 'contemporary') {
            const added = classActions.addContemporary(anchor, others);
            if (added > 0) notifications.show({ color: 'teal', title: t('canvas.contemporaryDone', { count: added }), message: t('canvas.classHint') });
        } else {
            classActions.addSameAs(anchor, others);
        }
        setMultiDraft(null);
        clearSelection();
    }

    function openRelationPlan() {
        if (!multiDraft || multiDraft.targetIds.length === 0) return;
        if (multiDraft.rel === 'contemporary' || multiDraft.rel === 'sameAs') {
            const [anchor, ...rest] = multiDraft.sourceIds;
            finishClass(multiDraft.rel, anchor, [...rest, ...multiDraft.targetIds]);
            return;
        }
        showRelationPlan(multiDraft.sourceIds, multiDraft.targetIds, multiDraft.rel);
    }

    /** Quellen × Ziele validieren (Redundanz gegen ALLE geplanten Kanten) → Bestätigungsdialog. */
    function showRelationPlan(sourceIds: string[], targetIds: string[], rel: 'juenger' | 'aelter') {
        const nameOf = new Map(layout.nodes.map(n => [n.id, n.name]));
        const pairs: { from: string; to: string }[] = [];
        for (const t of targetIds)
            for (const s of sourceIds)
                pairs.push(rel === 'juenger' ? { from: s, to: t } : { from: t, to: s });
        const results = validateEdgesBatch(pairs, { finalRedundancy: true });
        const plan: RelationPlan = { rel, planned: [], skipped: [] };
        results.forEach((res, i) => {
            const { from, to } = pairs[i];
            const fromName = nameOf.get(from) ?? from;
            const toName = nameOf.get(to) ?? to;
            if (res.valid) {
                plan.planned.push({ fromId: from, fromName, toId: to, toName, redundant: res.redundant });
            } else {
                plan.skipped.push({ fromName, toName, reason: invalidEdgeReason(res), ...(!res.valid && res.reason === 'contemporary' && res.contemporary ? { dissolve: { fromId: from, toId: to, pairIds: res.contemporary.pairIds } } : {}) });
            }
        });
        setRelationPlan(plan);
    }

    // Bestätigung: alle Dispatches laufen in EINEM Task → ein Undo-Schritt.
    // Der Plan wurde beim Öffnen des (blockierenden) Dialogs validiert,
    // dazwischen kann sich der Graph nicht ändern.
    function confirmRelationPlan() {
        if (!relationPlan) return;
        // Auto-Zoom (2026-08-01): nach dem Re-Layout auf die
        // beteiligten Knoten fliegen. baseLayout = das NOCH ALTE Layout —
        // der Effekt unten wartet, bis ein anderes Layout-Objekt da ist.
        const zoomIds = new Set<string>();
        for (const r of relationPlan.planned) {
            zoomIds.add(r.fromId);
            zoomIds.add(r.toId);
        }
        if (zoomIds.size > 0) {
            relZoomRef.current = {
                ids: zoomIds,
                pairs: relationPlan.planned.map(r => ({ from: r.fromId, to: r.toId })),
                baseLayout: layout,
            };
        }
        for (const r of relationPlan.planned) dispatch(addEdge(r.fromId, r.toId, 'earlierThan'));
        const redundant = relationPlan.planned.filter(r => r.redundant).length;
        notifications.show({
            color: redundant > 0 ? 'yellow' : undefined,
            title: t('canvas.relationsCreated', { count: relationPlan.planned.length }),
            message:
                (redundant > 0 ? t('canvas.relationsRedundant', { n: redundant }) : '') +
                t('canvas.relationsCreatedHint'),
        });
        setRelationPlan(null);
        setMultiDraft(null);
        clearSelection();
    }

    /** Ziel-anklicken-Modus starten (ohne Auswahl): nächster Knoten-Klick schließt die Relation. */
    function startRelationDraft(rel: DraftRel) {
        if (!menu?.node) return;
        setRelationDraft({ sourceId: menu.node.id, sourceName: menu.node.name, rel });
        setMenu(null);
    }

    // Zoom-Untergrenze an die Graph-Ausdehnung gekoppelt: so weit
    // herauszoomen, dass der GANZE Graph in den Container passt (mit etwas
    // Luft: ×0,9) — aber nicht viel weiter. Kleine Graphen: nie unter 100 %
    // (schon alles sichtbar). Von Wheel-Zoom UND Gruppen-Flug benutzt.
    const minZoom = useCallback(
        () => fitMinZoom(containerRef.current, layout, leftGutter),
        [layout, leftGutter],
    );

    // ── Animierter Flug: gemeinsamer Animator für SU- und Gruppen-Ziele ──
    const flyToView = useCallback((target: { scale: number; tx: number; ty: number }) => {
        const from = { ...persistedView };
        stopFly();
        // Kamerafahrten bleiben auch bei „Bewegung reduzieren“ (2026-11-18)
        // — sie dienen der Orientierung, nicht der Zierde.
        const t0 = performance.now();
        const step = (now: number) => {
            const t = Math.min(1, (now - t0) / FLY_MS);
            const k = easeInOutCubic(t);
            const v = {
                scale: from.scale + (target.scale - from.scale) * k,
                tx: from.tx + (target.tx - from.tx) * k,
                ty: from.ty + (target.ty - from.ty) * k,
            };
            if (t < 1) {
                previewView(v);
                flyRef.current = requestAnimationFrame(step);
            } else {
                flyRef.current = null;
                commitView(v);
            }
        };
        flyRef.current = requestAnimationFrame(step);
    }, [stopFly, previewView, commitView]);

    // „Gehe zu": Flug zu einer SU.
    const flyTo = useCallback((nodeId: string, keepSelection = false) => {
        const node = layout.nodes.find(n => n.id === nodeId);
        const rect = containerRef.current?.getBoundingClientRect();
        if (!node || !rect) return;
        // keepSelection (Auswahl-Fenster, 2026-11-07): nur hinfliegen, die
        // Markierung bleibt unverändert.
        if (!keepSelection) selectOnly([nodeId]);
        // Beim Anflug mindestens auf 100 % zoomen — sonst „fliegt" man
        // herausgezoomt an einen unlesbaren Punkt.
        const targetScale = Math.max(persistedView.scale, 1);
        const cx = node.x + node.width / 2;
        const cy = node.y + node.height / 2;
        flyToView({
            scale: targetScale,
            tx: rect.width / 2 - targetScale * cx,
            ty: rect.height / 2 - targetScale * cy,
        });
    }, [layout, flyToView, selectOnly]);

    // Wechsel der SU im Inspektor → Flug zum Knoten (Wunsch je `seq` einmal).
    const inspectorFlyDone = useRef(0);
    useEffect(() => {
        if (!inspectorFly || inspectorFly.seq === inspectorFlyDone.current) return;
        inspectorFlyDone.current = inspectorFly.seq;
        flyTo(inspectorFly.id, true);
    }, [inspectorFly, flyTo]);

    /** Nachbar-Namen im Knoten-Menü als Links: Klick schließt das Menü und fliegt zum Knoten (2026-10-22). */
    const neighborLinks = (list: { id: string; name: string }[]) => list.length === 0 ? '—' : list.map((n, i) => (
        <span key={n.id}>
            {i > 0 && ', '}
            <Anchor
                component="button"
                type="button"
                size="sm"
                onClick={() => { setMenu(null); flyTo(n.id); triggerFlash([n.id]); }}
            >
                {n.name}
            </Anchor>
        </span>
    ));

    // Fokus-SU aus ?su=<id> (Relationen- ODER Analyse-Screen): animierter
    // FLUG statt hartem Sprung (2026-07-26) + Kurz-Highlight
    // mit Ausfaden statt dauerhafter blauer Umrandung. Bewusst OHNE
    // Auswahl — eine Auswahl bliebe stehen und färbte den Knoten dauerhaft.
    // Der Flug läuft nur EINMAL pro Fokus-SU (2026-07-26 abends):
    // der Effekt hängt auch am Layout, und „Neu berechnen" flog sonst
    // bei jedem Re-Layout wieder auf die längst konsumierte SU.
    const focusFlownRef = useRef<string | null>(null);
    useEffect(() => {
        if (!focusNodeId || focusFlownRef.current === `${focusSeq}:${focusNodeId}`) return;
        const node = layout.nodes.find(n => n.id === focusNodeId);
        if (!node) return;
        // Flug ERST im Macrotask starten (Fix 2026-07-31): Reacts StrictMode
        // fährt im Dev jeden Effekt auf → ab → wieder auf, und der
        // Ab-Schritt cancelte über den Unmount-stopFly das soeben geplante
        // Animations-Frame — der Flug starb mit 0 Frames, `flownRef` war
        // aber schon gesetzt, also gab es keinen zweiten Versuch. Sichtbar
        // wurde das erst, seit der Modul-Layout-Cache das Layout schon im
        // ERSTEN Effekt-Lauf liefert (früher fand der erste Lauf noch kein
        // Layout, und erst der Lauf NACH dem StrictMode-Zyklus flog — der
        // überlebte). Der Timeout feuert nach dem Zyklus; `flownRef` wird
        // erst beim tatsächlichen Start gesetzt, das Cleanup räumt bei
        // echtem Unmount auf.
        const t = window.setTimeout(() => {
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect) return;
            focusFlownRef.current = `${focusSeq}:${focusNodeId}`;
            const targetScale = Math.max(persistedView.scale, 1);
            flyToView({
                scale: targetScale,
                tx: rect.width / 2 - targetScale * (node.x + node.width / 2),
                ty: rect.height / 2 - targetScale * (node.y + node.height / 2),
            });
            triggerFlash([focusNodeId]);
        }, 0);
        return () => window.clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focusNodeId, focusSeq, layout]);

    // Flug-Wunsch aus dem PRÜFBERICHT (2026-07-31): wie der ?su=-Flug, aber
    // wiederholbar (seq) — derselbe Befund darf mehrfach angesprungen
    // werden. Gleiche StrictMode-Absicherung per Macrotask (s. o.).
    // Seit 2026-08-02 auch als PUNKT-Ziel (klickbare Koordinaten im
    // Bericht): Flug auf die Welt-Koordinate + Punkt-Ring als Highlight.
    const flyReqDoneRef = useRef(0);
    useEffect(() => {
        if (!flyRequest || flyRequest.seq === flyReqDoneRef.current) return;
        const node = flyRequest.id ? layout.nodes.find(n => n.id === flyRequest.id) : undefined;
        const pt = flyRequest.pt;
        if (!node && !pt) return;
        const t = window.setTimeout(() => {
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect) return;
            flyReqDoneRef.current = flyRequest.seq;
            setMisread(flyRequest.path && flyRequest.path.length > 1 ? { path: flyRequest.path, layout } : null);
            const targetScale = Math.max(persistedView.scale, 1);
            const cx = node ? node.x + node.width / 2 : pt!.x;
            const cy = node ? node.y + node.height / 2 : pt!.y;
            flyToView({
                scale: targetScale,
                tx: rect.width / 2 - targetScale * cx,
                ty: rect.height / 2 - targetScale * cy,
            });
            if (node) triggerFlash([node.id]);
            else triggerFlash([], [], [pt!]);
        }, 0);
        return () => window.clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [flyRequest, layout]);

    // Flug auf ein Rechteck (Gruppen-Container): Zoom so, dass es ganz in
    // den Container passt — gedeckelt, damit Mini-Gruppen nicht bildfüllend
    // aufgeblasen werden.
    const flyToRect = useCallback((x: number, y: number, w: number, h: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || w <= 0 || h <= 0) return;
        const PAD = 40;
        const fit = Math.min(rect.width / (w + 2 * PAD), rect.height / (h + 2 * PAD));
        const targetScale = Math.max(minZoom(), Math.min(fit, 1.5));
        const cx = x + w / 2;
        const cy = y + h / 2;
        flyToView({
            scale: targetScale,
            tx: rect.width / 2 - targetScale * cx,
            ty: rect.height / 2 - targetScale * cy,
        });
    }, [minZoom, flyToView]);

    // Auto-Zoom auf frisch angelegte Relationen (2026-08-01):
    // confirmRelationPlan hinterlegt die beteiligten Knoten/Kanten-Paare +
    // das damals aktuelle Layout; erst wenn ein NEUES Layout-Objekt ankommt
    // (das Re-Layout mit den neuen Kanten), fliegt die Ansicht auf deren
    // Bounding-Box und die neuen Knoten + Kanten leuchten kurz auf
    // (Ausfade-Overlay). Der Vergleich mit baseLayout verhindert den Flug
    // auf dem alten Layout (der Effekt feuert auch direkt nach Bestätigen).
    const relZoomRef = useRef<{
        ids: Set<string>;
        pairs: { from: string; to: string }[];
        baseLayout: typeof layout;
    } | null>(null);
    useEffect(() => {
        const req = relZoomRef.current;
        if (!req || layout === req.baseLayout) return;
        relZoomRef.current = null;
        const nodeIds: string[] = [];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const n of layout.nodes) {
            if (!req.ids.has(n.id)) continue;
            nodeIds.push(n.id);
            minX = Math.min(minX, n.x);
            minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + n.width);
            maxY = Math.max(maxY, n.y + n.height);
        }
        if (minX > maxX) return;
        flyToRect(minX, minY, maxX - minX, maxY - minY);
        // Die neu angelegten Kanten im frischen Layout über (from, to)
        // wiederfinden — ihre Store-Ids kennt der Plan nicht.
        const edgeIds = layout.edges
            .filter(e => req.pairs.some(p => p.from === e.fromId && p.to === e.toId))
            .map(e => e.id);
        triggerFlash(nodeIds, edgeIds);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [layout]);

    // „Gehe zu" für eine GRUPPE (2026-07-25): Flug auf die Bounding-Box
    // aller Geometrie-Teile der Gruppe (bei SPLIT `<gid>@@<zone>`);
    // Fallback ohne Geometrie (HIDE, NODE_BORDER, unsichtbar): Bounding-Box
    // der Mitglieds-Knoten.
    const flyToGroup = useCallback((groupId: string) => {
        const parts = layout.groups.filter(
            g => g.id === groupId || g.id.startsWith(`${groupId}@@`),
        );
        const members = new Set(allGroups.find(g => g.id === groupId)?.members ?? []);
        const boxes: { x: number; y: number; width: number; height: number }[] =
            parts.length > 0 ? parts : layout.nodes.filter(n => members.has(n.id));
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const b of boxes) {
            minX = Math.min(minX, b.x);
            minY = Math.min(minY, b.y);
            maxX = Math.max(maxX, b.x + b.width);
            maxY = Math.max(maxY, b.y + b.height);
        }
        if (minX > maxX) return;
        flyToRect(minX, minY, maxX - minX, maxY - minY);
    }, [layout, allGroups, flyToRect]);

    // „Im Graph anzeigen" aus dem Gruppen-/Perioden-Editor (2026-08-01):
    // ?group=<id> fliegt zur Gruppen-Geometrie (flyToGroup
    // inkl. SPLIT-Teile/Mitglieder-Fallback), ?period=<id> zum Band der
    // Periode/Phase. Einmal pro Wunsch; Start im Macrotask wie beim
    // ?su=-Flug (StrictMode-Doppellauf cancelt sonst die Animation).
    const focusAreaFlownRef = useRef<string | null>(null);
    useEffect(() => {
        const key = focusGroupId ? `${focusSeq}:g:${focusGroupId}` : focusPeriodId ? `${focusSeq}:p:${focusPeriodId}` : null;
        if (!key || focusAreaFlownRef.current === key) return;
        const t = window.setTimeout(() => {
            focusAreaFlownRef.current = key;
            if (focusGroupId) {
                flyToGroup(focusGroupId);
                return;
            }
            if (!focusPeriodId) return;
            const band = layout.periodBands.find(b => b.kind === 'period' && (b.id === focusPeriodId || b.linkIds?.includes(focusPeriodId)));
            if (band) {
                flyToRect(0, band.y, layout.width, band.height);
                return;
            }
            // Ohne Band (Periode ohne eigenes Band im Layout): Bounding-Box
            // der Mitglieds-Knoten, sofern welche gezeichnet sind.
            const members = new Set(allPeriods.find(p => p.id === focusPeriodId)?.members ?? []);
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const n of layout.nodes) {
                if (!members.has(n.id)) continue;
                minX = Math.min(minX, n.x);
                minY = Math.min(minY, n.y);
                maxX = Math.max(maxX, n.x + n.width);
                maxY = Math.max(maxY, n.y + n.height);
            }
            if (minX <= maxX) flyToRect(minX, minY, maxX - minX, maxY - minY);
        }, 0);
        return () => window.clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focusGroupId, focusPeriodId, focusSeq, layout]);

    // Automatische Zoom-Anpassung beim Stufen-Scrollen: die gesamte
    // gehighlightete Umgebung (Knoten + Kantenverläufe) ins Bild holen.
    // Bewusst NUR bei Stufen-Wechsel — Klicks zum Auswählen dürfen die
    // Ansicht nicht verschieben.
    const prevDepthRef = useRef(1);
    useEffect(() => {
        const prev = prevDepthRef.current;
        prevDepthRef.current = highlightDepth;
        if (highlightDepth === prev || !highlight) return;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const n of layout.nodes) {
            if (!highlight.nodeDist.has(n.id)) continue;
            minX = Math.min(minX, n.x);
            minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + n.width);
            maxY = Math.max(maxY, n.y + n.height);
        }
        for (const e of layout.edges) {
            if (!highlight.edgeIds.has(e.id)) continue;
            for (const p of e.points) {
                minX = Math.min(minX, p.x);
                minY = Math.min(minY, p.y);
                maxX = Math.max(maxX, p.x);
                maxY = Math.max(maxY, p.y);
            }
        }
        if (minX > maxX) return;
        flyToRect(minX, minY, maxX - minX, maxY - minY);
    }, [highlightDepth, highlight, layout, flyToRect]);

    // Sicherheitsnetz nach Layout-Wechseln (Fehler 2026-07-24 abends:
    // Graph wird berechnet, aber nichts angezeigt — erst nach Seiten-Reload
    // da, vor allem beim Projektwechsel): Zoom/Pan überleben als Modul-
    // Singleton (persistedView) auch den PROJEKTWECHSEL. Zeigt der gemerkte
    // Ausschnitt auf eine Stelle, an der der NEUE Graph gar nichts hat,
    // bleibt die Canvas leer — erst ein Reload setzte das Singleton zurück.
    // Deshalb: liegt nach einem neuen Layout die Graph-Fläche komplett
    // außerhalb des sichtbaren Ausschnitts, springt die Ansicht auf den
    // Ausgangszustand zurück (wie der Ansicht-Reset-Knopf). Bewusst NUR bei
    // neuem Layout geprüft — beim Pannen/Zoomen darf der User den Graphen
    // jederzeit selbst aus dem Bild schieben.
    useEffect(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        if (layout.width <= 0 || layout.height <= 0) return;
        const { scale: s, tx: px, ty: py } = persistedView;
        const worldLeft = -px / s;
        const worldTop = -py / s;
        const worldRight = (rect.width - px) / s;
        const worldBottom = (rect.height - py) / s;
        const MARGIN = 40; // knapp außerhalb gilt noch als sichtbar
        const intersects =
            worldRight > -MARGIN && worldLeft < layout.width + MARGIN &&
            worldBottom > -MARGIN && worldTop < layout.height + MARGIN;
        if (intersects) return;
        stopFly();
        commitView({ scale: 1, tx: INITIAL_PADDING, ty: INITIAL_PADDING });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [layout]);

    // Nach einer Gruppen-Zuweisung: sobald das neue Layout ankommt, zur
    // Gruppen-Geometrie fliegen (bei SPLIT alle Zonen-Teile `<gid>@@<zone>`
    // umschließen). Fallback, falls die Gruppe keine Geometrie bekam
    // (z. B. spanningGroupMode HIDE): Bounding-Box der zugewiesenen SUs.
    useEffect(() => {
        const p = pendingFlyRef.current;
        if (!p || layout === p.prevLayout) return;
        pendingFlyRef.current = null;
        const parts = layout.groups.filter(
            g => g.id === p.groupId || g.id.startsWith(`${p.groupId}@@`),
        );
        const suIdSet = new Set(p.suIds);
        const boxes: { x: number; y: number; width: number; height: number }[] =
            parts.length > 0 ? parts : layout.nodes.filter(n => suIdSet.has(n.id));
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const b of boxes) {
            minX = Math.min(minX, b.x);
            minY = Math.min(minY, b.y);
            maxX = Math.max(maxX, b.x + b.width);
            maxY = Math.max(maxY, b.y + b.height);
        }
        if (minX > maxX) return;
        flyToRect(minX, minY, maxX - minX, maxY - minY);
    }, [layout, flyToRect]);

    // KAMERAFAHRT NACH „NEU BERECHNEN" (2026-11-17: zurück in
    // den Bereich, der zuletzt relevant war, sonst trotzdem eine
    // kurze Kamerafahrt). Anker beim Klick: Auswahl, sonst die Knoten im
    // Ausschnitt (nur wenn nicht ohnehin alle sichtbar). Neues Layout da →
    // Flug auf deren Lage im neuen Layout; ohne Anker Fahrt aus der Nähe
    // heraus auf den ganzen Graphen.
    const recomputeSeqRef = useRef(recomputeSeq);
    useEffect(() => {
        if (recomputeSeq === recomputeSeqRef.current) return;
        recomputeSeqRef.current = recomputeSeq;
        let ids = [...selectedIds];
        const rect = containerRef.current?.getBoundingClientRect();
        if (ids.length === 0 && rect) {
            const { scale: s, tx, ty } = persistedView;
            const inView = layout.nodes.filter(n => {
                const cx = (n.x + n.width / 2) * s + tx;
                const cy = (n.y + n.height / 2) * s + ty;
                return cx >= 0 && cx <= rect.width && cy >= 0 && cy <= rect.height;
            });
            if (inView.length > 0 && inView.length < layout.nodes.length) ids = inView.map(n => n.id);
        }
        recomputeAnchor = { baseLayout: layout, ids };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [recomputeSeq]);
    useEffect(() => {
        const a = recomputeAnchor;
        if (!a || layout === a.baseLayout) return;
        // Macrotask wie die übrigen Flüge (StrictMode), Anker erst beim Start verbrauchen.
        const t = window.setTimeout(() => {
            if (recomputeAnchor !== a) return;
            recomputeAnchor = null;
            if (pendingFlyRef.current) return;
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect || layout.width <= 0 || layout.height <= 0) return;
            const idSet = new Set(a.ids);
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const n of layout.nodes) {
                if (!idSet.has(n.id)) continue;
                minX = Math.min(minX, n.x);
                minY = Math.min(minY, n.y);
                maxX = Math.max(maxX, n.x + n.width);
                maxY = Math.max(maxY, n.y + n.height);
            }
            if (minX <= maxX) {
                flyToRect(minX, minY, maxX - minX, maxY - minY);
                return;
            }
            const PAD = 40;
            const fit = Math.max(minZoom(), Math.min(
                rect.width / (layout.width + 2 * PAD),
                rect.height / (layout.height + 2 * PAD),
                1.5,
            ));
            const start = fit * 1.6;
            previewView({
                scale: start,
                tx: rect.width / 2 - start * (layout.width / 2),
                ty: rect.height / 2 - start * (layout.height / 2),
            });
            flyToRect(0, 0, layout.width, layout.height);
        }, 0);
        return () => window.clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [layout]);

    // Kreuzungs-Darstellung im Kanten-Pfad: ARCS = Hop-Bogen, GAPS = kleine
    // Lücke; NONE zeichnet gerade durch.
    const crossingRender: CrossingRender =
        crossingStyle === 'GAPS' ? 'gap' : crossingStyle === 'ARCS' ? 'arc' : 'none';
    const edgeColor = edgeStrokeColor(edgeTone);

    /**
     * Mitglieder-SUs einer Gruppe bzw. einer Periode/Phase — Grundlage für
     * „Rahmen/Band anklicken hebt hervor" und „als Minigraph exportieren"
     * (2026-07-29). Beide Male TRANSITIV: eine Gruppe schließt
     * ihre Untergruppen ein, eine Periode ihre Phasen. Der Klick soll das
     * meinen, was der Rahmen umschließt.
     */
    const groupMemberIds = useCallback((geometryId: string): string[] => {
        // Zonen-Teile einer aufgespaltenen Spanner-Gruppe tragen `@@<zone>`.
        const rootId = geometryId.split('@@')[0];
        const byId = new Map(allGroups.map(g => [g.id, g]));
        const out = new Set<string>();
        const stack = [rootId];
        const seen = new Set<string>();
        while (stack.length) {
            const cur = stack.pop()!;
            if (seen.has(cur)) continue;
            seen.add(cur);
            const g = byId.get(cur);
            if (!g) continue;
            for (const id of g.members) out.add(id);
            for (const sub of g.subgroupIds ?? []) stack.push(sub);
        }
        return [...out];
    }, [allGroups]);

    /** SUs einer Gruppenphase (Klick auf ihr Band, 2026-11-30). */
    const groupPhaseMemberIds = useCallback(
        (phaseId: string): string[] => groupPhases.find(p => p.id === phaseId)?.members ?? [],
        [groupPhases],
    );

    const periodMemberIds = useCallback((periodId: string): string[] => {
        const byId = new Map(allPeriods.map(p => [p.id, p]));
        const out = new Set<string>();
        const stack = [periodId];
        const seen = new Set<string>();
        while (stack.length) {
            const cur = stack.pop()!;
            if (seen.has(cur)) continue;
            seen.add(cur);
            const p = byId.get(cur);
            if (!p) continue;
            for (const id of p.members) out.add(id);
            for (const sub of p.subPeriodIds ?? []) stack.push(sub);
        }
        return [...out];
    }, [allPeriods]);

    // ── Wheel-Zoom mit Cursor-Anker ──────────────────────────────────────
    // Wir wollen: der logische Punkt unter dem Cursor bleibt unter dem
    // Cursor, egal ob wir rein- oder rauszoomen.
    //
    //   logischer Punkt unter Cursor  =  (mx - tx) / scale
    //
    // Nach dem Zoom (newScale) soll gelten:
    //   newScale * logisch + newTx = mx
    //   → newTx = mx - (newScale / scale) * (mx - tx)
    const handleWheel = useCallback((e: WheelEvent) => {
        e.preventDefault();
        // Strg+Scrollrad bei aktiver Auswahl: steuert die Nachbarschafts-
        // Stufen des Highlights (hoch = mehr Stufen, runter = weniger,
        // min. 1) — die Ansicht folgt automatisch (Auto-Zoom-Effekt oben).
        // Normales Scrollrad zoomt wie immer.
        if (selectedIds.size > 0 && e.ctrlKey) {
            if (e.deltaY < 0) {
                if (highlight?.canGrow) setHighlightDepth(d => d + 1);
            } else {
                setHighlightDepth(d => Math.max(1, d - 1));
            }
            return;
        }
        stopFly();
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        // Multiplikative Stufung — gleichmäßiges Zoom-Gefühl in beide Richtungen.
        const factor = e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
        const { scale: s, tx: px, ty: py } = persistedView;
        const newScale = Math.max(minZoom(), Math.min(MAX_ZOOM, s * factor));
        if (newScale === s) return; // Clamping erreicht — keine Bewegung

        const ratio = newScale / s;
        // Übernahme in den React-State erst 150 ms nach dem letzten Schritt.
        previewView({ scale: newScale, tx: mx - ratio * (mx - px), ty: my - ratio * (my - py) }, 150);
    }, [minZoom, stopFly, selectedIds, highlight, previewView]);

    // React's onWheel ist in React 19 passive — preventDefault wird ignoriert.
    // Daher hängen wir den Listener manuell mit `passive: false` an.
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        el.addEventListener('wheel', handleWheel, { passive: false });
        return () => el.removeEventListener('wheel', handleWheel);
    }, [handleWheel]);

    // ── GRAPH ALS BILD (2026-09-19: im Snapshot-HTML geht die
    // Navigation schnell — im Graph-Screen soll sie ebenso schnell sein).
    // Bänder, Rahmen, Zeitgleich-Verbinder, Kanten, Knoten und Namen stehen
    // in EINEM SVG-Bild (svgWriter › layoutToSvg, dieselbe Zeichnung wie
    // Export und Snapshot) — der Browser rastert es wie ein Foto, statt
    // zehntausende DOM-Elemente zu malen. Darüber liegen nur unsichtbare
    // Klick-Flächen (`visibility: hidden` + `pointer-events: all` — werden
    // nicht gemalt, fangen aber Klicks) und die wechselnden Teile (Auswahl,
    // Highlight, Kurz-Highlight, Anschluss-Punkte, Markierungen). Das Bild
    // wird mit dem Layout in IndexedDB gespeichert (layoutPersist.ts).
    // Preis: feste Farben für hellen Grund (auch im Dunkel-Schema), keine
    // Abblendung der übrigen Kanten bei einer Auswahl.
    const edgeHex = edgeStrokeHex(edgeTone);
    const renderKey = useMemo(
        () => hashString(JSON.stringify([
            GRAPH_IMAGE_VERSION, crossingStyle, showArrowheads, periodBandStyle, contemporaryStyle, edgeHex,
            showVirtualFrames, [...virtualGroupIds],
            [...nodeShape], [...nodeFillColor], [...nodeBorderColor], [...nodeRings],
            layout.groups.map(g => g.color), layout.periodBands.map(b => b.color),
            (layout.groupPhaseBands ?? []).map(b => b.color),
            // Live-Beschriftung gleichgesetzter Knoten (2026-10-08): neuer
            // Name = neues Bild, ohne Re-Layout.
            layout.nodes.map(n => n.name),
            // Geometrie (2026-10-13): ohne sie zeigte ein mit neuer Library-
            // Version gerechnetes Layout (gleiche Daten + Parameter) das ALTE
            // Bild, Klickflächen/Auswahl kamen aber aus dem neuen Layout.
            layout.engine?.libraryVersion, layout.width, layout.height,
            layout.nodes.map(n => [n.x, n.y, n.width, n.height]),
            (layout.strokes ?? []).length, layout.edges.length,
        ])),
        [crossingStyle, showArrowheads, periodBandStyle, contemporaryStyle, edgeHex, nodeShape, nodeFillColor, nodeBorderColor, nodeRings, layout, showVirtualFrames, virtualGroupIds],
    );
    const graphImage = useMemo((): PersistedImage => {
        if (persistedImage && persistedImage.renderKey === renderKey) return persistedImage;
        const mem = contentKey !== null ? imageMemo.get(contentKey) : undefined;
        if (mem && mem.renderKey === renderKey) return mem;
        const r = layoutToSvg(layout, {
            showGroups: true,
            showPeriods: true,
            crossingStyle: crossingStyle as 'ARCS' | 'GAPS' | 'NONE',
            showArrowheads,
            periodBandStyle: periodBandStyle as 'FILL' | 'OUTLINE',
            contemporaryStyle,
            shapeOf: id => nodeShape.get(id),
            fillOf: id => nodeFillColor.get(id),
            borderOf: id => nodeBorderColor.get(id),
            ringsOf: id => nodeRings.get(id),
            edgeColor: edgeHex,
            background: null,
            virtualGroupIds,
            showVirtualFrames,
        });
        return { renderKey, svg: r.svg, x: r.x, y: r.y, width: r.width, height: r.height };
    }, [layout, renderKey, persistedImage, contentKey, crossingStyle, showArrowheads, periodBandStyle, contemporaryStyle, nodeShape, nodeFillColor, nodeBorderColor, nodeRings, edgeHex, virtualGroupIds, showVirtualFrames]);
    // Im Speicher (Tab-Wechsel) und dauerhaft (Neuladen) ablegen.
    useEffect(() => {
        if (contentKey === null || projectId === null) return;
        if (imageMemo.get(contentKey) === graphImage) return;
        imageMemo.clear(); // nur das Bild des zuletzt gezeigten Layouts behalten
        imageMemo.set(contentKey, graphImage);
        if (graphImage !== persistedImage) savePersistedImage(projectId, contentKey, graphImage);
    }, [graphImage, contentKey, projectId, persistedImage]);
    // data-URL statt Blob-URL: nichts freizugeben (StrictMode-sicher).
    const imageUrl = useMemo(
        () => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(graphImage.svg),
        [graphImage],
    );

    // Klick-Handler für die gemerkten Klick-Ebenen: über eine Ref, damit die
    // Ebenen nur bei neuem Layout neu entstehen, nicht bei jedem Render.
    const hitRef = useRef({ onNodeClick, onNodeContext, onNodeDoubleClick, onNavContext, onGroupContext, groupMemberIds, groupPhaseMemberIds, tryEdgeClick, pickMembers });
    useLayoutEffect(() => {
        hitRef.current = { onNodeClick, onNodeContext, onNodeDoubleClick, onNavContext, onGroupContext, groupMemberIds, groupPhaseMemberIds, tryEdgeClick, pickMembers };
    });
    const hitLayerBack = useMemo(() => (
        <g visibility="hidden">
            {/* Perioden-/Phasen-Bänder: seit 2026-11-30 NICHT mehr
                anklickbar — der Linksklick fällt auf die Canvas durch (Kante
                wählen bzw. Auswahl aufheben). Rechtsklick öffnet weiter das
                Navigations-Menü. Ghost-Bänder bleiben stumm. */}
            {layout.periodBands.map(band => {
                if (band.kind !== 'period') return null;
                const grow = (maxBandDepth - band.depth) * BAND_INSET;
                return (
                    <rect
                        key={band.id}
                        x={-grow}
                        y={band.y}
                        width={layout.width + 2 * grow}
                        height={band.height}
                        pointerEvents="all"
                        onContextMenu={e => hitRef.current.onNavContext(e, 'period', band.id, band.name)}
                    />
                );
            })}
            {/* Gruppen-Rahmen: Klick wählt alle Mitglieder (ersetzt die
                Auswahl, Shift = dazu/heraus; 2026-11-30), Rechtsklick →
                Markierungs-Menü mit Gruppen-Kopf (2026-11-07). Liegt unter dem
                Klick eine Kante, gewinnt die Kante. */}
            {layout.groups.map(g => {
                if (isVirtualGroup(g.id) && !showVirtualFrames) return null;
                const props = {
                    pointerEvents: 'all' as const,
                    style: { cursor: 'pointer' as const },
                    onClick: (e: React.MouseEvent) => {
                        e.stopPropagation();
                        if (didRubberRef.current) return; // Drag-Ende
                        if (hitRef.current.tryEdgeClick(e)) return;
                        hitRef.current.pickMembers(e, hitRef.current.groupMemberIds(g.id));
                    },
                    // Split-Teile `<gid>@@<zone>` auf die Original-Gruppe zurückführen.
                    onContextMenu: (e: React.MouseEvent) =>
                        hitRef.current.onGroupContext(e, g.id.split('@@')[0], g.name),
                };
                return g.outline ? (
                    <path key={g.id} d={g.outline.map(roundedLoop).join(' ')} fillRule="evenodd" {...props} />
                ) : (
                    <rect key={g.id} x={g.x} y={g.y} width={g.width} height={g.height} rx={8} {...props} />
                );
            })}
            {/* Gruppenphasen-Bänder (2026-11-30): Klick wählt die SUs
                der Gruppenphase; Rechtsklick wie auf dem Rahmen der Gruppe. */}
            {(layout.groupPhaseBands ?? []).map(b => (
                <rect
                    key={`gp-${b.id}-${b.groupId}`}
                    x={b.x}
                    y={b.y}
                    width={b.width}
                    height={b.height}
                    pointerEvents="all"
                    style={{ cursor: 'pointer' }}
                    onClick={e => {
                        e.stopPropagation();
                        if (didRubberRef.current) return; // Drag-Ende
                        if (hitRef.current.tryEdgeClick(e)) return;
                        hitRef.current.pickMembers(e, hitRef.current.groupPhaseMemberIds(b.id));
                    }}
                    onContextMenu={e => {
                        const root = b.groupId.split('@@')[0];
                        hitRef.current.onGroupContext(e, root, layout.groups.find(g => g.id.split('@@')[0] === root)?.name ?? root);
                    }}
                />
            ))}
            {/* Zeitgleich-Verbinder (2026-11-30): Klick wählt die ganze
                Klasse; gezogen wird sie in onCanvasMouseDown. */}
            {(layout.contemporaryLinks ?? []).map(l => {
                if (!l.memberIds || l.memberIds.length === 0 || l.height === undefined) return null;
                const members = l.memberIds;
                const h = l.height + 8;
                return (
                    <rect
                        key={`zg-${l.id}`}
                        x={l.x1 - 4}
                        y={l.y - h / 2}
                        width={l.x2 - l.x1 + 8}
                        height={h}
                        rx={h / 2}
                        pointerEvents="all"
                        style={{ cursor: 'pointer' }}
                        onClick={e => {
                            e.stopPropagation();
                            if (didRubberRef.current) return; // Drag-Ende
                            if (hitRef.current.tryEdgeClick(e)) return;
                            hitRef.current.pickMembers(e, members);
                        }}
                    />
                );
            })}
        </g>
    ), [layout, maxBandDepth, isVirtualGroup, showVirtualFrames]);
    const hitLayerFront = useMemo(() => (
        <g visibility="hidden">
            {layout.nodes.map(node => {
                const label = fitLabel(node.name, node.width, nodeShape.get(node.id) ?? 'RECT');
                return (
                    <rect
                        key={node.id}
                        x={node.x}
                        y={node.y}
                        width={node.width}
                        height={node.height}
                        pointerEvents="all"
                        style={{ cursor: 'pointer' }}
                        onClick={e => hitRef.current.onNodeClick(e, node)}
                        onContextMenu={e => hitRef.current.onNodeContext(e, node)}
                        onDoubleClick={e => hitRef.current.onNodeDoubleClick(e, node)}
                    >
                        {label !== node.name && <title>{node.name}</title>}
                    </rect>
                );
            })}
        </g>
    ), [layout, nodeShape]);

    function resetView() {
        stopFly();
        clearSelection();
        commitView({ scale: 1, tx: INITIAL_PADDING, ty: INITIAL_PADDING });
    }

    return (
        <Stack gap={4} style={{ height: '100%', minHeight: 0, position: 'relative' }}>
            {/* SCHWEBT oben links in der Ansicht (2026-12-01: der Graph nimmt die ganze
                Höhe): Lesezeichen, „Zurücksetzen" und was gerade läuft (Auswahl, Relations-
                Entwurf). Rechts bleibt Platz für die Knöpfe von GraphView. Einzeilig, der Text
                wird abgeschnitten statt umgebrochen. */}
            <Group
                gap="xs"
                wrap="nowrap"
                align="center"
                style={{
                    position: 'absolute',
                    top: 8,
                    left: 8,
                    zIndex: 6,
                    maxWidth: 'calc(100% - 420px)',
                    padding: '2px 6px',
                    borderRadius: 'var(--mantine-radius-default)',
                    background: 'color-mix(in srgb, var(--mantine-color-body) 85%, transparent)',
                }}
            >
                <Text size="xs" c="dimmed" truncate style={{ minWidth: 0, order: 2 }}>
                    {/* Bedien-Hinweise (Zoom, Verschieben, Auswahl) und das „Gehe zu"-Feld sind weg
                        (2026-12-01) — eine SU findet man über den Inspektor bzw. die Suche oben,
                        der Graph fliegt hin. Hier steht nur noch, was gerade läuft. */}
                    {selectedIds.size > 0 && (
                        <Text component="span" size="xs" c="blue" fw={600}>
                            {t('canvas.selectionInfo', { n: selectedIds.size, depth: highlightDepth })}
                        </Text>
                    )}
                    {relationDraft && (
                        <Text component="span" size="xs" c="orange" fw={700}>
                            {relationDraft.rel === 'juenger' ? t('canvas.relationDraftYounger', { name: relationDraft.sourceName })
                                : relationDraft.rel === 'aelter' ? t('canvas.relationDraftOlder', { name: relationDraft.sourceName })
                                : relationDraft.rel === 'contemporary' ? t('canvas.relationDraftContemporary', { name: relationDraft.sourceName })
                                : t('canvas.relationDraftSameAs', { name: relationDraft.sourceName })}
                        </Text>
                    )}
                    {multiDraft && (
                        <Text component="span" size="xs" c="orange" fw={700}>
                            {multiDraft.rel === 'juenger' ? t('canvas.multiDraftYounger', { n: multiDraft.sourceIds.length, count: multiDraft.targetIds.length })
                                : multiDraft.rel === 'aelter' ? t('canvas.multiDraftOlder', { n: multiDraft.sourceIds.length, count: multiDraft.targetIds.length })
                                : multiDraft.rel === 'contemporary' ? t('canvas.multiDraftContemporary', { n: multiDraft.sourceIds.length, count: multiDraft.targetIds.length })
                                : t('canvas.multiDraftSameAs', { n: multiDraft.sourceIds.length, count: multiDraft.targetIds.length })}
                        </Text>
                    )}
                </Text>
                <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0, order: 1 }}>
                    {/* Mehrfach-Relation-Modus: Prüfen öffnet den
                        Bestätigungsdialog (Validierung + Mini-Graph). */}
                    {multiDraft && (
                        <>
                            <Button
                                color="orange"
                                disabled={multiDraft.targetIds.length === 0}
                                onClick={openRelationPlan}
                            >
                                {multiDraft.rel === 'contemporary' ? t('canvas.confirmContemporary', { n: multiDraft.sourceIds.length + multiDraft.targetIds.length })
                                    : multiDraft.rel === 'sameAs' ? t('canvas.confirmSameAs', { n: multiDraft.sourceIds.length + multiDraft.targetIds.length })
                                    : t('canvas.checkRelations', { n: multiDraft.sourceIds.length * multiDraft.targetIds.length })}
                            </Button>
                            <Button variant="default" onClick={() => setMultiDraft(null)}>
                                {t('common:cancel')}
                            </Button>
                        </>
                    )}
                    <Button variant="subtle" onClick={resetView}>
                        {t('common:reset')}
                    </Button>
                </Group>
            </Group>

            <Box
                ref={containerRef}
                data-graph-canvas
                onMouseDown={onCanvasMouseDown}
                onMouseMove={e => {
                    if (e.ctrlKey !== ctrlHeld) setCtrlHeld(e.ctrlKey);
                    if (relDrag || rubber || panning || nodeDrag) return;
                    const el = containerRef.current;
                    if (!el) return;
                    const r = el.getBoundingClientRect();
                    const { scale: sc, tx, ty } = persistedView;
                    const wx = (e.clientX - r.left - tx) / sc;
                    const wy = (e.clientY - r.top - ty) / sc;
                    const port = portAtPoint(layout.nodes, wx, wy, sc);
                    const node = port?.node ?? layout.nodes.find(n => wx >= n.x && wx <= n.x + n.width && wy >= n.y && wy <= n.y + n.height);
                    const next = node ? { id: node.id, side: port?.side ?? null } : null;
                    setHoverPort(prev => (prev?.id === next?.id && prev?.side === next?.side ? prev : next));
                    // Kante unter dem Zeiger → Hand-Cursor (anklickbar, 2026-11-30).
                    const overEdge = !node && !relationDraft && !multiDraft && e.buttons === 0 && edgesAtClient(e.clientX, e.clientY).length > 0;
                    if (overEdge !== hoverEdge) setHoverEdge(overEdge);
                }}
                onMouseLeave={() => { setHoverPort(null); setHoverEdge(false); }}
                // Das native Browser-Menü hat auf der Canvas nichts zu suchen:
                // Rechtsklick öffnet unsere eigenen Menüs, und nach einem
                // Rechtstasten-ZOOM (2026-07-29) darf gar nichts aufgehen.
                onContextMenu={e => {
                    e.preventDefault();
                    // Rechtsklick auf die FREIE Fläche bei bestehender
                    // Markierung (2026-11-07: das Kontext-Menü
                    // bezieht sich auf die gesamte Markierung): Menü
                    // für die ganze Markierung, ohne Anker-Knoten.
                    if (rightZoomRef.current || selectedIds.size === 0) return;
                    setMenu({ x: e.clientX + 4, y: e.clientY + 4, node: null });
                }}
                onClick={e => {
                    if (didRubberRef.current) return; // Drag-Ende, kein echter Klick
                    // Im Mehrfach-Relation-Modus ist die Auswahl die QUELLE —
                    // ein Klick daneben darf sie nicht auflösen (Esc bricht ab).
                    if (multiDraft) return;
                    // Kante unter dem Klick wählen (2026-11-30), sonst Auswahl aufheben.
                    if (tryEdgeClick(e)) return;
                    if (selectedIds.size > 0 || selectedEdgeIds.size > 0) clearSelection();
                }}
                style={{
                    position: 'relative',
                    overflow: 'hidden',
                    border: '1px solid var(--mantine-color-default-border)',
                    borderRadius: 'var(--mantine-radius-default)',
                    background: 'var(--mantine-color-body)',
                    flex: 1,
                    minHeight: 0,
                    cursor: panning || nodeDrag ? 'grabbing' : spaceHeld ? 'grab' : relDrag || (ctrlHeld && hoverPort?.side) ? 'crosshair' : hoverEdge ? 'pointer' : undefined,
                }}
            >
                {/* WELT-EBENE (2026-09-19): Zoom/Pan als CSS-Transform auf einer
                    eigenen Compositing-Ebene statt als SVG-Transform — s.
                    `previewView`. Das SVG hat die Größe des Layouts in Welt-
                    Koordinaten; was darüber hinausragt (Band-Beschriftung bei
                    negativem x, Band-Aufschläge), zeigt `overflow: visible`. */}
                {/* BILD-EBENE (2026-11-30): das gezeichnete Bild — nicht mehr EIN
                    <img> (das rasterte der Browser beim Rauszoomen in zu hoher
                    Auflösung nach, H5000: 10 s Stillstand), sondern Übersicht +
                    exakter Ausschnitt, s. graphRaster.ts. Eigene Ebene, damit
                    das Umschalten von `will-change` der Welt-Ebene sie nicht trifft. */}
                <div
                    ref={rasterLayerRef}
                    style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        transformOrigin: '0 0',
                        transform: viewTransform(view),
                        willChange: 'transform',
                        pointerEvents: 'none',
                    }}
                >
                    <GraphRasterLayer
                        url={imageUrl}
                        box={graphImage}
                        subscribe={subscribeView}
                        getView={getPersistedView}
                        containerRef={containerRef}
                        className={fadeKey !== null ? 'hmaMorphImg' : undefined}
                    />
                </div>
                <div
                    ref={worldLayerRef}
                    style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        transformOrigin: '0 0',
                        transform: viewTransform(view),
                        willChange: 'transform',
                    }}
                >
                <MorphStyles />
                {morph && <NodeMorphLayer morph={morph} width={layout.width} height={layout.height} />}
                <svg
                    width={Math.max(1, layout.width)}
                    height={Math.max(1, layout.height)}
                    style={{ position: 'relative', display: 'block', overflow: 'visible' }}
                >
                    <defs>
                        {/* Neutrales Diagonal-Muster für Ghost-Bänder (Perioden-Lücken) */}
                        <pattern
                            id="hma-ghost-stripes"
                            patternUnits="userSpaceOnUse"
                            width={8}
                            height={8}
                            patternTransform="rotate(45)"
                        >
                            <line
                                x1={0}
                                y1={0}
                                x2={0}
                                y2={8}
                                stroke="var(--mantine-color-dimmed)"
                                strokeWidth={1}
                                strokeOpacity={0.18}
                            />
                        </pattern>
                        {/* userSpaceOnUse: Pfeilgröße in WELT-Koordinaten (7 px;
                            bis 2026-09-06 9 px) —
                            entkoppelt von der Strichbreite, damit die Pfeile
                            nicht mit ihr wachsen, sondern wie die Knoten mit
                            dem Zoom skalieren. svgWriter.ts zeichnet identisch. */}
                        <marker
                            id="hma-arrow"
                            viewBox="0 0 10 10"
                            refX="9"
                            refY="5"
                            markerWidth="7"
                            markerHeight="7"
                            markerUnits="userSpaceOnUse"
                            orient="auto-start-reverse"
                        >
                            <path d="M 0 0 L 10 5 L 0 10 z" fill={edgeColor} />
                        </marker>
                        {/* Pfeilspitze der noch nicht gerenderten Änderungen: wächst mit
                            der Strichbreite, die den Zoom herausrechnet. */}
                        <marker
                            id="hma-arrow-pending"
                            viewBox="0 0 10 10"
                            refX="8"
                            refY="5"
                            markerWidth="4.5"
                            markerHeight="4.5"
                            orient="auto"
                        >
                            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--mantine-color-orange-filled)" />
                        </marker>
                        {/* Ausfade-Animation der Kurz-Highlights (2026-08-01):
                            kurz voll sichtbar, dann weich ausblenden. Transient
                            — im Snapshot taucht der Overlay-Pass praktisch nie
                            auf, die Keyframes stören dort nicht. */}
                        <style>
                            {'@keyframes hmaFlashFade { 0%, 35% { opacity: 1; } 100% { opacity: 0; } }'}
                        </style>
                    </defs>

                    {/* Kinder in Layout-Koordinaten; Zoom/Pan macht die
                        umgebende Welt-Ebene. Das GEZEICHNETE Bild liegt als
                        <img> darunter (graphImage); hier nur noch die
                        unsichtbaren Klick-Flächen und was sich mit der
                        Auswahl ändert (2026-09-19). */}
                    <g>
                        {hitLayerBack}

                        {/* Gruppen, deren Mitglieder komplett ausgewählt sind:
                            kräftigerer Rahmen über dem Bild (nur Strich — eine
                            Füllung würde Knoten und Kanten tönen). */}
                        {layout.groups.map(g => {
                            const memberIds = groupMemberIds(g.id);
                            if (memberIds.length === 0 || !memberIds.every(id => selectedIds.has(id))) return null;
                            const common = {
                                fill: 'none',
                                stroke: g.color,
                                strokeWidth: 3,
                                strokeOpacity: 0.9,
                                style: { pointerEvents: 'none' as const },
                                strokeDasharray: g.hull ? '6 4' : g.part ? '4 3' : undefined,
                            };
                            return g.outline ? (
                                <path key={`gsel-${g.id}`} d={g.outline.map(roundedLoop).join(' ')} fillRule="evenodd" {...common} />
                            ) : (
                                <rect key={`gsel-${g.id}`} x={g.x} y={g.y} width={g.width} height={g.height} rx={8} {...common} />
                            );
                        })}

                        {/* Ganz markierte Gruppenphasen und Zeitgleich-Klassen
                            (2026-11-30): kräftiger Rahmen wie bei den Gruppen. */}
                        {(layout.groupPhaseBands ?? []).map(b => {
                            const memberIds = groupPhaseMemberIds(b.id);
                            if (memberIds.length === 0 || !memberIds.every(id => selectedIds.has(id))) return null;
                            return (
                                <rect
                                    key={`gpsel-${b.id}-${b.groupId}`}
                                    x={b.x}
                                    y={b.y}
                                    width={b.width}
                                    height={b.height}
                                    fill="none"
                                    stroke={b.color}
                                    strokeWidth={2.5}
                                    strokeOpacity={0.9}
                                    style={{ pointerEvents: 'none' }}
                                />
                            );
                        })}
                        {(layout.contemporaryLinks ?? []).map(l => {
                            if (!l.memberIds || l.memberIds.length === 0 || l.height === undefined) return null;
                            if (!l.memberIds.every(id => selectedIds.has(id))) return null;
                            const h = l.height + 10;
                            return (
                                <rect
                                    key={`zgsel-${l.id}`}
                                    x={l.x1 - 5}
                                    y={l.y - h / 2}
                                    width={l.x2 - l.x1 + 10}
                                    height={h}
                                    rx={h / 2}
                                    fill="none"
                                    stroke="var(--mantine-color-blue-6)"
                                    strokeWidth={2}
                                    style={{ pointerEvents: 'none' }}
                                />
                            );
                        })}

                        {/* ZIEHEN (2026-11-15): Zielrahmen leuchtet in seiner
                            Farbe (atmende Füllung, wandernde Strichelung),
                            verlassene Rahmen rot gestrichelt. */}
                        {nodeDrag?.band && (() => {
                            // Ziel-Band der Ablage (2026-11-28): leuchtet wie der Zielrahmen.
                            const b = nodeDrag.band;
                            const grow = (maxBandDepth - b.depth) * BAND_INSET;
                            const box = { x: -grow, y: b.y, width: layout.width + 2 * grow, height: b.height };
                            return (
                                <g style={{ pointerEvents: 'none' }}>
                                    <rect {...box} fill={b.color} className={dragCss.bandFill} />
                                    <rect {...box} fill="none" stroke={b.color} strokeWidth={2 / scale} strokeOpacity={0.75} className={dragCss.targetFrame} />
                                </g>
                            );
                        })()}
                        {nodeDrag?.phase?.phaseId && (layout.groupPhaseBands ?? []).map(b => (
                            // Ziel-Gruppenphase der Ablage (2026-11-29).
                            b.id !== nodeDrag.phase!.phaseId ? null : (
                                <g key={`pdrag-${b.id}-${b.groupId}`} style={{ pointerEvents: 'none' }}>
                                    <rect x={b.x} y={b.y} width={b.width} height={b.height} fill={b.color} className={dragCss.targetFill} />
                                    <rect x={b.x} y={b.y} width={b.width} height={b.height} fill="none" stroke={b.color} strokeWidth={2 / scale} strokeOpacity={0.85} className={dragCss.targetFrame} />
                                </g>
                            )
                        ))}
                        {nodeDrag?.cls && (layout.contemporaryLinks ?? []).map(l => {
                            // Zeitgleich-Klasse als Ziel (grün) bzw. verlassene Klasse (rot gestrichelt).
                            const cls = nodeDrag.cls!;
                            const isTarget = l.id === cls.targetLinkId;
                            if (!isTarget && !cls.leaveLinkIds.includes(l.id)) return null;
                            const h = (l.height ?? 26) + 12;
                            const box = { x: l.x1 - 6, y: l.y - h / 2, width: l.x2 - l.x1 + 12, height: h, rx: h / 2 };
                            const color = isTarget ? 'var(--mantine-color-teal-6)' : 'var(--mantine-color-red-6)';
                            return (
                                <g key={`cdrag-${l.id}`} style={{ pointerEvents: 'none' }}>
                                    {isTarget && <rect {...box} fill={color} className={dragCss.targetFill} />}
                                    <rect {...box} fill="none" stroke={color} strokeWidth={2 / scale} className={isTarget ? dragCss.targetFrame : dragCss.sourceFrame} />
                                </g>
                            );
                        })}
                        {nodeDrag && layout.groups.map(g => {
                            const root = g.id.split('@@')[0];
                            const isTarget = root === nodeDrag.targetId;
                            const isSource = !isTarget && nodeDrag.plan.sourceIds.includes(root);
                            if (!isTarget && !isSource) return null;
                            const color = isTarget ? g.color : 'var(--mantine-color-red-6)';
                            const shape = (props: React.SVGProps<SVGRectElement> & React.SVGProps<SVGPathElement>, key: string) =>
                                g.outline ? (
                                    <path key={key} d={g.outline.map(roundedLoop).join(' ')} fillRule="evenodd" {...props} />
                                ) : (
                                    <rect key={key} x={g.x} y={g.y} width={g.width} height={g.height} rx={8} {...props} />
                                );
                            return (
                                <g key={`gdrag-${g.id}`} style={{ pointerEvents: 'none' }}>
                                    {isTarget && shape({ fill: color, stroke: 'none', className: dragCss.targetFill }, 'f')}
                                    {shape({
                                        fill: 'none',
                                        stroke: color,
                                        strokeWidth: (isTarget ? 2.5 : 2) / scale,
                                        strokeOpacity: isTarget ? 0.85 : undefined,
                                        className: isTarget ? dragCss.targetFrame : dragCss.sourceFrame,
                                    }, 's')}
                                </g>
                            );
                        })}

                        {/* Hervorgehobene Kanten der Auswahl-Umgebung (alle
                            ausgewählten SUs, bis highlightDepth Stufen) — über
                            dem Bild. Seit 2026-09-19 ohne Abblenden der übrigen
                            Kanten (die stehen fest im Bild). */}
                        {highlight !== null &&
                            edgeDrawItems(layout, id => highlight.edgeIds.has(id), crossingRender, showArrowheads).map(item => (
                                <path
                                    key={item.key}
                                    d={item.d}
                                    fill="none"
                                    stroke="var(--mantine-color-blue-6)"
                                    strokeWidth={(1.5) * 1.8}
                                    strokeLinecap="square"
                                    markerEnd={item.arrow ? 'url(#hma-arrow)' : undefined}
                                    style={{ pointerEvents: 'none' }}
                                />
                            ))}

                        {/* MARKIERTE KANTEN (2026-11-30): kräftiger und dunkler
                            als die Umgebung markierter Knoten. */}
                        {selectedEdgeIds.size > 0 &&
                            edgeDrawItems(layout, id => selectedEdgeIds.has(id), crossingRender, showArrowheads).map(item => (
                                <path
                                    key={`esel-${item.key}`}
                                    d={item.d}
                                    fill="none"
                                    stroke="var(--mantine-color-blue-8)"
                                    strokeWidth={1.5 * 2.6}
                                    strokeLinecap="square"
                                    markerEnd={item.arrow ? 'url(#hma-arrow)' : undefined}
                                    style={{ pointerEvents: 'none' }}
                                />
                            ))}

                        {/* Knoten mit Auswahl-/Ziel-/Umgebungs-Zustand neu über
                            dem Bild zeichnen; alle anderen stehen im Bild. */}
                        {layout.nodes.map(node => {
                            const isSelected = selectedIds.has(node.id);
                            // Im Mehrfach-Relation-Modus angeklickte Ziel-SUs:
                            // orange (die Auswahl/Quelle bleibt blau).
                            const isRelTarget = multiDraft?.targetIds.includes(node.id) ?? false;
                            // In der Highlight-Umgebung erreichte (nicht selbst
                            // ausgewählte) Knoten: hellerer blauer Rand.
                            const isReached =
                                !isSelected && (highlight?.nodeDist.get(node.id) ?? 0) > 0;
                            if (!isSelected && !isRelTarget && !isReached) return null;
                            const typeFill = nodeFillHex(nodeFillColor.get(node.id)) ?? '#ffffff';
                            // Feste helle Stufe (…-1) statt `…-light`: im dunklen Schema ist
                            // `…-light` ein deckendes Dunkelblau/-orange — dunkle Schrift darauf
                            // unlesbar. Das Graph-Bild ist in beiden Schemata hell, die Auswahl auch.
                            const shapeFill = isRelTarget
                                ? 'var(--mantine-color-orange-1)'
                                : isSelected
                                    ? 'var(--mantine-color-blue-1)'
                                    : typeFill;
                            const shapeStroke = isRelTarget
                                ? 'var(--mantine-color-orange-6)'
                                : isSelected
                                    ? 'var(--mantine-color-blue-6)'
                                    : 'var(--mantine-color-blue-4)';
                            const shapeStrokeWidth = isRelTarget || isSelected ? 2.5 : 2;
                            const shape = nodeShape.get(node.id) ?? 'RECT';
                            const polyPoints = shapePolygonPoints(shape, node.width, node.height);
                            const pathD = shapePathD(shape, node.width, node.height);
                            const label = fitLabel(node.name, node.width, shape);
                            // Getönte Auswahl-Füllung (…-light) ist halbtransparent
                            // — darunter eine deckende Fläche, sonst schiene die
                            // Beschriftung aus dem Bild durch.
                            const shapeEl = (fill: string, stroke: string | undefined, sw: number) =>
                                shape === 'ELLIPSE' ? (
                                    <ellipse cx={node.width / 2} cy={node.height / 2} rx={node.width / 2} ry={node.height / 2} fill={fill} stroke={stroke} strokeWidth={sw} />
                                ) : pathD ? (
                                    <path d={pathD} fill={fill} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
                                ) : polyPoints ? (
                                    <polygon points={polyPoints} fill={fill} stroke={stroke} strokeWidth={sw} strokeLinejoin="round" />
                                ) : (
                                    <rect width={node.width} height={node.height} rx={4} fill={fill} stroke={stroke} strokeWidth={sw} />
                                );
                            return (
                                <g
                                    key={`sel-${node.id}`}
                                    transform={`translate(${node.x}, ${node.y})`}
                                    className={nodeDrag && isSelected ? dragCss.ghostNode : undefined}
                                    style={{ pointerEvents: 'none' }}
                                >
                                    {shapeEl('#ffffff', undefined, 0)}
                                    {shapeEl(shapeFill, shapeStroke, shapeStrokeWidth)}
                                    <text
                                        x={node.width / 2}
                                        y={node.height / 2}
                                        textAnchor="middle"
                                        dominantBaseline="central"
                                        fontSize={fittedFontSize(node.name, node.width, shape)}
                                        fontFamily={GRAPH_IMAGE_FONT}
                                        // Auswahl-/Ziel-Füllung ist in beiden Schemata hell → dunkle Schrift;
                                        // sonst nach Kontrast zur Typ-Füllung (wie im Bild).
                                        fill={isRelTarget || isSelected ? '#212529' : readableTextColor(typeFill)}
                                    >
                                        {label}
                                    </text>
                                </g>
                            );
                        })}

                        {hitLayerFront}

                        {/* KURZ-HIGHLIGHT-OVERLAY (2026-08-01): beteiligte
                            Kanten + Ringe um beteiligte Knoten in Akzent-Blau,
                            per hmaFlashFade weich ausblendend. Key trägt
                            flash.seq — ein erneuter Flash derselben Elemente
                            startet die Animation neu. pointerEvents none, die
                            Knoten darunter bleiben klickbar. */}
                        {/* FEHLLESUNG (2026-10-24): der gelesene, aber nicht
                            existente Weg aus dem Prüfbericht in Rot — bleibt
                            bis Esc oder neues Layout. */}
                        {/* NOCH NICHT GERENDERTE ÄNDERUNGEN (2026-12-01): geschwungene
                            Pfeile in der Farbe des Knopfs „Neu berechnen" — durchgezogen =
                            kommt dazu, gestrichelt = fällt weg; Ring, wo es kein zweites
                            Ende im Bild gibt. Strichbreite mindestens 2,5 Bildschirm-Pixel,
                            damit die Marken auch herausgezoomt zu sehen sind. */}
                        {pendingMarkList.length > 0 && (() => {
                            const sw = Math.max(2.5, 2.5 / scale);
                            const dash = `${sw * 2.4} ${sw * 2.4}`;
                            const color = 'var(--mantine-color-orange-filled)';
                            return (
                                <g style={{ pointerEvents: 'none' }} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round">
                                    {pendingMarkList.map(m => m.kind === 'ring' ? (
                                        <rect
                                            key={m.key}
                                            x={m.x}
                                            y={m.y}
                                            width={m.width}
                                            height={m.height}
                                            rx={8}
                                            strokeDasharray={m.dashed ? dash : undefined}
                                        />
                                    ) : (
                                        <g key={m.key}>
                                            <path
                                                d={m.d}
                                                strokeDasharray={m.dashed ? dash : undefined}
                                                markerEnd={m.arrow ? 'url(#hma-arrow-pending)' : undefined}
                                            />
                                            {m.label && (
                                                <text
                                                    x={m.lx}
                                                    y={m.ly}
                                                    textAnchor="middle"
                                                    dominantBaseline="central"
                                                    fontSize={sw * 5.5}
                                                    fontWeight={700}
                                                    fontFamily={SVG_FONT}
                                                    fill={color}
                                                    stroke="var(--mantine-color-body)"
                                                    strokeWidth={sw * 1.6}
                                                    paintOrder="stroke"
                                                >
                                                    {m.label}
                                                </text>
                                            )}
                                        </g>
                                    ))}
                                </g>
                            );
                        })()}
                        {misread && misread.layout === layout && (
                            <polyline
                                points={misread.path.map(p => `${p.x},${p.y}`).join(' ')}
                                fill="none"
                                stroke="var(--mantine-color-red-7)"
                                strokeWidth={1.5 * 2.2}
                                strokeLinecap="square"
                                strokeLinejoin="miter"
                                style={{ pointerEvents: 'none' }}
                            />
                        )}
                        {flash && (
                            <g key={`flash-${flash.seq}`} style={{ animation: `hmaFlashFade ${FLASH_MS}ms ${MOTION_EASE_OUT} forwards`, pointerEvents: 'none' }}>
                                {edgeDrawItems(layout, id => flash.edgeIds.includes(id), crossingRender, false).map(item => (
                                    <path
                                        key={`flash-e-${item.key}`}
                                        d={item.d}
                                        fill="none"
                                        stroke="var(--mantine-color-blue-6)"
                                        strokeWidth={(1.5) * 2.2}
                                        strokeLinecap="square"
                                    />
                                ))}
                                {layout.nodes
                                    .filter(n => flash.nodeIds.includes(n.id))
                                    .map(n => (
                                        <rect
                                            key={`flash-n-${n.id}`}
                                            x={n.x - 4}
                                            y={n.y - 4}
                                            width={n.width + 8}
                                            height={n.height + 8}
                                            rx={8}
                                            fill="none"
                                            stroke="var(--mantine-color-blue-6)"
                                            strokeWidth={3}
                                        />
                                    ))}
                                {/* Freie Welt-Punkte (Prüfbericht-Koordinaten,
                                    2026-08-02): Doppel-Ring an der Stelle —
                                    dort steht kein Knoten, den man umranden
                                    könnte (z. B. eine unmarkierte Kreuzung). */}
                                {flash.pts.map((p, i) => (
                                    <g key={`flash-p-${i}`}>
                                        <circle
                                            cx={p.x}
                                            cy={p.y}
                                            r={14}
                                            fill="none"
                                            stroke="var(--mantine-color-blue-6)"
                                            strokeWidth={3}
                                        />
                                        <circle
                                            cx={p.x}
                                            cy={p.y}
                                            r={26}
                                            fill="none"
                                            stroke="var(--mantine-color-blue-6)"
                                            strokeWidth={1.5}
                                            opacity={0.6}
                                        />
                                    </g>
                                ))}
                            </g>
                        )}

                        {/* GRUPPEN-NAMEN NOCH EINMAL OBENAUF (2026-10-31:
                            die Pfeilspitzen überdeckten manchmal die Gruppen-
                            namen, diese müssen immer auf der obersten Ebene
                            liegen): im Bild stehen die Namen über allen Kanten,
                            aber Highlight- und Flash-Kanten liegen ÜBER dem Bild
                            — darum hier dieselben Texte wie in layoutToSvg,
                            nur solange eine dieser Ebenen etwas zeichnet. */}
                        {(highlight !== null || flash !== null || selectedEdgeIds.size > 0) && layout.groups.length > 0 && (
                            <g fontSize={GROUP_LABEL_FONT} fontWeight={700} fontFamily={SVG_FONT} style={{ pointerEvents: 'none' }}>
                                {layout.groups.map(g => {
                                    const virtual = isVirtualGroup(g.id);
                                    if (virtual && !showVirtualFrames) return null;
                                    const anchor = g.outlineRects?.length
                                        ? g.outlineRects.reduce((top, r) => (r.y < top.y || (r.y === top.y && r.x < top.x) ? r : top))
                                        : g;
                                    return (
                                        <text key={`glabel-${g.id}`} x={anchor.x + GROUP_LABEL_PAD} y={anchor.y + GROUP_LABEL_BAND - 4} fill={virtual ? '#adb5bd' : g.color}>
                                            {g.name}
                                        </text>
                                    );
                                })}
                            </g>
                        )}

                        {/* Anschluss-Punkte: Kanten-Endpunkte auf dem
                            Knotenrand (ein- UND ausgehend). NACH den Knoten
                            gezeichnet, damit der Punkt nicht zur Hälfte
                            unter der Knoten-Füllung verschwindet. */}
                        {showPortDots &&
                            layout.edges.map(e => {
                                if (e.points.length < 2) return null;
                                const s = e.points[0];
                                const t = e.points[e.points.length - 1];
                                const involved = highlight !== null && highlight.edgeIds.has(e.id);
                                const fill = involved
                                    ? 'var(--mantine-color-blue-6)'
                                    : 'var(--mantine-color-dimmed)';
                                const opacity = highlight !== null && !involved ? 0.35 : 1;
                                return (
                                    <g key={`port-${e.id}`} style={{ pointerEvents: 'none' }}>
                                        <circle cx={s.x} cy={s.y} r={2.75} fill={fill} fillOpacity={opacity} />
                                        <circle cx={t.x} cy={t.y} r={2.75} fill={fill} fillOpacity={opacity} />
                                    </g>
                                );
                            })}

                        {/* Port-Griffe des Knotens unter dem Zeiger (2026-11-18) —
                            unabhängig vom Schalter „Anschluss-Punkte". */}
                        {hoverPort && ctrlHeld && !relDrag && !nodeDrag && (() => {
                            const hovered = layout.nodes.find(x => x.id === hoverPort.id);
                            if (!hovered) return null;
                            // Gehört der Knoten zu einer Markierung, zeigen ALLE markierten
                            // ihre Griffe — gezogen wird von allen (2026-11-28).
                            const nodes = selectedIds.size > 1 && selectedIds.has(hovered.id)
                                ? layout.nodes.filter(x => selectedIds.has(x.id)).slice(0, MULTI_DRAG_MAX)
                                : [hovered];
                            return (
                                <g style={{ pointerEvents: 'none' }}>
                                    {nodes.flatMap(n => (['top', 'bottom'] as const).map(side => {
                                        const p = portPoint(n, side);
                                        const active = hoverPort.side === side;
                                        return (
                                            <circle
                                                key={`${n.id}-${side}`}
                                                cx={p.x}
                                                cy={p.y}
                                                r={active ? PORT_R + 1.5 : PORT_R}
                                                fill={active ? 'var(--mantine-color-orange-6)' : 'var(--mantine-color-body)'}
                                                stroke="var(--mantine-color-orange-6)"
                                                strokeWidth={1.5}
                                            />
                                        );
                                    }))}
                                </g>
                            );
                        })()}
                    </g>
                </svg>
                </div>

                <GraphMinimap
                    imageUrl={imageUrl}
                    bounds={graphImage}
                    containerRef={containerRef}
                    getView={getPersistedView}
                    subscribe={subscribeView}
                    onPreview={previewView}
                    onCommit={commitView}
                />
                {relDrag && (
                    <div
                        style={{
                            position: 'absolute',
                            left: relDrag.x + 14,
                            top: relDrag.y + 14,
                            zIndex: 20,
                            pointerEvents: 'none',
                            background: 'var(--mantine-color-body)',
                            border: `1px solid var(--mantine-color-${relDrag.rel ? 'orange' : 'gray'}-5)`,
                            borderRadius: 'var(--mantine-radius-default)',
                            padding: '3px 8px',
                            fontSize: 12,
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                            boxShadow: 'var(--mantine-shadow-sm)',
                        }}
                    >
                        {(() => {
                            if (!relDrag.target || !relDrag.rel) return t('direct.dragNoTarget');
                            const source = relDrag.count > 1 ? t('direct.dragSources', { count: relDrag.count }) : relDrag.sourceName;
                            const target = relDrag.target.name;
                            const text = relDrag.rel === 'contemporary' ? t('direct.dragContemporary', { source, target })
                                : relDrag.rel === 'juenger' ? t(relDrag.count > 1 ? 'direct.dragAboveMany' : 'direct.dragAbove', { source, target })
                                : t(relDrag.count > 1 ? 'direct.dragBelowMany' : 'direct.dragBelow', { source, target });
                            return (
                                <>
                                    {text}
                                    {relDrag.redundant > 0 && (
                                        <span style={{ color: 'var(--mantine-color-yellow-8)' }}>{' · '}{t('direct.dragRedundant', { count: relDrag.redundant })}</span>
                                    )}
                                    {relDrag.invalid > 0 && (
                                        <span style={{ color: 'var(--mantine-color-red-7)' }}>{' · '}{t('direct.dragInvalid', { count: relDrag.invalid })}</span>
                                    )}
                                </>
                            );
                        })()}
                    </div>
                )}
                {rename && (
                    <div
                        style={{ position: 'absolute', left: rename.x, top: rename.y - 15, width: rename.w, zIndex: 25 }}
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => e.stopPropagation()}
                        onDoubleClick={e => e.stopPropagation()}
                    >
                        <Tooltip label={renameError} opened={!!renameError} color="red" position="bottom" withinPortal>
                            <TextInput
                                autoFocus
                                placeholder={t('direct.renamePlaceholder')}
                                value={rename.value}
                                error={!!renameError}
                                onFocus={e => e.currentTarget.select()}
                                onChange={e => { const v = e.currentTarget.value; setRename(r => r && { ...r, value: v }); }}
                                onKeyDown={e => {
                                    e.stopPropagation();
                                    if (e.key === 'Enter') commitRename();
                                    if (e.key === 'Escape') setRename(null);
                                }}
                                onBlur={commitRename}
                            />
                        </Tooltip>
                    </div>
                )}

                {/* Bildschirm-Ebene über der Welt: Rechtecke in Container-
                    Koordinaten, unabhängig von Zoom/Pan. */}
                <svg
                    width="100%"
                    height="100%"
                    style={{ position: 'absolute', left: 0, top: 0, display: 'block', pointerEvents: 'none' }}
                >
                    {/* Relation ziehen: Leine Quelle → Zeiger, Ziel-Rahmen. */}
                    {relDrag && (
                        <g style={{ pointerEvents: 'none' }}>
                            {relDrag.target && (
                                <rect
                                    x={relDrag.target.x - 3}
                                    y={relDrag.target.y - 3}
                                    width={relDrag.target.w + 6}
                                    height={relDrag.target.h + 6}
                                    rx={5}
                                    fill="var(--mantine-color-orange-6)"
                                    fillOpacity={0.12}
                                    stroke="var(--mantine-color-orange-6)"
                                    strokeWidth={2}
                                />
                            )}
                            {relDrag.lines.map((l, i) => {
                                // Redundanz-Farbe wie im Bestätigungsdialog und im SU-Panel: gelb gestrichelt.
                                const color = !relDrag.rel ? 'var(--mantine-color-gray-6)'
                                    : l.status === 'redundant' ? 'var(--mantine-color-yellow-6)'
                                    : l.status === 'invalid' ? 'var(--mantine-color-red-6)'
                                    : 'var(--mantine-color-orange-6)';
                                return (
                                    <g key={i}>
                                        <line
                                            x1={l.sx}
                                            y1={l.sy}
                                            x2={relDrag.x}
                                            y2={relDrag.y}
                                            stroke={color}
                                            strokeWidth={2}
                                            strokeDasharray={l.status === 'redundant' ? '3 3' : l.status === 'invalid' ? '2 6' : '6 4'}
                                        />
                                        <circle cx={l.sx} cy={l.sy} r={5} fill={color} />
                                    </g>
                                );
                            })}
                            {relDrag.tp && (
                                <circle cx={relDrag.tp.x} cy={relDrag.tp.y} r={8} fill="none" stroke="var(--mantine-color-orange-6)" strokeWidth={2} />
                            )}
                            <circle cx={relDrag.x} cy={relDrag.y} r={4} fill={relDrag.rel ? 'var(--mantine-color-orange-6)' : 'var(--mantine-color-gray-6)'} />
                        </g>
                    )}

                    {/* Rubber-Band-Rechteck in Container-Koordinaten. */}
                    {rubber && (
                        <rect
                            x={Math.min(rubber.x0, rubber.x1)}
                            y={Math.min(rubber.y0, rubber.y1)}
                            width={Math.abs(rubber.x1 - rubber.x0)}
                            height={Math.abs(rubber.y1 - rubber.y0)}
                            fill="var(--mantine-color-blue-6)"
                            fillOpacity={0.08}
                            stroke="var(--mantine-color-blue-6)"
                            strokeWidth={1}
                            strokeDasharray="4 3"
                            style={{ pointerEvents: 'none' }}
                        />
                    )}

                    {/* ZIEHEN (2026-11-15): elastische Leinen von den
                        Ursprungsknoten zum Zeiger (höchstens 60). */}
                    {nodeDrag && (() => {
                        const { scale: s, tx, ty } = persistedView;
                        return layout.nodes
                            .filter(n => selectedIds.has(n.id))
                            .slice(0, 60)
                            .map(n => {
                                const sx = (n.x + n.width / 2) * s + tx;
                                const sy = (n.y + n.height / 2) * s + ty;
                                const mx = (sx + nodeDrag.x) / 2;
                                const my = (sy + nodeDrag.y) / 2 + Math.min(60, Math.hypot(nodeDrag.x - sx, nodeDrag.y - sy) * 0.15);
                                return (
                                    <g key={`tether-${n.id}`}>
                                        <path
                                            d={`M ${sx} ${sy} Q ${mx} ${my} ${nodeDrag.x} ${nodeDrag.y}`}
                                            fill="none"
                                            stroke="var(--mantine-color-blue-5)"
                                            strokeOpacity={0.55}
                                            strokeWidth={1.5}
                                            className={dragCss.tether}
                                        />
                                        <circle cx={sx} cy={sy} r={3} fill="var(--mantine-color-blue-6)" fillOpacity={0.7} />
                                    </g>
                                );
                            });
                    })()}
                </svg>

                {/* ZIEHEN: Name des Zielrahmens oben links am Rahmen + Karte
                    am Zeiger (gestapelt, Anzahl, Wirkung als farbiger Chip). */}
                {/* Fängt den Zeiger während des Ziehens: Cursor „grabbing"
                    auch über Knoten/Rahmen (deren Klick-Flächen setzen sonst
                    „pointer"); die Geste selbst hört auf document. */}
                {nodeDrag && <div style={{ position: 'absolute', inset: 0, zIndex: 24, cursor: 'grabbing' }} />}
                {/* ZONE „NEUE GRUPPE" (2026-11-28): erscheint beim Ziehen
                    von Knoten (seit 2026-12-01 auch eines einzelnen) unten mittig; Ablegen öffnet den
                    Dialog „Neue Gruppe" (Name, Farbe) für die Markierung. */}
                {nodeDrag && nodeDrag.zone !== 'off' && (
                    <div
                        className={`${dragCss.newZone} ${nodeDrag.zone === 'over' ? dragCss.newZoneOver : ''}`}
                        style={{
                            width: NEW_ZONE_W,
                            height: NEW_ZONE_H,
                            bottom: NEW_ZONE_BOTTOM,
                            ['--hma-zone-color' as string]: GROUP_COLORS[allGroups.length % GROUP_COLORS.length],
                        }}
                    >
                        <IconPlus size={20} stroke={2.5} />
                        <div style={{ minWidth: 0 }}>
                            <div className={dragCss.newZoneTitle}>{t('groupDrag.newZone')}</div>
                            <div className={dragCss.newZoneText}>{t('groupDrag.newZoneText', { count: selectedNames.length })}</div>
                        </div>
                    </div>
                )}
                {nodeDrag && nodeDrag.targetId && (() => {
                    const parts = layout.groups.filter(g => g.id.split('@@')[0] === nodeDrag.targetId);
                    if (parts.length === 0) return null;
                    const { scale: s, tx, ty } = persistedView;
                    const x0 = Math.min(...parts.map(g => g.x)) * s + tx;
                    const y0 = Math.min(...parts.map(g => g.y)) * s + ty;
                    return (
                        <div
                            key={nodeDrag.targetId}
                            className={dragCss.targetLabel}
                            style={{ left: Math.max(4, x0), top: Math.max(22, y0 - 4), background: parts[0].color }}
                        >
                            {groupNameOf(nodeDrag.targetId)}
                        </div>
                    );
                })()}
                {nodeDrag && (() => {
                    const n = nodeDrag.groupId ? 1 : selectedNames.length;
                    const shown = nodeDrag.groupId
                        ? t('groupDrag.groupCard', { name: groupNameOf(nodeDrag.groupId) })
                        : selectedNames.slice(0, 3).map(x => x.name).join(', ');
                    const overZone = nodeDrag.zone === 'over';
                    const kind = overZone ? 'add' : nodeDrag.plan.kind;
                    const chipClass = kind === 'add' ? dragCss.chipAdd : kind === 'move' ? dragCss.chipMove : kind === 'remove' ? dragCss.chipRemove : dragCss.chipNone;
                    const Icon = kind === 'add' ? IconPlus : kind === 'move' ? IconArrowRight : kind === 'remove' ? IconX : null;
                    const period = nodeDrag.period;
                    const cls = nodeDrag.cls;
                    const phase = nodeDrag.phase;
                    const classNames = cls?.targetLinkId
                        ? (layout.contemporaryLinks?.find(l => l.id === cls.targetLinkId)?.memberIds ?? [])
                            .map(id => layout.nodes.find(x => x.id === id)?.name ?? id).join(' ~ ')
                        : '';
                    return (
                        <div
                            className={dragCss.card}
                            style={{ left: nodeDrag.x + 14, top: nodeDrag.y + 12, transform: `rotate(${nodeDrag.tilt}deg)` }}
                        >
                            <div className={dragCss.cardStack}>
                                {n > 2 && <div className={dragCss.cardLayer} style={{ transform: 'translate(8px, 8px) rotate(4deg)' }} />}
                                {n > 1 && <div className={dragCss.cardLayer} style={{ transform: 'translate(4px, 4px) rotate(2deg)' }} />}
                                <div className={dragCss.cardFace}>
                                    <Text size="xs" fw={600} truncate>
                                        {shown}{n > 3 ? ` +${n - 3}` : ''}
                                    </Text>
                                    {(kind !== 'none' || (!period && !cls && !phase)) && (
                                        <div>
                                            <div className={`${dragCss.chip} ${chipClass}`}>
                                                {Icon && <Icon size={12} stroke={2.5} />}
                                                <span>{overZone ? t('groupDrag.newZone') : describeDrop(nodeDrag.plan)}</span>
                                            </div>
                                        </div>
                                    )}
                                    {period && nodeDrag.band && (
                                        <div>
                                            <div className={`${dragCss.chip} ${dragCss.chipMove}`}>
                                                <IconArrowRight size={12} stroke={2.5} />
                                                <span>{t(period.ask ? 'groupDrag.periodChipAsk' : 'groupDrag.periodChip', { period: nodeDrag.band.name })}</span>
                                            </div>
                                        </div>
                                    )}
                                    {period && !period.periodId && (
                                        <div>
                                            <div className={`${dragCss.chip} ${dragCss.chipRemove}`}>
                                                <IconX size={12} stroke={2.5} />
                                                <span>{t('groupDrag.periodChipRemove', { count: period.suIds.length })}</span>
                                            </div>
                                        </div>
                                    )}
                                    {phase?.phaseId && (
                                        <div>
                                            <div className={`${dragCss.chip} ${dragCss.chipMove}`}>
                                                <IconArrowRight size={12} stroke={2.5} />
                                                <span>{t('groupDrag.phaseChip', { phase: groupPhases.find(p => p.id === phase.phaseId)?.name ?? '' })}</span>
                                            </div>
                                        </div>
                                    )}
                                    {phase && phase.remove.length > 0 && (
                                        <div>
                                            <div className={`${dragCss.chip} ${dragCss.chipRemove}`}>
                                                <IconX size={12} stroke={2.5} />
                                                <span>{t('groupDrag.phaseChipRemove', { count: phase.remove.length })}</span>
                                            </div>
                                        </div>
                                    )}
                                    {cls && cls.join.length > 0 && (
                                        <div>
                                            <div className={`${dragCss.chip} ${dragCss.chipAdd}`}>
                                                <IconPlus size={12} stroke={2.5} />
                                                <span>{t('groupDrag.classChipJoin', { names: classNames })}</span>
                                            </div>
                                        </div>
                                    )}
                                    {cls && cls.leave.length > 0 && (
                                        <div>
                                            <div className={`${dragCss.chip} ${dragCss.chipRemove}`}>
                                                <IconX size={12} stroke={2.5} />
                                                <span>{t('groupDrag.classChipLeave', { count: cls.leave.length })}</span>
                                            </div>
                                        </div>
                                    )}
                                    <span className={dragCss.count}>{n}</span>
                                </div>
                            </div>
                        </div>
                    );
                })()}

                {/* AUSWAHL-FENSTER (2026-11-07: ein Fenster, das
                    anzeigt, was gerade markiert ist): Liste der markierten
                    SUs. Name anklicken fliegt hin (Markierung bleibt), × nimmt
                    die SU aus der Markierung, „Menü" öffnet das Kontext-Menü
                    für die ganze Markierung. Mousedown/Klick werden gestoppt,
                    damit die Canvas weder Rubber-Band startet noch die
                    Auswahl auflöst. */}
                {selectedNames.length > 0 && (
                    <Paper
                        shadow="sm"
                        radius="md"
                        p={6}
                        withBorder
                        onMouseDown={e => e.stopPropagation()}
                        onClick={e => e.stopPropagation()}
                        onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }}
                        style={{
                            position: 'absolute',
                            top: 8,
                            right: 8,
                            zIndex: 20,
                            width: 230,
                            maxHeight: 'calc(100% - 16px)',
                            display: 'flex',
                            flexDirection: 'column',
                        }}
                    >
                        <Group justify="space-between" gap={4} wrap="nowrap" mb={4}>
                            <Text size="xs" fw={600} c="blue" truncate style={{ flex: 1, minWidth: 0 }}>
                                {t('selection.title', { count: selectedNames.length })}
                                {selectionSummary.groups.length > 0 && t('selection.titleGroups', { count: selectionSummary.groups.length })}
                            </Text>
                            <Button
                                size="compact-xs"
                                variant="default"
                                onClick={e => setMenu({ x: e.clientX, y: e.clientY, node: null })}
                            >
                                {t('selection.menu')}
                            </Button>
                            <Tooltip label={t('menu.clearSelection')} withArrow>
                                <ActionIcon size="xs" variant="subtle" color="gray" onClick={clearSelection} aria-label={t('menu.clearSelection')}>
                                    <IconX size={12} />
                                </ActionIcon>
                            </Tooltip>
                        </Group>
                        <Text size="xs" c="dimmed" mb={2}>
                            {t('selection.depth', { depth: highlightDepth })}
                        </Text>
                        <ScrollArea.Autosize mah={200} type="auto">
                            <Stack gap={0}>
                                {/* Ganze Gruppen als EIN Eintrag (2026-11-07): Name fliegt
                                    zum Rahmen, × nimmt alle Mitglieder aus der Markierung. */}
                                {selectionSummary.groups.map(g => (
                                    <Group key={`g-${g.id}`} gap={4} wrap="nowrap" justify="space-between">
                                        <ColorSwatch color={g.color} size={10} style={{ flexShrink: 0 }} />
                                        <Anchor
                                            component="button"
                                            type="button"
                                            size="xs"
                                            fw={600}
                                            truncate
                                            style={{ flex: 1, minWidth: 0, display: 'block', textAlign: 'left' }}
                                            onClick={() => { flyToGroup(g.id); triggerFlash(g.memberIds); }}
                                        >
                                            {g.name}
                                        </Anchor>
                                        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                                            {g.memberIds.length}
                                        </Text>
                                        <ActionIcon
                                            size="xs"
                                            variant="subtle"
                                            color="gray"
                                            onClick={() => deselectMany(g.memberIds)}
                                            aria-label={t('selection.removeGroup')}
                                        >
                                            <IconX size={11} />
                                        </ActionIcon>
                                    </Group>
                                ))}
                                {selectionSummary.nodes.map(n => (
                                    <Group key={n.id} gap={4} wrap="nowrap" justify="space-between">
                                        <Anchor
                                            component="button"
                                            type="button"
                                            size="xs"
                                            truncate
                                            style={{ flex: 1, minWidth: 0, display: 'block', textAlign: 'left' }}
                                            onClick={() => { flyTo(n.id, true); triggerFlash([n.id]); }}
                                        >
                                            {n.name}
                                        </Anchor>
                                        <ActionIcon
                                            size="xs"
                                            variant="subtle"
                                            color="gray"
                                            onClick={() => deselectMany([n.id])}
                                            aria-label={t('selection.remove')}
                                        >
                                            <IconX size={11} />
                                        </ActionIcon>
                                    </Group>
                                ))}
                            </Stack>
                        </ScrollArea.Autosize>
                    </Paper>
                )}
            </Box>

            {menu && (
                <Portal>
                    <Paper
                        shadow="md"
                        radius="md"
                        p={0}
                        onMouseDown={e => e.stopPropagation()}
                        style={{
                            position: 'fixed',
                            // Horizontal clampen, vertikal in der unteren
                            // Bildschirmhälfte nach OBEN aufklappen; die Höhe
                            // ist auf den Platz bis zum Rand gedeckelt, der
                            // Inhalt scrollt (Menü lief sonst unten aus dem
                            // Bild, 2026-07-25).
                            left: Math.min(menu.x, window.innerWidth - 328),
                            ...(menu.y > window.innerHeight / 2
                                ? { bottom: window.innerHeight - menu.y }
                                : { top: menu.y }),
                            zIndex: 1000,
                            minWidth: 240,
                            maxWidth: 320,
                            maxHeight: menu.y > window.innerHeight / 2
                                ? menu.y - 16
                                : window.innerHeight - menu.y - 16,
                            overflowY: 'auto',
                        }}
                    >
                        {/* ABSCHNITTE (2026-11-07, besser lesbar):
                            jeder Block ist eine CtxSection mit Titel, jeder
                            zweite leicht abgesetzt (ContextMenu.module.css). */}

                        {/* Gruppen-Kopf: Rechtsklick auf einen Rahmen. */}
                        {menu.group && (() => {
                            const gid = menu.group.id;
                            const nameOf = new Map(allSus.map(s => [s.id, s.name]));
                            const memberIds = groupMemberIds(gid);
                            const members = memberIds
                                .map(id => nameOf.get(id) ?? id)
                                .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
                            return (
                                <CtxSection title={t('navMenu.groupTitle', { name: menu.group.name })}>
                                    <Box px="sm" pb={6}>
                                        <Text size="xs" c="dimmed">
                                            {t('navMenu.members', { count: members.length })}
                                        </Text>
                                        <ScrollArea.Autosize mah={100}>
                                            <Text size="sm">{members.join(', ')}</Text>
                                        </ScrollArea.Autosize>
                                    </Box>
                                    <CtxMenuItem
                                        onClick={() => {
                                            setMenu(null);
                                            setNeighborhoodIds(memberIds);
                                        }}
                                    >
                                        <IconBinaryTree size={14} />
                                        <Text size="sm">{t('navMenu.groupAsMinigraph')}</Text>
                                    </CtxMenuItem>
                                    <CtxMenuItem
                                        onClick={() => {
                                            setMenu(null);
                                            navigate(`/app/project/export?group=${encodeURIComponent(gid)}`);
                                        }}
                                    >
                                        <IconFileExport size={14} />
                                        <Text size="sm">{t('navMenu.groupExport')}</Text>
                                    </CtxMenuItem>
                                    <CtxMenuItem
                                        onClick={() => {
                                            setMenu(null);
                                            openEditor('groups', gid);
                                        }}
                                    >
                                        <IconArrowRight size={14} />
                                        <Text size="sm">{t('navMenu.gotoGroupEditor')}</Text>
                                    </CtxMenuItem>
                                </CtxSection>
                            );
                        })()}

                        {/* MARKIERUNG (2026-11-07): bei mehr als einer markierten
                            SU steht die ganze Markierung oben im Menü. */}
                        {selectedNames.length > 1 && (
                            <CtxSection
                                title={
                                    <>
                                        {t('menu.selectionTitle', { count: selectedNames.length })}
                                        {selectionSummary.groups.length > 0 && t('selection.titleGroups', { count: selectionSummary.groups.length })}
                                    </>
                                }
                            >
                                <Text size="sm" px="sm" pb={2} lineClamp={3}>
                                    {[
                                        ...selectionSummary.groups.map(g => t('navMenu.groupTitle', { name: g.name })),
                                        ...selectionSummary.nodes.map(n => n.name),
                                    ].join(', ')}
                                </Text>
                            </CtxSection>
                        )}

                        {/* Einzel-Knoten (falls das Menü auf einem geöffnet wurde) mit Info. */}
                        {menu.node && (
                            <CtxSection title={t('menu.suTitle', { name: menu.node.name })}>
                                {menuInfo && (
                                    <Stack gap={6} px="sm" pb={4}>
                                        <Box>
                                            <Text size="xs" c="dimmed" fw={600}>
                                                {t('menu.younger')}
                                            </Text>
                                            <Text size="sm">{neighborLinks(menuInfo.younger)}</Text>
                                        </Box>
                                        <Box>
                                            <Text size="xs" c="dimmed" fw={600}>
                                                {t('menu.older')}
                                            </Text>
                                            <Text size="sm">{neighborLinks(menuInfo.older)}</Text>
                                        </Box>
                                        {/* Gleichgesetzte SUs (2026-07-29): dieselbe Einheit,
                                            EINE Box im Graphen — hier ablesbar, wer dazu zählt. */}
                                        {menuInfo.sameAsNames.length > 0 && (
                                            <Box>
                                                <Text size="xs" c="dimmed" fw={600}>
                                                    {t('menu.sameAs')}
                                                </Text>
                                                <Text size="sm">{menuInfo.sameAsNames.join(', ')}</Text>
                                            </Box>
                                        )}
                                        {menuInfo.contemporaryNames.length > 0 && (
                                            <Box>
                                                <Text size="xs" c="dimmed" fw={600}>
                                                    {t('menu.contemporary')}
                                                </Text>
                                                <Text size="sm">{menuInfo.contemporaryNames.join(', ')}</Text>
                                            </Box>
                                        )}
                                        <Box>
                                            <Text size="xs" c="dimmed" fw={600}>
                                                {t('common:type')}
                                            </Text>
                                            <Text size="sm">
                                                {menuInfo.typeName ?? '—'}
                                                {menuInfo.subtype ? ` · ${menuInfo.subtype}` : ''}
                                            </Text>
                                        </Box>
                                        <Box>
                                            <Text size="xs" c="dimmed" fw={600}>
                                                {t('common:period')}
                                            </Text>
                                            {menuInfo.period ? (
                                                <Group gap={6} wrap="nowrap">
                                                    <ColorSwatch color={menuInfo.period.color} size={10} />
                                                    <Text size="sm">{menuInfo.period.name}</Text>
                                                </Group>
                                            ) : menuInfo.youngerBound || menuInfo.olderBound ? (
                                                // Keine feste Zuweisung, aber Schranken: die
                                                // Einordnung „zwischen X und Y" ist eine Aussage.
                                                <Text size="sm">
                                                    {menuInfo.youngerBound ? `${menuInfo.youngerStrict ? '<' : '≤'} ${menuInfo.youngerBound}` : `≤ ${t('menu.boundOpen')}`}
                                                    {' · '}
                                                    {menuInfo.olderBound ? `${menuInfo.olderStrict ? '>' : '≥'} ${menuInfo.olderBound}` : `≥ ${t('menu.boundOpen')}`}
                                                </Text>
                                            ) : (
                                                <Text size="sm" c="dimmed" fs="italic">{t('common:none')}</Text>
                                            )}
                                        </Box>
                                        <Box>
                                            <Text size="xs" c="dimmed" fw={600}>
                                                {t('common:groups')}
                                            </Text>
                                            {menuInfo.memberGroups.length > 0 ? (
                                                <Stack gap={2}>
                                                    {menuInfo.memberGroups.map(g => (
                                                        <Group key={g.id} gap={6} wrap="nowrap">
                                                            <ColorSwatch color={g.color} size={10} />
                                                            <Text size="sm">{g.name}</Text>
                                                        </Group>
                                                    ))}
                                                </Stack>
                                            ) : (
                                                <Text size="sm" c="dimmed" fs="italic">{t('common:none')}</Text>
                                            )}
                                        </Box>
                                    </Stack>
                                )}
                            </CtxSection>
                        )}

                        {/* Anzeigen & Export */}
                        <CtxSection title={t('menu.sectionShow')}>
                            {menu.node && (
                                <CtxMenuItem onClick={() => gotoRelations(menu.node!.id)}>
                                    <IconArrowRight size={14} />
                                    <Text size="sm">{t('menu.editRelations')}</Text>
                                </CtxMenuItem>
                            )}
                            {/* Minigraph der Nachbarschaft (2026-07-29): eigener
                                Ausschnitt als Bild, exportierbar. */}
                            <CtxMenuItem
                                onClick={() => {
                                    setNeighborhoodIds(menuTargetIds());
                                    setMenu(null);
                                }}
                            >
                                <IconBinaryTree size={14} />
                                <Text size="sm">{t('menu.neighborhood')}</Text>
                            </CtxMenuItem>
                            {/* Sprung in den Export-Bereich (2026-09-05) mit
                                vorbelegter Auswahl „Zwischen SUs". */}
                            <CtxMenuItem
                                onClick={() => {
                                    const ids = menuTargetIds();
                                    setMenu(null);
                                    navigate(`/app/project/export?sus=${encodeURIComponent(ids.join(','))}`);
                                }}
                            >
                                <IconFileExport size={14} />
                                <Text size="sm">{t('menu.export')}</Text>
                            </CtxMenuItem>
                            {/* Karten-Viewer (2026-11-03): Fläche dieser SU zeigen. */}
                            {menu.node && (
                                <CtxMenuItem
                                    onClick={() => {
                                        const id = menu.node!.id;
                                        setMenu(null);
                                        navigate(`/app/project/map?su=${encodeURIComponent(id)}`);
                                    }}
                                >
                                    <IconMap size={14} />
                                    <Text size="sm">{t('menu.showOnMap')}</Text>
                                </CtxMenuItem>
                            )}
                            {/* 3D-Viewer (2026-11-11): Geometrien dieser SU zeigen. */}
                            {menu.node && (
                                <CtxMenuItem
                                    onClick={() => {
                                        const id = menu.node!.id;
                                        setMenu(null);
                                        navigate(`/app/project/cloud?su=${encodeURIComponent(id)}`);
                                    }}
                                >
                                    <IconCube size={14} />
                                    <Text size="sm">{t('menu.showIn3d')}</Text>
                                </CtxMenuItem>
                            )}
                        </CtxSection>

                        {/* Aktions-Teil des vereinheitlichten Menüs (seit
                            2026-07-26 nur noch rechtsklick-erreichbar):
                            wirkt auf die Auswahl, ohne Auswahl auf diese SU. */}
                        <CtxSection
                            title={selectedIds.size > 0
                                ? t('menu.actionsSelected', { count: selectedIds.size })
                                : t('menu.actionsSingle', { name: menu.node?.name ?? '' })}
                        >
                            {/* RELATIONEN SETZEN (2026-07-31; Mehrfach-Fluss
                                2026-08-01): mit Auswahl startet ein Ziel-Anklick-
                                Modus für eine oder mehrere SUs — angelegt wird erst
                                nach Validierung im Bestätigungsdialog. Ohne Auswahl
                                der Einzel-Ziel-anklicken-Modus. */}
                            {[...selectedIds].some(id => id !== menu.node?.id) ? (
                                <>
                                    <CtxMenuItem onClick={() => startMultiRelationDraft('juenger')}>
                                        <IconLink size={14} />
                                        <Text size="sm">{t('menu.multiYounger')}</Text>
                                    </CtxMenuItem>
                                    <CtxMenuItem onClick={() => startMultiRelationDraft('aelter')}>
                                        <IconLink size={14} />
                                        <Text size="sm">{t('menu.multiOlder')}</Text>
                                    </CtxMenuItem>
                                    <CtxMenuItem onClick={() => startMultiRelationDraft('contemporary')}>
                                        <IconArrowsLeftRight size={14} />
                                        <Text size="sm">{t('menu.multiContemporary')}</Text>
                                    </CtxMenuItem>
                                    <CtxMenuItem onClick={() => startMultiRelationDraft('sameAs')}>
                                        <IconEqual size={14} />
                                        <Text size="sm">{t('menu.multiSameAs')}</Text>
                                    </CtxMenuItem>
                                </>
                            ) : (
                                <>
                                    <CtxMenuItem onClick={() => startRelationDraft('juenger')}>
                                        <IconLink size={14} />
                                        <Text size="sm">{t('menu.singleYounger')}</Text>
                                    </CtxMenuItem>
                                    <CtxMenuItem onClick={() => startRelationDraft('aelter')}>
                                        <IconLink size={14} />
                                        <Text size="sm">{t('menu.singleOlder')}</Text>
                                    </CtxMenuItem>
                                    <CtxMenuItem onClick={() => startRelationDraft('contemporary')}>
                                        <IconArrowsLeftRight size={14} />
                                        <Text size="sm">{t('menu.singleContemporary')}</Text>
                                    </CtxMenuItem>
                                    <CtxMenuItem onClick={() => startRelationDraft('sameAs')}>
                                        <IconEqual size={14} />
                                        <Text size="sm">{t('menu.singleSameAs')}</Text>
                                    </CtxMenuItem>
                                </>
                            )}
                        </CtxSection>

                        {/* Gruppen: neu + bestehende (alphabetisch/numerisch sortiert, 2026-11-07). */}
                        <CtxSection title={t('menu.sectionGroups')}>
                            <CtxMenuItem onClick={() => openNewGroupModal(false)}>
                                <IconPlus size={14} />
                                <Text size="sm">{t('menu.newGroup')}</Text>
                            </CtxMenuItem>
                            {sortedRealGroups.length > 0 && (
                                <>
                                    <Text size="xs" c="dimmed" px="sm" pt={4} pb={2}>
                                        {t('menu.addToGroup')}
                                    </Text>
                                    <ScrollArea.Autosize mah={160}>
                                        {sortedRealGroups.map(g => (
                                            <CtxMenuItem key={g.id} onClick={() => assignToGroup(g.id)}>
                                                <ColorSwatch color={g.color} size={12} />
                                                <Text size="sm" truncate>{g.name}</Text>
                                            </CtxMenuItem>
                                        ))}
                                    </ScrollArea.Autosize>
                                </>
                            )}
                        </CtxSection>

                        {/* Gruppenphasen (2026-11-10): nur wenn es welche gibt; Gruppe · Phase. */}
                        {groupPhases.length > 0 && (
                            <CtxSection title={t('menu.sectionGroupPhases')}>
                                <Text size="xs" c="dimmed" px="sm" pt={4} pb={2}>
                                    {t('menu.addToGroupPhase')}
                                </Text>
                                <ScrollArea.Autosize mah={160}>
                                    {groupPhases.map(p => {
                                        const g = allGroups.find(x => x.id === p.groupId);
                                        return (
                                            <CtxMenuItem key={p.id} onClick={() => assignToGroupPhase(p.id)}>
                                                <ColorSwatch color={p.color ?? g?.color ?? '#868e96'} size={12} />
                                                <Text size="sm" truncate>{g ? `${g.name} · ${p.name}` : p.name}</Text>
                                            </CtxMenuItem>
                                        );
                                    })}
                                </ScrollArea.Autosize>
                            </CtxSection>
                        )}

                        <CtxSection title={t('menu.sectionVirtualGroups')}>
                            <CtxMenuItem onClick={() => openNewGroupModal(true)}>
                                <IconPlus size={14} />
                                <Text size="sm">{t('menu.newVirtualGroup')}</Text>
                            </CtxMenuItem>
                            {sortedVirtualGroups.length > 0 && (
                                <>
                                    <Text size="xs" c="dimmed" px="sm" pt={4} pb={2}>
                                        {t('menu.addToVirtualGroup')}
                                    </Text>
                                    <ScrollArea.Autosize mah={120}>
                                        {sortedVirtualGroups.map(g => (
                                            <CtxMenuItem key={g.id} onClick={() => assignToVirtualGroup(g.id)}>
                                                <ColorSwatch color={g.color} size={12} />
                                                <Text size="sm" truncate>{g.name}</Text>
                                            </CtxMenuItem>
                                        ))}
                                    </ScrollArea.Autosize>
                                </>
                            )}
                        </CtxSection>

                        {/* Gruppen ABWÄHLEN (2026-07-29) — nur,
                            wenn die Ziel-SUs überhaupt in einer Gruppe sind. */}
                        {removableGroups.length > 0 && (
                            <CtxSection title={t('menu.removeFromGroup')}>
                                {removableGroups.map(({ group, count }) => (
                                    <CtxMenuItem key={group.id} onClick={() => removeFromGroup(group.id)}>
                                        <IconX size={14} />
                                        <ColorSwatch color={group.color} size={12} />
                                        <Text size="sm" truncate>
                                            {group.name}
                                            {count > 1 ? ` (${count})` : ''}
                                        </Text>
                                    </CtxMenuItem>
                                ))}
                            </CtxSection>
                        )}

                        {allPeriods.length > 0 && (
                            <CtxSection title={t('menu.assignPeriod')}>
                                {/* PHASEN (2026-07-27): chronologische Preorder,
                                    Phasen eingerückt unter ihrer Periode. Beides
                                    zuweisbar — Periode = „Periode sicher, Phase unbekannt". */}
                                <ScrollArea.Autosize mah={200}>
                                    {periodChronology.flat.map(node => {
                                        const p = allPeriods.find(x => x.id === node.id);
                                        if (!p) return null;
                                        return (
                                            <CtxMenuItem key={p.id} onClick={() => assignPeriod(p.id)}>
                                                <div style={{ width: node.depth * 12 }} />
                                                <ColorSwatch color={p.color} size={node.depth > 0 ? 9 : 12} />
                                                <Text size="sm" c={node.depth > 0 ? 'dimmed' : undefined} truncate>
                                                    {p.name}
                                                </Text>
                                            </CtxMenuItem>
                                        );
                                    })}
                                </ScrollArea.Autosize>
                                {/* ZWISCHEN zwei Perioden/Phasen einordnen (2026-07-29):
                                    das Schranken-Paar „jünger/gleich" + „älter/gleich". */}
                                <CtxMenuItem
                                    onClick={() => {
                                        setBoundIds(menuTargetIds());
                                        setMenu(null);
                                    }}
                                >
                                    <IconArrowsVertical size={14} />
                                    <Text size="sm">{t('menu.betweenPeriods')}</Text>
                                </CtxMenuItem>
                            </CtxSection>
                        )}

                        {/* TYP + SUBTYP (Subtypen 2026-11-07: per Akkordeon
                            aufklappbar, da das Menü sonst zu lang wird): Klick
                            auf den Typ weist den Typ zu (ohne Subtyp), der
                            Pfeil klappt die Subtypen auf. */}
                        <CtxSection title={t('menu.assignType')}>
                            <ScrollArea.Autosize mah={240}>
                                {suTypeDefs.map(def => {
                                    const subs = (def.subtypes ?? [])
                                        .slice()
                                        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
                                    const open = openTypeId === def.id;
                                    return (
                                        <Box key={def.id}>
                                            <Group gap={0} wrap="nowrap">
                                                <CtxMenuItem onClick={() => assignType(def.name)}>
                                                    <TypeShapeIcon shape={def.shape} color={def.color} />
                                                    <Text size="sm" truncate>{def.name}</Text>
                                                </CtxMenuItem>
                                                {subs.length > 0 && (
                                                    <ActionIcon
                                                        variant="subtle"
                                                        color="gray"
                                                        size="sm"
                                                        mr={4}
                                                        onClick={() => setOpenTypeId(open ? null : def.id)}
                                                        aria-label={t('menu.subtypesToggle', { type: def.name, count: subs.length })}
                                                        title={t('menu.subtypesToggle', { type: def.name, count: subs.length })}
                                                    >
                                                        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                                                    </ActionIcon>
                                                )}
                                            </Group>
                                            {open && subs.map(sub => (
                                                <CtxMenuItem key={sub.id} sub onClick={() => assignSubtype(def.name, sub.name)}>
                                                    <TypeShapeIcon shape={sub.shape ?? def.shape} color={sub.color ?? def.color} />
                                                    <Text size="sm" truncate>{sub.name}</Text>
                                                </CtxMenuItem>
                                            ))}
                                        </Box>
                                    );
                                })}
                            </ScrollArea.Autosize>
                        </CtxSection>

                        {selectedIds.size > 0 && (
                            <CtxSection>
                                <CtxMenuItem
                                    onClick={() => {
                                        clearSelection();
                                        setMenu(null);
                                    }}
                                >
                                    <IconX size={14} />
                                    <Text size="sm">{t('menu.clearSelection')}</Text>
                                </CtxMenuItem>
                            </CtxSection>
                        )}
                    </Paper>
                </Portal>
            )}

            {/* Rechtsklick auf Gruppen-Rahmen/Perioden-Band → Editor-Navigation */}
            {navMenu && (
                <Portal>
                    <Paper
                        shadow="md"
                        radius="md"
                        p={4}
                        onMouseDown={e => e.stopPropagation()}
                        style={{
                            position: 'fixed',
                            // Wie das Knoten-Menü: horizontal clampen, in der
                            // unteren Bildschirmhälfte nach oben aufklappen,
                            // Höhe auf den Platz bis zum Rand gedeckelt.
                            left: Math.min(navMenu.x, window.innerWidth - 308),
                            ...(navMenu.y > window.innerHeight / 2
                                ? { bottom: window.innerHeight - navMenu.y }
                                : { top: navMenu.y }),
                            zIndex: 1100,
                            minWidth: 200,
                            maxWidth: 300,
                            maxHeight: navMenu.y > window.innerHeight / 2
                                ? navMenu.y - 16
                                : window.innerHeight - navMenu.y - 16,
                            overflowY: 'auto',
                        }}
                    >
                        <Text size="xs" c="dimmed" px="sm" pt={4} pb={4}>
                            {navMenu.kind === 'group'
                                ? t('navMenu.groupTitle', { name: navMenu.name })
                                : t('navMenu.periodTitle', { name: navMenu.name })}
                        </Text>
                        {navMenuMembers && (
                            <Box px="sm" pb={6}>
                                <Text size="xs" c="dimmed" fw={600} tt="uppercase" lts={0.4}>
                                    {t('navMenu.members', { count: navMenuMembers.length })}
                                </Text>
                                {navMenuMembers.length > 0 ? (
                                    <ScrollArea.Autosize mah={140}>
                                        <Text size="sm">{navMenuMembers.join(', ')}</Text>
                                    </ScrollArea.Autosize>
                                ) : (
                                    <Text size="sm" c="dimmed" fs="italic">{t('common:none')}</Text>
                                )}
                            </Box>
                        )}
                        <Divider my={4} />
                        {/* Ganze Gruppe / ganze Periode oder Phase als eigenes
                            kleines Diagramm (2026-07-29): dieselbe
                            Ansicht wie beim Knoten, nur mit allen Mitgliedern
                            als Ausgangsmenge — mit Stufe 0 also exakt der
                            Rahmen-Inhalt, exportierbar als SVG/PNG. */}
                        <CtxMenuItem
                            onClick={() => {
                                const ids =
                                    navMenu.kind === 'group'
                                        ? groupMemberIds(navMenu.id)
                                        : periodMemberIds(navMenu.id);
                                setNavMenu(null);
                                if (ids.length === 0) {
                                    notifications.show({
                                        color: 'orange',
                                        message: t('navMenu.noMembers'),
                                    });
                                    return;
                                }
                                setNeighborhoodIds(ids);
                            }}
                        >
                            <IconBinaryTree size={14} />
                            <Text size="sm">{t('navMenu.asMinigraph')}</Text>
                        </CtxMenuItem>
                        <CtxMenuItem
                            onClick={() => {
                                const id = navMenu.id.split('@@')[0];
                                setNavMenu(null);
                                navigate(`/app/project/export?${navMenu.kind === 'group' ? 'group' : 'period'}=${encodeURIComponent(id)}`);
                            }}
                        >
                            <IconFileExport size={14} />
                            <Text size="sm">{t('menu.export')}</Text>
                        </CtxMenuItem>
                        <CtxMenuItem
                            onClick={() => {
                                setNavMenu(null);
                                // Editor als Dialog: klappt die Karte auf, scrollt hin, hebt sie kurz hervor.
                                openEditor(navMenu.kind === 'group' ? 'groups' : 'periods', navMenu.id);
                            }}
                        >
                            <IconArrowRight size={14} />
                            <Text size="sm">
                                {navMenu.kind === 'group' ? t('navMenu.gotoGroupEditor') : t('navMenu.gotoPeriodEditor')}
                            </Text>
                        </CtxMenuItem>
                    </Paper>
                </Portal>
            )}

            {/* Neue Gruppe aus der Auswahl erstellen */}
            <Modal
                opened={newGroupOpen}
                onClose={() => setNewGroupOpen(false)}
                title={newGroupVirtual ? t('newGroup.titleVirtual') : t('newGroup.title')}
                centered
                size="sm"
            >
                <Stack>
                    <Text size="sm" c="dimmed">
                        {(() => {
                            const realGroups = newGroupVirtual ? [] : selectionSummary.groups.filter(g => !g.virtual);
                            if (realGroups.length === 0) return t('newGroup.members', { count: selectedIds.size });
                            const covered = new Set(realGroups.flatMap(g => g.memberIds));
                            return t('newGroup.membersWithGroups', {
                                groups: realGroups.map(g => g.name).join(', '),
                                sus: [...selectedIds].filter(id => !covered.has(id)).length,
                            });
                        })()}
                        {newGroupVirtual && ` ${t('newGroup.membersVirtual')}`}
                    </Text>
                    <TextInput
                        label={t('common:name')}
                        value={newGroupName}
                        onChange={e => setNewGroupName(e.currentTarget.value)}
                        placeholder={t('newGroup.namePlaceholder')}
                        maxLength={GROUP_NAME_MAX_LEN}
                        description={t('newGroup.maxLen', { n: GROUP_NAME_MAX_LEN })}
                        data-autofocus
                    />
                    <Stack gap={4}>
                        <Text size="sm" fw={500}>{t('common:color')}</Text>
                        <Group gap="xs">
                            {GROUP_COLORS.map(c => (
                                <UnstyledButton
                                    key={c}
                                    onClick={() => setNewGroupColor(c)}
                                    aria-label={t('newGroup.colorAria', { color: c })}
                                    style={{
                                        width: 28,
                                        height: 28,
                                        borderRadius: 14,
                                        background: c,
                                        border:
                                            newGroupColor === c
                                                ? '2px solid var(--mantine-color-text)'
                                                : '2px solid transparent',
                                    }}
                                />
                            ))}
                        </Group>
                    </Stack>
                    <Group justify="flex-end" mt="sm">
                        <Button variant="default" onClick={() => setNewGroupOpen(false)}>
                            {t('common:cancel')}
                        </Button>
                        <Button
                            onClick={newGroupVirtual ? createVirtualGroupFromSelection : createGroupFromSelection}
                            disabled={!newGroupName.trim() || selectedIds.size === 0}
                        >
                            {newGroupVirtual ? t('newGroup.createVirtual') : t('newGroup.create')}
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            {/* Nachbarschafts-Minigraph (2026-07-29). Nur bei Bedarf gemountet
                und über den `key` an die Ausgangsmenge gebunden: Stufe und
                Markierungs-Schalter starten so passend zum Fall (einzelne SU
                vs. ganze Gruppe/Periode), ohne Zustand aus einem Effekt
                nachzuziehen. */}
            {neighborhoodIds && (
                <NeighborhoodModal
                    key={neighborhoodIds.join(',')}
                    opened
                    onClose={() => setNeighborhoodIds(null)}
                    focusIds={neighborhoodIds}
                />
            )}

            {/* Zeitliche Einordnung zwischen zwei Perioden/Phasen (2026-07-29) */}
            <PeriodBoundModal suIds={boundIds} onClose={() => setBoundIds(null)} />
            {typeConfirmModal}

            {/* Bestätigungsdialog des Mehrfach-Relation-Modus (2026-08-01):
                Abbrechen führt in den Anklick-Modus zurück (Nachbessern),
                erst Bestätigen legt die Kanten an. */}
            {relationPlan && (
                <RelationConfirmModal
                    plan={relationPlan}
                    // Abbrechen beendet auch den Mehrfach-Modus (2026-11-30:
                    // der Knopf „Relationen prüfen (n)" blieb sonst orange stehen).
                    onClose={() => { setRelationPlan(null); setMultiDraft(null); }}
                    onConfirm={confirmRelationPlan}
                    onDissolve={sk => {
                        if (!sk.dissolve) return;
                        // Zeitgleichheit lösen, dann frisch geprüft anlegen (2026-11-18).
                        for (const id of sk.dissolve.pairIds) dispatch(removeContemporaryPair(id));
                        const { result, edgeId } = dispatch(addEdgeIfValid(sk.dissolve.fromId, sk.dissolve.toId));
                        if (edgeId) {
                            notifications.show({ color: 'teal', message: t('invalidEdge.dissolved', { from: sk.fromName, to: sk.toName }) });
                        } else {
                            notifications.show({ color: 'red', message: t('invalidEdge.stillBlocked', { reason: result.valid ? '' : invalidEdgeReason(result) }) });
                        }
                        const next = { ...relationPlan, skipped: relationPlan.skipped.filter(x => x !== sk) };
                        if (next.planned.length + next.skipped.length === 0) {
                            setRelationPlan(null);
                            setMultiDraft(null);
                        } else {
                            setRelationPlan(next);
                        }
                    }}
                />
            )}
            {classActions.modal}

            {/* AUSWAHL-INSPEKTOR in der rechten Spalte (Platz von GraphView). */}
            {inspectorSlot && multiSelection && (
                <Portal target={inspectorSlot}>
                    <SelectionInspector
                        width={INSPECTOR_W}
                        nodes={selectedNames}
                        groups={selectionSummary.groups}
                        looseNodes={selectionSummary.nodes}
                        phases={selectedUnits.phases}
                        classes={selectedUnits.classes}
                        edges={selectedEdges}
                        onClose={onCloseInspector}
                        onClear={clearSelection}
                        onFlyTo={id => { flyTo(id, true); triggerFlash([id]); }}
                        onFlyToGroup={g => { flyToGroup(g.id); triggerFlash(g.memberIds); }}
                        onDeselect={deselectMany}
                        onDeselectEdges={ids => setSelectedEdgeIds(prev => {
                            const next = new Set(prev);
                            for (const id of ids) next.delete(id);
                            return next;
                        })}
                        onSelectNodes={selectOnly}
                        onSetClass={kind => {
                            const [anchor, ...rest] = selectedNames.map(n => n.id);
                            if (anchor && rest.length > 0) finishClass(kind, anchor, rest);
                        }}
                        onNewGroup={() => openNewGroupModal(false)}
                        onAssignToGroup={assignToGroup}
                        onAssignPeriod={assignPeriodTo}
                        onAssignType={(typeName, subtype, ids) => requestTypeChange(ids, targets => {
                            if (subtype) dispatch(assignSuSubtype(targets, typeName, subtype));
                            else dispatch(setSuTypeForClass(targets, typeName, undefined));
                            notifications.show({
                                message: t('canvas.typeAssigned', { name: subtype ? `${typeName} · ${subtype}` : typeName, count: targets.length }),
                            });
                        })}
                        actions={graphActions}
                    />
                </Portal>
            )}
            {/* Tab „Aktionen" des SU-Inspektors: dieselben Funktionen für EINE
                markierte SU (Gruppe, Periode, Typ stehen dort unter „Zuordnungen"). */}
            {actionsSlot && !multiSelection && (
                <Portal target={actionsSlot}>
                    {selectedNames.length === 1 ? (
                        <>
                            <Text size="sm" fw={600}>{t('selInspector.actionsFor', { name: selectedNames[0].name })}</Text>
                            <GraphActions {...graphActions} removableGroups={[]} onBetweenPeriods={undefined} />
                        </>
                    ) : (
                        <Text size="sm" c="dimmed">{t('selInspector.actionsEmpty')}</Text>
                    )}
                </Portal>
            )}

            <SubgroupsToPhasesModal
                offer={phaseOffer}
                onKeep={() => setPhaseOffer(null)}
                onConvert={offer => {
                    const plan = dispatch(convertSubgroupsToPhases(offer.parentId, offer.plan.ordered.map(o => o.groupId)));
                    if (plan.conflict) {
                        notifications.show({ color: 'red', title: t('phaseOffer.conflictTitle'), message: plan.conflict, autoClose: 15000 });
                    } else {
                        notifications.show({ message: t('phaseOffer.done', { count: plan.ordered.length, parent: offer.parentName }) });
                    }
                    setPhaseOffer(null);
                }}
            />

            {/* Zwischen-Knoten-Konflikt-Dialog (2026-07-26) */}
            <GroupAssignConfirmModal
                data={assignConfirm?.data ?? null}
                onCancel={() => { afterGroupRef.current = null; setAssignConfirm(null); }}
                onProceed={takeover => {
                    if (!assignConfirm) return;
                    // Rest einer Ablage (Gruppenphase, Zeitgleich), der auf diese Zuweisung gewartet hat.
                    const after = afterGroupRef.current;
                    afterGroupRef.current = null;
                    const extra = takeover ? assignConfirm.conflictIds : [];
                    if (assignConfirm.groupId) {
                        doAssign(assignConfirm.groupId, assignConfirm.suIds, extra);
                    } else {
                        doCreateGroup(assignConfirm.newName!, assignConfirm.newColor!, assignConfirm.suIds, extra, assignConfirm.subgroupIds ?? []);
                    }
                    after?.();
                    setAssignConfirm(null);
                }}
            />
            <GroupDropConfirmModal
                data={dropConfirm?.data ?? null}
                onCancel={() => setDropConfirm(null)}
                onConfirm={withPeriod => {
                    const c = dropConfirm;
                    setDropConfirm(null);
                    if (c) applyDrop(c.parts.plan, withPeriod ? c.parts.period : null, c.parts.cls, c.parts.phase);
                }}
            />
        </Stack>
    );
}

/** Mini-Vorschau der Zeichenform eines SU-Typs (inkl. Typ-Farbe als Füllung). */
function TypeShapeIcon({ shape, color }: { shape: SuTypeShape; color?: string }) {
    const fill = color ? colorWithOpacity(color, 0.4) : 'none';
    const poly = shapePolygonPoints(shape, 14, 10);
    const pathD = shapePathD(shape, 14, 10);
    return (
        <svg width={16} height={12} style={{ flexShrink: 0 }}>
            {shape === 'ELLIPSE' ? (
                <ellipse cx={8} cy={6} rx={7} ry={5} fill={fill} stroke="currentColor" strokeWidth={1.5} />
            ) : pathD ? (
                <g transform="translate(1, 1)">
                    <path d={pathD} fill={fill} stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
                </g>
            ) : poly ? (
                <g transform="translate(1, 1)">
                    <polygon points={poly} fill={fill} stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
                </g>
            ) : (
                <rect x={1} y={1} width={14} height={10} rx={2} fill={fill} stroke="currentColor" strokeWidth={1.5} />
            )}
        </svg>
    );
}

/** Menü-Eintrag im Rechtsklick-Menü — gleiche Hover-Optik wie das Hover-Menü. */
/** Gruppen-Sortierung in Menüs: alphabetisch, Zahlen numerisch (2026-11-07). */
function byGroupName(a: { name: string }, b: { name: string }): number {
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}



// ── Parameter-Panel ────────────────────────────────────────────────────
// Alle Etappen-Parameter der Layout-Engine (README von layer-engine,
// „Parameter"), gruppiert nach Etappe. Layout-Optionen werden im Panel nur
// MARKIERT (oranger Punkt) und erst mit „Neu berechnen" übernommen;
// Darstellungs-Optionen wirken sofort. Situativ wirkungslose Parameter
// werden deaktiviert statt tot bedienbar.

type LayoutKey = keyof LayoutOptions;

type ParamControl =
    | { kind: 'select'; key: LayoutKey; label: string; hint: string; options: { value: string; label: string }[]; enabled?: (o: LayoutOptions) => boolean }
    | { kind: 'number'; key: LayoutKey; label: string; hint: string; min: number; max: number; step: number; enabled?: (o: LayoutOptions) => boolean }
    | { kind: 'switch'; key: LayoutKey; label: string; hint: string; enabled?: (o: LayoutOptions) => boolean }
    | { kind: 'text'; key: LayoutKey; label: string; hint: string; placeholder?: string; enabled?: (o: LayoutOptions) => boolean };

interface ParamSection {
    id: string;
    title: string;
    /** Kurz: worauf die Etappe wirkt (global / lokal je Lane). */
    scope: string;
    note?: string;
    controls: ParamControl[];
}

/** Zähler der noch nicht gerechneten Änderungen eines Abschnitts. */
function PendingBadge({ count }: { count: number }) {
    if (count === 0) return null;
    return <Badge size="xs" color="orange" variant="filled" circle>{count}</Badge>;
}

const crossminOptions = () => [
    { value: 'bary', label: i18n.t('graph:crossmin.bary') },
    { value: 'med', label: i18n.t('graph:crossmin.med') },
    { value: 'gs', label: i18n.t('graph:crossmin.gs') },
    { value: 'gi', label: i18n.t('graph:crossmin.gi') },
    { value: 'sa', label: i18n.t('graph:crossmin.sa') },
    { value: 'ex', label: i18n.t('graph:crossmin.ex') },
    { value: 'cons', label: i18n.t('graph:crossmin.cons') },
    { value: 'none', label: i18n.t('graph:crossmin.none') },
];

function paramSections(): ParamSection[] {
    return [
        {
            id: 'lay',
            title: i18n.t('graph:sections.lay.title'),
            scope: i18n.t('graph:sections.lay.scope'),
            note: i18n.t('graph:sections.lay.note'),
            controls: [
                { kind: 'select', key: 'lay', label: i18n.t('graph:params.lay.label'),
                  hint: i18n.t('graph:params.lay.hint'),
                  options: [
                      { value: 'lp', label: i18n.t('graph:params.lay.options.lp') },
                      { value: 'cg', label: i18n.t('graph:params.lay.options.cg') },
                      { value: 'ns', label: i18n.t('graph:params.lay.options.ns') },
                      { value: 'ilp', label: i18n.t('graph:params.lay.options.ilp') },
                      { value: 'giv', label: i18n.t('graph:params.lay.options.giv') },
                  ] },
                { kind: 'number', key: 'layW', label: i18n.t('graph:params.layW.label'), min: 2, max: 30, step: 1,
                  hint: i18n.t('graph:params.layW.hint'),
                  enabled: o => o.lay === 'cg' || o.lay === 'ilp' },
                { kind: 'number', key: 'layH', label: i18n.t('graph:params.layH.label'), min: 0, max: 8, step: 1,
                  hint: i18n.t('graph:params.layH.hint'), enabled: o => o.lay === 'ilp' },
                { kind: 'number', key: 'layCap', label: i18n.t('graph:params.layCap.label'), min: 1000, max: 2000000, step: 1000,
                  hint: i18n.t('graph:params.layCap.hint'), enabled: o => o.lay === 'ilp' },
                { kind: 'number', key: 'layK', label: i18n.t('graph:params.layK.label'), min: 2, max: 10, step: 1,
                  hint: i18n.t('graph:params.layK.hint'), enabled: o => o.lay === 'giv' },
                { kind: 'switch', key: 'layRepair', label: i18n.t('graph:params.layRepair.label'),
                  hint: i18n.t('graph:params.layRepair.hint'), enabled: o => o.lay === 'giv' },
                // Zell-Layerung: seit 2026-10-29 wieder Parameter; wirkt bei lp/cg/ilp und seit 3.14.1 ns, nicht bei giv.
                { kind: 'switch', key: 'cellPack', label: i18n.t('graph:params.cellPack.label'),
                  hint: i18n.t('graph:params.cellPack.hint'), enabled: o => o.lay !== 'giv' },
                // Komponenten (Library 4.5.0, 2026-11-12)
                { kind: 'switch', key: 'comps', label: i18n.t('graph:params.comps.label'), hint: i18n.t('graph:params.comps.hint') },
                { kind: 'text', key: 'compOrder', label: i18n.t('graph:params.compOrder.label'),
                  hint: i18n.t('graph:params.compOrder.hint'), placeholder: i18n.t('graph:params.compOrder.placeholder'), enabled: o => o.comps },
            ],
        },
        {
            id: 'ord-local',
            title: i18n.t('graph:sections.ord-local.title'),
            scope: i18n.t('graph:sections.ord-local.scope'),
            note: i18n.t('graph:sections.ord-local.note'),
            controls: [
                { kind: 'select', key: 'method', label: i18n.t('graph:params.method.label'),
                  hint: i18n.t('graph:params.method.hint'),
                  options: crossminOptions() },
                { kind: 'number', key: 'sweeps', label: i18n.t('graph:params.sweeps.label'), min: 1, max: 24, step: 1,
                  hint: i18n.t('graph:params.sweeps.hint'),
                  enabled: o => o.method !== 'none' && o.method !== 'gs' && o.method !== 'sa' },
                { kind: 'number', key: 'saSteps', label: i18n.t('graph:params.saSteps.label'), min: 1000, max: 200000, step: 1000,
                  hint: i18n.t('graph:params.saSteps.hint'), enabled: o => o.method === 'sa' || o.methodG === 'sa' },
                { kind: 'number', key: 'saT0', label: i18n.t('graph:params.saT0.label'), min: 0.1, max: 3, step: 0.1,
                  hint: i18n.t('graph:params.saT0.hint'), enabled: o => o.method === 'sa' || o.methodG === 'sa' },
            ],
        },
        {
            id: 'ord-global',
            title: i18n.t('graph:sections.ord-global.title'),
            scope: i18n.t('graph:sections.ord-global.scope'),
            note: i18n.t('graph:sections.ord-global.note'),
            controls: [
                { kind: 'select', key: 'methodG', label: i18n.t('graph:params.methodG.label'),
                  hint: i18n.t('graph:params.methodG.hint'),
                  options: [{ value: 'auto', label: i18n.t('graph:params.methodG.options.auto') }, { value: 'matrix', label: i18n.t('graph:params.methodG.options.matrix') }, ...crossminOptions()] },
                { kind: 'select', key: 'chainMoves', label: i18n.t('graph:params.chainMoves.label'),
                  hint: i18n.t('graph:params.chainMoves.hint'),
                  options: [{ value: 'each', label: i18n.t('graph:params.chainMoves.options.each') }, { value: 'last', label: i18n.t('graph:params.chainMoves.options.last') }] },
                { kind: 'select', key: 'ordBundle', label: i18n.t('graph:params.ordBundle.label'),
                  hint: i18n.t('graph:params.ordBundle.hint'),
                  options: [
                      { value: 'off', label: i18n.t('graph:params.ordBundle.options.off') },
                      { value: 'sib', label: i18n.t('graph:params.ordBundle.options.sib') },
                      { value: 'par', label: i18n.t('graph:params.ordBundle.options.par') },
                  ] },
                { kind: 'switch', key: 'post', label: i18n.t('graph:params.post.label'),
                  hint: i18n.t('graph:params.post.hint') },
                { kind: 'switch', key: 'wSibOrd', label: i18n.t('graph:params.wSibOrd.label'),
                  hint: i18n.t('graph:params.wSibOrd.hint') },
            ],
        },
        {
            id: 'fine',
            title: i18n.t('graph:sections.fine.title'),
            scope: i18n.t('graph:sections.fine.scope'),
            note: i18n.t('graph:sections.fine.note'),
            controls: [
                { kind: 'select', key: 'fine', label: i18n.t('graph:params.fine.label'),
                  hint: i18n.t('graph:params.fine.hint'),
                  options: [{ value: 'off', label: i18n.t('graph:params.fine.options.off') }, { value: 'greedy', label: i18n.t('graph:params.fine.options.greedy') }, { value: 'wide', label: i18n.t('graph:params.fine.options.wide') }] },
                { kind: 'switch', key: 'fineBB', label: i18n.t('graph:params.fineBB.label'), hint: i18n.t('graph:params.fineBB.hint'), enabled: o => o.fine !== 'off' },
                { kind: 'switch', key: 'fineCC', label: i18n.t('graph:params.fineCC.label'), hint: i18n.t('graph:params.fineCC.hint'), enabled: o => o.fine !== 'off' },
                { kind: 'switch', key: 'fineMir', label: i18n.t('graph:params.fineMir.label'), hint: i18n.t('graph:params.fineMir.hint'), enabled: o => o.fine !== 'off' },
                { kind: 'switch', key: 'fineSat', label: i18n.t('graph:params.fineSat.label'), hint: i18n.t('graph:params.fineSat.hint'), enabled: o => o.fine !== 'off' },
                { kind: 'number', key: 'fineIter', label: i18n.t('graph:params.fineIter.label'), min: 1, max: 200, step: 1, hint: i18n.t('graph:params.fineIter.hint'), enabled: o => o.fine !== 'off' },
                { kind: 'switch', key: 'wSib', label: i18n.t('graph:params.wSib.label'), hint: i18n.t('graph:params.wSib.hint'), enabled: o => o.fine !== 'off' },
            ],
        },
        {
            id: 'xc',
            title: i18n.t('graph:sections.xc.title'),
            scope: i18n.t('graph:sections.xc.scope'),
            note: i18n.t('graph:sections.xc.note'),
            controls: [
                { kind: 'select', key: 'xmeth', label: i18n.t('graph:params.xmeth.label'),
                  hint: i18n.t('graph:params.xmeth.hint'),
                  // Nur Brandes–Köpf (2026-10-29); xsweeps/xSnap/xSnapT/xSwap galten nur für die anderen Verfahren.
                  options: [
                      { value: 'bk', label: i18n.t('graph:params.xmeth.options.bk') },
                  ] },
                { kind: 'switch', key: 'srcAlign', label: i18n.t('graph:params.srcAlign.label'), hint: i18n.t('graph:params.srcAlign.hint') },
                { kind: 'switch', key: 'chainSwap', label: i18n.t('graph:params.chainSwap.label'), hint: i18n.t('graph:params.chainSwap.hint') },
                { kind: 'switch', key: 'chainPass', label: i18n.t('graph:params.chainPass.label'), hint: i18n.t('graph:params.chainPass.hint') },
                { kind: 'switch', key: 'dummyRoute', label: i18n.t('graph:params.dummyRoute.label'), hint: i18n.t('graph:params.dummyRoute.hint') },
            ],
        },
        {
            id: 'route',
            title: i18n.t('graph:sections.route.title'),
            scope: i18n.t('graph:sections.route.scope'),
            controls: [
                { kind: 'select', key: 'route', label: i18n.t('graph:params.route.label'),
                  hint: i18n.t('graph:params.route.hint'),
                  // Nur Orthogonal + Merging (2026-10-29); `simplify` galt nur für Polylinie/Spline.
                  options: [
                      { value: 'm1', label: i18n.t('graph:params.route.options.m1') },
                  ] },
                { kind: 'switch', key: 'm1Up', label: i18n.t('graph:params.m1Up.label'), hint: i18n.t('graph:params.m1Up.hint') },
                { kind: 'switch', key: 'srcStem', label: i18n.t('graph:params.srcStem.label'), hint: i18n.t('graph:params.srcStem.hint') },
                { kind: 'switch', key: 'stemEnd', label: i18n.t('graph:params.stemEnd.label'), hint: i18n.t('graph:params.stemEnd.hint'), enabled: o => o.srcStem },
                { kind: 'switch', key: 'tgtStem', label: i18n.t('graph:params.tgtStem.label'), hint: i18n.t('graph:params.tgtStem.hint') },
                { kind: 'switch', key: 'yCompact', label: i18n.t('graph:params.yCompact.label'), hint: i18n.t('graph:params.yCompact.hint') },
                { kind: 'switch', key: 'fanMerge', label: i18n.t('graph:params.fanMerge.label'), hint: i18n.t('graph:params.fanMerge.hint') },
                { kind: 'switch', key: 'earlyTurn', label: i18n.t('graph:params.earlyTurn.label'), hint: i18n.t('graph:params.earlyTurn.hint') },
                { kind: 'switch', key: 'joinAlign', label: i18n.t('graph:params.joinAlign.label'), hint: i18n.t('graph:params.joinAlign.hint') },
                { kind: 'switch', key: 'compact', label: i18n.t('graph:params.compact.label'), hint: i18n.t('graph:params.compact.hint') },
                { kind: 'switch', key: 'gapClose', label: i18n.t('graph:params.gapClose.label'), hint: i18n.t('graph:params.gapClose.hint'), enabled: o => o.compact },
                { kind: 'switch', key: 'repair', label: i18n.t('graph:params.repair.label'), hint: i18n.t('graph:params.repair.hint') },
                { kind: 'number', key: 'xDefRounds', label: i18n.t('graph:params.xDefRounds.label'), min: 0, max: 6, step: 1, hint: i18n.t('graph:params.xDefRounds.hint'), enabled: o => !o.compact },
                { kind: 'number', key: 'bandLbl', label: i18n.t('graph:params.bandLbl.label'), min: 0, max: 60, step: 1, hint: i18n.t('graph:params.bandLbl.hint'), enabled: o => o.periodBands },
                { kind: 'number', key: 'bandGap', label: i18n.t('graph:params.bandGap.label'), min: 0, max: 40, step: 1, hint: i18n.t('graph:params.bandGap.hint'), enabled: o => o.periodBands },
                { kind: 'switch', key: 'bandClose', label: i18n.t('graph:params.bandClose.label'), hint: i18n.t('graph:params.bandClose.hint'), enabled: o => o.periodBands },
                { kind: 'number', key: 'frameClear', label: i18n.t('graph:params.frameClear.label'), min: 0, max: 20, step: 0.5, hint: i18n.t('graph:params.frameClear.hint') },
                { kind: 'number', key: 'grpLbl', label: i18n.t('graph:params.grpLbl.label'), min: 0, max: 40, step: 1, hint: i18n.t('graph:params.grpLbl.hint') },
                { kind: 'number', key: 'periodLbl', label: i18n.t('graph:params.periodLbl.label'), min: 0, max: 40, step: 1, hint: i18n.t('graph:params.periodLbl.hint'), enabled: o => o.periodBands },
                { kind: 'number', key: 'phaseLbl', label: i18n.t('graph:params.phaseLbl.label'), min: 0, max: 40, step: 1, hint: i18n.t('graph:params.phaseLbl.hint'), enabled: o => o.periodBands },
                { kind: 'number', key: 'grpPhaseLbl', label: i18n.t('graph:params.grpPhaseLbl.label'), min: 0, max: 40, step: 1, hint: i18n.t('graph:params.grpPhaseLbl.hint') },
            ],
        },
    ];
}

/** Oranger Punkt vor einem Label, wenn der Parameter noch nicht gerechnet ist. */
function pendLabel(label: string, pending: boolean) {
    return pending ? (
        <span>
            <Text span c="orange" fw={700}>● </Text>{label}
        </span>
    ) : label;
}

function OptionsPanel({
    render,
    onRenderChange,
    layoutOptions,
    onLayoutOptionsChange,
    pendingKeys,
    hasPeriods,
}: {
    render: RenderConfig;
    onRenderChange: (c: RenderConfig) => void;
    layoutOptions: LayoutOptions;
    onLayoutOptionsChange: (o: LayoutOptions) => void;
    /** Layout-Parameter, die sich von der gerechneten Config unterscheiden. */
    pendingKeys: ReadonlySet<keyof LayoutOptions>;
    /** Mindestens eine Periode mit zugewiesenen SUs vorhanden? */
    hasPeriods: boolean;
}) {
    // Daten-Schalter der Editoren (2026-10-29); seit 2026-11-16 zusätzlich hier
    // im Abschnitt „Daten" — dieselben Store-Flags wie in den Editoren.
    const dispatch = useAppDispatch();
    const periodsInGraph = useAppSelector(selectPeriodsInGraph);
    const contemporaryInGraph = useAppSelector(selectContemporaryInGraph);
    const allGroups = useAppSelector(selectAllGroups);
    const groupsInGraph = allGroups.length > 0 && allGroups.every(g => g.visible !== false);
    const { t } = useTranslation(['graph', 'structure', 'common']);
    const setL = (key: LayoutKey, value: LayoutOptions[LayoutKey]) =>
        onLayoutOptionsChange({ ...layoutOptions, [key]: value });
    const pendingCount = (keys: LayoutKey[]) => keys.filter(k => pendingKeys.has(k)).length;
    // Fortschreitende Offenlegung (2026-11-17, UX Punkt 4): Einfach =
    // Preset, Daten, Darstellung; „Alle Parameter" zeigt die Engine-Etappen.
    const [expert, setExpert] = useLocalStorage<boolean>({
        key: 'hma-graph-params-expert',
        defaultValue: false,
        getInitialValueInEffect: false,
    });

    // ── Parameter-Presets (2026-09-14) ───────────────────────────────────
    // Eingebaute + eigene (app-weit: Browser + Einstellungs-Datei des
    // Arbeitsordners, `presetStore.ts`). Ein Preset setzt nur die
    // Engine-Parameter (Daten-Schalter bleiben) und wird wie jede Änderung
    // erst mit „Neu berechnen" übernommen. Die Auswahl zeigt das Preset, dem
    // die aktuellen Parameter EXAKT entsprechen — sonst „eigene Werte".
    const storedPresets = useSyncExternalStore(subscribeLayoutPresets, getLayoutPresets);
    const userPresets = useMemo(() => sanitizeUserPresets(storedPresets), [storedPresets]);
    const setUserPresets = (all: LayoutPreset[]) =>
        saveLayoutPresets(all.map(p => ({ name: p.name, params: { ...p.params } })));
    const allPresets = useMemo(() => [...BUILT_IN_PRESETS, ...userPresets], [userPresets]);
    const activePreset = matchingPresetName(layoutOptions, allPresets);
    const activeIsUser = activePreset !== null && userPresets.some(p => p.name === activePreset);
    const [saveOpen, setSaveOpen] = useState(false);
    const [saveName, setSaveName] = useState('');
    const savePreset = () => {
        const name = saveName.trim().slice(0, PRESET_NAME_MAX_LEN);
        if (!name) return;
        if (isBuiltInPresetName(name)) {
            notifications.show({ color: 'red', message: t('panel.presetBuiltInNoOverwrite', { name }) });
            return;
        }
        const params = presetParamsOf(layoutOptions);
        const exists = userPresets.some(p => p.name.toLowerCase() === name.toLowerCase());
        setUserPresets(exists
            ? userPresets.map(p => (p.name.toLowerCase() === name.toLowerCase() ? { ...p, params } : p))
            : [...userPresets, { name, params }]);
        notifications.show({ color: 'green', message: exists ? t('panel.presetOverwritten', { name }) : t('panel.presetSaved', { name }) });
        setSaveOpen(false);
        setSaveName('');
    };
    const deletePreset = () => {
        if (!activeIsUser || activePreset === null) return;
        setUserPresets(userPresets.filter(p => p.name !== activePreset));
        notifications.show({ color: 'gray', message: t('panel.presetDeleted', { name: presetLabel(activePreset) }) });
    };
    const tip = (hint: string, node: ReactNode) => (
        <Tooltip label={hint} multiline w={280} openDelay={400} position="left">
            <div>{node}</div>
        </Tooltip>
    );
    const control = (c: ParamControl) => {
        const enabled = c.enabled ? c.enabled(layoutOptions) : true;
        const label = pendLabel(c.label, pendingKeys.has(c.key));
        if (c.kind === 'select') {
            return tip(c.hint, (
                <Select
                    label={label}
                    data={c.options}
                    value={String(layoutOptions[c.key])}
                    allowDeselect={false}
                    disabled={!enabled}
                    onChange={v => v !== null && setL(c.key, v as never)}
                />
            ));
        }
        if (c.kind === 'number') {
            return tip(c.hint, (
                <NumberInput
                    label={label}
                    min={c.min}
                    max={c.max}
                    step={c.step}
                    decimalScale={c.step < 1 ? 2 : 0}
                    value={layoutOptions[c.key] as number}
                    disabled={!enabled}
                    onChange={v => typeof v === 'number' && setL(c.key, v as never)}
                />
            ));
        }
        if (c.kind === 'text') {
            return tip(c.hint, (
                <TextInput
                    label={label}
                    placeholder={c.placeholder}
                    value={String(layoutOptions[c.key] ?? '')}
                    disabled={!enabled}
                    onChange={e => setL(c.key, e.currentTarget.value as never)}
                />
            ));
        }
        return tip(c.hint, (
            <Switch
                label={label}
                checked={layoutOptions[c.key] as boolean}
                disabled={!enabled}
                onChange={e => setL(c.key, e.currentTarget.checked as never)}
            />
        ));
    };
    return (
        <Paper withBorder p="sm" style={{ minHeight: '100%' }}>
            {/* Feste Inhaltsbreite: der ScrollArea-Viewport legt seinen Inhalt
                als Tabelle aus — lange Labels brächen sonst nicht um und der
                rechte Rand würde abgeschnitten. 280 − 2·12 Polster − 12 für
                (2026-11-17: Panel füllt die Spalte). */}
            <ScrollArea.Autosize mah="calc(100vh - 220px)" type="auto" offsetScrollbars scrollbars="y">
                <Stack gap="xs" w={INSPECTOR_W - 40}>
                    <Group justify="space-between" align="center">
                        <Text size="sm" fw={600}>{t('panel.title')}</Text>
                        <Button
                            variant="subtle"
                            onClick={() => {
                                onRenderChange(DEFAULT_RENDER_CONFIG);
                                onLayoutOptionsChange(DEFAULT_LAYOUT_OPTIONS);
                            }}
                        >
                            {t('panel.defaults')}
                        </Button>
                    </Group>
                    <SegmentedControl
                        fullWidth
                        value={expert ? 'expert' : 'simple'}
                        onChange={v => setExpert(v === 'expert')}
                        data={[
                            { value: 'simple', label: t('panel.modeSimple') },
                            { value: 'expert', label: t('panel.modeExpert') },
                        ]}
                    />
                    {pendingKeys.size > 0 && (
                        <Text size="xs" c="orange">
                            {t('panel.pending', { n: pendingKeys.size })}
                        </Text>
                    )}

                    {/* Presets: Auswahl (eingebaut + eigene), Speichern unter
                        Name, Löschen des gewählten eigenen Presets. */}
                    <Group gap={4} wrap="nowrap" align="flex-end">
                        <Select
                            label={t('panel.preset')}
                            placeholder={t('panel.presetCustom')}
                            style={{ flex: 1, minWidth: 0 }}
                            data={[
                                { group: t('panel.presetGroupBuiltIn'), items: BUILT_IN_PRESETS.map(p => ({ value: p.name, label: p.label ?? p.name })) },
                                ...(userPresets.length > 0 ? [{ group: t('panel.presetGroupSaved'), items: userPresets.map(p => p.name) }] : []),
                            ]}
                            value={activePreset}
                            allowDeselect={false}
                            onChange={v => {
                                const preset = v === null ? undefined : allPresets.find(p => p.name === v);
                                if (preset) onLayoutOptionsChange(applyPreset(layoutOptions, preset));
                            }}
                        />
                        <Tooltip label={t('panel.presetSaveTooltip')} openDelay={400}>
                            <ActionIcon
                                size="input-xs"
                                variant={saveOpen ? 'filled' : 'default'}
                                aria-label={t('panel.presetSaveAria')}
                                onClick={() => {
                                    setSaveName(activeIsUser && activePreset ? activePreset : '');
                                    setSaveOpen(o => !o);
                                }}
                            >
                                <IconDeviceFloppy size={14} />
                            </ActionIcon>
                        </Tooltip>
                        <Tooltip label={t('panel.presetDeleteTooltip')} openDelay={400}>
                            <ActionIcon
                                size="input-xs"
                                variant="default"
                                color="red"
                                aria-label={t('panel.presetDeleteAria')}
                                disabled={!activeIsUser}
                                onClick={deletePreset}
                            >
                                <IconTrash size={14} />
                            </ActionIcon>
                        </Tooltip>
                    </Group>
                    {saveOpen && (
                        <Group gap={4} wrap="nowrap" align="flex-end">
                            <TextInput
                                style={{ flex: 1, minWidth: 0 }}
                                placeholder={t('panel.presetNamePlaceholder')}
                                maxLength={PRESET_NAME_MAX_LEN}
                                value={saveName}
                                autoFocus
                                onChange={e => setSaveName(e.currentTarget.value)}
                                onKeyDown={e => {
                                    if (e.key === 'Enter') savePreset();
                                    if (e.key === 'Escape') setSaveOpen(false);
                                }}
                            />
                            <Button onClick={savePreset} disabled={saveName.trim() === ''}>
                                {t('common:save')}
                            </Button>
                        </Group>
                    )}

                    {!expert && <Text size="xs" c="dimmed">{t('panel.simpleNote')}</Text>}
                    {/* Aufklappbare Abschnitte (2026-09-03: besser
                        strukturieren, keine Parameter wegnehmen): Daten,
                        Etappen 1–5 der Engine, Darstellung. Der Kopf jedes
                        Abschnitts zählt die noch nicht gerechneten Änderungen. */}
                    <Accordion
                        multiple
                        variant="separated"
                        chevronPosition="left"
                        defaultValue={['daten', 'route', 'render']}
                        styles={{
                            item: { borderWidth: 1 },
                            control: { padding: '6px 8px' },
                            label: { padding: 0 },
                            content: { padding: '4px 8px 10px' },
                        }}
                    >
                        <Accordion.Item value="daten">
                            <Accordion.Control>
                                <Group gap={6} wrap="nowrap">
                                    <Text size="xs" fw={600}>{t('panel.data')}</Text>
                                    <PendingBadge count={pendingCount(['showUnconnectedSus', 'zg'])} />
                                </Group>
                            </Accordion.Control>
                            <Accordion.Panel>
                                <Stack gap={6}>
                                    {/* Schalter der Editoren (Perioden, Gruppen, Zeitgleich) — seit
                                        2026-11-16 auch hier; gleiche Store-Flags, gleiche Texte. */}
                                    {tip(t('structure:periods.inGraphHint'), (
                                        <Switch
                                            label={t('structure:periods.inGraph')}
                                            checked={periodsInGraph}
                                            onChange={e => dispatch(setPeriodsInGraph(e.currentTarget.checked))}
                                        />
                                    ))}
                                    {tip(t('structure:groups.inGraphHint'), (
                                        <Switch
                                            label={t('structure:groups.inGraph')}
                                            checked={groupsInGraph}
                                            disabled={allGroups.length === 0}
                                            onChange={e => dispatch(setAllVisible(e.currentTarget.checked))}
                                        />
                                    ))}
                                    {tip(t('structure:eq.contemporaryInGraphHint'), (
                                        <Switch
                                            label={t('structure:eq.contemporaryInGraph')}
                                            checked={contemporaryInGraph}
                                            onChange={e => dispatch(setContemporaryInGraph(e.currentTarget.checked))}
                                        />
                                    ))}
                                    {tip(t('panel.unconnectedHint'), (
                                        <Switch
                                            label={pendLabel(t('panel.unconnected'), pendingKeys.has('showUnconnectedSus'))}
                                            checked={layoutOptions.showUnconnectedSus}
                                            onChange={e => setL('showUnconnectedSus', e.currentTarget.checked)}
                                        />
                                    ))}
                                    {tip(t('panel.zgHint'), (
                                        <Select
                                            label={pendLabel(t('panel.zg'), pendingKeys.has('zg'))}
                                            data={[
                                                { value: 'cellEach', label: t('panel.zgOptions.cellEach') },
                                                { value: 'cell', label: t('panel.zgOptions.cell') },
                                                { value: 'auto', label: t('panel.zgOptions.auto') },
                                            ]}
                                            value={layoutOptions.zg}
                                            allowDeselect={false}
                                            onChange={v => v !== null && setL('zg', v as LayoutOptions['zg'])}
                                        />
                                    ))}
                                </Stack>
                            </Accordion.Panel>
                        </Accordion.Item>

                        {expert && paramSections().map(sec => (
                            <Accordion.Item key={sec.id} value={sec.id}>
                                <Accordion.Control>
                                    <Group gap={6} wrap="nowrap">
                                        <Text size="xs" fw={600}>{sec.title}</Text>
                                        <Text size="xs" c="dimmed" truncate style={{ flex: 1, minWidth: 0 }}>{sec.scope}</Text>
                                        <PendingBadge count={pendingCount(sec.controls.map(c => c.key))} />
                                    </Group>
                                </Accordion.Control>
                                <Accordion.Panel>
                                    <Stack gap={6}>
                                        {sec.note && <Text size="xs" c="dimmed">{sec.note}</Text>}
                                        {sec.controls.map(c => <div key={c.key}>{control(c)}</div>)}
                                    </Stack>
                                </Accordion.Panel>
                            </Accordion.Item>
                        ))}

                        <Accordion.Item value="render">
                            <Accordion.Control>
                                <Group gap={6} wrap="nowrap">
                                    <Text size="xs" fw={600}>{t('panel.render')}</Text>
                                    <Text size="xs" c="dimmed">{t('panel.renderNote')}</Text>
                                </Group>
                            </Accordion.Control>
                            <Accordion.Panel>
                                <Stack gap={6}>
                                    <Box>
                                        <Text size="xs" fw={500}>{t('panel.edgeTone')}</Text>
                                        <Slider
                                            size="xs"
                                            min={0}
                                            max={100}
                                            step={5}
                                            label={v => (v === 50 ? t('panel.edgeToneDefault') : t('panel.edgeTonePercent', { v }))}
                                            marks={[{ value: 50 }]}
                                            value={render.edgeTone ?? DEFAULT_RENDER_CONFIG.edgeTone}
                                            onChange={v => onRenderChange({ ...render, edgeTone: v })}
                                        />
                                    </Box>
                                    <Switch
                                        label={t('panel.arrowheads')}
                                        checked={render.showArrowheads}
                                        onChange={e => onRenderChange({ ...render, showArrowheads: e.currentTarget.checked })}
                                    />
                                    <Switch
                                        label={t('panel.virtualFrames')}
                                        checked={render.showVirtualFrames !== false}
                                        onChange={e => onRenderChange({ ...render, showVirtualFrames: e.currentTarget.checked })}
                                    />
                                    {tip(t('panel.portDotsHint'), (
                                        <Switch
                                            label={t('panel.portDots')}
                                            checked={render.showPortDots}
                                            onChange={e => onRenderChange({ ...render, showPortDots: e.currentTarget.checked })}
                                        />
                                    ))}
                                    <Select
                                        label={t('panel.crossings')}
                                        data={[
                                            { value: 'ARCS', label: t('panel.crossingOptions.ARCS') },
                                            { value: 'GAPS', label: t('panel.crossingOptions.GAPS') },
                                            { value: 'NONE', label: t('panel.crossingOptions.NONE') },
                                        ]}
                                        value={render.crossingStyle}
                                        allowDeselect={false}
                                        onChange={v => v && onRenderChange({ ...render, crossingStyle: v as RenderConfig['crossingStyle'] })}
                                    />
                                    <Select
                                        label={t('panel.periodBands')}
                                        data={[
                                            { value: 'FILL', label: t('panel.bandOptions.FILL') },
                                            { value: 'OUTLINE', label: t('panel.bandOptions.OUTLINE') },
                                        ]}
                                        value={render.periodBandStyle}
                                        allowDeselect={false}
                                        disabled={!periodsInGraph || !hasPeriods}
                                        onChange={v => v && onRenderChange({ ...render, periodBandStyle: v as RenderConfig['periodBandStyle'] })}
                                    />
                                    {tip(t('panel.contemporaryStyleHint'), (
                                        <Select
                                            label={t('panel.contemporaryStyle')}
                                            data={[
                                                { value: 'HALO', label: t('panel.contemporaryOptions.HALO') },
                                                { value: 'DOUBLE', label: t('panel.contemporaryOptions.DOUBLE') },
                                                { value: 'BEADS', label: t('panel.contemporaryOptions.BEADS') },
                                            ]}
                                            value={render.contemporaryStyle}
                                            allowDeselect={false}
                                            disabled={!contemporaryInGraph}
                                            onChange={v => v && onRenderChange({ ...render, contemporaryStyle: v as RenderConfig['contemporaryStyle'] })}
                                        />
                                    ))}
                                </Stack>
                            </Accordion.Panel>
                        </Accordion.Item>
                    </Accordion>
                </Stack>
            </ScrollArea.Autosize>
        </Paper>
    );
}
