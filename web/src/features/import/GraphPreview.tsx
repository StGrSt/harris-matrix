import { Alert, Box, Center, Loader, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { edgeDrawItems } from '../graph/layout/edgePath';
import { getAppliedLayoutOptions } from '../graph/layout/appliedLayoutOptions';
import { computeHarrisLayout } from '../graph/layout/layoutEngine';
import type { HarrisLayout } from '../graph/layout/types';
import type { ProjectSnapshot } from '../../state/types/domain';
import { i18n } from '../../i18n';

/**
 * Leichtgewichtige Graph-Vorschau für den Import-Wizard (Konzept 3.4):
 * dieselbe Layout-Engine wie der echte Graph (computeHarrisLayout mit
 * Default-Optionen), aber ein bewusst simpler SVG-Renderer — die Matrix
 * selbst ist die beste Validierung: eine verdrehte Chronologie sieht der
 * Archäologe hier sofort.
 */
interface PreviewState {
    forSnapshot: ProjectSnapshot;
    layout: HarrisLayout | null;
    error: string | null;
}

export function GraphPreview({ snapshot }: { snapshot: ProjectSnapshot }) {
    const { t } = useTranslation('import');
    const [state, setState] = useState<PreviewState | null>(null);

    useEffect(() => {
        let cancelled = false;
        computeHarrisLayout({
            sus: snapshot.sus,
            edges: snapshot.edges,
            groups: snapshot.groups,
            periods: snapshot.periods,
            sameAs: snapshot.sameAs ?? [],
            contemporary: snapshot.contemporary ?? [],
            // Parameter wie im Graph-Screen (2026-10-08, gilt für jeden Graphen).
            options: getAppliedLayoutOptions(),
        })
            .then(l => {
                if (!cancelled) setState({ forSnapshot: snapshot, layout: l, error: null });
            })
            .catch((e: unknown) => {
                if (!cancelled) {
                    setState({
                        forSnapshot: snapshot,
                        layout: null,
                        error: e instanceof Error ? e.message : i18n.t('import:graphPreview.layoutFailed'),
                    });
                }
            });
        return () => { cancelled = true; };
    }, [snapshot]);

    // Nur das Ergebnis ZU DIESEM Snapshot zählt — sonst Loading (vermeidet
    // synchrones setState im Effect für den Reset).
    const current = state && state.forSnapshot === snapshot ? state : null;
    const layout = current?.layout ?? null;
    if (current?.error) return <Alert color="red">{t('graphPreview.failed', { error: current.error })}</Alert>;
    if (!layout) {
        return (
            <Center h={200}>
                <Loader size="sm" />
            </Center>
        );
    }
    if (layout.nodes.length === 0) {
        return <Alert color="yellow">{t('graphPreview.empty')}</Alert>;
    }

    return (
        <Box>
            <Text size="xs" c="dimmed" mb={4}>
                {t('graphPreview.caption', { count: layout.nodes.length })}
            </Text>
            <Box
                style={{
                    border: '1px solid var(--mantine-color-default-border)',
                    borderRadius: 'var(--mantine-radius-default)',
                    overflow: 'auto',
                    maxHeight: 480,
                }}
            >
                <svg
                    viewBox={`0 0 ${layout.width} ${layout.height}`}
                    width={Math.min(layout.width, 1600)}
                    style={{ display: 'block' }}
                >
                    <defs>
                        <marker id="import-preview-arrow" viewBox="0 0 10 10" refX="8" refY="5"
                            markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                            <path d="M 0 0 L 10 5 L 0 10 z" fill="#868e96" />
                        </marker>
                    </defs>
                    {layout.periodBands.map(b => (
                        <g key={b.id}>
                            <rect x={0} y={b.y} width={layout.width} height={b.height}
                                fill={b.kind === 'period' ? b.color : '#868e96'}
                                opacity={b.kind === 'period' ? 0.08 : 0.04} />
                            {b.name && (
                                <text x={6} y={b.y + 14} fontSize={11} fill={b.color} opacity={0.9}>
                                    {b.name}
                                </text>
                            )}
                        </g>
                    ))}
                    {layout.groups.map(g => (
                        <rect key={`${g.id}-${g.x}-${g.y}`} x={g.x} y={g.y} width={g.width} height={g.height}
                            fill="none" stroke={g.color} strokeWidth={1.5} rx={6}
                            strokeDasharray={g.hull || g.part ? '4 3' : undefined} opacity={0.7} />
                    ))}
                    {edgeDrawItems(layout, () => true, 'none', true).map(item => (
                        <path key={item.key} d={item.d}
                            fill="none" stroke="#868e96" strokeWidth={1.2} strokeLinecap="square"
                            markerEnd={item.arrow ? 'url(#import-preview-arrow)' : undefined} />
                    ))}
                    {layout.nodes.map(n => (
                        <g key={n.id}>
                            <rect x={n.x} y={n.y} width={n.width} height={n.height}
                                fill="var(--mantine-color-body)" stroke="#868e96" strokeWidth={1} rx={4} />
                            <text x={n.x + n.width / 2} y={n.y + n.height / 2 + 4}
                                textAnchor="middle" fontSize={12} fill="var(--mantine-color-text)">
                                {n.name}
                            </text>
                        </g>
                    ))}
                </svg>
            </Box>
        </Box>
    );
}
