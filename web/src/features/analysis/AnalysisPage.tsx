/**
 * Analyse-Tab (2026-07-25): Statistiken und Struktur-Kennzahlen zur
 * Harris-Matrix. Rein lesend — eigene Selektoren auf dem Store, kein neuer
 * Domain-State, komplett vom Layout entkoppelt. Alle Kennzahlen werden auf
 * dem same-as-KOLLABIERTEN Graphen berechnet (dieselbe Sicht wie Layout und
 * Kanten-Validierung).
 *
 * Sektionen: Grundzahlen · Breitenprofil · Leithorizonte (Grad) ·
 * Datierungs-Empfehlung (Betweenness) · Chronologischer Spielraum (Float) ·
 * Datenqualität · SVD der Adjazenzmatrix (experimentell).
 */
import {
    Alert,
    Anchor,
    Badge,
    Card,
    Group,
    Progress,
    SimpleGrid,
    Stack,
    Table,
    Text,
    ThemeIcon,
    Tooltip,
} from '@mantine/core';
import { IconChartHistogram, IconInfoCircle } from '@tabler/icons-react';
import { useMemo } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router-dom';

import { PageHeader } from '../../app/components/PageHeader';
import type { Feature } from '../../app/featureRegistry';
import { formatNumber, i18n } from '../../i18n';
import { useAppSelector } from '../../state/hooks/redux';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAllGroups } from '../../state/slices/groupSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { selectAllSus } from '../../state/slices/suSlice';
import type { ID, Period } from '../../state/types/domain';
import { analyzeGraph } from '../../state/utils/graphAnalysis';
import { computeRedundantEdgeIds } from '../../state/utils/graphValidation';
import { collapseSameAs } from '../../state/utils/sameAs';
import { computeAdjacencySvd } from '../../state/utils/svd';

/** Grafiken füllen die Karte nur bis zu dieser Breite (sonst werden sie auf breiten Fenstern sehr groß). */
const CHART_STYLE = { maxWidth: 900, display: 'block' } as const;
const BAR_FILL = 'var(--mantine-color-indigo-5)';
const AXIS_COLOR = 'var(--mantine-color-default-border)';
const TEXT_MUTED = 'var(--mantine-color-dimmed)';

function SuLink({ id, name }: { id: ID; name: string }) {
    return (
        <Anchor component={RouterLink} to={`/app/project/graph?su=${id}`} size="sm">
            {name}
        </Anchor>
    );
}

function StatTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
    return (
        <Card padding="sm" withBorder>
            <Text size="xl" fw={700} lh={1.2}>{value}</Text>
            <Text size="xs" c="dimmed">{label}</Text>
            {hint && <Text size="xs" c="dimmed" mt={2}>{hint}</Text>}
        </Card>
    );
}

/** Breitenprofil: eine Zeile pro Ebene (0 = oben/jüngst), Balkenlänge = SU-Zahl. */
function WidthProfileChart({ profile }: { profile: number[] }) {
    const { t } = useTranslation('analysis');
    const rowH = 14;
    const labelW = 46;
    const width = 600;
    const max = Math.max(1, ...profile);
    const barMax = width - labelW - 40;
    const height = profile.length * rowH + 4;
    return (
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" style={CHART_STYLE} role="img"
            aria-label={t('chart.widthAria')}>
            {profile.map((count, level) => {
                const w = Math.max(count > 0 ? 2 : 0, (count / max) * barMax);
                const y = level * rowH + 2;
                const showLabel = level % 5 === 0 || level === profile.length - 1;
                return (
                    <g key={level}>
                        {showLabel && (
                            <text x={labelW - 6} y={y + rowH - 5} textAnchor="end"
                                fontSize={9} fill={TEXT_MUTED}>{level}</text>
                        )}
                        <rect x={labelW} y={y} width={w} height={rowH - 4} rx={2} fill={BAR_FILL}>
                            <title>{t('chart.levelTooltip', { level, count })}</title>
                        </rect>
                        {count > 0 && (
                            <text x={labelW + w + 4} y={y + rowH - 5} fontSize={9}
                                fill={TEXT_MUTED}>{count}</text>
                        )}
                    </g>
                );
            })}
            <line x1={labelW} y1={0} x2={labelW} y2={height} stroke={AXIS_COLOR} strokeWidth={1} />
        </svg>
    );
}

