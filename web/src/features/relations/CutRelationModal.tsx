/**
 * RÜCKFRAGE BEIM SCHNEIDEN (2026-10-31: mit Warnung/Maßnahme, falls es
 * gleichgesetzte oder zeitgleiche gibt): eine gezeichnete Kante zwischen
 * zwei Einheiten kann aus MEHREREN Relationen bestehen (Gleichsetzungs-
 * Klasse: jedes Mitglied hat eigene Relationen), und zeitgleiche Partner
 * können dieselbe Relation tragen. Der Dialog listet beides zur Auswahl —
 * die direkten Relationen vorausgewählt, die der zeitgleichen Partner nicht.
 * Ohne Mehrdeutigkeit (eine Relation, keine Partner) fragt niemand.
 */

import { Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ID } from '../../state/types/domain';
import type { CutPlan } from './relationConflict';

export function CutRelationModal({
    plan,
    onClose,
    onConfirm,
}: {
    plan: CutPlan | null;
    onClose: () => void;
    onConfirm: (edgeIds: ID[]) => void;
}) {
    const { t } = useTranslation(['relations', 'common']);
    // Vorauswahl: direkte Relationen an, Partner-Relationen aus. Der Aufrufer
    // setzt je Plan einen neuen `key`, damit der Zustand frisch startet.
    const [selected, setSelected] = useState<Set<ID>>(() => new Set(plan?.direct.map(d => d.id) ?? []));
    if (!plan) return null;
    const toggle = (id: ID, on: boolean) =>
        setSelected(prev => {
            const next = new Set(prev);
            if (on) next.add(id);
            else next.delete(id);
            return next;
        });
    const list = (items: CutPlan['direct']) =>
        items.map(r => (
            <Checkbox
                key={r.id}
                label={r.label}
                checked={selected.has(r.id)}
                onChange={e => toggle(r.id, e.currentTarget.checked)}
            />
        ));
    return (
        <Modal opened onClose={onClose} title={t('conflict.cut.title')} size="md" centered>
            <Stack gap="sm">
                <Text size="sm">{t('conflict.cut.intro', { from: plan.fromLabel, to: plan.toLabel })}</Text>
                <Text size="xs" fw={600} c="dimmed">{t('conflict.cut.direct')}</Text>
                {plan.direct.length > 1 && <Text size="xs" c="dimmed">{t('conflict.cut.sameAsHint')}</Text>}
                <Stack gap={4}>{list(plan.direct)}</Stack>
                {plan.contemporary.length > 0 && (
                    <>
                        <Text size="xs" fw={600} c="dimmed" mt="xs">{t('conflict.cut.contemporary')}</Text>
                        <Text size="xs" c="dimmed">{t('conflict.cut.contemporaryHint')}</Text>
                        <Stack gap={4}>{list(plan.contemporary)}</Stack>
                    </>
                )}
                <Group justify="flex-end" mt="xs">
                    <Button variant="default" onClick={onClose}>{t('common:cancel')}</Button>
                    <Button color="red" disabled={selected.size === 0} onClick={() => onConfirm([...selected])}>
                        {t('conflict.cut.confirm', { count: selected.size })}
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
}
