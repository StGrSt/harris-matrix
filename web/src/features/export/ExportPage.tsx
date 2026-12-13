/**
 * Export-Bereich (2026-09-05).
 *
 * Auswahl × Inhalt × Format über EINE Pipeline:
 *   Auswahl (gesamt · zwischen SUs · Nachbarschaft · Gruppen · Perioden)
 *   → Teil-Snapshot durch `validateProjectSnapshot` (exportSelection.ts)
 *   → Format-Writer (.hma.json · CSV · GraphML · DOT · SVG · PNG).
 *
 * WOHER BILD UND KOORDINATEN KOMMEN (2026-09-05, zwei Entscheidungen):
 *   - GESAMTGRAPH: der AKTUELL GERENDERTE Graph, also der Layout-Cache des
 *     Graph-Screens — kein Neu-Rendern. Ohne gerenderten Graphen gesperrt;
 *     haben sich seit dem Rendern Daten geändert, wird das benannt.
 *     Gruppen/Perioden sind hier reine Zeichen-Schalter.
 *   - TEIL-EXPORTE (Gruppen, Perioden, zwischen SUs, Nachbarschaft): ein
 *     EIGENER Engine-Lauf im Worker mit den zuletzt angewendeten Panel-
 *     Parametern (Gruppen und Subgruppen, Perioden und Phasen werden
 *     eigenständig gerechnet). Gruppen und Perioden je in drei Stufen:
 *     mitrechnen + zeichnen · mitrechnen, nicht zeichnen · nicht mitrechnen.
 *
 * Die Debug-Snapshot-Funktion der Graph-Leiste bleibt davon unberührt.
 */

import {
    FileButton,
    Alert, Badge, Button, Card, Checkbox, Divider, Group, MultiSelect, NumberInput, Progress, SegmentedControl, Select,
    SimpleGrid, Stack, Switch, Text,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconChartDots3, IconDownload, IconFileExport, IconUpload } from '@tabler/icons-react';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { PageHeader } from '../../app/components/PageHeader';
import type { Feature } from '../../app/featureRegistry';
import { formatNumber, i18n } from '../../i18n';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectContemporaryInGraph, selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAllGroupPhases, selectAllGroups, selectGroupPhaseContemporary } from '../../state/slices/groupSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectActiveProject } from '../../state/slices/projectsSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { selectAttributeDefs, selectAttributeValues } from '../../state/slices/attributeSlice';
import { attributeRings } from '../../state/utils/attributes';
import { colorOfTypeName, selectAllSuTypes, shapeOfTypeName } from '../../state/slices/suTypeSlice';
import type { ProjectSnapshot, SuTypeShape } from '../../state/types/domain';
import { downloadProject } from '../../state/utils/projectIO';
import { applyExternalIdPlan } from '../../state/thunks/externalIdThunks';
import { planExternalIdImport } from '../../state/utils/externalIds';
import { buildSameAsRep } from '../../state/utils/sameAs';
import { getAppliedLayoutOptions } from '../graph/layout/appliedLayoutOptions';
import { withGraphFlags } from '../graph/layout/layoutPresets';
import { computeHarrisLayout, type LayoutProgressInfo } from '../graph/layout/layoutEngine';
import { describeProgress, stageFraction } from '../graph/layout/layoutProgress';
import type { HarrisLayout } from '../graph/layout/types';
import { downloadBytes, downloadText, downloadUrl, sanitizeForFile, svgStringToPngDataUrl } from '../graph/svgExport';
import { layoutSusView, withLiveColors, withLiveSameAsLabels } from '../graph/layout/liveColors';
import { getRenderedLayoutStatus, renderedLayoutStore } from '../graph/useHarrisLayout';
import { FindingsList } from '../import/FindingsList';
import { CSV_LIMITS, parseCsv } from '../import/pipeline/csv';
import { SELECTION_KIND_LABEL, prepareExport, type ExportSelection } from './exportSelection';
import { snapshotToPeriodCsv, snapshotToRelationCsv, snapshotToSuCsv } from './formats/csvWriter';
import { snapshotToDot } from './formats/dotWriter';
import { snapshotToGeoPackage } from './formats/geopackageWriter';
import { snapshotToGraphML } from './formats/graphmlWriter';
import {
    buildPresentationHtml,
    DEFAULT_PRESENTATION_OPTIONS,
    PRESENTATION_MENU_FIELDS,
    PRESENTATION_SECTIONS,
    sanitizePresentationOptions,
    type PresentationOptions,
} from './formats/presentationWriter';

const PRES_OPTIONS_KEY = 'hma-presentation-options';
import { layoutToSvg } from './formats/svgWriter';
import { getCurrentRenderConfig } from '../graph/layout/renderConfig';

