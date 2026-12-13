/**
 * WIDERSPRÜCHLICHE PERIODEN BEIM ZEITGLEICH-SETZEN (2026-10-22: schon bei
 * der Eingabe melden und Maßnahmen anbieten, die
 * Zeitgleichheit soll nicht einfach entfallen): statt der nackten Ablehnung
 * nennt die Meldung beide Seiten mit ihren Perioden und bietet je datierter
 * Seite den Knopf „Zuweisung lösen" — danach wird das Paar erneut gesetzt,
 * die verbleibende Periode geht per Übernahme auf die ganze Klasse.
 * Genutzt vom Relationen-Screen und vom Zeitgleich-Editor.
 */

import { Button, Group, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { safeAddContemporaryPair, type SafeContemporaryResult } from '../../state/thunks/contemporaryThunks';
import { dropPeriodAssignment } from '../../state/thunks/periodThunks';
import type { ID } from '../../state/types/domain';

type Conflict = Extract<SafeContemporaryResult, { reason: 'period-conflict' }>;

export function useContemporaryConflictNotify() {
    const { t } = useTranslation('structure');
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);
    const periods = useAppSelector(selectAllPeriods);

    return useCallback((res: Conflict, a: ID, b: ID) => {
        const nameOf = (id: ID) => sus.find(s => s.id === id)?.name ?? id;
        const periodName = (id: ID | undefined) => (id ? periods.find(p => p.id === id)?.name ?? id : undefined);
        const side = (s: Conflict['sides']['a']) => {
            const names = s.ids.map(nameOf).join(' = ');
            const p = periodName(s.periodId);
            return p ? t('eq.conflict.sideDated', { names, period: p }) : t('eq.conflict.sideUndated', { names });
        };
        const notifId = `contemporary-conflict-${a}-${b}`;
        const retry = (dropId: ID) => {
            notifications.hide(notifId);
            const dropped = dispatch(dropPeriodAssignment(dropId));
            const again = dispatch(safeAddContemporaryPair(a, b));
            if (again.valid) {
                const taken = again.propagate?.suIds.map(nameOf).join(', ');
                notifications.show({
                    color: 'teal',
                    title: t('eq.conflict.resolvedTitle'),
                    message: t('eq.conflict.resolved', {
                        dropped: dropped.removed.map(nameOf).join(', '),
                        taken: taken ? t('eq.conflict.takenOver', { names: taken }) : '',
                    }),
                });
            } else {
                notifications.show({ color: 'red', title: t('eq.contemporary.failTitle'), message: t('eq.conflict.stillFails') });
            }
        };
        const dated = [res.sides.a, res.sides.b].filter(s => s.periodId);
        notifications.show({
            id: notifId,
            color: 'red',
            autoClose: false,
            withCloseButton: true,
            title: t('eq.conflict.title'),
            message: (
                <Stack gap={6}>
                    <Text size="sm">
                        {res.message
                            ? res.message
                            : res.blocked
                            ? t('eq.conflict.blocked', { a: side(res.sides.a), b: side(res.sides.b), names: res.blocked.map(nameOf).join(', ') })
                            : t('eq.conflict.contradiction', { a: side(res.sides.a), b: side(res.sides.b) })}
                    </Text>
                    <Text size="sm" fw={600}>{t('eq.conflict.measures')}</Text>
                    <Group gap={6}>
                        {dated.map(s => (
                            <Button key={s.ids[0]} size="compact-xs" variant="subtle" color="red" onClick={() => retry(s.ids[0])}>
                                {t('eq.conflict.dropButton', { names: s.ids.map(nameOf).join(' = '), period: periodName(s.periodId) })}
                            </Button>
                        ))}
                        <Button size="compact-xs" variant="subtle" onClick={() => notifications.hide(notifId)}>
                            {t('eq.conflict.keep')}
                        </Button>
                    </Group>
                </Stack>
            ),
        });
    }, [dispatch, periods, sus, t]);
}
