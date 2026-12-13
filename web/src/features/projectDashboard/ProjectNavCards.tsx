import { Card, Group, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { Fragment, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { openEditor } from '../../app/editorModal';
import { getNavFeatures, type Feature } from '../../app/featureRegistry';
import { useAppSelector } from '../../state/hooks/redux';
import { selectAttributeDefs } from '../../state/slices/attributeSlice';
import { selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAllGroups } from '../../state/slices/groupSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { selectAllSuTypes } from '../../state/slices/suTypeSlice';
import classes from './ProjectDashboard.module.css';

type Size = 'big' | 'wide' | 'small';

/** Feature-Id → Text-Schlüssel, Größe und Farbe der Karte. */
const CARD_META: Record<string, { key: string; size: Size; color: string }> = {
    graph: { key: 'graph', size: 'big', color: 'indigo' },
    geo: { key: 'geo', size: 'small', color: 'green' },
    cloud: { key: 'cloud', size: 'small', color: 'cyan' },
    relations: { key: 'relations', size: 'big', color: 'teal' },
    chains: { key: 'chains', size: 'small', color: 'blue' },
    'project-import': { key: 'import', size: 'big', color: 'gray' },
    periods: { key: 'periods', size: 'wide', color: 'orange' },
    groups: { key: 'groups', size: 'wide', color: 'grape' },
    'same-as': { key: 'sameAs', size: 'small', color: 'violet' },
    contemporary: { key: 'contemporary', size: 'small', color: 'violet' },
    suTypes: { key: 'suTypes', size: 'small', color: 'pink' },
    attributes: { key: 'attributes', size: 'small', color: 'pink' },
    analysis: { key: 'analysis', size: 'wide', color: 'yellow' },
    'project-export': { key: 'export', size: 'wide', color: 'gray' },
};

/**
 * JE MENÜPUNKT EINE KARTE (2026-11-18): jeder Punkt der früheren linken
 * Tableiste bekommt eine Karte, nicht bloß nebeneinander angeordnet;
 * die Tableiste entfällt testweise. Quelle ist dieselbe Nav-Liste
 * wie die frühere Seitenleiste (`getNavFeatures('project')`), gruppiert nach
 * `nav.section`, als Bento-Raster mit großen, breiten und kleinen Karten.
 */
export function ProjectNavCards({ redundantCount }: { redundantCount: number }) {
    const { t } = useTranslation(['app', 'common']);
    const navigate = useNavigate();
    const sus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const groups = useAppSelector(selectAllGroups);
    const periods = useAppSelector(selectAllPeriods);
    const sameAs = useAppSelector(selectSameAsPairs);
    const contemporary = useAppSelector(selectContemporaryPairs);
    const suTypes = useAppSelector(selectAllSuTypes);
    const attributes = useAppSelector(selectAttributeDefs);

    const sections = useMemo(() => {
        const out: { title: string; items: Feature[] }[] = [];
        for (const f of getNavFeatures('project')) {
            const section = f.nav!.section;
            if (!section) continue; // die Übersicht selbst
            const last = out[out.length - 1];
            if (last && last.title === section) last.items.push(f);
            else out.push({ title: section, items: [f] });
        }
        return out;
    }, []);

    function valueOf(id: string): { value?: string; hint?: string } {
        switch (id) {
            case 'graph':
                return { value: t('projectDashboard.graphValue', { sus: sus.length, edges: edges.length }) };
            case 'relations':
                return {
                    value: String(edges.length),
                    hint: redundantCount > 0 ? t('projectDashboard.redundantHint', { count: redundantCount }) : undefined,
                };
            case 'periods': return { value: String(periods.length) };
            case 'groups': return { value: String(groups.length) };
            case 'same-as': return { value: String(sameAs.length) };
            case 'contemporary': return { value: String(contemporary.length) };
            case 'suTypes': return { value: String(suTypes.length) };
            case 'attributes': return { value: String(attributes.length) };
            default: return {};
        }
    }

    return (
        <Stack gap="sm">
            {sections.map(sec => (
                <Fragment key={sec.title}>
                    <Stack gap={6}>
                        <Text size="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>{sec.title}</Text>
                        {/* Bereich mit dem Graphen: drei gleich große Karten, kleine darunter (2026-11-22). */}
                        <div className={sec.items.some(f => f.id === 'graph') ? `${classes.grid} ${classes.gridThree}` : classes.grid}>
                            {sec.items.map(f => {
                                const meta = CARD_META[f.id] ?? { key: '', size: 'small' as Size, color: 'gray' };
                                const { value, hint } = valueOf(f.id);
                                const Icon = f.nav!.Icon;
                                const big = meta.size === 'big';
                                const desc = meta.key ? t(`projectDashboard.cards.${meta.key}` as 'projectDashboard.cards.graph') : '';
                                const go = () => (f.modal ? openEditor(f.id) : navigate(f.path));
                                return (
                                    <Card
                                        key={f.id}
                                        withBorder
                                        padding="sm"
                                        role="button"
                                        tabIndex={0}
                                        className={`${classes.card} ${meta.size === 'small' ? '' : classes[meta.size]}`}
                                        onClick={go}
                                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } }}
                                    >
                                        <Stack gap={big ? 'sm' : 4} h="100%" justify={big ? 'space-between' : 'flex-start'}>
                                            <Group justify="space-between" align="flex-start" wrap="nowrap">
                                                <Text fw={600} size={big ? 'xl' : 'sm'}>{f.nav!.label}</Text>
                                                <ThemeIcon variant="light" color={meta.color} size={big ? 48 : 30} radius="md">
                                                    <Icon size={big ? 26 : 16} stroke={1.6} />
                                                </ThemeIcon>
                                            </Group>
                                            {value !== undefined && (
                                                <Title order={big ? 3 : 4} fw={600}>{value}</Title>
                                            )}
                                            <Stack gap={2}>
                                                {hint && <Text size="xs" c="orange">{hint}</Text>}
                                                {desc && <Text size="xs" c="dimmed" lineClamp={big ? 2 : 1}>{desc}</Text>}
                                            </Stack>
                                        </Stack>
                                    </Card>
                                );
                            })}
                        </div>
                    </Stack>
                </Fragment>
            ))}
        </Stack>
    );
}
