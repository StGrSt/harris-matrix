import {
    ActionIcon,
    Alert,
    Badge,
    Box,
    Button,
    Card,
    Center,
    Checkbox,
    ColorSwatch,
    FileButton,
    Group,
    Loader,
    Modal,
    Paper,
    Portal,
    SegmentedControl,
    Select,
    Slider,
    Stack,
    Switch,
    Text,
    TextInput,
    Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
    IconArrowBackUp,
    IconArrowsLeftRight,
    IconArrowsMaximize,
    IconChartDots3,
    IconCheck,
    IconChevronDown,
    IconChevronRight,
    IconCube,
    IconEqual,
    IconEye,
    IconEyeOff,
    IconFileExport,
    IconFileImport,
    IconInfoCircle,
    IconLine,
    IconLink,
    IconListDetails,
    IconPlus,
    IconPoint,
    IconPolygon,
    IconTags,
    IconTrash,
    IconUpload,
    IconX,
    IconZoomIn,
} from '@tabler/icons-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { runBusy } from '../../app/busyStore';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { SuInspectorSlot } from '../su/SuInspectorSlot';
import { SidePanelOverlay, ViewBody, ViewFloatingBar, ViewPage, ViewTopBar } from '../../app/components/ViewChrome';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { useEdgeValidation } from '../../state/hooks/useEdgeValidation';
import { addEdge } from '../../state/slices/graphSlice';
import { selectActiveProjectId } from '../../state/slices/projectsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { CtxMenuItem, CtxSection } from '../graph/CtxMenu';
import { ctxMenuStyle } from '../graph/ctxMenuStyle';
import { invalidEdgeReason } from '../graph/edgeReason';
import { RelationConfirmModal, type RelationPlan } from '../graph/RelationConfirmModal';
import { downloadText, sanitizeForFile } from '../graph/svgExport';
import { useAddToClass } from '../sameAs/useAddToClass';
import { CLOUD_LIMITS, readPointCloud, type PointCloud } from './cloudRead';
import {
    addGeometry,
    addImported,
    addLayer,
    assignLayer,
    getCloud,
    layerColor,
    linkSu,
    loadCloudDoc,
    removeGeometries,
    removeLayers,
    rememberMapping,
    rememberMappings,
    setLayerSu,
    setLayersSu,
    updateGeometry,
    updateLayer,
    updateLayers,
    useCloudState,
    type CloudGeometry,
    type CloudLayer,
} from './cloudStore';
import { ChainBanner } from '../chains/ChainBanner';
import { RelationActionsBar } from '../relations/RelationActionsBar';
import { useChainDraft } from '../chains/useChainDraft';
import type { CloudMode, Frame, HoverInfo, ViewGeometry } from './CloudView';
import { looksLikeDxfBytes, type DxfImport } from './dxfRead';
import { readDxfBytesAsync } from './dxfReadAsync';
import { hexToAci, writeDxf } from './dxfWriter';
import { LayerMappingModal, type MappingResult } from './LayerMappingModal';

/**
 * 3D-VIEWER (2026-11-08). Stufe 1: Punktwolke laden, Punkte setzen, DXF.
 * Stufe 2: Polylinien (schließbar); Geometrien in Layern; mehrere
 * Geometrien rechts oder in der Wolke wählen und einem Layer zuordnen oder
 * direkt mit einer SU verlinken (eigener Layer); DXF laden und als Layer
 * anzeigen; Mehrfachauswahl mit Strg/Shift.
 * Stufe 3: Kontextmenü wie im Graphen bei markierten Nodes, hier mit
 * markierten Geometrien, das Relationen herstellen lässt, wenn danach andere
 * gewählt werden; Mapping-System DXF-Layername → SE. Relationen laufen über
 * die SUs der Layer (`layer.suId`), Fluss wie im Graph: Menü → Ziel-Anklick-
 * Modus → Batch-Validierung (`useEdgeValidation.validateMany`) → derselbe
 * `RelationConfirmModal` → `addEdge`.
 * Zeitgleich/Gleichsetzen (2026-11-08, wie im Graph):
 * derselbe Ziel-Anklick-Modus, dann
 * `useAddToClass` (Auswahl + Ziele = eine Klasse, Anker = erste SU).
 *
 * Wolke nur im Speicher der Seite; Layer + Geometrien + gemerkte Zuordnungen
 * in IndexedDB je Projekt (`cloudStore`), Weltkoordinaten. Viewer `CloudView`
 * lazy.
 */

const CloudView = lazy(() => import('./CloudView'));

const ACCEPT_CLOUD = '.ply,.las,.xyz,.pts,.txt,.csv,.asc';
const ACCEPT_DXF = '.dxf';
const NONE = '__none';
const NEW = '__new';
const UNASSIGNED_COLOR = '#868e96';
/** Layer mit mehr Geometrien starten eingeklappt. */
const FOLD_DEFAULT = 10;

type MultiKind = 'juenger' | 'aelter' | 'contemporary' | 'sameAs';

interface MultiDraft {
    sourceSuIds: string[];
    rel: MultiKind;
    targetSuIds: string[];
}

function fmt(v: number, digits = 3): string {
    return v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
}

function frameOf(vertices: Iterable<readonly number[]>): Frame | null {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let origin: [number, number, number] | null = null;
    for (const v of vertices) {
        for (let i = 0; i + 2 < v.length; i += 3) {
            origin ??= [v[i], v[i + 1], v[i + 2]];
            for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], v[i + k]); max[k] = Math.max(max[k], v[i + k]); }
        }
    }
    return origin ? { origin, bbox: { min, max } } : null;
}

function unionBox(a: Frame['bbox'], b: Frame['bbox']): Frame['bbox'] {
    return {
        min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
        max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
    };
}

function bboxOf(geoms: readonly CloudGeometry[]): Frame['bbox'] | null {
    return frameOf(geoms.map(g => g.vertices))?.bbox ?? null;
}

const DEFAULT_FRAME: Frame = { origin: [0, 0, 0], bbox: { min: [-5, -5, -5], max: [5, 5, 5] } };

