import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Center, Group, Loader, Modal, ScrollArea, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';

import type { Edge, SU } from '../../state/types/domain';
import { getAppliedLayoutOptions } from './layout/appliedLayoutOptions';
import { edgeDrawItems } from './layout/edgePath';
import { computeHarrisLayout } from './layout/layoutEngine';
import { fitLabel, fittedFontSize } from './layout/nodeLabel';
import type { HarrisLayout } from './layout/types';
import { i18n } from '../../i18n';

/** Eine geplante, bereits validierte Relation (Konvention: from = jünger, to = älter). */
export interface PlannedRelation {
    fromId: string;
    fromName: string;
    toId: string;
    toName: string;
    /** Gültig, aber ein indirekter Pfad existiert bereits (wie die gelbe Markierung im Relationen-Screen). */
    redundant?: boolean;
}

/** Ein verworfener Kandidat mit Klartext-Grund (Zyklus/Dublette/gleiche Einheit). */
export interface SkippedRelation {
    fromName: string;
    toName: string;
    reason: string;
    /**
     * Nur bei Widerspruch zu einer Zeitgleich-Klasse (2026-11-18, Rückfrage:
     * Zeitgleich-Klasse lösen, um die Relation herzustellen): die
     * Paare, deren Auflösung die Relation möglich macht.
     */
    dissolve?: { fromId: string; toId: string; pairIds: string[] };
}

export interface RelationPlan {
    /** Richtung aus Sicht der AUSWAHL: die Auswahl ist … als die gewählten Ziel-SUs. */
    rel: 'juenger' | 'aelter';
    planned: PlannedRelation[];
    skipped: SkippedRelation[];
}

// Vorschau über DIESELBE Engine wie jeder andere Graph der App
// (2026-09-18: jeder Graph mit der Layout-Library): die geplanten
// Relationen als eigener Mini-Graph durch computeHarrisLayout, gezeichnet
// über edgeDrawItems. Vorher ein eigener Zwei-Reihen-Layouter.
/** Anzeige-Maßstab: die Engine-Boxen (44×26 seit layer-engine 3.1.0) wären im Modal zu klein. */
const SCALE = 2;

type PreviewState = { forPlan: RelationPlan; layout: HarrisLayout | null; error: string | null };

/**
 * Bestätigungsdialog für „Auswahl ist jünger/älter als: SUs wählen" aus dem
 * Graph-Kontextmenü: zeigt die zu erstellenden Relationen als kleinen
 * Graphen (blau = Auswahl, orange = gewählte Ziel-SUs), listet verworfene
 * Kandidaten mit Grund und legt erst bei Bestätigung an.
 */