/** Scree-Plot: Singulärwerte absteigend. */
function ScreeChart({ values }: { values: number[] }) {
    const { t } = useTranslation('analysis');
    const width = 600;
    const height = 150;
    const marginL = 30;
    const marginB = 18;
    const max = Math.max(1e-9, ...values);
    const barW = Math.min(28, (width - marginL - 8) / values.length - 2);
    return (
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" style={CHART_STYLE} role="img"
            aria-label={t('chart.screeAria')}>
            {values.map((sv, i) => {
                const h = Math.max(1, (sv / max) * (height - marginB - 8));
                const x = marginL + i * (barW + 2);
                return (
                    <g key={i}>
                        <rect x={x} y={height - marginB - h} width={barW} height={h} rx={2} fill={BAR_FILL}>
                            <title>{`σ${i + 1} = ${formatNumber(sv, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</title>
                        </rect>
                        {(i === 0 || (i + 1) % 5 === 0) && (
                            <text x={x + barW / 2} y={height - 5} textAnchor="middle"
                                fontSize={9} fill={TEXT_MUTED}>{i + 1}</text>
                        )}
                    </g>
                );
            })}
            <line x1={marginL} y1={height - marginB} x2={width - 4} y2={height - marginB}
                stroke={AXIS_COLOR} strokeWidth={1} />
            <text x={marginL - 4} y={12} textAnchor="end" fontSize={9} fill={TEXT_MUTED}>σ</text>
        </svg>
    );
}

interface ScatterPoint {
    id: ID;
    name: string;
    x: number;
    y: number;
    color?: string;
    labeled: boolean;
}

/**
 * Hub/Authority-Karte: x = u1 („liegt über vielen"), y = v1 („wird überlagert").
 * WURZEL-SKALA (2026-10-13: die Punkte lagen fast immer an den Achsen und
 * waren schlecht lesbar): u1/v1 sind auf wenige SUs konzentriert, die meisten Werte liegen
 * nahe 0 — linear klebten sie an den Achsen. Die Wurzel spreizt den Bereich
 * nahe 0, die Reihenfolge bleibt. Beschriftungen werden ohne Überlappung
 * gesetzt (rechts, links, oben, unten), sonst weggelassen (Tooltip bleibt).
 */
function HubAuthorityScatter({ points }: { points: ScatterPoint[] }) {
    const { t } = useTranslation('analysis');
    const width = 600;
    const height = 380;
    const marginL = 42;
    const marginB = 34;
    const maxX = Math.sqrt(Math.max(1e-9, ...points.map(p => p.x)));
    const maxY = Math.sqrt(Math.max(1e-9, ...points.map(p => p.y)));
    const px = (x: number) => marginL + (Math.sqrt(x) / maxX) * (width - marginL - 16);
    const py = (y: number) => height - marginB - (Math.sqrt(y) / maxY) * (height - marginB - 16);

    // Beschriftungen ohne Überlappung (Text untereinander und mit Punkten).
    const FONT = 10;
    const labels: { id: ID; name: string; x: number; y: number; anchor: 'start' | 'end' }[] = [];
    const boxes: { x1: number; y1: number; x2: number; y2: number }[] = [];
    const dots = points.map(p => ({ x: px(p.x), y: py(p.y) }));
    // Der eigene Punkt (Index `self`) zählt nicht als Hindernis.
    const overlaps = (b: { x1: number; y1: number; x2: number; y2: number }, self: number) =>
        b.x1 < marginL || b.x2 > width - 2 || b.y1 < 2 || b.y2 > height - marginB
        || boxes.some(o => b.x1 < o.x2 && o.x1 < b.x2 && b.y1 < o.y2 && o.y1 < b.y2)
        || dots.some((d, i) => i !== self && d.x > b.x1 - 3 && d.x < b.x2 + 3 && d.y > b.y1 - 3 && d.y < b.y2 + 3);
    const order = points.map((p, i) => ({ p, i })).filter(e => e.p.labeled)
        .sort((a, b) => (b.p.x + b.p.y) - (a.p.x + a.p.y));
    for (const { p, i } of order) {
        const cx = dots[i].x, cy = dots[i].y;
        const w = p.name.length * FONT * 0.6;
        const tries: { x: number; y: number; anchor: 'start' | 'end' }[] = [
            { x: cx + 7, y: cy + 3.5, anchor: 'start' },
            { x: cx - 7, y: cy + 3.5, anchor: 'end' },
            { x: cx + 4, y: cy - 8, anchor: 'start' },
            { x: cx + 4, y: cy + 15, anchor: 'start' },
        ];
        for (const tr of tries) {
            const x1 = tr.anchor === 'start' ? tr.x : tr.x - w;
            const box = { x1, y1: tr.y - FONT, x2: x1 + w, y2: tr.y + 2 };
            if (!overlaps(box, i)) { labels.push({ id: p.id, name: p.name, ...tr }); boxes.push(box); break; }
        }
    }

    return (
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" style={CHART_STYLE} role="img"
            aria-label={t('chart.scatterAria')}>
            <line x1={marginL} y1={height - marginB} x2={width - 8} y2={height - marginB}
                stroke={AXIS_COLOR} strokeWidth={1} />
            <line x1={marginL} y1={8} x2={marginL} y2={height - marginB}
                stroke={AXIS_COLOR} strokeWidth={1} />
            <text x={(width + marginL) / 2} y={height - 8} textAnchor="middle" fontSize={10}
                fill={TEXT_MUTED}>{t('chart.scatterX')}</text>
            <text x={12} y={(height - marginB) / 2} fontSize={10} fill={TEXT_MUTED}
                transform={`rotate(-90 12 ${(height - marginB) / 2})`} textAnchor="middle">
                {t('chart.scatterY')}
            </text>
            {points.map(p => (
                <circle key={p.id} cx={px(p.x)} cy={py(p.y)} r={4}
                    fill={p.color ?? BAR_FILL} fillOpacity={0.75}
                    stroke="var(--mantine-color-body)" strokeWidth={1}>
                    <title>{t('chart.scatterTooltip', { name: p.name, hub: formatNumber(p.x, { minimumFractionDigits: 3, maximumFractionDigits: 3 }), authority: formatNumber(p.y, { minimumFractionDigits: 3, maximumFractionDigits: 3 }) })}</title>
                </circle>
            ))}
            {labels.map(l => (
                <text key={`l-${l.id}`} x={l.x} y={l.y} fontSize={FONT} textAnchor={l.anchor}
                    fill="var(--mantine-color-text)">{l.name}</text>
            ))}
        </svg>
    );
}

export function AnalysisPage() {
    const { t } = useTranslation(['analysis', 'common']);
    const sus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const groups = useAppSelector(selectAllGroups);
    const periods = useAppSelector(selectAllPeriods);
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);

    const collapsed = useMemo(
        () => collapseSameAs(sus, edges, groups, periods, sameAsPairs),
        [sus, edges, groups, periods, sameAsPairs],
    );

    const analysis = useMemo(() => {
        const redundant = computeRedundantEdgeIds(collapsed.edges);
        // Zeitgleich-Paare auf die same-as-Repräsentanten umlegen
        const contemporary = contemporaryPairs.map(p => ({
            ...p,
            a: collapsed.rep.get(p.a) ?? p.a,
            b: collapsed.rep.get(p.b) ?? p.b,
        }));
        return analyzeGraph(collapsed.sus.map(s => s.id), collapsed.edges, redundant, contemporary);
    }, [collapsed, contemporaryPairs]);

    const svd = useMemo(
        () => computeAdjacencySvd(collapsed.sus.map(s => s.id), collapsed.edges),
        [collapsed],
    );

    const nameOf = useMemo(() => {
        const map = new Map<ID, string>();
        for (const su of collapsed.sus) map.set(su.id, su.name);
        return map;
    }, [collapsed.sus]);

    const periodOf = useMemo(() => {
        const map = new Map<ID, Period>();
        for (const p of collapsed.periods) for (const m of p.members) if (!map.has(m)) map.set(m, p);
        return map;
    }, [collapsed.periods]);

    const untypedCount = useMemo(
        () => collapsed.sus.filter(s => !s.type || s.type === 'other').length,
        [collapsed.sus],
    );
    const periodAssignedCount = useMemo(() => {
        let c = 0;
        for (const su of collapsed.sus) if (periodOf.has(su.id)) c++;
        return c;
    }, [collapsed.sus, periodOf]);
    const sameAsClassCount = useMemo(
        () => new Set(collapsed.rep.values()).size,
        [collapsed.rep],
    );

    const scatterPoints = useMemo<ScatterPoint[]>(() => {
        if (!svd) return [];
        const pts: ScatterPoint[] = svd.ids.map((id, i) => ({
            id,
            name: nameOf.get(id) ?? id,
            x: Math.max(0, svd.u1[i]),
            y: Math.max(0, svd.v1[i]),
            color: periodOf.get(id)?.color,
            labeled: false,
        }));
        // Selektive Beschriftung: je Achse die zwei stärksten SUs
        const byX = [...pts].sort((a, b) => b.x - a.x).slice(0, 2);
        const byY = [...pts].sort((a, b) => b.y - a.y).slice(0, 2);
        for (const p of [...byX, ...byY]) p.labeled = p.x > 0 || p.y > 0;
        return pts.filter(p => p.x > 0 || p.y > 0);
    }, [svd, nameOf, periodOf]);

    const scatterPeriods = useMemo(() => {
        const seen = new Map<ID, Period>();
        for (const p of scatterPoints) {
            const per = periodOf.get(p.id);
            if (per) seen.set(per.id, per);
        }
        return [...seen.values()];
    }, [scatterPoints, periodOf]);

    const n = analysis.suCount;
    const pct = (x: number) => t('pct', { value: Math.round(x * 100) });

    if (n === 0) {
        return (
            <Stack gap="md">
                <PageHeader title={t('title')} subtitle={t('subtitleEmpty')} />
                <Card padding="xl">
                    <Stack align="center" gap="sm">
                        <ThemeIcon variant="light" size={56} radius="xl">
                            <IconChartHistogram size={28} stroke={1.5} />
                        </ThemeIcon>
                        <Text c="dimmed">{t('empty')}</Text>
                    </Stack>
                </Card>
            </Stack>
        );
    }

    return (
        <Stack gap="md">
            <PageHeader
                title={t('title')}
                subtitle={t('subtitle')}
            />

            <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }} spacing="xs">
                <StatTile label={t('tiles.sus')} value={String(n)}
                    hint={sameAsClassCount > 0 ? t('tiles.sameAsClasses', { count: sameAsClassCount }) : undefined} />
                <StatTile label={t('tiles.relations')} value={String(analysis.edgeCount)}
                    hint={analysis.redundantEdgeCount > 0 ? t('tiles.redundantOf', { count: analysis.redundantEdgeCount }) : undefined} />
                <StatTile label={t('tiles.components')} value={String(analysis.componentCount)}
                    hint={analysis.componentCount > 1 ? t('tiles.largest', { count: analysis.componentSizes[0] }) : t('tiles.allConnected')} />
                <StatTile label={t('tiles.levels')} value={String(analysis.levelCount)} />
                <StatTile label={t('tiles.resolution')}
                    value={analysis.orderedPairRatio === null ? '—' : pct(analysis.orderedPairRatio)}
                    hint={t('tiles.resolutionHint')} />
                <StatTile label={t('tiles.periodCoverage')}
                    value={periods.length === 0 ? '—' : pct(periodAssignedCount / n)}
                    hint={periods.length === 0 ? t('tiles.noPeriods') : t('tiles.assignedOf', { assigned: periodAssignedCount, total: n })} />
            </SimpleGrid>

            <Card padding="md" withBorder>
                <Text fw={600} mb={4}>{t('width.title')}</Text>
                <Text size="xs" c="dimmed" mb="sm">
                    {t('width.text')}
                </Text>
                <WidthProfileChart profile={analysis.widthProfile} />
            </Card>

            <Card padding="md" withBorder>
                <Text fw={600} mb={4}>{t('marker.title')}</Text>
                <Text size="xs" c="dimmed" mb="sm">
                    {t('marker.text')}
                </Text>
                <Table striped highlightOnHover withTableBorder={false} verticalSpacing={4}>
                    <Table.Thead>
                        <Table.Tr>
                            <Table.Th>SU</Table.Th>
                            <Table.Th ta="right">{t('marker.younger')}</Table.Th>
                            <Table.Th ta="right">{t('marker.older')}</Table.Th>
                            <Table.Th ta="right">{t('marker.total')}</Table.Th>
                        </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                        {analysis.topDegree.map(d => (
                            <Table.Tr key={d.id}>
                                <Table.Td><SuLink id={d.id} name={nameOf.get(d.id) ?? d.id} /></Table.Td>
                                <Table.Td ta="right">{d.younger}</Table.Td>
                                <Table.Td ta="right">{d.older}</Table.Td>
                                <Table.Td ta="right"><Badge variant="light">{d.total}</Badge></Table.Td>
                            </Table.Tr>
                        ))}
                    </Table.Tbody>
                </Table>
            </Card>

            <Card padding="md" withBorder>
                <Text fw={600} mb={4}>{t('bottleneck.title')}</Text>
                <Text size="xs" c="dimmed" mb="sm">
                    {t('bottleneck.text')}
                </Text>
                {analysis.betweenness === null ? (
                    <Alert variant="light" icon={<IconInfoCircle size={16} />}>
                        {t('bottleneck.skipped')}
                    </Alert>
                ) : analysis.topBetweenness.length === 0 ? (
                    <Text size="sm" c="dimmed">{t('bottleneck.none')}</Text>
                ) : (
                    <Table striped highlightOnHover withTableBorder={false} verticalSpacing={4}>
                        <Table.Thead>
                            <Table.Tr>
                                <Table.Th>SU</Table.Th>
                                <Table.Th w="40%">{t('bottleneck.centrality')}</Table.Th>
                                <Table.Th ta="right">{t('bottleneck.separates')}</Table.Th>
                            </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                            {analysis.topBetweenness.map(b => (
                                <Table.Tr key={b.id}>
                                    <Table.Td><SuLink id={b.id} name={nameOf.get(b.id) ?? b.id} /></Table.Td>
                                    <Table.Td>
                                        <Tooltip label={t('bottleneck.ofMax', { value: Math.round(b.score * 100) })} withArrow>
                                            <Progress value={b.score * 100} size="sm" />
                                        </Tooltip>
                                    </Table.Td>
                                    <Table.Td ta="right">
                                        {b.ancestors !== undefined && b.descendants !== undefined
                                            ? `${b.ancestors} ↔ ${b.descendants}`
                                            : '—'}
                                    </Table.Td>
                                </Table.Tr>
                            ))}
                        </Table.Tbody>
                    </Table>
                )}
            </Card>

            <Card padding="md" withBorder>
                <Text fw={600} mb={4}>{t('leeway.title')}</Text>
                <Text size="xs" c="dimmed" mb="sm">
                    {t('leeway.text')}
                </Text>
                <Group gap="lg" mb="sm">
                    <div>
                        <Text size="lg" fw={700}>{analysis.criticalCount}</Text>
                        <Text size="xs" c="dimmed">{t('leeway.critical')}</Text>
                    </div>
                    <div>
                        <Text size="lg" fw={700}>{analysis.maxFloat}</Text>
                        <Text size="xs" c="dimmed">{t('leeway.max')}</Text>
                    </div>
                </Group>
                {analysis.topFloat.length > 0 && (
                    <Table striped highlightOnHover withTableBorder={false} verticalSpacing={4}>
                        <Table.Thead>
                            <Table.Tr>
                                <Table.Th>{t('leeway.worst')}</Table.Th>
                                <Table.Th ta="right">{t('leeway.column')}</Table.Th>
                            </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                            {analysis.topFloat.map(f => (
                                <Table.Tr key={f.id}>
                                    <Table.Td><SuLink id={f.id} name={nameOf.get(f.id) ?? f.id} /></Table.Td>
                                    <Table.Td ta="right"><Badge variant="light" color="orange">{f.float}</Badge></Table.Td>
                                </Table.Tr>
                            ))}
                        </Table.Tbody>
                    </Table>
                )}
            </Card>

            <Card padding="md" withBorder>
                <Text fw={600} mb={4}>{t('quality.title')}</Text>
                <Table withTableBorder={false} verticalSpacing={4}>
                    <Table.Tbody>
                        <Table.Tr>
                            <Table.Td>{t('quality.redundant')}</Table.Td>
                            <Table.Td ta="right">
                                {analysis.redundantEdgeCount}
                                {analysis.edgeCount > 0 && ` (${pct(analysis.redundantEdgeCount / analysis.edgeCount)})`}
                            </Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                            <Table.Td>{t('quality.isolated')}</Table.Td>
                            <Table.Td ta="right">{analysis.isolatedCount}</Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                            <Table.Td>{t('quality.components')}</Table.Td>
                            <Table.Td ta="right">{analysis.componentCount}</Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                            <Table.Td>{t('quality.untyped')}</Table.Td>
                            <Table.Td ta="right">{untypedCount}</Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                            <Table.Td>{t('quality.unassigned')}</Table.Td>
                            <Table.Td ta="right">{n - periodAssignedCount}</Table.Td>
                        </Table.Tr>
                        <Table.Tr>
                            <Table.Td>{t('quality.sameAsContemporary')}</Table.Td>
                            <Table.Td ta="right">{sameAsClassCount} / {contemporaryPairs.length}</Table.Td>
                        </Table.Tr>
                    </Table.Tbody>
                </Table>
            </Card>

            <Card padding="md" withBorder>
                <Group gap="xs" mb={4}>
                    <Text fw={600}>{t('svd.title')}</Text>
                    <Badge size="xs" variant="light" color="grape">{t('svd.experimental')}</Badge>
                </Group>
                <Text size="xs" c="dimmed" mb="sm">
                    <Trans t={t} i18nKey="svd.intro" components={{ em: <em /> }} />
                </Text>
                {!svd ? (
                    <Text size="sm" c="dimmed">{t('svd.empty')}</Text>
                ) : (
                    <Stack gap="md">
                        <div>
                            <Text size="sm" fw={500} mb={4}>
                                {t('svd.spectrum', { count: svd.singularValues.length })}
                            </Text>
                            <ScreeChart values={svd.singularValues} />
                            <Text size="xs" c="dimmed">
                                {t('svd.coverage', { count: svd.singularValues.length, pct: Math.round(svd.coveredEnergy * 100) })}
                                {svd.effectiveRank90 !== null
                                    ? t('svd.rank90', { rank: svd.effectiveRank90 })
                                    : t('svd.rank90None')}
                            </Text>
                        </div>
                        {scatterPoints.length > 0 && (
                            <div>
                                <Text size="sm" fw={500} mb={4}>{t('svd.mapTitle')}</Text>
                                <HubAuthorityScatter points={scatterPoints} />
                                {scatterPeriods.length > 0 && (
                                    <Group gap="xs" mt={4}>
                                        <Text size="xs" c="dimmed">{t('svd.colors')}</Text>
                                        {scatterPeriods.map(p => (
                                            <Badge key={p.id} size="xs" variant="light"
                                                styles={{ root: { color: p.color, borderColor: p.color } }}>
                                                {p.name}
                                            </Badge>
                                        ))}
                                        <Text size="xs" c="dimmed">{t('svd.noPeriod')}</Text>
                                    </Group>
                                )}
                                <Text size="xs" c="dimmed" mt={4}>
                                    {t('svd.mapText')}
                                </Text>
                            </div>
                        )}
                    </Stack>
                )}
            </Card>
        </Stack>
    );
}

export const feature: Feature = {
    id: 'analysis',
    path: '/app/project/analysis',
    layout: 'app',
    scope: 'project',
    element: <AnalysisPage />,
    nav: {
        get label() { return i18n.t('analysis:nav.label'); },
        Icon: IconChartHistogram,
        order: 50,
        get section() { return i18n.t('common:navSection.evaluate'); },
    },
};