function isTyping(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function CloudPage() {
    const { t } = useTranslation(['cloud', 'graph', 'common']);
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    const projectId = useAppSelector(selectActiveProjectId);
    const sus = useAppSelector(selectAllSus);
    const { validateMany } = useEdgeValidation();
    const classActions = useAddToClass();
    const store = useCloudState();
    const [cloud, setCloud] = useState<PointCloud | null>(null);
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
    const [selectedFor, setSelectedFor] = useState(projectId);
    const anchorRef = useRef<string | null>(null);
    /** Anker der Layer-Liste für den Shift-Bereich (2026-11-10: mit Shift von–bis wählen). */
    const layerAnchorRef = useRef<string | null>(null);
    const [mode, setModeState] = useState<CloudMode>('navigate');
    const [activeLayerId, setActiveLayerId] = useState<string | null>(null);
    const [draft, setDraft] = useState<number[] | null>(null);
    const [pointSize, setPointSize] = useState(2);
    const [fitReq, setFitReq] = useState<{ seq: number; box: Frame['bbox'] | null }>({ seq: 0, box: null });
    /** Kamera auf Ausschnitt; null = Übersicht (Wolke + alle Geometrien). */
    const fitTo = (box: Frame['bbox'] | null) => setFitReq(r => ({ seq: r.seq + 1, box }));
    const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
    const [multiDraft, setMultiDraft] = useState<MultiDraft | null>(null);
    const [relationPlan, setRelationPlan] = useState<RelationPlan | null>(null);
    const [mappingOpen, setMappingOpen] = useState(false);
    /** DXF gelesen, Zuordnung + Ausschluss offen — eingefügt wird erst nach „Importieren" (2026-11-09: Layer lassen sich vom Import ausschließen). */
    const [pendingImport, setPendingImport] = useState<{ name: string; result: DxfImport } | null>(null);
    /** Eingeklappte Layer rechts (2026-11-09); fehlt = Vorgabe: ab FOLD_DEFAULT Geometrien zu. */
    const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(() => new Map());
    const isFolded = (key: string, n: number) => folded.get(key) ?? n > FOLD_DEFAULT;
    const toggleFold = (key: string, n: number) => setFolded(prev => new Map(prev).set(key, !isFolded(key, n)));
    /** Rückfrage vor dem Löschen (Layer mit Geometrien / Geometrien ohne Layer). */
    const [confirm, setConfirm] = useState<{ layers: CloudLayer[] | null; count: number } | null>(null);
    /** Layer-Mehrfachauswahl rechts (2026-11-09: mehrere Layer wählen, z. B. um sie auf einmal zu löschen). */
    const [layerSel, setLayerSel] = useState<ReadonlySet<string>>(() => new Set());
    // ?su=<id> aus Graph/Relationen (2026-11-11: gewählte SE im 3D-Bereich
    // anzeigen): beim Mount gemerkt, Param aufgeräumt; Auflösung unten, sobald
    // das Dokument geladen ist (Muster MapPage).
    const [searchParams, setSearchParams] = useSearchParams();
    const [pendingSu, setPendingSu] = useState<string | null>(() => searchParams.get('su'));
    const [missingSu, setMissingSu] = useState<string | null>(null);
    /** Geometrien, die nach „Im 3D-Viewer zeigen" 2 s aufleuchten (2026-11-11). */
    const [flash, setFlash] = useState<ReadonlySet<string>>(() => new Set());
    useEffect(() => {
        if (flash.size === 0) return;
        const id = window.setTimeout(() => setFlash(new Set()), 2000);
        return () => window.clearTimeout(id);
    }, [flash]);
    useEffect(() => {
        if (searchParams.get('su')) setSearchParams({}, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- nur beim Mount
    }, []);

    useEffect(() => {
        if (projectId) void loadCloudDoc(projectId);
    }, [projectId]);

    // Projektwechsel: Auswahl leeren („adjust state during render")
    if (selectedFor !== projectId) {
        setSelectedFor(projectId);
        setSelected(new Set());
        setDraft(null);
        setMultiDraft(null);
        setMenu(null);
        setLayerSel(new Set());
        // anchorRef bleibt: ein fremder Anker wird in clickGeometry über `ordered.includes` ignoriert
    }

    const layers = useMemo(() => (store.projectId === projectId ? store.layers : []), [store.projectId, store.layers, projectId]);
    const geometries = useMemo(() => (store.projectId === projectId ? store.geometries : []), [store.projectId, store.geometries, projectId]);
    const mappings = store.projectId === projectId ? store.mappings : {};
    const layerById = useMemo(() => new Map(layers.map(l => [l.id, l])), [layers]);
    const sortedLayers = useMemo(() => layers.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })), [layers]);
    const suById = useMemo(() => new Map(sus.map(s => [s.id, s])), [sus]);
    const activeLayer = activeLayerId ? layerById.get(activeLayerId) ?? null : null;
    const geomById = useMemo(() => new Map(geometries.map(g => [g.id, g])), [geometries]);
    const nameOf = useCallback((id: string) => suById.get(id)?.name ?? id, [suById]);
    // KETTEN-MODUS (2026-11-10): Modus „Kette" → Geometrien nacheinander anklicken,
    // jede SU wird das nächste Glied; Hover zeigt SU + Layer (useChainDraft/ChainBanner).
    const chainDraft = useChainDraft(validateMany, nameOf);
    const chain = chainDraft.chain;

    /** SU einer Geometrie über ihren Layer; null = keine. */
    const suOfGeometry = (g: CloudGeometry): string | null => (g.layerId ? layerById.get(g.layerId)?.suId ?? null : null);

    // ?su auflösen („adjust state during render"): Geometrien der SU wählen + hinzoomen.
    if (pendingSu && store.status === 'ready' && store.projectId === projectId) {
        setPendingSu(null);
        const own = geometries.filter(g => suOfGeometry(g) === pendingSu);
        if (own.length > 0) {
            setSelected(new Set(own.map(g => g.id)));
            setFlash(new Set(own.map(g => g.id)));
            // Zoom auf die Geometrien des Layers der SU (2026-11-11).
            fitTo(bboxOf(own));
        } else {
            setMissingSu(pendingSu);
        }
    }

    /** Anzeige-Reihenfolge: je Layer seine Geometrien, dann „ohne Layer". */
    const groups = useMemo(() => {
        const byLayer = new Map<string | null, CloudGeometry[]>();
        for (const g of geometries) {
            const key = g.layerId && layerById.has(g.layerId) ? g.layerId : null;
            const list = byLayer.get(key) ?? [];
            list.push(g);
            byLayer.set(key, list);
        }
        // Layer in natürlicher Reihenfolge (2026-11-11, auch in der Liste
        // rechts): Name numerisch verglichen (cadLayer_2 vor cadLayer_10).
        const out: { layer: CloudLayer | null; items: CloudGeometry[] }[] = sortedLayers.map(l => ({ layer: l, items: byLayer.get(l.id) ?? [] }));
        const unassigned = byLayer.get(null) ?? [];
        if (unassigned.length > 0) out.push({ layer: null, items: unassigned });
        return out;
    }, [geometries, sortedLayers, layerById]);
    const ordered = useMemo(() => groups.flatMap(g => g.items.map(i => i.id)), [groups]);

    /** Layer-Haken: Shift = Bereich vom Anker bis hier (Reihenfolge der Liste) an- bzw. abhaken, sonst einzeln. */
    function toggleLayerSel(id: string, on: boolean, shift: boolean) {
        const anchor = layerAnchorRef.current;
        layerAnchorRef.current = id;
        const order = sortedLayers.map(l => l.id);
        const a = anchor ? order.indexOf(anchor) : -1, b = order.indexOf(id);
        const ids = shift && a >= 0 && b >= 0 ? order.slice(Math.min(a, b), Math.max(a, b) + 1) : [id];
        setLayerSel(prev => { const next = new Set(prev); for (const x of ids) { if (on) next.add(x); else next.delete(x); } return next; });
    }

    const cloudFrame = useMemo<Frame | null>(() => (cloud ? { origin: cloud.origin, bbox: cloud.bbox } : null), [cloud]);
    const geomFrame = useMemo(() => frameOf(geometries.map(g => g.vertices)), [geometries]);
    // Rahmen = Wolke UND Geometrien (2026-11-09: DXF neben der Wolke war
    // nicht erreichbar): Ursprung von der Wolke (sonst Geometrien), Box als
    // Vereinigung — „Übersicht" zeigt damit alles.
    // KEINE Vereinigung, wenn Wolke und Geometrien in fremden Koordinaten-
    // systemen liegen (z. B. Wolke bei 636 000 / 849 000, DXF-Grundriss bei
    // 0 … 120): der Rahmen würde hunderte Kilometer groß, Kugeln und Pick-
    // Toleranz skalieren mit — dann bleibt der Rahmen der Wolke, Layer/
    // Geometrien sind über die Lupen trotzdem erreichbar.
    const frame = useMemo<Frame>(() => {
        const base = cloudFrame ?? geomFrame;
        if (!base) return DEFAULT_FRAME;
        if (!cloudFrame || !geomFrame) return base;
        const union = unionBox(cloudFrame.bbox, geomFrame.bbox);
        const diag = (b: Frame['bbox']) => Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
        const farApart = diag(union) > 50 * Math.max(diag(cloudFrame.bbox), diag(geomFrame.bbox), 1);
        return farApart ? base : { origin: base.origin, bbox: union };
    }, [cloudFrame, geomFrame]);

    const targetSet = useMemo(() => new Set(multiDraft?.targetSuIds ?? []), [multiDraft]);

    // Ohne Auswahlzustand — den bekommt CloudView getrennt (`selected`, `targets`),
    // damit ein Klick nicht die zusammengeführten Linien/Punkte neu baut (2026-11-09).
    const viewGeometries = useMemo<ViewGeometry[]>(() => {
        const visible = geometries.filter(g => !g.layerId || !layerById.has(g.layerId) || layerById.get(g.layerId)!.visible);
        return visible.map(g => ({
            id: g.id,
            kind: g.kind,
            closed: g.closed,
            vertices: g.vertices,
            name: g.name,
            color: (g.layerId && layerById.get(g.layerId)?.color) || UNASSIGNED_COLOR,
        }));
    }, [geometries, layerById]);
    /** Geometrien der Ziel-SUs im Relation-Modus (violett). */
    const targetGeomIds = useMemo(() => {
        const ids = new Set<string>();
        if (targetSet.size === 0) return ids;
        for (const g of geometries) {
            const s = g.layerId ? layerById.get(g.layerId)?.suId ?? null : null;
            if (s && targetSet.has(s)) ids.add(g.id);
        }
        return ids;
    }, [geometries, layerById, targetSet]);
    /** Geometrien der Ketten-Glieder → Position (1…n), teal mit Nummer. */
    const chainGeomIds = useMemo(() => {
        const m = new Map<string, number>();
        if (!chain) return m;
        const pos = new Map(chain.suIds.map((s, i) => [s, i + 1]));
        for (const g of geometries) {
            const s = g.layerId ? layerById.get(g.layerId)?.suId ?? null : null;
            const p = s ? pos.get(s) : undefined;
            if (p) m.set(g.id, p);
        }
        return m;
    }, [geometries, layerById, chain]);
    /** Hover-Blase (Ketten-/Relation-Modus): SU-Name (+ Ketten-Position) und Layername; null = Layer ohne SU. */
    const hoverInfo = useCallback((id: string): HoverInfo | null => {
        const g = geomById.get(id);
        const layer = g?.layerId ? layerById.get(g.layerId) : undefined;
        const su = layer?.suId ? suById.get(layer.suId) : undefined;
        if (!layer || !su) return null;
        const pos = chainGeomIds.get(id);
        return { title: pos ? `${pos}. ${su.name}` : su.name, subtitle: layer.name };
    }, [geomById, layerById, suById, chainGeomIds]);
    /**
     * Beschriftung (2026-11-11: beim Markieren nicht für jede Geometrie des
     * Layers ein Label, nur eines mit Layername und SU): gewählte/Ziel-Geometrien
     * → EIN Label je Layer „SU n · Layer" (am ersten Objekt des Layers); Ketten-
     * Glieder → eines je Glied mit Nummer; übrige Geometrien → Geometriename, nur
     * solange es höchstens LABEL_LIMIT_PAGE sind.
     */
    const labelOf = useMemo(() => {
        const LABEL_LIMIT_PAGE = 200;
        const m = new Map<string, string>();
        const layerLabel = (g: CloudGeometry) => {
            const layer = g.layerId ? layerById.get(g.layerId) : undefined;
            const su = layer?.suId ? suById.get(layer.suId) : undefined;
            return [su ? `SU ${su.name}` : null, layer?.name ?? null].filter(Boolean).join(' · ') || g.name;
        };
        const chainDone = new Set<number>();
        const layerDone = new Set<string>();
        const all = viewGeometries.length <= LABEL_LIMIT_PAGE;
        for (const vg of viewGeometries) {
            const g = geomById.get(vg.id);
            if (!g) continue;
            const pos = chainGeomIds.get(g.id);
            if (pos !== undefined) {
                if (!chainDone.has(pos)) { chainDone.add(pos); m.set(g.id, `${pos}. ${layerLabel(g)}`); }
                continue;
            }
            if (selected.has(g.id) || targetGeomIds.has(g.id)) {
                const key = g.layerId ?? `~${g.id}`;
                if (!layerDone.has(key)) { layerDone.add(key); m.set(g.id, layerLabel(g)); }
                continue;
            }
            if (all) m.set(g.id, g.name);
        }
        return m;
    }, [viewGeometries, geomById, layerById, suById, chainGeomIds, selected, targetGeomIds]);
    const labelFor = useCallback((vg: ViewGeometry) => labelOf.get(vg.id) ?? null, [labelOf]);

    // ─── Auswahl ───────────────────────────────────────────────────────────

    /** Rechteck im Relation-Modus (2026-11-10; vorher ließen sich Relationen nicht per Rahmen setzen): SUs der umrahmten Geometrien als Ziele dazu. */
    function boxSelectGeometries(ids: string[]) {
        if (!multiDraft) { setSelected(prev => new Set([...prev, ...ids])); return; }
        const add: string[] = [];
        for (const id of ids) {
            const g = geomById.get(id);
            const suId = g ? suOfGeometry(g) : null;
            if (!suId || multiDraft.sourceSuIds.includes(suId) || multiDraft.targetSuIds.includes(suId) || add.includes(suId)) continue;
            add.push(suId);
        }
        if (add.length === 0) { notifications.show({ color: 'yellow', message: t('multi.boxNoTargets') }); return; }
        setMultiDraft(prev => prev && { ...prev, targetSuIds: [...prev.targetSuIds, ...add] });
    }

    function clickGeometry(id: string | null, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
        // KETTEN-MODUS: jeder Klick hängt die SU der Geometrie als nächstes Glied an (geprüft).
        if (mode === 'chain') {
            if (!id) return;
            const g = geomById.get(id);
            chainDraft.add(g ? suOfGeometry(g) : null);
            return;
        }
        // RELATION-MODUS: Klick wählt Ziel-SUs an/ab (violett), bestätigt wird über den Knopf oben.
        if (multiDraft) {
            if (!id) return;
            const g = geometries.find(x => x.id === id);
            const suId = g ? suOfGeometry(g) : null;
            if (!suId) { notifications.show({ color: 'yellow', message: t('multi.targetNoSu') }); return; }
            if (multiDraft.sourceSuIds.includes(suId)) { notifications.show({ color: 'yellow', message: t('multi.targetIsSource', { name: suById.get(suId)?.name ?? suId }) }); return; }
            setMultiDraft(prev => prev && { ...prev, targetSuIds: prev.targetSuIds.includes(suId) ? prev.targetSuIds.filter(x => x !== suId) : [...prev.targetSuIds, suId] });
            return;
        }
        // MEHRFACHAUSWAHL OHNE TASTE (2026-11-09; nicht mehr mit Shift,
        // erst Escape hebt die Auswahl auf): jeder Klick nimmt die
        // Geometrie dazu bzw. wieder heraus, Leerklick lässt die Auswahl stehen.
        // Shift wählt weiterhin den Bereich in der Liste.
        if (id === null) return;
        if (e.shiftKey && anchorRef.current && ordered.includes(anchorRef.current)) {
            const a = ordered.indexOf(anchorRef.current), b = ordered.indexOf(id);
            const [lo, hi] = a < b ? [a, b] : [b, a];
            setSelected(new Set([...selected, ...ordered.slice(lo, hi + 1)]));
            return;
        }
        const next = new Set(selected);
        if (next.has(id)) next.delete(id); else next.add(id);
        setSelected(next);
        anchorRef.current = id;
    }

    function selectOnly(id: string) {
        setSelected(new Set([id]));
        anchorRef.current = id;
    }

    /** Rechtsklick (Wolke oder Liste): Treffer außerhalb der Auswahl → dazunehmen; dann Menü. */
    function openContextMenu(x: number, y: number, hitId: string | null) {
        if (multiDraft || draft) return;
        if (hitId && !selected.has(hitId)) { setSelected(new Set([...selected, hitId])); anchorRef.current = hitId; }
        if (!hitId && selected.size === 0) return;
        setMenu({ x: x + 4, y: y + 4 });
    }

    // ─── Zeichnen ──────────────────────────────────────────────────────────

    function setMode(m: CloudMode) {
        setModeState(m);
        setDraft(null);
        if (m === 'chain') chainDraft.start(); else chainDraft.cancel();
    }

    function onPick(world: [number, number, number]) {
        if (mode === 'point') {
            const g = addGeometry('point', [...world], activeLayer?.id ?? null);
            selectOnly(g.id);
        } else if (mode === 'polyline') {
            setDraft(d => [...(d ?? []), ...world]);
        }
    }

    function finishDraft(closed: boolean, dropDuplicate = false) {
        if (!draft) return;
        let v = draft;
        if (dropDuplicate && v.length >= 6) {
            const n = v.length;
            if (v[n - 1] === v[n - 4] && v[n - 2] === v[n - 5] && v[n - 3] === v[n - 6]) v = v.slice(0, n - 3);
        }
        const needed = closed ? 9 : 6;
        if (v.length < needed) return;
        const g = addGeometry('polyline', v, activeLayer?.id ?? null, closed);
        setDraft(null);
        selectOnly(g.id);
    }

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (isTyping(e.target)) return;
            if (e.key === 'Escape') {
                if (menu) setMenu(null);
                else if (multiDraft) { setMultiDraft(null); notifications.show({ color: 'yellow', message: t('multi.cancelled') }); }
                else if (mode === 'chain') {
                    // Esc: Glieder verwerfen; ohne Glieder den Modus verlassen
                    if (chain && chain.suIds.length > 0) { chainDraft.clear(); notifications.show({ color: 'yellow', message: i18n.t('chains:pick.discarded') }); }
                    else setMode('navigate');
                }
                else if (draft) setDraft(null);
                else setSelected(new Set());
            } else if (!draft) {
                return;
            } else if (e.key === 'Enter') {
                finishDraft(false);
            } else if (e.key === 'c' || e.key === 'C') {
                finishDraft(true);
            } else if (e.key === 'Backspace') {
                setDraft(d => (d && d.length > 3 ? d.slice(0, d.length - 3) : null));
            } else {
                return;
            }
            e.preventDefault();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    // ─── Relationen (Fluss wie GraphView: Menü → Ziele anklicken → prüfen → bestätigen) ──

    const selectedGeoms = useMemo(() => geometries.filter(g => selected.has(g.id)), [geometries, selected]);
    const selectedSuIds = useMemo(() => {
        const ids = new Set<string>();
        for (const g of selectedGeoms) { const s = suOfGeometry(g); if (s) ids.add(s); }
        return [...ids];
        // eslint-disable-next-line react-hooks/exhaustive-deps -- suOfGeometry hängt nur von layerById ab
    }, [selectedGeoms, layerById]);
    const selectedSuNames = selectedSuIds.map(id => suById.get(id)?.name ?? id).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    function startMultiDraft(rel: MultiKind) {
        if (selectedSuIds.length === 0) return;
        setMultiDraft({ sourceSuIds: selectedSuIds, rel, targetSuIds: [] });
        setMenu(null);
        setMode('navigate');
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

    /** Knopf oben: Relationen → Prüf-Dialog; Zeitgleich/Gleichsetzen → Klasse direkt (Anker = erste SU der Auswahl). */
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
        setSelected(new Set());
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
        setSelected(new Set());
    }

    // ─── Dateien ───────────────────────────────────────────────────────────

    async function loadCloudFile(file: File | null) {
        if (!file) return;
        if (file.size > CLOUD_LIMITS.fileBytes) {
            notifications.show({ color: 'red', title: t('load.tooLargeTitle'), message: t('load.tooLarge', { name: file.name, mb: Math.round(CLOUD_LIMITS.fileBytes / 1024 / 1024) }) });
            return;
        }
        await runBusy(t('load.busy'), async () => {
            try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const pc = readPointCloud(bytes, file.name);
                setCloud(pc);
                fitTo(null);
                notifications.show({
                    color: 'green',
                    title: t('load.loadedTitle'),
                    message: t('load.loaded', { count: pc.count.toLocaleString(), name: file.name }) + (pc.notes.length ? ` ${pc.notes.join(' ')}` : ''),
                });
            } catch (err) {
                notifications.show({ color: 'red', title: t('load.failedTitle', { name: file.name }), message: err instanceof Error ? err.message : String(err) });
            }
        });
    }

    async function loadDxfFile(file: File | null) {
        if (!file || !projectId) return;
        await runBusy(t('load.dxfBusy'), async () => {
            try {
                // Bytes statt Text (2026-11-10): Binär-DXF, UTF-16 und CR-Zeilenenden erkennt der Leser selbst.
                const bytes = new Uint8Array(await file.arrayBuffer());
                if (!looksLikeDxfBytes(bytes)) {
                    const head = Array.from(bytes.subarray(0, 24), b => (b >= 32 && b < 127 ? String.fromCharCode(b) : b === 13 || b === 10 ? '⏎' : '·')).join('');
                    notifications.show({ color: 'red', title: t('load.failedTitle', { name: file.name }), message: t('load.notDxf', { name: file.name, head }), autoClose: 15000 });
                    return;
                }
                const result = await readDxfBytesAsync(bytes);
                if (result.geometries.length > 0 && sus.length > 0) {
                    // Zuordnung + Ausschluss VOR dem Einfügen (Import-Modus des Zuordnungsdialogs)
                    setPendingImport({ name: file.name, result });
                    return;
                }
                finishImport(file.name, result, null);
            } catch (err) {
                notifications.show({ color: 'red', title: t('load.failedTitle', { name: file.name }), message: err instanceof Error ? err.message : String(err) });
            }
        });
    }

    /** DXF einfügen; `res` = Zuordnung/Ausschluss aus dem Dialog (null = ohne Dialog, z. B. ohne SUs). */
    function finishImport(name: string, result: DxfImport, res: MappingResult | null) {
        const keep = (layerName: string) => !res?.excluded.has(layerName);
        const added = addImported(result.layers.filter(l => keep(l.name)), result.geometries.filter(g => keep(g.layer)));
        if (res) {
            const byName = new Map(getCloud().layers.map(l => [l.name, l]));
            const merged: string[] = [];
            const changes: [string, string | null][] = [];
            const remembered: [string, string][] = [];
            for (const [layerName, suId] of res.su) {
                if (!keep(layerName)) continue;
                const l = byName.get(layerName);
                if (l && l.suId !== suId) changes.push([l.id, suId]);
                if (res.remember && suId) remembered.push([layerName, suId]);
            }
            // gebündelt: EIN Store-Update statt eines je Layer (2026-11-12)
            const nameOfLayer = new Map(getCloud().layers.map(l => [l.id, l.name]));
            for (const r of setLayersSu(changes)) {
                if (r.mergedInto) merged.push(t('mapping.mergedItem', { from: nameOfLayer.get(r.layerId) ?? r.layerId, into: r.mergedInto.name }));
            }
            rememberMappings(remembered);
            if (merged.length > 0) notifications.show({ color: 'blue', title: t('mapping.mergedTitle', { count: merged.length }), message: merged.join(' · '), autoClose: 10000 });
        }
        notifications.show({
            color: added.geometries > 0 ? 'green' : 'yellow',
            title: t('load.dxfLoadedTitle'),
            message: t('load.dxfLoaded', { geometries: added.geometries, layers: added.layers, name }) + (result.notes.length ? ` ${result.notes.join(' ')}` : ''),
        });
        fitTo(null);
    }

    const mappingRows = useMemo(() => sortedLayers.map(l => ({ id: l.id, name: l.name, color: l.color, suId: l.suId })), [sortedLayers]);
    const importRows = useMemo(() => {
        if (!pendingImport) return [];
        const byName = new Map(layers.map(l => [l.name, l]));
        const counts = new Map<string, number>();
        for (const g of pendingImport.result.geometries) counts.set(g.layer, (counts.get(g.layer) ?? 0) + 1);
        return pendingImport.result.layers.map((l, i) => ({
            id: l.name,
            name: l.name,
            color: byName.get(l.name)?.color ?? l.color ?? layerColor(i),
            suId: byName.get(l.name)?.suId ?? null,
            count: counts.get(l.name) ?? 0,
        }));
    }, [pendingImport, layers]);

    function exportDxf() {
        if (geometries.length === 0) return;
        const base = sanitizeForFile((cloud?.name ?? 'geometrien').replace(/\.[^.]+$/, ''), 'geometrien');
        const name = `${base}.dxf`;
        const dxf = writeDxf(
            layers.map(l => ({ name: l.name, aci: hexToAci(l.color) })),
            geometries.map(g => ({ layer: (g.layerId && layerById.get(g.layerId)?.name) || '0', kind: g.kind, name: g.name, closed: g.closed, vertices: g.vertices })),
        );
        downloadText(dxf, name, 'application/dxf');
        notifications.show({ color: 'green', title: t('export.doneTitle'), message: t('export.done', { count: geometries.length, name }) });
    }

    // ─── Auswahl-Aktionen ──────────────────────────────────────────────────

    const single = selectedGeoms.length === 1 ? selectedGeoms[0] : null;
    const commonLayer = useMemo(() => {
        if (selectedGeoms.length === 0) return null;
        const first = selectedGeoms[0].layerId ?? NONE;
        return selectedGeoms.every(g => (g.layerId ?? NONE) === first) ? first : null;
    }, [selectedGeoms]);

    function assign(value: string | null) {
        if (!value) return;
        if (value === NEW) {
            const l = addLayer();
            assignLayer(selected, l.id);
        } else {
            assignLayer(selected, value === NONE ? null : value);
        }
        setMenu(null);
    }

    function link(suId: string | null) {
        if (!suId) return;
        const su = suById.get(suId);
        if (!su) return;
        const layer = linkSu(selected, { id: su.id, name: su.name });
        notifications.show({ color: 'green', title: t('selection.linkedTitle'), message: t('selection.linked', { count: selected.size, layer: layer.name }) });
    }

    function removeSelected() {
        removeGeometries(selected);
        setSelected(new Set());
        setMenu(null);
    }

    /** Layer-Papierkorb (einer oder die Layer-Auswahl): ohne Geometrien sofort, sonst Rückfrage (mit/ohne Geometrien). */
    function askRemoveLayers(list: readonly CloudLayer[]) {
        if (list.length === 0) return;
        const ids = new Set(list.map(l => l.id));
        const count = geometries.filter(g => g.layerId && ids.has(g.layerId)).length;
        if (count === 0) { finishRemoveLayers(ids, false); return; }
        setConfirm({ layers: [...list], count });
    }

    function finishRemoveLayers(ids: ReadonlySet<string>, withGeometries: boolean) {
        removeLayers(ids, withGeometries);
        if (activeLayerId && ids.has(activeLayerId)) setActiveLayerId(null);
        setLayerSel(prev => { const next = new Set(prev); for (const id of ids) next.delete(id); return next; });
    }

    function doRemove(withGeometries: boolean) {
        if (!confirm) return;
        if (confirm.layers) finishRemoveLayers(new Set(confirm.layers.map(l => l.id)), withGeometries);
        else removeGeometries(new Set(geometries.filter(g => !g.layerId || !layerById.has(g.layerId)).map(g => g.id)));
        setSelected(new Set());
        setConfirm(null);
    }

    const selectedLayers = useMemo(() => layers.filter(l => layerSel.has(l.id)), [layers, layerSel]);
    const selectedLayerGeoms = useMemo(() => geometries.filter(g => g.layerId && layerSel.has(g.layerId)), [geometries, layerSel]);

    const suData = useMemo(
        () => sus.map(s => ({ value: s.id, label: s.name })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
        [sus],
    );
    const layerData = [
        { value: NONE, label: t('selection.noLayer') },
        ...sortedLayers.map(l => ({ value: l.id, label: l.name })),
    ];
    const layersSorted = useMemo(() => [...layers].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })), [layers]);

    const extent = useMemo(() => {
        if (!cloud) return null;
        const { min, max } = cloud.bbox;
        return `${fmt(max[0] - min[0], 2)} × ${fmt(max[1] - min[1], 2)} × ${fmt(max[2] - min[2], 2)}`;
    }, [cloud]);

    const canDraw = !!cloud && !!projectId && !multiDraft;
    const showViewer = !!cloud || geometries.length > 0;
    const draftCount = draft ? draft.length / 3 : 0;

    // Feste Seitenhöhe: AppShell.Main hat keine definierte Höhe, `100%` wäre
    // auto — die Seite wüchse mit der Liste rechts, der Viewer würde bei jedem
    // neuen Punkt umgebrochen und ruckelte (2026-11-08).
    return (
        <ViewPage>
            <ViewTopBar
                fallback={t('mode.hint')}
                actions={
                    <Group gap="xs">
                        <Tooltip label={t('fit')}>
                            <ActionIcon variant="default" aria-label={t('fit')} disabled={!showViewer} onClick={() => fitTo(null)}>
                                <IconArrowsMaximize size={18} />
                            </ActionIcon>
                        </Tooltip>
                        <FileButton onChange={f => void loadDxfFile(f)} accept={ACCEPT_DXF}>
                            {props => (
                                <Button {...props} variant="default" leftSection={<IconFileImport size={16} />} disabled={!projectId || store.status === 'unsupported'}>
                                    {t('load.dxfButton')}
                                </Button>
                            )}
                        </FileButton>
                        <Button variant="default" leftSection={<IconFileExport size={16} />} disabled={geometries.length === 0} onClick={exportDxf}>
                            {t('export.button')}
                        </Button>
                        <FileButton onChange={f => void loadCloudFile(f)} accept={ACCEPT_CLOUD}>
                            {props => (
                                <Button {...props} leftSection={<IconUpload size={16} />}>
                                    {t('load.button')}
                                </Button>
                            )}
                        </FileButton>
                    </Group>
                }
            >
            {store.status === 'unsupported' && <Alert color="red" icon={<IconInfoCircle size={16} />}>{t('unsupported')}</Alert>}
            {missingSu && (
                <Alert color="yellow" icon={<IconInfoCircle size={16} />} withCloseButton onClose={() => setMissingSu(null)}>
                    {t('load.suNotInCloud', { name: suById.get(missingSu)?.name ?? missingSu })}
                </Alert>
            )}
            {store.status === 'error' && <Alert color="red" icon={<IconInfoCircle size={16} />}>{store.error}</Alert>}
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
            {mode === 'chain' && chain && (
                <ChainBanner
                    chain={chain}
                    nameOf={nameOf}
                    onDirection={chainDraft.setDirection}
                    onUndo={chainDraft.undo}
                    onConfirm={() => { const p = chainDraft.plan(); if (p) setRelationPlan(p); }}
                    onCancel={() => setMode('navigate')}
                />
            )}
            </ViewTopBar>
            <ViewBody>
                {/* Feste Höhe wie im 2D-Screen (2026-11-11): Viewer wächst nicht mit der rechten Spalte. */}
                <Box style={{ flex: 1, minWidth: 0, position: 'relative' }}>
                    <ViewFloatingBar position="bottom">
                        <RelationActionsBar
                        ns="cloud"
                        chainActive={mode === 'chain'}
                        chainDisabled={geometries.length === 0}
                        onChain={() => setMode(mode === 'chain' ? 'navigate' : 'chain')}
                        canRelate={selectedSuIds.length > 0}
                        onRelation={startMultiDraft}
                        disabled={!projectId || !!multiDraft}
                    />
                    </ViewFloatingBar>
                    <ViewFloatingBar position="top-left">
                    <SegmentedControl
                        value={mode}
                        onChange={v => setMode(v as CloudMode)}
                        disabled={!projectId || !!multiDraft || mode === 'chain'}
                        data={[
                            { value: 'navigate', label: t('mode.navigate') },
                            { value: 'box', label: t('mode.box') },
                            { value: 'point', label: t('mode.point'), disabled: !cloud },
                            { value: 'polyline', label: t('mode.polyline'), disabled: !cloud },
                        ]}
                    />
                    
                    <Select
                        w={200}
                        aria-label={t('activeLayer.label')}
                        placeholder={t('activeLayer.label')}
                        data={[{ value: NONE, label: t('activeLayer.none') }, ...sortedLayers.map(l => ({ value: l.id, label: l.name }))]}
                        value={activeLayer?.id ?? NONE}
                        onChange={v => setActiveLayerId(v && v !== NONE ? v : null)}
                        allowDeselect={false}
                        disabled={!canDraw}
                    />
                    {draft ? (
                        <Group gap={4} wrap="nowrap">
                            <Text size="xs" c="yellow.8" fw={600}>{t('draft.vertices', { count: draftCount })}</Text>
                            <Tooltip label={t('draft.finishHint')}>
                                <Button size="compact-xs" variant="default" leftSection={<IconCheck size={14} />} disabled={draftCount < 2} onClick={() => finishDraft(false)}>{t('draft.finish')}</Button>
                            </Tooltip>
                            <Tooltip label={t('draft.closeHint')}>
                                <Button size="compact-xs" variant="default" leftSection={<IconPolygon size={14} />} disabled={draftCount < 3} onClick={() => finishDraft(true)}>{t('draft.close')}</Button>
                            </Tooltip>
                            <Tooltip label={t('draft.undo')}>
                                <ActionIcon size="sm" variant="subtle" aria-label={t('draft.undo')} onClick={() => setDraft(d => (d && d.length > 3 ? d.slice(0, d.length - 3) : null))}><IconArrowBackUp size={14} /></ActionIcon>
                            </Tooltip>
                            <Tooltip label={t('draft.cancel')}>
                                <ActionIcon size="sm" variant="subtle" color="red" aria-label={t('draft.cancel')} onClick={() => setDraft(null)}><IconX size={14} /></ActionIcon>
                            </Tooltip>
                        </Group>
                    ) : (
                        <Group gap="xs" wrap="nowrap">
                            <Text size="xs" c="dimmed">{t('pointSize')}</Text>
                            <Slider w={120} size="xs" min={1} max={8} step={1} value={pointSize} onChange={setPointSize} disabled={!cloud} />
                        </Group>
                    )}
                    </ViewFloatingBar>
                    {!showViewer ? (
                        <Center h="100%" style={{ border: '1px dashed var(--mantine-color-default-border)', borderRadius: 'var(--mantine-radius-md)' }}>
                            <Stack gap={4} align="center" px="md">
                                <Text c="dimmed" size="sm" ta="center">{t('viewer.empty')}</Text>
                                <Text c="dimmed" size="xs" ta="center">{t('load.formats')}</Text>
                            </Stack>
                        </Center>
                    ) : (
                        <Suspense fallback={<Center h="100%"><Loader /></Center>}>
                            <CloudView
                                cloud={cloud}
                                frame={frame}
                                geometries={viewGeometries}
                                selected={selected}
                                targets={targetGeomIds}
                                chain={chainGeomIds}
                                hoverInfo={mode === 'chain' || multiDraft ? hoverInfo : null}
                                labelFor={labelFor}
                                flash={flash}
                                draft={draft}
                                mode={mode}
                                pointSize={pointSize}
                                fitSeq={fitReq.seq}
                                fitBox={fitReq.box}
                                onPick={onPick}
                                onMiss={() => notifications.show({ color: 'yellow', message: t('pick.noHit'), autoClose: 1500 })}
                                onSelect={(id, additive) => clickGeometry(id, { ctrlKey: additive, metaKey: false, shiftKey: false })}
                                onBoxSelect={boxSelectGeometries}
                                onDoubleClick={() => finishDraft(false, true)}
                                onContextMenu={openContextMenu}
                            />
                        </Suspense>
                    )}
                    <SidePanelOverlay width={360}>
                    <Stack gap="md" pr="xs">
                        <Card withBorder padding="sm">
                            <Text fw={600} size="sm" mb="xs">{t('cloud.title')}</Text>
                            {!cloud ? (
                                <Text size="sm" c="dimmed">{t('viewer.empty')}</Text>
                            ) : (
                                <Stack gap={2}>
                                    <Text size="sm" fw={600} truncate>{cloud.name}</Text>
                                    <Text size="xs" c="dimmed">{t('cloud.points', { count: cloud.count.toLocaleString(), total: cloud.total.toLocaleString() })} · {cloud.format.toUpperCase()}</Text>
                                    <Text size="xs" c="dimmed">{t('cloud.extent')}: {extent}</Text>
                                    <Text size="xs" c="dimmed">{t('cloud.origin')}: {fmt(cloud.origin[0])} / {fmt(cloud.origin[1])} / {fmt(cloud.origin[2])}</Text>
                                    <Text size="xs" c="dimmed">{t('cloud.colors')}: {cloud.colors ? t('cloud.colorsYes') : t('cloud.colorsNo')}</Text>
                                    {cloud.notes.map((n, i) => <Text key={i} size="xs" c="orange">{n}</Text>)}
                                </Stack>
                            )}
                        </Card>

                        {selectedGeoms.length > 0 && !multiDraft && (
                            <Card withBorder padding="sm" style={{ borderColor: 'var(--mantine-color-orange-5)' }}>
                                <Group justify="space-between" mb="xs">
                                    <Text fw={600} size="sm">{t('selection.count', { count: selectedGeoms.length })}</Text>
                                    <Group gap={2} wrap="nowrap">
                                        <Tooltip label={t('selection.zoom')}>
                                            <ActionIcon variant="subtle" size="sm" aria-label={t('selection.zoom')} onClick={() => fitTo(bboxOf(selectedGeoms))}><IconZoomIn size={14} /></ActionIcon>
                                        </Tooltip>
                                        <Tooltip label={t('selection.remove')}>
                                            <ActionIcon variant="subtle" color="red" size="sm" aria-label={t('selection.remove')} onClick={removeSelected}><IconTrash size={14} /></ActionIcon>
                                        </Tooltip>
                                    </Group>
                                </Group>
                                <Stack gap="xs">
                                    {selectedSuNames.length > 0 && (
                                        <Text size="xs" c="dimmed">{t('selection.sus', { names: selectedSuNames.join(', ') })}</Text>
                                    )}
                                    {single && (
                                        <Group gap="xs" align="flex-end" wrap="nowrap">
                                            <TextInput label={t('selection.name')} value={single.name} onChange={e => updateGeometry(single.id, { name: e.currentTarget.value })} style={{ flex: 1 }} />
                                            {single.kind === 'polyline' && (
                                                <Switch label={t('selection.closed')} checked={single.closed} onChange={e => updateGeometry(single.id, { closed: e.currentTarget.checked })} disabled={single.vertices.length < 9} />
                                            )}
                                        </Group>
                                    )}
                                    {single && (
                                        <Text size="xs" c="dimmed" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                            {single.kind === 'point'
                                                ? `${fmt(single.vertices[0])} / ${fmt(single.vertices[1])} / ${fmt(single.vertices[2])}`
                                                : t('geometry.vertices', { count: single.vertices.length / 3 })}
                                        </Text>
                                    )}
                                    <Select
                                        label={t('selection.assign')}
                                        data={[...layerData, { value: NEW, label: t('selection.newLayer') }]}
                                        value={commonLayer}
                                        placeholder={t('selection.mixed')}
                                        onChange={assign}
                                        allowDeselect={false}
                                    />
                                    <Select
                                        label={t('selection.linkSu')}
                                        placeholder={t('selection.linkSuPlaceholder')}
                                        data={suData}
                                        searchable
                                        nothingFoundMessage={t('selection.nothing')}
                                        value={null}
                                        onChange={link}
                                        disabled={suData.length === 0}
                                    />
                                </Stack>
                            </Card>
                        )}

                        <Card withBorder padding="sm">
                            <Group justify="space-between" mb="xs" wrap="nowrap">
                                <Group gap={6} wrap="nowrap">
                                    {layers.length > 0 && (
                                        <Checkbox
                                            aria-label={t('layers.selectAll')}
                                            checked={layerSel.size === layers.length}
                                            indeterminate={layerSel.size > 0 && layerSel.size < layers.length}
                                            onChange={e => setLayerSel(e.currentTarget.checked ? new Set(layers.map(l => l.id)) : new Set())}
                                        />
                                    )}
                                    <Text fw={600} size="sm">{t('layers.title')}</Text>
                                </Group>
                                <Group gap={4} wrap="nowrap">
                                    <Button size="compact-xs" variant="default" leftSection={<IconTags size={12} />} disabled={layers.length === 0 || sus.length === 0} onClick={() => setMappingOpen(true)}>
                                        {t('mapping.open')}
                                    </Button>
                                    <Button size="compact-xs" variant="default" leftSection={<IconPlus size={12} />} disabled={!projectId} onClick={() => { const l = addLayer(); setActiveLayerId(l.id); }}>
                                        {t('layers.add')}
                                    </Button>
                                </Group>
                            </Group>
                            {selectedLayers.length > 0 && (
                                <Group gap={2} wrap="nowrap" mb="xs" px={6} py={4} style={{ borderRadius: 'var(--mantine-radius-default)', background: 'var(--mantine-color-default-hover)' }}>
                                    <Text size="xs" fw={600} style={{ flex: 1 }}>{t('layers.selected', { count: selectedLayers.length })}</Text>
                                    <Tooltip label={t('layers.zoom')}>
                                        <ActionIcon variant="subtle" size="sm" aria-label={t('layers.zoom')} disabled={selectedLayerGeoms.length === 0} onClick={() => fitTo(bboxOf(selectedLayerGeoms))}><IconZoomIn size={14} /></ActionIcon>
                                    </Tooltip>
                                    <Tooltip label={t('layers.show')}>
                                        <ActionIcon variant="subtle" size="sm" aria-label={t('layers.show')} onClick={() => updateLayers(layerSel, { visible: true })}><IconEye size={14} /></ActionIcon>
                                    </Tooltip>
                                    <Tooltip label={t('layers.hide')}>
                                        <ActionIcon variant="subtle" size="sm" aria-label={t('layers.hide')} onClick={() => updateLayers(layerSel, { visible: false })}><IconEyeOff size={14} /></ActionIcon>
                                    </Tooltip>
                                    <Tooltip label={t('layers.removeSelected')}>
                                        <ActionIcon variant="subtle" color="red" size="sm" aria-label={t('layers.removeSelected')} onClick={() => askRemoveLayers(selectedLayers)}><IconTrash size={14} /></ActionIcon>
                                    </Tooltip>
                                    <Tooltip label={t('menu.clear')}>
                                        <ActionIcon variant="subtle" size="sm" aria-label={t('menu.clear')} onClick={() => setLayerSel(new Set())}><IconX size={14} /></ActionIcon>
                                    </Tooltip>
                                </Group>
                            )}
                            {store.status === 'loading' && <Loader size="sm" />}
                            {groups.length === 0 && store.status === 'ready' && <Text size="sm" c="dimmed">{t('layers.empty')}</Text>}
                            <Stack gap="xs">
                                {groups.map(({ layer, items }) => (
                                    <Box key={layer?.id ?? NONE}>
                                        {layer ? (
                                            <Group gap={6} wrap="nowrap" align="center">
                                                <ActionIcon variant="subtle" size="sm" color="gray" aria-label={t('layers.fold')} onClick={() => toggleFold(layer.id, items.length)}>
                                                    {isFolded(layer.id, items.length) ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}
                                                </ActionIcon>
                                                <Checkbox
                                                    aria-label={t('layers.select')}
                                                    checked={layerSel.has(layer.id)}
                                                    onMouseDown={e => { if (e.shiftKey) e.preventDefault(); }}
                                                    onChange={e => toggleLayerSel(layer.id, e.currentTarget.checked, (e.nativeEvent as globalThis.MouseEvent).shiftKey === true)}
                                                />
                                                <ColorSwatch color={layer.color} size={12} />
                                                <TextInput
                                                    variant="unstyled"
                                                    value={layer.name}
                                                    onChange={e => updateLayer(layer.id, { name: e.currentTarget.value })}
                                                    style={{ flex: 1, minWidth: 0 }}
                                                    styles={{ input: { fontWeight: 600 } }}
                                                />
                                                {layer.suId && <Badge size="xs" variant="light" color="teal">{t('layers.su')} {suById.get(layer.suId)?.name ?? '?'}</Badge>}
                                                <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{items.length}</Text>
                                                <Tooltip label={t('layers.zoom')}>
                                                    <ActionIcon variant="subtle" size="sm" aria-label={t('layers.zoom')} disabled={items.length === 0} onClick={() => fitTo(bboxOf(items))}>
                                                        <IconZoomIn size={14} />
                                                    </ActionIcon>
                                                </Tooltip>
                                                <Switch checked={layer.visible} onChange={e => updateLayer(layer.id, { visible: e.currentTarget.checked })} aria-label={t('layers.visible')} />
                                                <Tooltip label={t('layers.remove')}>
                                                    <ActionIcon variant="subtle" color="red" size="sm" aria-label={t('layers.remove')} onClick={() => askRemoveLayers([layer])}>
                                                        <IconTrash size={14} />
                                                    </ActionIcon>
                                                </Tooltip>
                                            </Group>
                                        ) : (
                                            <Group gap={6} wrap="nowrap">
                                                <ActionIcon variant="subtle" size="sm" color="gray" aria-label={t('layers.fold')} onClick={() => toggleFold(NONE, items.length)}>
                                                    {isFolded(NONE, items.length) ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}
                                                </ActionIcon>
                                                <ColorSwatch color={UNASSIGNED_COLOR} size={12} />
                                                <Text size="xs" fw={600} c="dimmed" style={{ flex: 1 }}>{t('layers.unassigned')}</Text>
                                                <Text size="xs" c="dimmed">{items.length}</Text>
                                                <Tooltip label={t('layers.zoom')}>
                                                    <ActionIcon variant="subtle" size="sm" aria-label={t('layers.zoom')} onClick={() => fitTo(bboxOf(items))}>
                                                        <IconZoomIn size={14} />
                                                    </ActionIcon>
                                                </Tooltip>
                                                <Tooltip label={t('layers.removeUnassigned')}>
                                                    <ActionIcon variant="subtle" color="red" size="sm" aria-label={t('layers.removeUnassigned')} onClick={() => setConfirm({ layers: null, count: items.length })}>
                                                        <IconTrash size={14} />
                                                    </ActionIcon>
                                                </Tooltip>
                                            </Group>
                                        )}
                                        {!isFolded(layer?.id ?? NONE, items.length) && (
                                        <Stack gap={0} pl={18} mt={2}>
                                            {items.map(g => {
                                                const suId = suOfGeometry(g);
                                                return (
                                                    <GeometryRow
                                                        key={g.id}
                                                        g={g}
                                                        selected={selected.has(g.id)}
                                                        target={suId !== null && targetSet.has(suId)}
                                                        onClick={e => clickGeometry(g.id, e)}
                                                        onContextMenu={e => { e.preventDefault(); openContextMenu(e.clientX, e.clientY, g.id); }}
                                                        onZoom={() => fitTo(bboxOf([g]))}
                                                    />
                                                );
                                            })}
                                        </Stack>
                                        )}
                                    </Box>
                                ))}
                            </Stack>
                            <Text size="xs" c="dimmed" mt="sm">{t('selection.hint')}</Text>
                            <Text size="xs" c="dimmed" mt={4}>{t('storageNote')}</Text>
                        </Card>
                    </Stack>
                    </SidePanelOverlay>
                </Box>
                <SuInspectorSlot view="cloud" selectedSuId={selectedSuIds.length === 1 ? selectedSuIds[0] : null} />
            </ViewBody>

            {/* KONTEXTMENÜ (Stil wie GraphView: CtxSection/CtxMenuItem) */}
            {menu && (
                <Portal>
                    <div style={{ position: 'fixed', inset: 0, zIndex: 999 }} onMouseDown={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null); }} />
                    <Paper shadow="md" radius="md" p={0} style={ctxMenuStyle(menu.x, menu.y)} onMouseDown={e => e.stopPropagation()}>
                        <CtxSection title={t('menu.title', { count: selectedGeoms.length })}>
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
                        <CtxSection title={t('menu.layer')}>
                            <CtxMenuItem onClick={() => assign(NEW)}>
                                <IconPlus size={14} />
                                <Text size="sm">{t('selection.newLayer')}</Text>
                            </CtxMenuItem>
                            {layersSorted.map(l => (
                                <CtxMenuItem key={l.id} onClick={() => assign(l.id)}>
                                    <ColorSwatch color={l.color} size={10} />
                                    <Text size="sm" truncate style={{ flex: 1 }}>{l.name}</Text>
                                    {l.suId && <Badge size="xs" variant="light" color="teal">{suById.get(l.suId)?.name ?? ''}</Badge>}
                                </CtxMenuItem>
                            ))}
                            {selectedGeoms.some(g => g.layerId) && (
                                <CtxMenuItem onClick={() => assign(NONE)}>
                                    <IconX size={14} />
                                    <Text size="sm">{t('selection.noLayer')}</Text>
                                </CtxMenuItem>
                            )}
                            <CtxMenuItem onClick={() => { setMenu(null); setMappingOpen(true); }}>
                                <IconTags size={14} />
                                <Text size="sm">{t('mapping.open')}</Text>
                            </CtxMenuItem>
                        </CtxSection>
                        <CtxSection>
                            <CtxMenuItem onClick={() => { fitTo(bboxOf(selectedGeoms)); setMenu(null); }}>
                                <IconZoomIn size={14} />
                                <Text size="sm">{t('selection.zoom')}</Text>
                            </CtxMenuItem>
                            <CtxMenuItem onClick={removeSelected}>
                                <IconTrash size={14} />
                                <Text size="sm">{t('selection.remove')}</Text>
                            </CtxMenuItem>
                            <CtxMenuItem onClick={() => { setSelected(new Set()); setMenu(null); }}>
                                <IconX size={14} />
                                <Text size="sm">{t('menu.clear')}</Text>
                            </CtxMenuItem>
                        </CtxSection>
                    </Paper>
                </Portal>
            )}

            {relationPlan && (
                <RelationConfirmModal plan={relationPlan} onClose={() => setRelationPlan(null)} onConfirm={confirmRelationPlan} />
            )}
            {classActions.modal}

            <Modal opened={!!confirm} onClose={() => setConfirm(null)} title={confirm?.layers ? (confirm.layers.length === 1 ? t('layers.removeTitle', { name: confirm.layers[0].name }) : t('layers.removeTitleMany', { count: confirm.layers.length })) : t('layers.removeUnassigned')} centered>
                {confirm && (
                    <Stack gap="md">
                        <Text size="sm">{confirm.layers && confirm.layers.length > 1 ? t('layers.removeTextMany', { count: confirm.count }) : t('layers.removeText', { count: confirm.count })}</Text>
                        <Group justify="flex-end" gap="xs" wrap="wrap">
                            <Button variant="default" onClick={() => setConfirm(null)}>{t('common:cancel')}</Button>
                            {confirm.layers && (
                                <Button variant="default" onClick={() => doRemove(false)}>{t('layers.removeOnly')}</Button>
                            )}
                            <Button color="red" leftSection={<IconTrash size={14} />} onClick={() => doRemove(true)}>
                                {confirm.layers ? t('layers.removeWith', { count: confirm.count }) : t('layers.removeUnassignedConfirm', { count: confirm.count })}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            <LayerMappingModal
                opened={mappingOpen}
                onClose={() => setMappingOpen(false)}
                rows={mappingRows}
                sus={sus}
                mappings={mappings}
                onApply={res => {
                    let count = 0;
                    const merged: string[] = [];
                    for (const l of layers) {
                        const v = res.su.get(l.id) ?? null;
                        if (v !== l.suId) {
                            const r = setLayerSu(l.id, v);
                            if (r.mergedInto) merged.push(t('mapping.mergedItem', { from: l.name, into: r.mergedInto.name }));
                            count++;
                        }
                        if (res.remember && v) rememberMapping(l.name, v);
                    }
                    setMappingOpen(false);
                    notifications.show({ color: 'green', title: t('mapping.appliedTitle'), message: t('mapping.applied', { count }) });
                    if (merged.length > 0) notifications.show({ color: 'blue', title: t('mapping.mergedTitle', { count: merged.length }), message: merged.join(' · '), autoClose: 10000 });
                }}
            />
            {pendingImport && (
                <LayerMappingModal
                    opened
                    importMode
                    title={t('mapping.importTitle', { name: pendingImport.name })}
                    onClose={() => { notifications.show({ color: 'yellow', message: t('load.dxfCancelled', { name: pendingImport.name }) }); setPendingImport(null); }}
                    rows={importRows}
                    sus={sus}
                    mappings={mappings}
                    onApply={res => { const p = pendingImport; setPendingImport(null); finishImport(p.name, p.result, res); }}
                />
            )}
        </ViewPage>
    );
}