export function RelationConfirmModal({
    plan,
    onClose,
    onConfirm,
    onDissolve,
}: {
    plan: RelationPlan;
    onClose: () => void;
    onConfirm: () => void;
    /** „Zeitgleichheit lösen und anlegen" für einen verworfenen Kandidaten. */
    onDissolve?: (s: SkippedRelation) => void;
}) {
    const { t } = useTranslation(['graphParts', 'common']);
    const [state, setState] = useState<PreviewState | null>(null);

    useEffect(() => {
        const names = new Map<string, string>();
        const edges: Edge[] = plan.planned.map((r, i) => {
            names.set(r.fromId, r.fromName);
            names.set(r.toId, r.toName);
            return { id: `plan-${i}`, from: r.fromId, to: r.toId };
        });
        if (edges.length === 0) return;
        const sus: SU[] = [...names].map(([id, name]) => ({ id, name }));
        const ctrl = new AbortController();
        computeHarrisLayout(
            {
                sus,
                edges,
                groups: [],
                periods: [],
                sameAs: [],
                contemporary: [],
                options: { ...getAppliedLayoutOptions(), periodBands: false, showUnconnectedSus: false },
            },
            undefined,
            ctrl.signal,
        )
            .then(layout => {
                if (!ctrl.signal.aborted) setState({ forPlan: plan, layout, error: null });
            })
            .catch((e: unknown) => {
                if (ctrl.signal.aborted) return;
                setState({
                    forPlan: plan,
                    layout: null,
                    error: e instanceof Error ? e.message : i18n.t('graphParts:relationConfirm.layoutFailed'),
                });
            });
        return () => ctrl.abort();
    }, [plan]);

    const current = state && state.forPlan === plan ? state : null;
    const layout = current?.layout ?? null;

    const draw = useMemo(() => {
        if (!layout) return null;
        const redundantIds = new Set(
            plan.planned.flatMap((r, i) => (r.redundant ? [`plan-${i}`] : [])),
        );
        return {
            normal: edgeDrawItems(layout, id => !redundantIds.has(id), 'arc', true),
            redundant: edgeDrawItems(layout, id => redundantIds.has(id), 'arc', true),
        };
    }, [layout, plan]);

    const redundantCount = plan.planned.filter(r => r.redundant).length;
    const n = plan.planned.length;
    // Farben folgen der Canvas: die AUSWAHL ist blau markiert, die im
    // Ziel-Anklick-Modus gewählten SUs orange. Die Auswahl ist bei „jünger"
    // die Quelle (from), sonst das Ziel (to).
    const selected = new Set(
        plan.planned.map(r => (plan.rel === 'juenger' ? r.fromId : r.toId)),
    );

    return (
        <Modal
            opened
            onClose={onClose}
            title={t('relationConfirm.title')}
            size="lg"
            centered
        >
            <Stack gap="sm">
                <Text size="sm">
                    {n === 0
                        ? t('relationConfirm.none')
                        : t('relationConfirm.willCreate', { count: n })}
                </Text>
                {redundantCount > 0 && (
                    <Text size="xs" c="yellow.8">
                        {t('relationConfirm.redundant', { count: redundantCount })}
                    </Text>
                )}
                {plan.skipped.length > 0 && (
                    <Alert
                        color="yellow"
                        title={t('relationConfirm.skipped', { count: plan.skipped.length })}
                    >
                        <Stack gap={2}>
                            {plan.skipped.map((s, i) => (
                                <Group key={i} gap="xs" wrap="nowrap" justify="space-between" align="flex-start">
                                    <Text size="xs">
                                        {s.fromName} → {s.toName}: {s.reason}
                                    </Text>
                                    {s.dissolve && onDissolve && (
                                        <Button size="compact-xs" variant="default" style={{ flexShrink: 0 }} onClick={() => onDissolve(s)}>
                                            {i18n.t('graph:invalidEdge.dissolveAndAdd')}
                                        </Button>
                                    )}
                                </Group>
                            ))}
                        </Stack>
                    </Alert>
                )}
                {n > 0 && (
                    <>
                        {current?.error ? (
                            <Alert color="red">{t('relationConfirm.previewFailed', { error: current.error })}</Alert>
                        ) : !layout || !draw ? (
                            <Center h={120}>
                                <Loader size="sm" />
                            </Center>
                        ) : (
                            <ScrollArea.Autosize mah={380} type="auto" style={{ maxWidth: '100%' }}>
                                <svg
                                    width={layout.width * SCALE}
                                    height={layout.height * SCALE}
                                    viewBox={`0 0 ${layout.width} ${layout.height}`}
                                    style={{ display: 'block' }}
                                >
                                    <defs>
                                        <marker
                                            id="rel-confirm-arrow"
                                            viewBox="0 0 8 8"
                                            refX={7}
                                            refY={4}
                                            markerWidth={4}
                                            markerHeight={4}
                                            orient="auto-start-reverse"
                                        >
                                            <path d="M0,0 L8,4 L0,8 z" fill="var(--mantine-color-dimmed)" />
                                        </marker>
                                    </defs>
                                    {draw.normal.map(item => (
                                        <path
                                            key={`n-${item.key}`}
                                            d={item.d}
                                            fill="none"
                                            stroke="var(--mantine-color-dimmed)"
                                            strokeWidth={1}
                                            strokeLinecap="square"
                                            markerEnd={item.arrow ? 'url(#rel-confirm-arrow)' : undefined}
                                        />
                                    ))}
                                    {draw.redundant.map(item => (
                                        <path
                                            key={`r-${item.key}`}
                                            d={item.d}
                                            fill="none"
                                            stroke="var(--mantine-color-yellow-6)"
                                            strokeWidth={1}
                                            strokeDasharray="3 2"
                                            markerEnd={item.arrow ? 'url(#rel-confirm-arrow)' : undefined}
                                        />
                                    ))}
                                    {layout.nodes.map(nd => (
                                        <g key={nd.id} transform={`translate(${nd.x}, ${nd.y})`}>
                                            <rect
                                                width={nd.width}
                                                height={nd.height}
                                                rx={2}
                                                fill="var(--mantine-color-body)"
                                                stroke={
                                                    selected.has(nd.id)
                                                        ? 'var(--mantine-color-blue-6)'
                                                        : 'var(--mantine-color-orange-6)'
                                                }
                                                strokeWidth={1.2}
                                            />
                                            <text
                                                x={nd.width / 2}
                                                y={nd.height / 2}
                                                textAnchor="middle"
                                                dominantBaseline="central"
                                                fontSize={fittedFontSize(nd.name, nd.width)}
                                                fill="var(--mantine-color-text)"
                                            >
                                                {fitLabel(nd.name, nd.width)}
                                                <title>{nd.name}</title>
                                            </text>
                                        </g>
                                    ))}
                                </svg>
                            </ScrollArea.Autosize>
                        )}
                        <Text size="xs" c="dimmed">
                            {t('relationConfirm.legend')}
                        </Text>
                    </>
                )}
                <Group justify="flex-end" gap="xs">
                    <Button variant="default" onClick={onClose}>
                        {t('common:cancel')}
                    </Button>
                    <Button disabled={n === 0} onClick={onConfirm}>
                        {t('relationConfirm.create', { count: n })}
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
}