type Kind = ExportSelection['kind'];
type Format = 'hma' | 'csv' | 'gpkg' | 'graphml' | 'dot' | 'svg' | 'png' | 'presentation';
/** Gruppen/Perioden im Teil-Export: mitrechnen + zeichnen · mitrechnen, nicht zeichnen · nicht mitrechnen. */
type ContextMode = 'draw' | 'layout' | 'off';

// Beschriftungen als Getter: Modul-Konstanten dürfen die Startsprache nicht
// einfrieren.
const FORMAT_OPTIONS: { value: Format; label: string; hint: string }[] = [
    { value: 'hma', label: '.hma.json', get hint() { return i18n.t('export:format.hmaHint'); } },
    { value: 'csv', label: 'CSV', get hint() { return i18n.t('export:format.csvHint'); } },
    { value: 'gpkg', label: 'GeoPackage', get hint() { return i18n.t('export:format.gpkgHint'); } },
    { value: 'graphml', label: 'GraphML', get hint() { return i18n.t('export:format.graphmlHint'); } },
    { value: 'dot', label: 'DOT', get hint() { return i18n.t('export:format.dotHint'); } },
    { value: 'svg', label: 'SVG', get hint() { return i18n.t('export:format.svgHint'); } },
    { value: 'png', label: 'PNG', get hint() { return i18n.t('export:format.pngHint'); } },
    { value: 'presentation', get label() { return i18n.t('export:format.presentationLabel'); }, get hint() { return i18n.t('export:format.presentationHint'); } },
];

const CONTEXT_MODE_OPTIONS: { value: ContextMode; label: string }[] = [
    { value: 'draw', get label() { return i18n.t('export:contextMode.draw'); } },
    { value: 'layout', get label() { return i18n.t('export:contextMode.layout'); } },
    { value: 'off', get label() { return i18n.t('export:contextMode.off'); } },
];

/** Kantenlänge, ab der Browser-Canvas nicht mehr rastert. */
const MAX_PNG_SIDE = 16000;

function parseIdList(v: string | null): string[] {
    return (v ?? '').split(',').map(s => s.trim()).filter(Boolean);
}

