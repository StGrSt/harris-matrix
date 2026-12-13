import {
    ActionIcon,
    Alert,
    Badge,
    Box,
    Button,
    Card,
    Center,
    FileButton,
    Group,
    Loader,
    Paper,
    Portal,
    Select,
    Stack,
    Switch,
    Table,
    Text,
    Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
    IconArrowsLeftRight,
    IconArrowsMaximize,
    IconMarquee2,
    IconTableImport,
    IconChartDots3,
    IconEqual,
    IconInfoCircle,
    IconLink,
    IconListDetails,
    IconMap,
    IconTrash,
    IconUpload,
    IconX,
} from '@tabler/icons-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { runBusy } from '../../app/busyStore';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { SuInspectorSlot } from '../su/SuInspectorSlot';
import { SidePanelOverlay, ViewBody, ViewFloatingBar, ViewPage, ViewTopBar } from '../../app/components/ViewChrome';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { useEdgeValidation } from '../../state/hooks/useEdgeValidation';
import { addEdge, selectEdges, upsertManyEdges } from '../../state/slices/graphSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectActiveProjectId } from '../../state/slices/projectsSlice';
import { selectAllSus, upsertMany } from '../../state/slices/suSlice';
import type { Edge, SU } from '../../state/types/domain';
import { nanoid } from '@reduxjs/toolkit';
import { LayerImportModal, type LayerImportConfig } from './LayerImportModal';
import { CtxMenuItem, CtxSection } from '../graph/CtxMenu';
import { ctxMenuStyle } from '../graph/ctxMenuStyle';
import { invalidEdgeReason } from '../graph/edgeReason';
import { RelationConfirmModal, type RelationPlan } from '../graph/RelationConfirmModal';
import { ChainBanner } from '../chains/ChainBanner';
import { RelationActionsBar } from '../relations/RelationActionsBar';
import { useChainDraft } from '../chains/useChainDraft';
import { useAddToClass } from '../sameAs/useAddToClass';
import { looksLikeGeoJson, parseGeoJson } from './geojsonRead';
import { GPKG_LIMITS, featureLayers, isSqliteBytes, type GpkgFeatureLayer } from './geopackageRead';
import {
    addGeoLayer,
    joinLayer,
    loadGeoLayers,
    removeGeoLayer,
    updateGeoLayer,
    useGeoState,
    type GeoLayer,
    type JoinTarget,
    type LayerJoin,
} from './geoStore';
import { featureKey, type FeatureRef } from './featureRef';
import type { FitRequest, HoverInfo } from './MapView';
import { openSqlite } from './sqlJs';

/**
 * 2D (bis 2026-11-08 „Karte"; 2026-11-03: Karten-Viewer, der die im
 * GeoPackage enthaltenen Geometrien anzeigt und per Id auswählbar macht —
 * hin und her zwischen Viewer/Relationen/Graph). Ebenen aus GeoPackage-
 * Feature-Tabellen (`geopackageRead.featureLayers`), Ablage in IndexedDB je
 * Projekt (`geoStore`), Verknüpfung Feature ↔ SU zur Laufzeit über
 * Schlüssel-Spalte gegen externe Kennung oder SU-Name.
 *
 * Seit 2026-11-08 (in 2D ähnliche Funktionalität wie in 3D bzgl.
 * Auswahl, dann Relation herstellen; in beiden auch zeitgleich und
 * gleichsetzen): MEHRFACHAUSWAHL (Strg/Shift additiv), Rechtsklick-Menü wie
 * im 3D-Viewer, Relation-Modus (Menü → Ziel-Flächen anklicken → Batch-
 * Validierung → `RelationConfirmModal` → `addEdge`) sowie Zeitgleich/
 * Gleichsetzen über `useAddToClass` (Auswahl + Ziele = eine Klasse).
 * Relationen laufen über die SUs der Flächen (Join der Ebene).
 *
 * Navigation: `?su=<id>` wählt die Fläche(n) der SU und zoomt hin (aus dem
 * Relationen-Panel und dem Graph-Knotenmenü, „Auf der Karte zeigen"); die
 * Feature-Karte springt mit `?su=` zu Relationen und Graph.
 */

const MapView = lazy(() => import('./MapView'));

type MultiKind = 'juenger' | 'aelter' | 'contemporary' | 'sameAs';

interface MultiDraft {
    sourceSuIds: string[];
    rel: MultiKind;
    targetSuIds: string[];
}

/** EPSG:31256 bzw. srs_id, mit Namen wenn vorhanden; null = unbekannt (srs_id 0/-1). */
function srsCode(layer: GeoLayer): string | null {
    const srs = layer.srs;
    if (!srs || srs.srsId <= 0) return null;
    const code = srs.organization && srs.organizationCoordsysId ? `${srs.organization}:${srs.organizationCoordsysId}` : String(srs.srsId);
    return srs.name ? `${srs.name} (${code})` : code;
}

