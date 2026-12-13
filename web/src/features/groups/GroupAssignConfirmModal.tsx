/**
 * Bestätigungs-Dialog für Gruppen-Zuweisungen mit Zwischen-Knoten-Konflikt
 * (2026-07-26): Alle SUs zwischen zwei Mitgliedern sollen
 * derselben Gruppe angehören — gehören Zwischen-SUs anderen Gruppen an
 * (conflicts) oder liegen die neuen SUs mitten in einer fremden Gruppe
 * (breaks), macht dieser Dialog VOR der Zuweisung darauf aufmerksam.
 * Genutzt von GraphView (Knoten-Menü/„In neue Gruppe") und GroupsPage.
 */
import { Alert, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { Trans, useTranslation } from 'react-i18next';

export interface AssignConfirmData {
    /** Name der Ziel-Gruppe (bei Neuanlage der geplante Name). */
    targetName: string;
    /** Zwischen-SUs in anderen Gruppen: [SU-Name, bisherige Gruppe]. */
    conflicts: { suName: string; groupName: string }[];
    /** Neue SUs, die den Rahmen einer fremden Gruppe brechen. */
    breaks: { suName: string; groupName: string }[];
}

export function GroupAssignConfirmModal({
    data,
    onCancel,
    onProceed,
}: {
    data: AssignConfirmData | null;
    onCancel: () => void;
    /** takeover = Konflikt-SUs wechseln mit in die Ziel-Gruppe. */
    onProceed: (takeover: boolean) => void;
}) {
    const { t } = useTranslation(['structure', 'common']);
    if (!data) return null;
    const fmt = (items: { suName: string; groupName: string }[]) => {
        const byGroup = new Map<string, string[]>();
        for (const it of items) {
            (byGroup.get(it.groupName) ?? byGroup.set(it.groupName, []).get(it.groupName)!).push(it.suName);
        }
        return [...byGroup.entries()].map(([g, sus]) => ({
            group: g,
            sus: sus.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join(', '),
        }));
    };
    return (
        <Modal opened onClose={onCancel} title={t('assign.title')} size="lg" centered>
            <Stack gap="sm">
                {data.conflicts.length > 0 && (
                    <Alert color="yellow" title={t('assign.conflictsTitle')}>
                        <Stack gap={4}>
                            {fmt(data.conflicts).map(e => (
                                <Text key={e.group} size="sm">
                                    <Trans t={t} i18nKey="assign.conflictLine" values={{ sus: e.sus, group: e.group }} components={{ b: <b /> }} />
                                </Text>
                            ))}
                            <Text size="sm" c="dimmed">
                                <Trans t={t} i18nKey="assign.conflictsText" values={{ target: data.targetName }} components={{ b: <b /> }} />
                            </Text>
                        </Stack>
                    </Alert>
                )}
                {data.breaks.length > 0 && (
                    <Alert color="orange" title={t('assign.breaksTitle')}>
                        <Stack gap={4}>
                            {fmt(data.breaks).map(e => (
                                <Text key={e.group} size="sm">
                                    <Trans t={t} i18nKey="assign.breakLine" values={{ sus: e.sus, group: e.group }} components={{ b: <b /> }} />
                                </Text>
                            ))}
                            <Text size="sm" c="dimmed">
                                {t('assign.breaksText', { groups: fmt(data.breaks).map(e => e.group).join(', ') })}
                            </Text>
                        </Stack>
                    </Alert>
                )}
                <Group justify="flex-end" gap="xs">
                    <Button variant="default" onClick={onCancel}>
                        {t('common:cancel')}
                    </Button>
                    <Button variant="default" onClick={() => onProceed(false)}>
                        {data.conflicts.length > 0 ? t('assign.withoutTakeover') : t('assign.assignAnyway')}
                    </Button>
                    {data.conflicts.length > 0 && (
                        <Button onClick={() => onProceed(true)}>
                            {t('assign.withTakeover')}
                        </Button>
                    )}
                </Group>
            </Stack>
        </Modal>
    );
}
