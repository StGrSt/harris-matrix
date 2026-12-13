/**
 * Meldung + Lösungsvorschlag für einen Datierungs-Widerspruch über eine
 * Gleichsetzung (2026-10-08).
 * Vorschlag = die wahrscheinlich falschen Zuweisungen (`culprits`) lösen;
 * die übrigen Zuweisungen der Einheit stehen daneben, falls der Nutzer es
 * anders sieht.
 */
import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { dropPeriodAssignment } from '../../state/thunks/periodThunks';
import type { SameAsPeriodConflict } from '../../state/utils/sameAsPeriods';

export function SameAsPeriodConflictAlert({ conflict }: { conflict: SameAsPeriodConflict }) {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);
    const periods = useAppSelector(selectAllPeriods);
    const name = (id: string) => sus.find(s => s.id === id)?.name ?? id;
    const pName = (id: string) => periods.find(p => p.id === id)?.name ?? id;
    const culprit = new Set(conflict.culprits);
    const others = conflict.assignments.filter(a => !culprit.has(a.suId));

    function drop(suId: string) {
        const res = dispatch(dropPeriodAssignment(suId));
        if (res.removed.length > 0) {
            notifications.show({
                color: 'teal',
                message: t('sameAsConflict.dropped', { names: res.removed.map(name).join(', ') }),
            });
        }
    }

    return (
        <Alert color="red" p="xs" title={t('sameAsConflict.title')}>
            <Stack gap={6}>
                <Text size="sm">{conflict.message}</Text>
                {conflict.witnesses.length > 0 && (
                    <Text size="xs" c="dimmed">
                        {t('sameAsConflict.against', {
                            list: conflict.witnesses.slice(0, 6)
                                .map(w => t('sameAsConflict.witness', {
                                    label: w.label,
                                    period: pName(w.periodId),
                                    relation: w.relation === 'über' ? t('sameAsConflict.liesAbove') : t('sameAsConflict.liesBelow'),
                                }))
                                .join(', '),
                        })}
                    </Text>
                )}
                <Text size="xs" fw={600}>{t('sameAsConflict.suggestion')}</Text>
                <Group gap={6}>
                    {conflict.assignments.filter(a => culprit.has(a.suId)).map(a => (
                        <Button key={a.suId} size="compact-xs" color="red" onClick={() => drop(a.suId)}>
                            {t('sameAsConflict.dropAssignment', { name: name(a.suId), period: pName(a.periodId) })}
                        </Button>
                    ))}
                    {others.map(a => (
                        <Button key={a.suId} size="compact-xs" variant="default" onClick={() => drop(a.suId)}>
                            {t('sameAsConflict.dropInstead', { name: name(a.suId), period: pName(a.periodId) })}
                        </Button>
                    ))}
                </Group>
            </Stack>
        </Alert>
    );
}