function GeometryRow({ g, selected, target, onClick, onContextMenu, onZoom }: {
    g: CloudGeometry;
    selected: boolean;
    target: boolean;
    onClick: (e: MouseEvent<HTMLDivElement>) => void;
    onContextMenu: (e: MouseEvent<HTMLDivElement>) => void;
    /** Doppelklick bzw. Lupe: Kamera auf diese Geometrie. */
    onZoom: () => void;
}) {
    const { t } = useTranslation('cloud');
    const Icon = g.kind === 'point' ? IconPoint : g.closed ? IconPolygon : IconLine;
    const kind = g.kind === 'point' ? t('geometry.point') : g.closed ? t('geometry.polygon') : t('geometry.polyline');
    const bg = selected ? 'var(--mantine-color-orange-light)' : target ? 'var(--mantine-color-violet-light)' : undefined;
    const iconColor = selected ? 'var(--mantine-color-orange-6)' : target ? 'var(--mantine-color-violet-6)' : 'var(--mantine-color-dimmed)';
    return (
        <Group
            gap={6}
            wrap="nowrap"
            px={4}
            py={1}
            onClick={onClick}
            onDoubleClick={e => { e.stopPropagation(); onZoom(); }}
            onContextMenu={onContextMenu}
            style={{ cursor: 'pointer', borderRadius: 4, userSelect: 'none', background: bg }}
        >
            <Icon size={14} color={iconColor} />
            <Text size="xs" fw={selected || target ? 600 : 400} style={{ flex: 1, minWidth: 0 }} truncate>{g.name}</Text>
            <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{kind}{g.kind === 'polyline' ? ` · ${g.vertices.length / 3}` : ''}</Text>
            <Tooltip label={t('geometry.zoom')}>
                <ActionIcon variant="subtle" size="xs" aria-label={t('geometry.zoom')} onClick={e => { e.stopPropagation(); onZoom(); }}>
                    <IconZoomIn size={12} />
                </ActionIcon>
            </Tooltip>
        </Group>
    );
}

export const feature: Feature = {
    id: 'cloud',
    path: '/app/project/cloud',
    layout: 'app',
    scope: 'project',
    element: <CloudPage />,
    nav: {
        get label() { return i18n.t('cloud:nav.label'); },
        Icon: IconCube,
        order: 15,
        get section() { return i18n.t('common:navSection.work'); },
    },
};