export default function ExportPage() {
    const { t } = useTranslation(['export', 'common']);
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    const project = useAppSelector(selectActiveProject);
    const sus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const groups = useAppSelector(selectAllGroups);
    const periods = useAppSelector(selectAllPeriods);
    const sameAs = useAppSelector(selectSameAsPairs);
    const contemporary = useAppSelector(selectContemporaryPairs);
    // Umrandungen freier Attribute (2026-10-31) — wie im Graph-Bild.
    const attrDefs = useAppSelector(selectAttributeDefs);
    const attrValues = useAppSelector(selectAttributeValues);
    // Zeitgleich-Klassen im Graph (Zeitgleich-Editor, 2026-10-29) — gilt auch für Teil-Exporte.
    const contemporaryInGraph = useAppSelector(selectContemporaryInGraph);
    const groupPhases = useAppSelector(selectAllGroupPhases);
    const groupPhaseContemporary = useAppSelector(selectGroupPhaseContemporary);
    const suTypes = useAppSelector(selectAllSuTypes);
    const [searchParams] = useSearchParams();

    // Vorbelegung aus dem Graph-Screen (?sus= / ?group= / ?period=).
    const [kind, setKind] = useState<Kind>(() => {
        if (searchParams.get('sus')) return 'between';
        if (searchParams.get('group')) return 'groups';
        if (searchParams.get('period')) return 'periods';
        return 'all';
    });
    const [suIds, setSuIds] = useState<string[]>(() => parseIdList(searchParams.get('sus')));
    const [depth, setDepth] = useState(1);
    const [groupIds, setGroupIds] = useState<string[]>(() => parseIdList(searchParams.get('group')));
    const [periodIds, setPeriodIds] = useState<string[]>(() => parseIdList(searchParams.get('period')));

    const [format, setFormat] = useState<Format>('hma');
    // Inhalt der Präsentation + Knoten-Menü (2026-11-12), je Browser gemerkt.
    const [presOptions, setPresOptionsRaw] = useState<PresentationOptions>(() => {
        try {
            return sanitizePresentationOptions(JSON.parse(localStorage.getItem(PRES_OPTIONS_KEY) ?? '{}'));
        } catch {
            return DEFAULT_PRESENTATION_OPTIONS;
        }
    });
    const setPresOptions = (next: PresentationOptions) => {
        setPresOptionsRaw(next);
        try { localStorage.setItem(PRES_OPTIONS_KEY, JSON.stringify(next)); } catch { /* egal */ }
    };
    const [groupsMode, setGroupsMode] = useState<ContextMode>('draw');
    const [periodsMode, setPeriodsMode] = useState<ContextMode>('draw');
    const [crossingStyle, setCrossingStyle] = useState<'ARCS' | 'GAPS' | 'NONE'>('ARCS');
    const [periodBandStyle, setPeriodBandStyle] = useState<'FILL' | 'OUTLINE'>('FILL');
    const [contemporaryStyle, setContemporaryStyle] = useState<'HALO' | 'DOUBLE' | 'BEADS'>('HALO');
    const [showArrowheads, setShowArrowheads] = useState(true);
    const [pngScale, setPngScale] = useState(2);
    /** GraphML: Knoten-/Rahmen-Koordinaten mitschreiben. */
    const [graphmlCoords, setGraphmlCoords] = useState(true);

    const [busy, setBusy] = useState(false);
    const [stage, setStage] = useState<LayoutProgressInfo | null>(null);
    /** Externe Kennungen (GIS-Join): wie viele SUs des Projekts eine tragen. */
    const withExternalId = useMemo(() => sus.filter(s => !!s.externalId).length, [sus]);

    /** Zweispaltige CSV (SU-Name ; externe Kennung) in die SUs des Projekts übernehmen. */
    async function importExternalIds(file: File | null) {
        if (!file) return;
        if (file.size > CSV_LIMITS.fileBytes) {
            notifications.show({ color: 'red', title: t('externalIds.title'), message: t('externalIds.tooLarge') });
            return;
        }
        try {
            const table = parseCsv(await file.text(), file.name);
            const plan = planExternalIdImport(table, sus);
            const n = dispatch(applyExternalIdPlan(plan));
            const parts = [t('externalIds.applied', { count: n })];
            if (plan.unchanged > 0) parts.push(t('externalIds.unchanged', { count: plan.unchanged }));
            if (plan.empty > 0) parts.push(t('externalIds.empty', { count: plan.empty }));
            if (plan.unknown.length > 0) {
                parts.push(t('externalIds.unknown', { count: plan.unknown.length, list: plan.unknown.slice(0, 10).join(', ') + (plan.unknown.length > 10 ? ' …' : '') }));
            }
            if (plan.duplicateKeys.length > 0) {
                parts.push(t('externalIds.duplicates', { count: plan.duplicateKeys.length, list: plan.duplicateKeys.slice(0, 10).join(', ') + (plan.duplicateKeys.length > 10 ? ' …' : '') }));
            }
            notifications.show({
                color: n > 0 ? 'teal' : 'orange',
                title: t('externalIds.title'),
                message: parts.join(' · '),
                autoClose: plan.unknown.length > 0 || plan.duplicateKeys.length > 0 ? false : 6000,
            });
        } catch (err) {
            notifications.show({ color: 'red', title: t('externalIds.title'), message: err instanceof Error ? err.message : String(err) });
        }
    }
    const [lastRun, setLastRun] = useState<{ nodes: number; ms: number; violations: number; width: number; height: number } | null>(null);

    const snapshot = useMemo<ProjectSnapshot | null>(
        () => project
            ? {
                id: project.id, name: project.name, sus, edges, groups, periods, sameAs, contemporary,
                ...(groupPhases.length > 0 ? { groupPhases } : {}),
                ...(groupPhaseContemporary.length > 0 ? { groupPhaseContemporary } : {}),
                ...(attrDefs.length > 0 ? { attributes: attrDefs } : {}),
                ...(Object.keys(attrValues).length > 0 ? { suAttributes: attrValues } : {}),
            }
            : null,
        [project, sus, edges, groups, periods, sameAs, contemporary, groupPhases, groupPhaseContemporary, attrDefs, attrValues],
    );

    // Gerenderter Graph (Layout-Cache des Graph-Screens) + Abgleich mit dem Store.
    useSyncExternalStore(renderedLayoutStore.subscribe, renderedLayoutStore.getSnapshot);
    const rendered = getRenderedLayoutStatus({
        projectId: project?.id ?? null, sus: layoutSusView(sus), edges, groups, periods, sameAs, contemporary,
        groupPhases, groupPhaseContemporary,
    });

    const selection = useMemo<ExportSelection>(() => {
        switch (kind) {
            case 'all': return { kind };
            case 'between': return { kind, suIds };
            case 'neighborhood': return { kind, suIds, depth };
            case 'groups': return { kind, groupIds };
            case 'periods': return { kind, periodIds };
        }
    }, [kind, suIds, depth, groupIds, periodIds]);

    const prepared = useMemo(() => (snapshot ? prepareExport(snapshot, selection) : null), [snapshot, selection]);
    const sub = prepared?.snapshot ?? null;

    // Auswahl-Listen
    const suOptions = useMemo(
        () => sus
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
            .map(s => ({ value: s.id, label: s.name })),
        [sus],
    );
    const groupOptions = useMemo(() => groups.map(g => ({ value: g.id, label: g.name })), [groups]);
    const periodOptions = useMemo(() => {
        const parent = new Map<string, string>();
        for (const p of periods) for (const s of p.subPeriodIds ?? []) parent.set(s, p.id);
        const byId = new Map(periods.map(p => [p.id, p]));
        const path = (id: string): string => {
            const names: string[] = [];
            let cur: string | undefined = id;
            const seen = new Set<string>();
            while (cur && !seen.has(cur)) { seen.add(cur); names.unshift(byId.get(cur)?.name ?? cur); cur = parent.get(cur); }
            return names.join(' / ');
        };
        return periods.map(p => ({ value: p.id, label: path(p.id) }));
    }, [periods]);

    const isImage = format === 'svg' || format === 'png' || format === 'presentation';
    /** Formate, die eine Geometrie brauchen. */
    const needsLayout = isImage || (format === 'graphml' && graphmlCoords);
    /** Gesamtgraph = gerendertes Layout; alles andere = eigener Engine-Lauf. */
    const usesRendered = kind === 'all';
    const selectionIncomplete =
        ((kind === 'between' || kind === 'neighborhood') && suIds.length === 0)
        || (kind === 'between' && suIds.length < 2)
        || (kind === 'groups' && groupIds.length === 0)
        || (kind === 'periods' && periodIds.length === 0);
    const layoutMissing = needsLayout && usesRendered && rendered.kind !== 'ready';
    const layoutChanged = usesRendered && rendered.kind === 'ready' ? rendered.changed : [];

    /** Typ-Form/-Farbe je Layout-Knoten (Repräsentant der same-as-Klasse). */
    function typeLookups(s: ProjectSnapshot) {
        const rep = buildSameAsRep(s.sameAs ?? [], s.sus.map(x => x.id));
        const shape = new Map<string, SuTypeShape>();
        const fill = new Map<string, string>();
        for (const su of s.sus) {
            const key = rep.get(su.id) ?? su.id;
            const sh = shapeOfTypeName(suTypes, su.type, su.subtype);
            if (sh !== 'RECT' && (su.id === key || !shape.has(key))) shape.set(key, sh);
            const c = colorOfTypeName(suTypes, su.type, su.subtype);
            if (c && (su.id === key || !fill.has(key))) fill.set(key, c);
        }
        const rings = attributeRings(attrDefs, attrValues, s.sus, s.sameAs ?? []);
        return {
            shapeOf: (id: string) => shape.get(id),
            fillOf: (id: string) => fill.get(id),
            ringsOf: (id: string) => rings.get(id),
        };
    }

    /** Eigener Engine-Lauf für Teil-Exporte (Worker, Fortschritt). */
    async function runLayout(s: ProjectSnapshot): Promise<HarrisLayout> {
        const layout = await computeHarrisLayout({
            sus: s.sus,
            edges: s.edges,
            groups: groupsMode === 'off' ? [] : s.groups,
            periods: periodsMode === 'off' ? [] : s.periods,
            sameAs: s.sameAs ?? [],
            contemporary: s.contemporary ?? [],
            // Gruppenphasen gehören zu den Gruppen: ohne Gruppen keine Bänder.
            groupPhases: groupsMode === 'off' ? [] : (s.groupPhases ?? []),
            groupPhaseContemporary: groupsMode === 'off' ? [] : (s.groupPhaseContemporary ?? []),
            options: withGraphFlags(getAppliedLayoutOptions(), { periods: periodsMode !== 'off', contemporary: contemporaryInGraph }),
        }, setStage);
        setLastRun({
            nodes: layout.nodes.length,
            // Laufzeit laut Engine (nur der Engine-Teil, ohne Vor-/Nachbereitung).
            ms: typeof layout.engine?.stats?.ms === 'number' ? Math.round(layout.engine.stats.ms) : 0,
            violations: layout.engine?.violations.length ?? 0,
            width: Math.round(layout.width),
            height: Math.round(layout.height),
        });
        return layout;
    }

    /** Geometrie für Bild/Koordinaten: Gesamtgraph aus dem Cache, sonst eigener Lauf. */
    async function layoutFor(s: ProjectSnapshot): Promise<HarrisLayout> {
        if (usesRendered) {
            if (rendered.kind !== 'ready') throw new Error(t('notRendered'));
            // Farben live aus dem Store — wie der Graph-Screen (2026-09-15).
            return withLiveSameAsLabels(withLiveColors(rendered.layout, groups, periods, groupPhases), sus, sameAs);
        }
        return runLayout(s);
    }

    async function renderImage(s: ProjectSnapshot, given?: HarrisLayout): Promise<{ svg: string; width: number; height: number; x: number; y: number }> {
        const layout = given ?? await layoutFor(s);
        const { shapeOf, fillOf, ringsOf } = typeLookups(s);
        return layoutToSvg(layout, {
            showGroups: groupsMode === 'draw',
            showPeriods: periodsMode === 'draw',
            crossingStyle,
            showArrowheads,
            periodBandStyle,
            contemporaryStyle,
            shapeOf,
            fillOf,
            ringsOf,
            // Virtuelle Gruppen wie im Graph-Screen: blass, und nur mit dem Schalter dort.
            virtualGroupIds: new Set(s.groups.filter(g => g.virtual).map(g => g.id)),
            showVirtualFrames: getCurrentRenderConfig().showVirtualFrames !== false,
        });
    }

    /** Virtuelle Gruppen (2026-11-06) sind reine Anordnung — aus den Daten-Formaten bleiben sie draußen. */
    function withoutVirtualGroups(s: ProjectSnapshot): ProjectSnapshot {
        return s.groups.some(g => g.virtual) ? { ...s, groups: s.groups.filter(g => !g.virtual) } : s;
    }

    async function doExport() {
        if (!sub || !prepared) return;
        const base = sanitizeForFile(sub.name, 'export');
        // Virtuelle Gruppen (reine Anordnung) gehören nicht in die Daten-Formate.
        const data = withoutVirtualGroups(sub);
        setBusy(true);
        setStage(null);
        try {
            switch (format) {
                case 'hma':
                    downloadProject(sub, prepared.meta);
                    break;
                case 'csv':
                    downloadText(snapshotToSuCsv(data), `${base}_su.csv`, 'text/csv');
                    // Zweiter Download kurz versetzt — manche Browser verschlucken
                    // zwei synchron ausgelöste Downloads.
                    await new Promise(r => setTimeout(r, 300));
                    downloadText(snapshotToRelationCsv(data), `${base}_relationen.csv`, 'text/csv');
                    if (sub.periods.length > 0) {
                        await new Promise(r => setTimeout(r, 300));
                        downloadText(snapshotToPeriodCsv(data), `${base}_perioden.csv`, 'text/csv');
                    }
                    break;
                case 'gpkg': {
                    // Attribut-Tabellen für QGIS/ArcGIS (keine Geometrie) — Join
                    // über `external_id` bzw. `su_name`.
                    const bytes = await snapshotToGeoPackage(data);
                    downloadBytes(bytes, `${base}.gpkg`, 'application/geopackage+sqlite3');
                    break;
                }
                case 'graphml': {
                    // Ohne Koordinaten liegen in yFiles alle Knoten bei 0/0 —
                    // yEd legt beim Öffnen neu aus, yFiles nicht.
                    const layout = graphmlCoords ? await layoutFor(sub) : null;
                    downloadText(snapshotToGraphML(data, layout), `${base}.graphml`, 'application/xml');
                    break;
                }
                case 'dot':
                    downloadText(snapshotToDot(data), `${base}.gv`, 'text/vnd.graphviz');
                    break;
                case 'svg': {
                    const { svg } = await renderImage(sub);
                    downloadText(svg, `${base}.svg`, 'image/svg+xml');
                    break;
                }
                case 'presentation': {
                    const layout = await layoutFor(sub);
                    const image = await renderImage(sub, layout);
                    // Gesamtgraph: dieselben Daten wie das gezeichnete Layout (Projekt-
                    // stand), NICHT der validierte Export-Snapshot — dessen Bereinigung
                    // ließ im Menü Relationen/Gleichsetzungen fehlen (2026-10-13).
                    const html = buildPresentationHtml({
                        snapshot: withoutVirtualGroups(usesRendered && snapshot ? snapshot : sub), layout, image,
                        selectionLabel: kind === 'all' ? t('wholeGraph') : prepared.meta.label,
                        exportedAt: new Date(),
                        crossingStyle,
                        periodsShown: periodsMode === 'draw',
                        importLog: project?.importLog,
                        options: presOptions,
                    });
                    downloadText(html, `${base}_praesentation.html`, 'text/html');
                    break;
                }
                case 'png': {
                    const { svg, width, height } = await renderImage(sub);
                    const cap = Math.min(MAX_PNG_SIDE / width, MAX_PNG_SIDE / height);
                    const scale = Math.min(pngScale, cap);
                    if (scale < pngScale) {
                        notifications.show({
                            color: 'orange',
                            message: t('pngScaleReduced', { scale: formatNumber(scale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), max: MAX_PNG_SIDE }),
                        });
                    }
                    setStage(null);
                    const png = await svgStringToPngDataUrl(svg, width, height, scale);
                    downloadUrl(png, `${base}.png`);
                    break;
                }
            }
            notifications.show({ color: 'teal', title: t('exported'), message: `${FORMAT_OPTIONS.find(f => f.value === format)?.label} — ${prepared.meta.label}` });
        } catch (err) {
            notifications.show({
                color: 'red',
                title: t('exportFailed'),
                message: err instanceof Error ? err.message : String(err),
            });
        } finally {
            setBusy(false);
            setStage(null);
        }
    }

    if (!project || !snapshot) return null;

    return (
        <Stack gap="lg">
            <PageHeader
                title={t('title')}
                subtitle={t('subtitle')}
            />

            {/* ── 1 · Auswahl ─────────────────────────────────────────── */}
            <Card padding="lg">
                <Stack gap="md">
                    <Text fw={600}>{t('step1')}</Text>
                    <SegmentedControl
                        value={kind}
                        onChange={v => setKind(v as Kind)}
                        data={(Object.keys(SELECTION_KIND_LABEL) as Kind[]).map(k => ({ value: k, label: SELECTION_KIND_LABEL[k] }))}
                    />
                    {(kind === 'between' || kind === 'neighborhood') && (
                        <MultiSelect
                            label={kind === 'between' ? t('betweenLabel') : t('neighborhoodLabel')}
                            description={kind === 'between'
                                ? t('betweenDescription')
                                : t('neighborhoodDescription')}
                            data={suOptions}
                            value={suIds}
                            onChange={setSuIds}
                            searchable
                            clearable
                            limit={60}
                            nothingFoundMessage={t('noSuFound')}
                        />
                    )}
                    {kind === 'neighborhood' && (
                        <NumberInput label={t('depth')} min={1} max={6} step={1} value={depth} onChange={v => setDepth(typeof v === 'number' ? v : 1)} w={140} />
                    )}
                    {kind === 'groups' && (
                        <MultiSelect
                            label={t('groupsLabel')}
                            data={groupOptions}
                            value={groupIds}
                            onChange={setGroupIds}
                            searchable
                            clearable
                        />
                    )}
                    {kind === 'periods' && (
                        <MultiSelect
                            label={t('periodsLabel')}
                            data={periodOptions}
                            value={periodIds}
                            onChange={setPeriodIds}
                            searchable
                            clearable
                        />
                    )}
                    <Text size="xs" c="dimmed">
                        {t('partnersNote')}
                    </Text>

                    <Divider />
                    {selectionIncomplete ? (
                        <Alert color="gray">{t('selectionIncomplete')}</Alert>
                    ) : !sub ? (
                        <Alert color="orange">{t('selectionEmpty')}</Alert>
                    ) : (
                        <Stack gap="sm">
                            <Group gap="xs">
                                <Badge variant="light">{t('badge.sus', { count: sub.sus.length })}</Badge>
                                <Badge variant="light">{t('badge.relations', { count: sub.edges.length })}</Badge>
                                <Badge variant="light">{t('badge.groups', { count: sub.groups.length })}</Badge>
                                <Badge variant="light">{t('badge.periods', { count: sub.periods.length })}</Badge>
                                {(sub.sameAs?.length ?? 0) > 0 && <Badge variant="light" color="grape">{t('badge.sameAs', { count: sub.sameAs!.length })}</Badge>}
                                {(sub.contemporary?.length ?? 0) > 0 && <Badge variant="light" color="blue">{t('badge.contemporary', { count: sub.contemporary!.length })}</Badge>}
                            </Group>
                            <Text size="sm" c="dimmed">{prepared?.meta.label}</Text>
                            {prepared && prepared.findings.length > 0 && <FindingsList findings={prepared.findings} />}
                        </Stack>
                    )}
                </Stack>
            </Card>

            {/* ── 2 · Format ──────────────────────────────────────────── */}
            <Card padding="lg">
                <Stack gap="md">
                    <Text fw={600}>{t('step2')}</Text>
                    <SegmentedControl
                        value={format}
                        onChange={v => setFormat(v as Format)}
                        data={FORMAT_OPTIONS.map(f => ({ value: f.value, label: f.label }))}
                    />
                    <Text size="sm" c="dimmed">{FORMAT_OPTIONS.find(f => f.value === format)?.hint}</Text>

                    {format === 'presentation' && (
                        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="lg">
                            <Checkbox.Group
                                label={t('presContent')}
                                description={t('presContentDescription')}
                                value={PRESENTATION_SECTIONS.filter(k => presOptions.sections[k])}
                                onChange={v => setPresOptions({
                                    ...presOptions,
                                    sections: Object.fromEntries(PRESENTATION_SECTIONS.map(k => [k, v.includes(k)])) as PresentationOptions['sections'],
                                })}
                            >
                                <Stack gap={6} mt="xs">
                                    {PRESENTATION_SECTIONS.map(k => <Checkbox key={k} value={k} label={t(`presSection.${k}`)} />)}
                                </Stack>
                            </Checkbox.Group>
                            <Checkbox.Group
                                label={t('presMenu')}
                                description={t('presMenuDescription')}
                                value={PRESENTATION_MENU_FIELDS.filter(k => presOptions.menu[k])}
                                onChange={v => setPresOptions({
                                    ...presOptions,
                                    menu: Object.fromEntries(PRESENTATION_MENU_FIELDS.map(k => [k, v.includes(k)])) as PresentationOptions['menu'],
                                })}
                            >
                                <Stack gap={6} mt="xs">
                                    {PRESENTATION_MENU_FIELDS.map(k => <Checkbox key={k} value={k} label={t(`presMenuField.${k}`)} />)}
                                </Stack>
                            </Checkbox.Group>
                        </SimpleGrid>
                    )}

                    {format === 'graphml' && (
                        <Switch
                            label={t('graphmlCoords')}
                            description={t('graphmlCoordsDescription')}
                            checked={graphmlCoords}
                            onChange={e => setGraphmlCoords(e.currentTarget.checked)}
                        />
                    )}

                    {(format === 'gpkg' || format === 'csv') && (
                        <Alert variant="light" color="blue" title={t('externalIds.title')}>
                            <Stack gap="xs">
                                <Text size="sm">{t('externalIds.count', { count: withExternalId, total: sus.length })}</Text>
                                <Text size="xs" c="dimmed">{t('externalIds.help')}</Text>
                                <Group gap="xs">
                                    <FileButton onChange={f => void importExternalIds(f)} accept=".csv,.txt,text/csv,text/plain">
                                        {props => (
                                            <Button {...props} variant="default" leftSection={<IconUpload size={14} />}>
                                                {t('externalIds.importButton')}
                                            </Button>
                                        )}
                                    </FileButton>
                                    <Text size="xs" c="dimmed">{t('externalIds.fileHint')}</Text>
                                </Group>
                            </Stack>
                        </Alert>
                    )}

                    {isImage && (
                        <>
                            <Divider label={t('imageOptions')} labelPosition="left" />
                            <SimpleGrid cols={{ base: 1, md: 2 }}>
                                {usesRendered ? (
                                    <>
                                        <Switch
                                            label={t('drawGroupFrames')}
                                            checked={groupsMode === 'draw'}
                                            onChange={e => setGroupsMode(e.currentTarget.checked ? 'draw' : 'layout')}
                                        />
                                        <Switch
                                            label={t('drawPeriodBands')}
                                            checked={periodsMode === 'draw'}
                                            onChange={e => setPeriodsMode(e.currentTarget.checked ? 'draw' : 'layout')}
                                        />
                                    </>
                                ) : (
                                    <>
                                        <Select
                                            label={t('common:groups')}
                                            description={t('contextModeDescription')}
                                            data={CONTEXT_MODE_OPTIONS}
                                            value={groupsMode}
                                            onChange={v => setGroupsMode((v as ContextMode) ?? 'draw')}
                                            allowDeselect={false}
                                        />
                                        <Select
                                            label={t('periodsPhases')}
                                            description={t('contextModeDescription')}
                                            data={CONTEXT_MODE_OPTIONS}
                                            value={periodsMode}
                                            onChange={v => setPeriodsMode((v as ContextMode) ?? 'draw')}
                                            allowDeselect={false}
                                        />
                                    </>
                                )}
                                <Select
                                    label={t('crossings')}
                                    data={[{ value: 'ARCS', label: t('crossingArcs') }, { value: 'GAPS', label: t('crossingGaps') }, { value: 'NONE', label: t('crossingNone') }]}
                                    value={crossingStyle}
                                    onChange={v => setCrossingStyle((v as 'ARCS' | 'GAPS' | 'NONE') ?? 'ARCS')}
                                    allowDeselect={false}
                                />
                                <Select
                                    label={t('bands')}
                                    data={[{ value: 'FILL', label: t('bandFill') }, { value: 'OUTLINE', label: t('bandOutline') }]}
                                    value={periodBandStyle}
                                    onChange={v => setPeriodBandStyle((v as 'FILL' | 'OUTLINE') ?? 'FILL')}
                                    disabled={periodsMode !== 'draw'}
                                    allowDeselect={false}
                                />
                                <Select
                                    label={t('contemporaryConnector')}
                                    description={t('contemporaryConnectorDescription')}
                                    data={[{ value: 'HALO', label: t('styleHalo') }, { value: 'DOUBLE', label: t('styleDouble') }, { value: 'BEADS', label: t('styleBeads') }]}
                                    value={contemporaryStyle}
                                    onChange={v => setContemporaryStyle((v as 'HALO' | 'DOUBLE' | 'BEADS') ?? 'HALO')}
                                    allowDeselect={false}
                                />
                                <Switch label={t('arrowheads')} checked={showArrowheads} onChange={e => setShowArrowheads(e.currentTarget.checked)} />
                                {format === 'png' && (
                                    <NumberInput
                                        label={t('pngScale')}
                                        description={t('pngScaleDescription')}
                                        min={1}
                                        max={4}
                                        step={0.5}
                                        value={pngScale}
                                        onChange={v => setPngScale(typeof v === 'number' ? v : 2)}
                                    />
                                )}
                            </SimpleGrid>
                        </>
                    )}

                    {needsLayout && (
                        usesRendered ? (
                            layoutMissing ? (
                                <Alert color="orange" icon={<IconAlertTriangle size={18} />} title={t('noRenderedTitle')}>
                                    <Stack gap="xs">
                                        <Text size="sm">
                                            {t('noRenderedText')}
                                        </Text>
                                        <Button variant="default" leftSection={<IconChartDots3 size={14} />} onClick={() => navigate('/app/project/graph')} w="fit-content">
                                            {t('openGraphScreen')}
                                        </Button>
                                    </Stack>
                                </Alert>
                            ) : layoutChanged.length > 0 ? (
                                <Alert color="orange" icon={<IconAlertTriangle size={18} />} title={t('changedTitle')}>
                                    <Text size="sm">
                                        {t('changedText', { list: layoutChanged.join(', ') })}
                                        {rendered.kind === 'ready' && rendered.running ? t('changedRunning') : ''}.{' '}
                                        {t('changedHint')}
                                    </Text>
                                </Alert>
                            ) : (
                                <Text size="xs" c="dimmed">{t('wholeGraphNote')}</Text>
                            )
                        ) : (
                            <Text size="xs" c="dimmed">
                                {t('partialNote')}
                            </Text>
                        )
                    )}
                </Stack>
            </Card>

            {/* ── 3 · Ausgabe ─────────────────────────────────────────── */}
            <Card padding="lg">
                <Stack gap="md">
                    <Text fw={600}>{t('step3')}</Text>
                    <Group>
                        <Button
                            leftSection={<IconDownload size={16} />}
                            onClick={doExport}
                            disabled={!sub || selectionIncomplete || layoutMissing}
                            loading={busy}
                        >
                            {t('exportButton')}
                        </Button>
                        {sub && (
                            <Text size="sm" c="dimmed">
                                {t('fileLabel')} {sanitizeForFile(sub.name, 'export')}
                                {format === 'hma' ? '.hma.json' : format === 'csv' ? `_su.csv + _relationen.csv${sub && sub.periods.length > 0 ? ' + _perioden.csv' : ''}` : format === 'gpkg' ? '.gpkg' : format === 'graphml' ? '.graphml' : format === 'dot' ? '.gv' : `.${format}`}
                            </Text>
                        )}
                    </Group>
                    {busy && needsLayout && !usesRendered && (
                        <Stack gap={4}>
                            <Progress value={stage ? stageFraction(stage) * 100 : 95} animated />
                            <Text size="xs" c="dimmed">{stage ? describeProgress(stage) : t('writingFile')}</Text>
                        </Stack>
                    )}
                    {lastRun && needsLayout && !usesRendered && (
                        <Text size="xs" c="dimmed">
                            {t('lastRun', { nodes: lastRun.nodes, width: lastRun.width, height: lastRun.height, ms: lastRun.ms, violations: lastRun.violations })}
                        </Text>
                    )}
                </Stack>
            </Card>
        </Stack>
    );
}

export const feature: Feature = {
    id: 'project-export',
    path: '/app/project/export',
    layout: 'app',
    scope: 'project',
    element: <ExportPage />,
    nav: {
        get label() { return i18n.t('export:navLabel'); },
        Icon: IconFileExport,
        order: 51,
        get section() { return i18n.t('common:navSection.evaluate'); },
    },
};
