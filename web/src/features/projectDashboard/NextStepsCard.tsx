import { openEditor } from '../../app/editorModal';
import { Badge, Card, Group, Stack, Text, ThemeIcon, UnstyledButton } from '@mantine/core';
import { IconAlertTriangle, IconCalendarOff, IconCheck, IconCircleDashed, IconFlask, IconLink, IconLinkOff } from '@tabler/icons-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { openExampleProject } from '../../app/exampleProject';
import { useSameAsPeriodConflicts } from '../../state/hooks/useSameAsPeriodConflicts';
import { selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import type { ID, SU } from '../../state/types/domain';
import { setCurrentSuId } from '../su/currentSu';
import classes from './ProjectDashboard.module.css';

const MAX_CHIPS = 8;

interface Task {
    key: string;
    tone: 'conflict' | 'gap' | 'hint';
    Icon: typeof IconCheck;
    title: string;
    detail: string;
    sus: SU[];
    action: string;
    onAction: () => void;
}

/**
 * „ALS NÄCHSTES“ (2026-11-16, Design-Konzept Schritt 5): die Projekt-
 * Übersicht als Aufgabenliste — offene Punkte der Daten mit Sprung zur
 * Stelle. Klick auf eine SU macht sie zur global gewählten SU und öffnet
 * die Relationen-Seite (Inspektor-Bausteine).
 */
export function NextStepsCard() {
    const { t } = useTranslation('app');
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const periods = useAppSelector(selectAllPeriods);
    const contemporary = useAppSelector(selectContemporaryPairs);
    const sameAsConflicts = useSameAsPeriodConflicts();

    const tasks = useMemo(() => {
        const out: Task[] = [];
        const sorted = sus.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        const connected = new Set<ID>();
        for (const e of edges) { connected.add(e.from); connected.add(e.to); }
        for (const c of contemporary) { connected.add(c.a); connected.add(c.b); }
        const goSu = (id: ID) => { setCurrentSuId(id); navigate(`/app/project/relations?su=${encodeURIComponent(id)}`); };

        // ERSTE SCHRITTE (2026-11-18, UX Punkt 6): ohne jede Relation zuerst
        // zur Erfassung bzw. zum Beispielprojekt — die übrigen Punkte (alle
        // SUs „ohne Relation") wären hier nur Lärm.
        if (sus.length > 0 && edges.length === 0 && contemporary.length === 0) {
            out.push({
                key: 'firstRelations',
                tone: 'gap',
                Icon: IconLink,
                title: t('nextSteps.firstRelationsTitle'),
                detail: t('nextSteps.firstRelationsDetail'),
                sus: [],
                action: t('nextSteps.openRelations'),
                onAction: () => navigate('/app/project/relations'),
            });
            out.push({
                key: 'example',
                tone: 'hint',
                Icon: IconFlask,
                title: t('nextSteps.exampleTitle'),
                detail: t('nextSteps.exampleDetail'),
                sus: [],
                action: t('example.open'),
                onAction: () => { openExampleProject(dispatch); navigate('/app/project/graph'); },
            });
            return { list: out, goSu };
        }
        if (sameAsConflicts.length > 0) {
            out.push({
                key: 'sameAsConflict',
                tone: 'conflict',
                Icon: IconAlertTriangle,
                title: t('nextSteps.sameAsConflictTitle', { count: sameAsConflicts.length }),
                detail: t('nextSteps.sameAsConflictDetail'),
                sus: [],
                action: t('nextSteps.openSameAs'),
                onAction: () => openEditor('same-as'),
            });
        }
        if (periods.length === 0 && sus.length > 0) {
            out.push({
                key: 'noPeriods',
                tone: 'gap',
                Icon: IconCalendarOff,
                title: t('nextSteps.noPeriodsTitle'),
                detail: t('nextSteps.noPeriodsDetail'),
                sus: [],
                action: t('nextSteps.openPeriods'),
                onAction: () => openEditor('periods'),
            });
        } else if (periods.length > 0) {
            const dated = new Set<ID>();
            for (const p of periods) for (const m of p.members) dated.add(m);
            const undated = sorted.filter(s => !dated.has(s.id) && connected.has(s.id));
            if (undated.length > 0) {
                out.push({
                    key: 'undated',
                    tone: 'gap',
                    Icon: IconCalendarOff,
                    title: t('nextSteps.undatedTitle', { count: undated.length }),
                    detail: t('nextSteps.undatedDetail'),
                    sus: undated,
                    action: t('nextSteps.openFirst'),
                    onAction: () => goSu(undated[0].id),
                });
            }
        }
        const lonely = sorted.filter(s => !connected.has(s.id));
        if (lonely.length > 0 && sus.length > 1) {
            out.push({
                key: 'lonely',
                tone: 'hint',
                Icon: IconLinkOff,
                title: t('nextSteps.lonelyTitle', { count: lonely.length }),
                detail: t('nextSteps.lonelyDetail'),
                sus: lonely,
                action: t('nextSteps.openFirst'),
                onAction: () => goSu(lonely[0].id),
            });
        }
        return { list: out, goSu };
    }, [sus, edges, periods, contemporary, sameAsConflicts, navigate, t, dispatch]);

    const toneColor = (tone: Task['tone']) => (tone === 'conflict' ? 'orange' : tone === 'gap' ? 'blue' : 'gray');

    // ALS KARTEN (2026-11-18): je offene Aufgabe eine Karte im selben
    // Bento-Raster wie die Bereichs-Karten; Klick auf die Karte = Aktion,
    // SU-Chips springen einzeln.
    return (
        <Stack gap="xs">
            <Group gap="xs">
                <Text size="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>{t('nextSteps.title')}</Text>
                {tasks.list.length > 0 && <Badge variant="light" color="orange" size="sm">{t('nextSteps.open', { count: tasks.list.length })}</Badge>}
            </Group>
            <Stack gap="sm">
                {tasks.list.length === 0 ? (
                    <Card withBorder padding="sm">
                        <Group gap="sm">
                            <ThemeIcon color="teal" variant="light" radius="xl"><IconCheck size={16} /></ThemeIcon>
                            <Text size="sm">{t('nextSteps.allDone')}</Text>
                        </Group>
                    </Card>
                ) : tasks.list.map(task => (
                    <Card
                        key={task.key}
                        withBorder
                        padding="sm"
                        role="button"
                        tabIndex={0}
                        className={classes.card}
                        style={{ borderLeft: `4px solid var(--mantine-color-${toneColor(task.tone)}-6)` }}
                        onClick={task.onAction}
                        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); task.onAction(); } }}
                    >
                        <Stack gap={4}>
                            <Group gap="xs" wrap="nowrap">
                                <ThemeIcon color={toneColor(task.tone)} variant="light" size={28} radius="md">
                                    <task.Icon size={16} />
                                </ThemeIcon>
                                <Text fw={600} size="sm" style={{ flex: 1, minWidth: 0 }}>{task.title}</Text>
                            </Group>
                            <Text size="xs" c="dimmed" lineClamp={2}>{task.detail}</Text>
                            {task.sus.length > 0 && (
                                <Group gap={4}>
                                    {task.sus.slice(0, MAX_CHIPS).map(s => (
                                        <UnstyledButton key={s.id} onClick={e => { e.stopPropagation(); tasks.goSu(s.id); }}>
                                            <Badge variant="outline" color="gray" size="sm" style={{ cursor: 'pointer', textTransform: 'none' }}>
                                                {s.name}
                                            </Badge>
                                        </UnstyledButton>
                                    ))}
                                    {task.sus.length > MAX_CHIPS && (
                                        <Text size="xs" c="dimmed"><IconCircleDashed size={10} /> {t('nextSteps.more', { count: task.sus.length - MAX_CHIPS })}</Text>
                                    )}
                                </Group>
                            )}
                            <Text size="xs" fw={600} c={toneColor(task.tone)}>{task.action} →</Text>
                        </Stack>
                    </Card>
                ))}
            </Stack>
        </Stack>
    );
}
