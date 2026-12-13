/**
 * Bestätigung nach dem Ablegen gezogener Knoten (2026-11-15): zeigt, was
 * sich ändert, und die Folgen aus `dropWarnings` (löchrige Rahmen, leere
 * Gruppen, verlorene Gruppenphasen). Erst „Übernehmen" schreibt in den Store.
 *
 * Seit 2026-11-28 auch für die Periode der Ablage: liegt die Zielgruppe ganz
 * in einer Periode, fragt der Dialog, ob die SUs auch diese Periode bekommen
 * (`period.question`) — „Nur Gruppe" lässt die Datierung unverändert.
 *
 * Seit 2026-11-29: `issues` = was
 * der Probelauf (`dropTrial`) abgelehnt hat, mit Grund. Der Dialog zeigt
 * zuerst das Nicht-Mögliche, darunter das Mögliche; „Abbrechen" ändert
 * nichts, „Rest übernehmen" führt nur das Mögliche aus.
 *
 * Farben nach der Regel „ein Ton je Ansicht": Rot nur am Streifen des
 * Nicht-Möglichen, Folgen und Hinweise neutral.
 */
import { Button, Group, Modal, Paper, Stack, Text } from '@mantine/core';
import { IconAlertTriangle, IconArrowRight, IconInfoCircle } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export interface GroupDropConfirmData {
    /** Zusammenfassung der Gruppen-Änderung in einem Satz; null = Gruppen bleiben. */
    summary: string | null;
    /** Periode, die die Ablage zuweist; `question` = Rückfrage (Gruppe liegt ganz in der Periode). */
    period: { summary: string; question: string | null } | null;
    /** Weitere Wirkungen in je einem Satz (Gruppenphase, Zeitgleich-Beitritt, 2026-11-29). */
    extra: string[];
    /** Hinweise, die immer eine Rückfrage auslösen: SU wird aus einer Zeitgleich-Klasse gelöst (2026-11-29). */
    notices: { key: string; title: string; text: string }[];
    warnings: { key: string; color: 'yellow' | 'orange' | 'red'; title: string; text: string }[];
    /** Vom Probelauf abgelehnte Zuordnungen mit Grund (2026-11-29). */
    issues: { key: string; title: string; text: string }[];
    /** Nach Abzug des Abgelehnten bleibt nichts auszuführen. */
    nothingLeft: boolean;
}

function Block({ tone, title, children }: { tone: 'red' | 'gray'; title: string; children: ReactNode }) {
    const color = tone === 'red' ? 'var(--mantine-color-red-filled)' : 'var(--mantine-color-gray-5)';
    const Icon = tone === 'red' ? IconAlertTriangle : IconInfoCircle;
    return (
        <Paper withBorder p="sm" style={{ borderLeft: `4px solid ${color}` }}>
            <Group gap={8} wrap="nowrap" align="flex-start">
                <Icon size={18} color={color} style={{ marginTop: 1, flexShrink: 0 }} />
                <div style={{ minWidth: 0 }}>
                    <Text size="sm" fw={600}>{title}</Text>
                    <Text size="sm">{children}</Text>
                </div>
            </Group>
        </Paper>
    );
}

function Line({ children }: { children: ReactNode }) {
    return (
        <Group gap={6} wrap="nowrap" align="flex-start">
            <IconArrowRight size={16} style={{ marginTop: 3, flexShrink: 0 }} />
            <Text size="sm">{children}</Text>
        </Group>
    );
}

export function GroupDropConfirmModal({
    data,
    onCancel,
    onConfirm,
}: {
    data: GroupDropConfirmData | null;
    onCancel: () => void;
    /** `withPeriod` = die Periode der Ablage mit zuweisen. */
    onConfirm: (withPeriod: boolean) => void;
}) {
    const { t } = useTranslation(['graph', 'common']);
    if (!data) return null;
    const question = data.nothingLeft ? null : (data.period?.question ?? null);
    const onlyPeriod = !data.summary;
    const partial = data.issues.length > 0;
    const title = partial ? t('groupDrag.confirmTitlePartial')
        : question && data.warnings.length === 0 && data.notices.length === 0 ? t('groupDrag.confirmTitlePeriod')
        : t('groupDrag.confirmTitle');
    return (
        <Modal opened onClose={onCancel} title={title} size="lg" centered>
            <Stack gap="sm">
                {partial && <Text size="sm" c="dimmed">{t('groupDrag.confirmPartialText')}</Text>}
                {data.issues.map(i => (
                    <Block key={i.key} tone="red" title={i.title}>{i.text}</Block>
                ))}
                {partial && (
                    <Text size="sm" fw={600} mt={4}>
                        {data.nothingLeft ? t('groupDrag.confirmNothingLeft') : t('groupDrag.confirmRestTitle')}
                    </Text>
                )}
                {!data.nothingLeft && (
                    <>
                        {data.summary && <Line>{data.summary}</Line>}
                        {data.period && !question && <Line>{data.period.summary}</Line>}
                        {data.extra.map(line => <Line key={line}>{line}</Line>)}
                        {data.notices.map(n => (
                            <Block key={n.key} tone="gray" title={n.title}>{n.text}</Block>
                        ))}
                        {data.warnings.map(w => (
                            <Block key={w.key} tone="gray" title={w.title}>{w.text}</Block>
                        ))}
                        {question && <Text size="sm" fw={600}>{question}</Text>}
                    </>
                )}
                <Group justify="flex-end" gap="xs">
                    <Button variant="default" onClick={onCancel}>
                        {data.nothingLeft ? t('common:close') : t('common:cancel')}
                    </Button>
                    {question && !onlyPeriod && (
                        <Button variant="default" onClick={() => onConfirm(false)}>
                            {t('groupDrag.confirmGroupOnly')}
                        </Button>
                    )}
                    {!data.nothingLeft && (
                        <Button onClick={() => onConfirm(true)}>
                            {question
                                ? (onlyPeriod ? t('groupDrag.confirmPeriodOnly') : t('groupDrag.confirmGroupAndPeriod'))
                                : partial ? t('groupDrag.confirmApplyRest') : t('groupDrag.confirmApply')}
                        </Button>
                    )}
                </Group>
            </Stack>
        </Modal>
    );
}
