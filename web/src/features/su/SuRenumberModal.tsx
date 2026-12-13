import { Alert, Button, Group, Modal, NumberInput, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAllSus, upsertMany } from '../../state/slices/suSlice';
import { SU_NUMBER_MAX, planRenumber, suNumber } from '../../state/utils/suNumbering';

/** Höchstens so viele schon vergebene Nummern werden genannt. */
const CLASH_SHOWN = 8;

/**
 * SU-NUMMERN VERSCHIEBEN (2026-12-01; vorher ließen sich SUs nur einzeln
 * umbenennen): ein Nummern-Block (von–bis) bekommt eine neue erste
 * Nummer, Abstände und Lücken bleiben. Ein Undo-Schritt; Relationen, Gruppen,
 * Perioden hängen an den Ids und bleiben unberührt.
 */
export function SuRenumberModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
    const { t } = useTranslation('common');
    return (
        <Modal opened={opened} onClose={onClose} title={t('suRenumber.title')} centered>
            {opened && <RenumberBody onClose={onClose} />}
        </Modal>
    );
}

function RenumberBody({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation('common');
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);

    const range = useMemo(() => {
        let lo = Infinity;
        let hi = -Infinity;
        for (const su of sus) {
            const n = suNumber(su.name);
            if (n === null || String(n) !== su.name) continue;
            if (n < lo) lo = n;
            if (n > hi) hi = n;
        }
        return Number.isFinite(lo) ? { lo, hi } : null;
    }, [sus]);

    const [from, setFrom] = useState<number | string>(range?.lo ?? 1);
    const [to, setTo] = useState<number | string>(range?.hi ?? 1);
    const [start, setStart] = useState<number | string>(range?.lo ?? 1);

    const valid = typeof from === 'number' && typeof to === 'number' && typeof start === 'number' && from <= to;
    const plan = useMemo(
        () => (valid ? planRenumber(sus, from, to, start) : null),
        [valid, sus, from, to, start],
    );
    const blocked = !plan || plan.changes.length === 0 || plan.clashes.length > 0 || plan.outOfRange;

    function apply() {
        if (!plan || blocked) return;
        // Ein Task = ein Undo-Schritt (undoHistory.ts).
        dispatch(upsertMany(plan.changes));
        notifications.show({ color: 'green', message: t('suRenumber.done', { count: plan.changes.length }) });
        onClose();
    }

    if (!range) {
        return (
            <Stack>
                <Text size="sm">{t('suRenumber.noNumbers')}</Text>
                <Group justify="flex-end"><Button variant="default" onClick={onClose}>{t('close')}</Button></Group>
            </Stack>
        );
    }

    return (
        <Stack>
            <Text size="sm" c="dimmed">{t('suRenumber.intro')}</Text>
            <Group grow align="flex-start">
                <NumberInput
                    label={t('suRenumber.from')}
                    value={from}
                    onChange={setFrom}
                    min={0}
                    max={SU_NUMBER_MAX}
                    allowDecimal={false}
                    allowNegative={false}
                />
                <NumberInput
                    label={t('suRenumber.to')}
                    value={to}
                    onChange={setTo}
                    min={0}
                    max={SU_NUMBER_MAX}
                    allowDecimal={false}
                    allowNegative={false}
                    error={typeof from === 'number' && typeof to === 'number' && from > to ? t('suRenumber.rangeInvalid') : undefined}
                />
            </Group>
            <NumberInput
                data-autofocus
                label={t('suRenumber.newStart')}
                description={typeof from === 'number' ? t('suRenumber.newStartHint', { from }) : undefined}
                value={start}
                onChange={setStart}
                min={0}
                max={SU_NUMBER_MAX}
                allowDecimal={false}
                allowNegative={false}
                onKeyDown={e => { if (e.key === 'Enter') apply(); }}
            />
            {plan && plan.span === null && <Text size="sm" c="dimmed">{t('suRenumber.empty')}</Text>}
            {plan?.span && !plan.outOfRange && plan.clashes.length === 0 && (
                <Text size="sm">
                    {plan.changes.length === 0
                        ? t('suRenumber.unchanged')
                        : t('suRenumber.preview', {
                            count: plan.changes.length,
                            from: plan.span.from, to: plan.span.to, newFrom: plan.span.newFrom, newTo: plan.span.newTo,
                        })}
                </Text>
            )}
            {plan?.outOfRange && <Alert color="red">{t('suRenumber.outOfRange', { max: SU_NUMBER_MAX })}</Alert>}
            {plan && plan.clashes.length > 0 && (
                <Alert color="red" title={t('suRenumber.clashTitle', { count: plan.clashes.length })}>
                    {plan.clashes.slice(0, CLASH_SHOWN).join(', ')}
                    {plan.clashes.length > CLASH_SHOWN ? ' …' : ''}
                </Alert>
            )}
            <Group justify="flex-end">
                <Button variant="default" onClick={onClose}>{t('cancel')}</Button>
                <Button onClick={apply} disabled={blocked}>{t('suRenumber.apply')}</Button>
            </Group>
        </Stack>
    );
}