function isTyping(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function MapPage() {
    const { t } = useTranslation(['geo', 'graph', 'common']);
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    const [searchParams, setSearchParams] = useSearchParams();
    // ?su=<id> aus Relationen/Graph: beim Mount gemerkt, Param sofort aufgeräumt
    // (Muster GraphView); die Auflösung folgt unten „adjust state during render",
    // sobald die Ebenen geladen sind.
    const [pendingSu, setPendingSu] = useState<string | null>(() => searchParams.get('su'));
    const [missingSu, setMissingSu] = useState<string | null>(null);
    useEffect(() => {
        if (searchParams.get('su')) setSearchParams({}, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- nur beim Mount
    }, []);
    const projectId = useAppSelector(selectActiveProjectId);
    const sus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const periods = useAppSelector(selectAllPeriods);
    const geo = useGeoState();
    const { validateMany } = useEdgeValidation();
    const classActions = useAddToClass();
    /** Gewählte Flächen: featureKey → Ref. */
    const [selected, setSelected] = useState<ReadonlyMap<string, FeatureRef>>(() => new Map());
    const [selectedFor, setSelectedFor] = useState(projectId);
    const [fit, setFit] = useState<FitRequest>({ seq: 0, target: null });
    /** Rechteck-Modus (2026-11-09): Linksziehen wählt per Rahmen statt zu verschieben. */
    const [boxMode, setBoxMode] = useState(false);
    const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
    const [multiDraft, setMultiDraft] = useState<MultiDraft | null>(null);
    const [relationPlan, setRelationPlan] = useState<RelationPlan | null>(null);
    /** Übernahme-Dialog (2026-11-11): Ebene → SUs + Relationen aus Attributspalten. */
    const [importLayer, setImportLayer] = useState<GeoLayer | null>(null);

    useEffect(() => {
        if (projectId) void loadGeoLayers(projectId);
    }, [projectId]);

    // Projektwechsel: Auswahl leeren („adjust state during render")
    if (selectedFor !== projectId) {
        setSelectedFor(projectId);
        setSelected(new Map());
        setMultiDraft(null);
        setMenu(null);
    }

    const layers = useMemo(() => (geo.projectId === projectId ? geo.layers : []), [geo.projectId, geo.layers, projectId]);
    const visibleLayers = useMemo(() => layers.filter(l => l.visible), [layers]);
    const joins = useMemo(() => {
        const m = new Map<string, LayerJoin>();
        for (const l of layers) m.set(l.id, joinLayer(l, sus));
        return m;
    }, [layers, sus]);
    const suById = useMemo(() => new Map(sus.map(s => [s.id, s])), [sus]);
    const suNames = useMemo(() => new Map(sus.map(s => [s.id, s.name])), [sus]);
    const nameOf = useCallback((id: string) => suNames.get(id) ?? id, [suNames]);
    // KETTEN-MODUS (2026-11-10, wie 3D): Knopf im Kopf → Flächen nacheinander anklicken,
    // jede SU wird das nächste Glied; Hover zeigt SU + Ebene (useChainDraft/ChainBanner).
    const chainDraft = useChainDraft(validateMany, nameOf);
    const chain = chainDraft.chain;
    const periodOfSu = useMemo(() => {
        const m = new Map<string, string>();
        for (const p of periods) for (const id of p.members) if (!m.has(id)) m.set(id, p.name);
        return m;
    }, [periods]);

    /** SU-Id → Flächen über alle sichtbaren Ebenen. */
    const featuresOfSu = useMemo(() => {
        const m = new Map<string, FeatureRef[]>();
        for (const l of visibleLayers) {
            const j = joins.get(l.id);
            if (!j) continue;
            for (const [suId, fids] of j.featuresOfSu) {
                const list = m.get(suId) ?? [];
                for (const fid of fids) list.push({ layerId: l.id, fid });
                m.set(suId, list);
            }
        }
        return m;
    }, [visibleLayers, joins]);
    /** Flächen der Ketten-Glieder → Position (1…n), teal mit Nummer. */
    const chainKeys = useMemo(() => {
        const m = new Map<string, number>();
        if (!chain) return m;
        chain.suIds.forEach((suId, i) => { for (const ref of featuresOfSu.get(suId) ?? []) m.set(featureKey(ref), i + 1); });
        return m;
    }, [chain, featuresOfSu]);
    const layerNames = useMemo(() => new Map(layers.map(l => [l.id, l.name])), [layers]);
    /** Hover-Blase (Ketten-/Relation-Modus): SU-Name (+ Ketten-Position) und Ebenenname; null = Fläche ohne SU. */
    const hoverInfo = useCallback((ref: FeatureRef): HoverInfo | null => {
        const suId = joins.get(ref.layerId)?.suOfFeature.get(ref.fid);
        if (!suId) return null;
        const pos = chainKeys.get(featureKey(ref));
        const name = suNames.get(suId) ?? suId;
        return { title: pos ? `${pos}. ${name}` : name, subtitle: layerNames.get(ref.layerId) };
    }, [joins, chainKeys, suNames, layerNames]);

    const srsMismatch = useMemo(() => {
        const codes = new Set(visibleLayers.map(l => l.srs ? `${l.srs.organization}:${l.srs.organizationCoordsysId}` : '?'));
        return codes.size > 1;
    }, [visibleLayers]);

    /** SU einer Fläche über den Join ihrer Ebene; null = keine. */
    const suOfRef = (ref: FeatureRef): string | null => joins.get(ref.layerId)?.suOfFeature.get(ref.fid) ?? null;

    const selectedRefs = useMemo(() => [...selected.values()], [selected]);
    const selectedKeys = useMemo(() => new Set(selected.keys()), [selected]);
    const selectedSuIds = useMemo(() => {
        const ids = new Set<string>();
        for (const ref of selectedRefs) { const s = suOfRef(ref); if (s) ids.add(s); }
        return [...ids];
        // eslint-disable-next-line react-hooks/exhaustive-deps -- suOfRef hängt nur von joins ab
    }, [selectedRefs, joins]);
    const selectedSuNames = selectedSuIds.map(id => suById.get(id)?.name ?? id).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    /** Ziel-Flächen im Relation-Modus: alle Flächen der Ziel-SUs (violett). */
    const targetKeys = useMemo(() => {
        const keys = new Set<string>();
        for (const suId of multiDraft?.targetSuIds ?? []) for (const ref of featuresOfSu.get(suId) ?? []) keys.add(featureKey(ref));
        return keys;
    }, [multiDraft, featuresOfSu]);

    function selectRefs(refs: FeatureRef[]) {
        setSelected(new Map(refs.map(r => [featureKey(r), r])));
    }

    function showSu(suId: string): boolean {
        const refs = featuresOfSu.get(suId);
        if (!refs || refs.length === 0) return false;
        selectRefs(refs);
        setFit(f => ({ seq: f.seq + 1, target: refs }));
        return true;
    }

    if (pendingSu && geo.status === 'ready' && geo.projectId === projectId) {
        setPendingSu(null);
        if (!showSu(pendingSu)) setMissingSu(pendingSu);
    }

    const hasGeometry = visibleLayers.some(l => l.features.some(f => f.wkb));

    // ─── Auswahl (Muster CloudPage.clickGeometry) ─────────────────────────

    /** Rechteck im Relation-Modus (2026-11-10, wie 3D): SUs der umrahmten Flächen als Ziele dazu. */
    function boxSelectFeatures(refs: FeatureRef[]) {
        if (chain) return;
        if (!multiDraft) { setSelected(prev => { const next = new Map(prev); for (const r of refs) next.set(featureKey(r), r); return next; }); return; }
        const add: string[] = [];
        for (const ref of refs) {
            const suId = suOfRef(ref);
            if (!suId || multiDraft.sourceSuIds.includes(suId) || multiDraft.targetSuIds.includes(suId) || add.includes(suId)) continue;
            add.push(suId);
        }
        if (add.length === 0) { notifications.show({ color: 'yellow', message: t('multi.boxNoTargets') }); return; }
        setMultiDraft(prev => prev && { ...prev, targetSuIds: [...prev.targetSuIds, ...add] });
    }

    function clickFeature(ref: FeatureRef | null) {
        // KETTEN-MODUS: jeder Klick hängt die SU der Fläche als nächstes Glied an (geprüft).
        if (chain) {
            if (ref) chainDraft.add(suOfRef(ref));
            return;
        }
        // RELATION-/KLASSEN-MODUS: Klick wählt Ziel-SUs an/ab, bestätigt wird über den Knopf oben.
        if (multiDraft) {
            if (!ref) return;
            const suId = suOfRef(ref);
            if (!suId) { notifications.show({ color: 'yellow', message: t('multi.targetNoSu') }); return; }
            if (multiDraft.sourceSuIds.includes(suId)) { notifications.show({ color: 'yellow', message: t('multi.targetIsSource', { name: suById.get(suId)?.name ?? suId }) }); return; }
            setMultiDraft(prev => prev && { ...prev, targetSuIds: prev.targetSuIds.includes(suId) ? prev.targetSuIds.filter(x => x !== suId) : [...prev.targetSuIds, suId] });
            return;
        }
        // MEHRFACHAUSWAHL OHNE TASTE wie im 3D-Viewer (2026-11-09): Klick
        // nimmt die Fläche dazu bzw. wieder heraus, Leerklick lässt die Auswahl
        // stehen, nur Esc hebt auf.
        if (!ref) return;
        const key = featureKey(ref);
        const next = new Map(selected);
        if (next.has(key)) next.delete(key); else next.set(key, ref);
        setSelected(next);
    }

    /** Rechtsklick: Treffer außerhalb der Auswahl → dazunehmen; dann Menü. */
    function openContextMenu(x: number, y: number, hit: FeatureRef | null) {
        if (multiDraft || chain) return;
        if (hit && !selected.has(featureKey(hit))) setSelected(new Map([...selected, [featureKey(hit), hit]]));
        if (!hit && selected.size === 0) return;
        setMenu({ x: x + 4, y: y + 4 });
    }

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (isTyping(e.target) || e.key !== 'Escape') return;
            if (menu) setMenu(null);
            else if (multiDraft) { setMultiDraft(null); notifications.show({ color: 'yellow', message: t('multi.cancelled') }); }
            else if (chain) {
                // Esc: Glieder verwerfen; ohne Glieder den Modus verlassen
                if (chain.suIds.length > 0) { chainDraft.clear(); notifications.show({ color: 'yellow', message: i18n.t('chains:pick.discarded') }); }
                else chainDraft.cancel();
            }
            else if (selected.size > 0) setSelected(new Map());
            else return;
            e.preventDefault();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    // ─── Relationen / Klassen (Fluss wie CloudPage) ────────────────────────

    function startMultiDraft(rel: MultiKind) {
        if (selectedSuIds.length === 0) return;
        chainDraft.cancel();
        setMultiDraft({ sourceSuIds: selectedSuIds, rel, targetSuIds: [] });
        setMenu(null);
    }

    function toggleChain() {
        if (chain) { chainDraft.cancel(); return; }
        setMultiDraft(null);
        setMenu(null);
        chainDraft.start();
    }

    const classSize = multiDraft ? multiDraft.sourceSuIds.length + multiDraft.targetSuIds.length : 0;
    const isClassKind = multiDraft?.rel === 'contemporary' || multiDraft?.rel === 'sameAs';
    const canConfirmMulti = !!multiDraft && (isClassKind ? classSize >= 2 : multiDraft.targetSuIds.length > 0);

    function multiBanner(d: MultiDraft): string {
        const vars = { n: d.sourceSuIds.length, count: d.targetSuIds.length };
        if (d.rel === 'juenger') return t('multi.younger', vars);
        if (d.rel === 'aelter') return t('multi.older', vars);
        if (d.rel === 'contemporary') return t('multi.contemporary', vars);
        return t('multi.sameAs', vars);
    }

    function confirmMultiDraft() {
        if (!multiDraft || !canConfirmMulti) return;
        if (!isClassKind) { openRelationPlan(); return; }
        const [anchor, ...rest] = multiDraft.sourceSuIds;
        const others = [...rest, ...multiDraft.targetSuIds];
        if (multiDraft.rel === 'contemporary') {
            const added = classActions.addContemporary(anchor, others);
            if (added > 0) notifications.show({ color: 'teal', title: t('multi.contemporaryDone', { count: added }), message: t('multi.classHint') });
        } else {
            classActions.addSameAs(anchor, others);
        }
        setMultiDraft(null);
        setSelected(new Map());
    }

    function openRelationPlan() {
        if (!multiDraft || multiDraft.targetSuIds.length === 0) return;
        const rel = multiDraft.rel;
        if (rel !== 'juenger' && rel !== 'aelter') return;
        const pairs: { from: string; to: string }[] = [];
        for (const target of multiDraft.targetSuIds)
            for (const s of multiDraft.sourceSuIds)
                pairs.push(rel === 'juenger' ? { from: s, to: target } : { from: target, to: s });
        const results = validateMany(pairs);
        const plan: RelationPlan = { rel, planned: [], skipped: [] };
        results.forEach((res, i) => {
            const { from, to } = pairs[i];
            const fromName = suById.get(from)?.name ?? from;
            const toName = suById.get(to)?.name ?? to;
            if (res.valid) plan.planned.push({ fromId: from, fromName, toId: to, toName, redundant: res.redundant });
            else plan.skipped.push({ fromName, toName, reason: invalidEdgeReason(res) });
        });
        setRelationPlan(plan);
    }

    function confirmRelationPlan() {
        if (!relationPlan) return;
        for (const r of relationPlan.planned) dispatch(addEdge(r.fromId, r.toId, 'earlierThan'));
        const redundant = relationPlan.planned.filter(r => r.redundant).length;
        notifications.show({
            color: redundant > 0 ? 'yellow' : undefined,
            title: t('graph:canvas.relationsCreated', { count: relationPlan.planned.length }),
            message: (redundant > 0 ? t('graph:canvas.relationsRedundant', { n: redundant }) : '') + t('multi.createdHint'),
        });
        setRelationPlan(null);
        setMultiDraft(null);
        chainDraft.clear();
        setSelected(new Map());
    }

    // ─── Übernahme Ebene → Projektdaten (2026-11-11, Attributfelder in die
    // App-Datenstruktur übernehmen: ID → SU, FeldX → ist jünger als …) ─────────
    /** Bis hierhin Bestätigungsdialog mit Minigraph, darüber Massen-Pfad ohne Dialog. */
    const BULK_PAIRS = 150;
    function applyLayerImport(layer: GeoLayer, cfg: LayerImportConfig) {
        setImportLayer(null);
        const norm = (s: string) => s.trim().toLowerCase();
        const byName = new Map<string, { id: string }>(sus.map(s => [norm(s.name), s]));
        const byExt = new Map<string, { id: string }>(sus.filter(s => s.externalId).map(s => [norm(s.externalId!), s]));
        const created: string[] = [];
        /** Neue SUs — EIN Dispatch am Ende (2026-11-11: Übernahme von mehreren tausend Einträgen bei 102 % CPU). */
        const newSus: SU[] = [];
        const unknown = new Set<string>();
        /** SU-Id zu einem Namen (Name oder Kennung); fehlt sie, anlegen (wenn erlaubt). */
        const idOf = (name: string, ext?: string): string | null => {
            const n = norm(name);
            if (!n) return null;
            const hit = byName.get(n) ?? (ext ? byExt.get(norm(ext)) : undefined);
            if (hit) return hit.id;
            if (!cfg.createMissing) { unknown.add(name.trim()); return null; }
            const id = nanoid();
            newSus.push({ id, name: name.trim(), ...(ext?.trim() ? { externalId: ext.trim() } : {}) });
            byName.set(n, { id });
            if (ext?.trim()) byExt.set(norm(ext), { id });
            created.push(name.trim());
            return id;
        };
        const pairKeys = new Set<string>();
        const pairs: { from: string; to: string }[] = [];
        const classes: { kind: 'contemporary' | 'sameAs'; anchor: string; others: string[] }[] = [];
        for (const row of layer.features) {
            const name = row.props[cfg.nameColumn];
            if (!name?.trim()) continue;
            const ext = cfg.idColumn ? row.props[cfg.idColumn] : undefined;
            const suId = idOf(name, ext);
            if (!suId) continue;
            for (const rel of cfg.relations) {
                const raw = row.props[rel.column];
                if (!raw?.trim()) continue;
                const others = raw.split(/[,;|/\n]+/).map(s => s.trim()).filter(Boolean).map(n => idOf(n)).filter((x): x is string => !!x && x !== suId);
                if (others.length === 0) continue;
                if (rel.kind === 'younger' || rel.kind === 'older') {
                    for (const o of others) {
                        const p = rel.kind === 'younger' ? { from: suId, to: o } : { from: o, to: suId };
                        const k = `${p.from}|${p.to}`;
                        if (!pairKeys.has(k)) { pairKeys.add(k); pairs.push(p); }
                    }
                } else {
                    classes.push({ kind: rel.kind, anchor: suId, others });
                }
            }
        }
        if (newSus.length > 0) dispatch(upsertMany(newSus));
        // Ebene an die Name-Spalte koppeln → Features sind sofort verknüpft
        void updateGeoLayer(layer.id, { joinColumn: cfg.nameColumn, joinTarget: 'name' });
        for (const c of classes) {
            if (c.kind === 'contemporary') classActions.addContemporary(c.anchor, c.others);
            else classActions.addSameAs(c.anchor, c.others);
        }
        notifications.show({
            color: 'teal',
            title: t('layerImport.doneTitle'),
            message: t('layerImport.done', { created: created.length, pairs: pairs.length, classes: classes.length })
                + (unknown.size > 0 ? ' ' + t('layerImport.unknown', { names: [...unknown].slice(0, 12).join(', '), count: unknown.size }) : ''),
            autoClose: 12000,
        });
        if (pairs.length === 0) return;
        const nameOfId = new Map<string, string>();
        for (const [n, su] of byName) nameOfId.set(su.id, n);
        const nameOf = (id: string) => suById.get(id)?.name ?? nameOfId.get(id) ?? id;
        if (pairs.length <= BULK_PAIRS) {
            // Kleine Mengen wie überall: volle Prüfung → Bestätigungsdialog mit Minigraph → addEdge
            const results = validateMany(pairs);
            const plan: RelationPlan = { rel: 'juenger', planned: [], skipped: [] };
            results.forEach((res, i) => {
                const { from, to } = pairs[i];
                if (res.valid) plan.planned.push({ fromId: from, fromName: nameOf(from), toId: to, toName: nameOf(to), redundant: res.redundant });
                else plan.skipped.push({ fromName: nameOf(from), toName: nameOf(to), reason: invalidEdgeReason(res) });
            });
            setRelationPlan(plan);
            return;
        }
        // MASSEN-PFAD (> BULK_PAIRS): Dubletten + Zyklen prüfen (DFS auf Bestand + schon
        // angenommenen Paaren), EIN Dispatch; kein Bestätigungsdialog — dessen
        // Minigraph über tausende Paare war der Grund für minutenlange 100 % CPU.
        // Gruppenphasen/Datierung/Gleichsetzungs-Klassen prüft hier niemand — der
        // Prüfbericht im Graph findet solche Widersprüche danach.
        const adj = new Map<string, string[]>();
        const have = new Set<string>();
        for (const e of edges) {
            have.add(`${e.from}|${e.to}`);
            const l = adj.get(e.from); if (l) l.push(e.to); else adj.set(e.from, [e.to]);
        }
        const reaches = (start: string, goal: string): boolean => {
            const seen = new Set<string>([start]);
            const stack = [start];
            while (stack.length > 0) {
                const cur = stack.pop()!;
                if (cur === goal) return true;
                for (const nx of adj.get(cur) ?? []) if (!seen.has(nx)) { seen.add(nx); stack.push(nx); }
            }
            return false;
        };
        const added: Edge[] = [];
        let dup = 0, cycles = 0;
        const cycleNames: string[] = [];
        for (const { from, to } of pairs) {
            const key = `${from}|${to}`;
            if (have.has(key)) { dup++; continue; }
            if (reaches(to, from)) { cycles++; if (cycleNames.length < 10) cycleNames.push(`${nameOf(from)} → ${nameOf(to)}`); continue; }
            added.push({ id: nanoid(), from, to });
            have.add(key);
            const l = adj.get(from); if (l) l.push(to); else adj.set(from, [to]);
        }
        if (added.length > 0) dispatch(upsertManyEdges(added));
        notifications.show({
            color: cycles > 0 ? 'orange' : 'teal',
            title: t('layerImport.bulkTitle', { count: added.length }),
            message: t('layerImport.bulk', { added: added.length, dup, cycles }) + (cycleNames.length > 0 ? ' ' + cycleNames.join(', ') : ''),
            autoClose: 15000,
        });
    }

    // ─── Dateien ───────────────────────────────────────────────────────────

    async function loadFile(file: File | null) {
        if (!file || !projectId) return;
        if (file.size > GPKG_LIMITS.fileBytes) {
            notifications.show({ color: 'red', title: t('load.tooLargeTitle'), message: t('load.tooLarge', { name: file.name, mb: Math.round(GPKG_LIMITS.fileBytes / 1024 / 1024) }) });
            return;
        }
        await runBusy(t('load.busy'), async () => {
            const bytes = new Uint8Array(await file.arrayBuffer());
            let found: GpkgFeatureLayer[];
            try {
                if (isSqliteBytes(bytes)) {
                    const db = await openSqlite(bytes);
                    try { found = featureLayers(db); } finally { db.close(); }
                } else {
                    // GeoJSON (2026-11-04)
                    const text = new TextDecoder().decode(bytes);
                    if (!looksLikeGeoJson(text)) {
                        notifications.show({ color: 'red', title: t('load.notSqliteTitle'), message: t('load.notSqlite', { name: file.name }) });
                        return;
                    }
                    found = [parseGeoJson(text, file.name).layer];
                }
            } catch (err) {
                notifications.show({ color: 'red', title: t('load.failedTitle', { name: file.name }), message: err instanceof Error ? err.message : String(err) });
                return;
            }
            if (found.length === 0) {
                notifications.show({ color: 'yellow', title: t('load.noFeaturesTitle'), message: t('load.noFeatures', { name: file.name }) });
                return;
            }
            for (const layer of found) await addGeoLayer(projectId, file.name, layer);
            const notes = found.flatMap(l => l.notes);
            notifications.show({
                color: 'green',
                title: t('load.addedTitle'),
                message: t('load.added', { count: found.length, name: file.name }) + (notes.length ? ` ${notes.join(' ')}` : ''),
            });
            setFit(f => ({ seq: f.seq + 1, target: null }));
        });
    }

    // ─── Detail der Einzelauswahl ──────────────────────────────────────────

    const single = selectedRefs.length === 1 ? selectedRefs[0] : null;
    const singleLayer = single ? layers.find(l => l.id === single.layerId) : undefined;
    const singleRow = singleLayer && single ? singleLayer.features.find(f => f.fid === single.fid) : undefined;
    const singleSu = single ? suById.get(suOfRef(single) ?? '') : undefined;
    const singleSuId = selectedSuIds.length === 1 ? selectedSuIds[0] : null;

    const searchData = useMemo(
        () => sus.filter(s => featuresOfSu.has(s.id)).map(s => ({ value: s.id, label: s.name })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
        [sus, featuresOfSu],
    );

    return (
        <ViewPage>
            <ViewTopBar
                fallback={t('subtitle')}
                actions={
                    <Group gap="xs">
                        <Tooltip label={t('map.boxMode')}>
                            <ActionIcon variant={boxMode ? 'filled' : 'default'} aria-label={t('map.boxMode')} aria-pressed={boxMode} disabled={!hasGeometry} onClick={() => setBoxMode(b => !b)}>
                                <IconMarquee2 size={18} />
                            </ActionIcon>
                        </Tooltip>
                        <Tooltip label={t('map.fitAll')}>
                            <ActionIcon variant="default" aria-label={t('map.fitAll')} disabled={!hasGeometry} onClick={() => setFit(f => ({ seq: f.seq + 1, target: null }))}>
                                <IconArrowsMaximize size={18} />
                            </ActionIcon>
                        </Tooltip>
                        <FileButton onChange={f => void loadFile(f)} accept=".gpkg,.sqlite,.db,.geojson,.json,application/geopackage+sqlite3,application/x-sqlite3,application/geo+json,application/json">
                            {props => (
                                <Button {...props} leftSection={<IconUpload size={16} />} disabled={!projectId || geo.status === 'unsupported'}>
                                    {t('load.button')}
                                </Button>
                            )}
                        </FileButton>
                    </Group>
                }
            >
            {geo.status === 'unsupported' && <Alert color="red" icon={<IconInfoCircle size={16} />}>{t('unsupported')}</Alert>}
            {geo.status === 'error' && <Alert color="red" icon={<IconInfoCircle size={16} />}>{geo.error}</Alert>}
            {srsMismatch && <Alert color="yellow" icon={<IconInfoCircle size={16} />}>{t('layers.srsMismatch')}</Alert>}
            {missingSu && (
                <Alert color="yellow" icon={<IconInfoCircle size={16} />} withCloseButton onClose={() => setMissingSu(null)}>
                    {t('su.notOnMap', { name: suById.get(missingSu)?.name ?? missingSu })}
                </Alert>
            )}
            {multiDraft && (
                <Alert color="violet" icon={<IconLink size={16} />} py={6}>
                    <Group gap="sm" wrap="nowrap" align="center">
                        <Text size="sm" truncate title={multiBanner(multiDraft)} style={{ flex: 1, minWidth: 0 }}>{multiBanner(multiDraft)}</Text>
                        <Button color="orange" disabled={!canConfirmMulti} onClick={confirmMultiDraft}>
                            {multiDraft.rel === 'contemporary'
                                ? t('multi.confirmContemporary', { n: classSize })
                                : multiDraft.rel === 'sameAs'
                                ? t('multi.confirmSameAs', { n: classSize })
                                : t('graph:canvas.checkRelations', { n: multiDraft.sourceSuIds.length * multiDraft.targetSuIds.length })}
                        </Button>
                        <Button variant="default" onClick={() => setMultiDraft(null)}>{t('common:cancel')}</Button>
                    </Group>
                </Alert>
            )}
            {chain && (
                <ChainBanner
                    chain={chain}
                    nameOf={nameOf}
                    onDirection={chainDraft.setDirection}
                    onUndo={chainDraft.undo}
                    onConfirm={() => { const p = chainDraft.plan(); if (p) setRelationPlan(p); }}
                    onCancel={chainDraft.cancel}
                />
            )}
            </ViewTopBar>
            <ViewBody>
                {/* Höhe aus dem Viewport (2026-11-11, Ruckeln nach Auswahl, Esc rückte zurück): AppShell.Main
                    hat keine feste Höhe, also wuchs die Karte mit der rechten Spalte (Auswahl-Karte auf/zu) und
                    OpenLayers verschob den Inhalt — jetzt feste Höhe, die rechte Spalte scrollt. */}
                <Box style={{ flex: 1, minWidth: 0, position: 'relative' }}>
                    <ViewFloatingBar position="bottom">
                        <RelationActionsBar
                        ns="geo"
                        chainActive={!!chain}
                        chainDisabled={!hasGeometry}
                        onChain={toggleChain}
                        canRelate={selectedSuIds.length > 0}
                        onRelation={startMultiDraft}
                        disabled={!projectId || !!multiDraft}
                    />
                    </ViewFloatingBar>
                    {visibleLayers.length === 0 ? (
                        <Center h="100%" style={{ minHeight: 480, border: '1px dashed var(--mantine-color-default-border)', borderRadius: 'var(--mantine-radius-md)' }}>
                            <Text c="dimmed" size="sm">{layers.length === 0 ? t('layers.empty') : t('map.empty')}</Text>
                        </Center>
                    ) : (
                        <Suspense fallback={<Center h="100%"><Loader /></Center>}>
                            <MapView
                                layers={visibleLayers}
                                joins={joins}
                                suNames={suNames}
                                selected={selectedKeys}
                                targets={targetKeys}
                                chain={chainKeys}
                                hoverInfo={chain || multiDraft ? hoverInfo : null}
                                onSelect={clickFeature}
                                boxMode={boxMode}
                                onBoxSelect={boxSelectFeatures}
                                onContextMenu={openContextMenu}
                                fit={fit}
                            />
                        </Suspense>
                    )}
                    <SidePanelOverlay width={340}>
                    <Stack gap="md" pr="xs">
                        <Select
                            label={t('search.label')}
                            placeholder={t('search.placeholder')}
                            data={searchData}
                            searchable
                            clearable
                            nothingFoundMessage={t('search.nothing')}
                            value={singleSuId}
                            onChange={v => { if (v) showSu(v); }}
                            disabled={searchData.length === 0}
                        />
                        <Card withBorder padding="sm" style={selectedRefs.length > 0 ? { borderColor: 'var(--mantine-color-orange-5)' } : undefined}>
                            <Group justify="space-between" mb="xs" wrap="nowrap">
                                <Text fw={600} size="sm">
                                    {selectedRefs.length > 1 ? t('selection.count', { count: selectedRefs.length }) : t('feature.title')}
                                </Text>
                                {selectedRefs.length > 0 && (
                                    <Tooltip label={t('selection.clear')}>
                                        <ActionIcon variant="subtle" size="sm" aria-label={t('selection.clear')} onClick={() => setSelected(new Map())}><IconX size={14} /></ActionIcon>
                                    </Tooltip>
                                )}
                            </Group>
                            {selectedRefs.length === 0 ? (
                                <Stack gap={4}>
                                    <Text size="sm" c="dimmed">{t('feature.none')}</Text>
                                    <Text size="xs" c="dimmed">{t('selection.hint')}</Text>
                                </Stack>
                            ) : selectedRefs.length > 1 ? (
                                <Stack gap="xs">
                                    {selectedSuNames.length > 0 ? (
                                        <Text size="xs" c="dimmed">{t('selection.sus', { names: selectedSuNames.join(', ') })}</Text>
                                    ) : (
                                        <Text size="xs" c="orange">{t('menu.noSu')}</Text>
                                    )}
                                </Stack>
                            ) : !singleLayer || !singleRow || !single ? (
                                <Text size="sm" c="dimmed">{t('feature.none')}</Text>
                            ) : (
                                <Stack gap="xs">
                                    <Text size="xs" c="dimmed">{t('feature.layer')}: {singleLayer.name} · {t('feature.key')}: {singleLayer.joinColumn ? singleRow.props[singleLayer.joinColumn] || '—' : '—'}</Text>
                                    {singleSu ? (
                                        <Stack gap={4}>
                                            <Group gap="xs">
                                                <Badge variant="light">{t('feature.su')}</Badge>
                                                <Text fw={600}>{singleSu.name}</Text>
                                            </Group>
                                            <Text size="xs" c="dimmed">
                                                {t('feature.type')}: {singleSu.type ?? '—'}{singleSu.subtype ? ` / ${singleSu.subtype}` : ''} · {t('feature.period')}: {periodOfSu.get(singleSu.id) ?? '—'}
                                            </Text>
                                            {singleSu.description && <Text size="sm" lineClamp={3}>{singleSu.description}</Text>}
                                            <Group gap="xs" mt={4}>
                                                <Button variant="default" leftSection={<IconListDetails size={14} />} onClick={() => navigate(`/app/project/relations?su=${encodeURIComponent(singleSu.id)}`)}>
                                                    {t('feature.relations')}
                                                </Button>
                                                <Button variant="default" leftSection={<IconChartDots3 size={14} />} onClick={() => navigate(`/app/project/graph?su=${encodeURIComponent(singleSu.id)}`)}>
                                                    {t('feature.graph')}
                                                </Button>
                                            </Group>
                                                </Stack>
                                    ) : (
                                        <Text size="sm" c="orange">{t('feature.noSu')}</Text>
                                    )}
                                    <Text size="xs" fw={600} mt={4}>{t('feature.attributes')}</Text>
                                    <Table fz="xs" verticalSpacing={2} withRowBorders={false}>
                                        <Table.Tbody>
                                            {singleLayer.columns.map(c => (
                                                <Table.Tr key={c}>
                                                    <Table.Td c="dimmed" style={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>{c}</Table.Td>
                                                    <Table.Td style={{ wordBreak: 'break-word' }}>{singleRow.props[c] || '—'}</Table.Td>
                                                </Table.Tr>
                                            ))}
                                        </Table.Tbody>
                                    </Table>
                                </Stack>
                            )}
                        </Card>
                        <Card withBorder padding="sm">
                            <Text fw={600} size="sm" mb="xs">{t('layers.title')}</Text>
                            {geo.status === 'loading' && <Loader size="sm" />}
                            {layers.length === 0 && geo.status === 'ready' && <Text size="sm" c="dimmed">{t('layers.empty')}</Text>}
                            <Stack gap="sm">
                                {layers.map(layer => {
                                    const j = joins.get(layer.id);
                                    return <LayerCard key={layer.id} layer={layer} join={j} onImport={() => setImportLayer(layer)} />;
                                })}
                            </Stack>
                            <Text size="xs" c="dimmed" mt="sm">{t('storageNote')}</Text>
                        </Card>
                    </Stack>
                    </SidePanelOverlay>
                </Box>
                <SuInspectorSlot view="map" selectedSuId={singleSuId} />
            </ViewBody>

            {/* KONTEXTMENÜ (Stil wie GraphView/CloudPage: CtxSection/CtxMenuItem) */}
            {menu && (
                <Portal>
                    <div style={{ position: 'fixed', inset: 0, zIndex: 999 }} onMouseDown={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null); }} />
                    <Paper shadow="md" radius="md" p={0} style={ctxMenuStyle(menu.x, menu.y)} onMouseDown={e => e.stopPropagation()}>
                        <CtxSection title={t('menu.title', { count: selectedRefs.length })}>
                            {selectedSuNames.length > 0 ? (
                                <Text size="xs" px={12} pb={4}>{t('selection.sus', { names: selectedSuNames.join(', ') })}</Text>
                            ) : (
                                <Text size="xs" px={12} pb={4} c="dimmed">{t('menu.noSu')}</Text>
                            )}
                        </CtxSection>
                        {selectedSuIds.length > 0 && (
                            <CtxSection title={t('menu.relations')}>
                                <CtxMenuItem onClick={() => startMultiDraft('juenger')}>
                                    <IconLink size={14} />
                                    <Text size="sm">{t('menu.multiYounger')}</Text>
                                </CtxMenuItem>
                                <CtxMenuItem onClick={() => startMultiDraft('aelter')}>
                                    <IconLink size={14} />
                                    <Text size="sm">{t('menu.multiOlder')}</Text>
                                </CtxMenuItem>
                                <CtxMenuItem onClick={() => startMultiDraft('contemporary')}>
                                    <IconArrowsLeftRight size={14} />
                                    <Text size="sm">{t('menu.multiContemporary')}</Text>
                                </CtxMenuItem>
                                <CtxMenuItem onClick={() => startMultiDraft('sameAs')}>
                                    <IconEqual size={14} />
                                    <Text size="sm">{t('menu.multiSameAs')}</Text>
                                </CtxMenuItem>
                                {selectedSuIds.length === 1 && (
                                    <>
                                        <CtxMenuItem onClick={() => { setMenu(null); navigate(`/app/project/relations?su=${encodeURIComponent(selectedSuIds[0])}`); }}>
                                            <IconListDetails size={14} />
                                            <Text size="sm">{t('menu.editRelations')}</Text>
                                        </CtxMenuItem>
                                        <CtxMenuItem onClick={() => { setMenu(null); navigate(`/app/project/graph?su=${encodeURIComponent(selectedSuIds[0])}`); }}>
                                            <IconChartDots3 size={14} />
                                            <Text size="sm">{t('menu.showGraph')}</Text>
                                        </CtxMenuItem>
                                    </>
                                )}
                            </CtxSection>
                        )}
                        <CtxSection>
                            <CtxMenuItem onClick={() => { setSelected(new Map()); setMenu(null); }}>
                                <IconX size={14} />
                                <Text size="sm">{t('selection.clear')}</Text>
                            </CtxMenuItem>
                        </CtxSection>
                    </Paper>
                </Portal>
            )}

            {relationPlan && (
                <RelationConfirmModal plan={relationPlan} onClose={() => setRelationPlan(null)} onConfirm={confirmRelationPlan} />
            )}
            <LayerImportModal layer={importLayer} onClose={() => setImportLayer(null)} onApply={cfg => { if (importLayer) applyLayerImport(importLayer, cfg); }} />
            {classActions.modal}
        </ViewPage>
    );
}

function LayerCard({ layer, join, onImport }: { layer: GeoLayer; join: LayerJoin | undefined; onImport: () => void }) {
    const { t } = useTranslation('geo');
    const srs = srsCode(layer);
    const withGeometry = layer.features.filter(f => f.wkb).length;
    return (
        <Card withBorder padding="xs" radius="sm">
            <Group justify="space-between" wrap="nowrap" gap="xs">
                <Stack gap={0} style={{ minWidth: 0 }}>
                    <Text size="sm" fw={600} truncate>{layer.name}</Text>
                    <Text size="xs" c="dimmed" truncate>{layer.fileName}</Text>
                </Stack>
                <Group gap={4} wrap="nowrap">
                    <Switch checked={layer.visible} onChange={e => void updateGeoLayer(layer.id, { visible: e.currentTarget.checked })} aria-label={t('layers.visible')} />
                    <Tooltip label={t('layers.remove')}>
                        <ActionIcon variant="subtle" color="red" size="sm" aria-label={t('layers.remove')} onClick={() => void removeGeoLayer(layer.id)}>
                            <IconTrash size={14} />
                        </ActionIcon>
                    </Tooltip>
                </Group>
            </Group>
            <Text size="xs" c="dimmed" mt={4}>
                {t('layers.features', { count: withGeometry })} · {t('layers.joined', { joined: join?.joined ?? 0, total: layer.features.length })}
            </Text>
            <Text size="xs" c="dimmed">{t('layers.geometryType', { type: layer.geometryType })} · {srs ? t('layers.srs', { name: srs }) : t('layers.srsUnknown')}</Text>
            <Group gap="xs" mt={6} grow>
                <Select
                    label={t('layers.joinColumn')}
                    data={layer.columns}
                    value={layer.joinColumn}
                    onChange={v => void updateGeoLayer(layer.id, { joinColumn: v })}
                    allowDeselect={false}
                />
                <Select
                    label={t('layers.joinTarget')}
                    data={[
                        { value: 'externalId', label: t('layers.joinTargetExternalId') },
                        { value: 'name', label: t('layers.joinTargetName') },
                    ]}
                    value={layer.joinTarget}
                    onChange={v => { if (v) void updateGeoLayer(layer.id, { joinTarget: v as JoinTarget }); }}
                    allowDeselect={false}
                />
            </Group>
            <Text size="xs" c="dimmed" mt={4}>{t('layers.joinHelp')}</Text>
            {/* Übernahme (2026-11-11): Attributspalten → SUs + Relationen */}
            <Button variant="default" mt={6} leftSection={<IconTableImport size={14} />} onClick={onImport} disabled={layer.features.length === 0}>
                {t('layerImport.button')}
            </Button>
        </Card>
    );
}

export const feature: Feature = {
    id: 'geo',
    path: '/app/project/map',
    layout: 'app',
    scope: 'project',
    element: <MapPage />,
    nav: {
        get label() { return i18n.t('geo:nav.label'); },
        Icon: IconMap,
        order: 14,
        get section() { return i18n.t('common:navSection.work'); },
    },
};
