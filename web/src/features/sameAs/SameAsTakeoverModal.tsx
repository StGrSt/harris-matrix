/**
 * ÜBERNAHME BEIM GLEICHSETZEN (2026-10-08): beim Gleichsetzen fragt ein
 * Dialog, welche Relationen und Zuordnungen übernommen werden: die von
 * Knoten A, die von B oder beide zusammengeführt.
 *
 * Zeigt beide Seiten (die SU samt ihrer bisherigen Gleichgesetzten) und
 * wendet die Wahl über `addSameAsPairWithTakeover` an. Ein ungültiges Paar
 * (chronologisch verbunden, Gruppenphasen) wird VOR dem Dialog abgelehnt —
 * dafür sorgt der Aufrufer über `useSameAsTakeover().request`.
 */

import { Alert, Button, Group, Modal, SegmentedControl, Stack, Table, Text } from '@mantine/core';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { i18n } from '../../i18n';

import { useAppDispatch } from '../../state/hooks/redux';

import {
    previewSameAsTakeoverConflict,
    type SameAsSingleField,
    type SameAsTakeoverMode,
    type SameAsTakeoverPlan,
} from '../../state/thunks/sameAsThunks';
import type { ID } from '../../state/types/domain';

const fieldLabel = (f: SameAsSingleField): string => i18n.t(`structure:takeover.field.${f}`);

export interface SameAsRequest {
    a: ID;
    b: ID;
    plan: SameAsTakeoverPlan;
}

export function SameAsTakeoverModal({
    request,
    nameOf,
    onCancel,
    onApply,
}: {
    request: SameAsRequest | null;
    nameOf: (id: ID) => string;
    onCancel: () => void;
    onApply: (mode: SameAsTakeoverMode, choice: Partial<Record<SameAsSingleField, 'a' | 'b'>>) => void;
}) {
    const { t } = useTranslation(['structure', 'common']);
    return (
        <Modal opened={request !== null} onClose={onCancel} title={t('takeover.title')} centered size="lg">
            {request && (
                <TakeoverForm key={`${request.a}|${request.b}`} request={request} nameOf={nameOf} onCancel={onCancel} onApply={onApply} />
            )}
        </Modal>
    );
}

function TakeoverForm({
    request,
    nameOf,
    onCancel,
    onApply,
}: {
    request: SameAsRequest;
    nameOf: (id: ID) => string;
    onCancel: () => void;
    onApply: (mode: SameAsTakeoverMode, choice: Partial<Record<SameAsSingleField, 'a' | 'b'>>) => void;
}) {
    const { t } = useTranslation(['structure', 'common']);
    const { plan } = request;
    const label = (members: ID[]) => members.map(nameOf).join(' = ');
    const la = label(plan.a.members);
    const lb = label(plan.b.members);
    const [mode, setMode] = useState<SameAsTakeoverMode>('merge');
    const [choice, setChoice] = useState<Partial<Record<SameAsSingleField, 'a' | 'b'>>>({});
    /**
     * Datierung der vereinten Einheit gegen die Relationen beider Seiten
     * (2026-10-08) — je Wahl neu, ändert nichts am Store.
     */
    const dispatch = useAppDispatch();
    const periodConflict = useMemo(
        () => dispatch(previewSameAsTakeoverConflict(request.a, request.b, mode, choice)),
        [dispatch, request.a, request.b, mode, choice],
    );

    const rows = useMemo(() => {
        const cnt = (n: number) => (n === 0 ? '–' : String(n));
        const single = (f: SameAsSingleField) => [plan.a.single[f]?.label ?? '–', plan.b.single[f]?.label ?? '–'];
        return [
            [t('takeover.rows.edges'), cnt(plan.a.edges), cnt(plan.b.edges)],
            [t('takeover.rows.contemporaries'), cnt(plan.a.contemporaries), cnt(plan.b.contemporaries)],
            [t('takeover.rows.groups'), cnt(plan.a.groupIds.length), cnt(plan.b.groupIds.length)],
            [t('takeover.rows.groupPhases'), cnt(plan.a.groupPhaseIds.length), cnt(plan.b.groupPhaseIds.length)],
            ...(['period', 'type', 'younger', 'older'] as const).map(f => [fieldLabel(f), ...single(f)]),
        ];
    }, [plan, t]);

    return (
        <Stack gap="sm">
            <Table withTableBorder withColumnBorders striped fz="sm">
                <Table.Thead>
                    <Table.Tr>
                        <Table.Th />
                        <Table.Th>{la}</Table.Th>
                        <Table.Th>{lb}</Table.Th>
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                    {rows.map(([k, a, b]) => (
                        <Table.Tr key={k}>
                            <Table.Td fw={600}>{k}</Table.Td>
                            <Table.Td>{a}</Table.Td>
                            <Table.Td>{b}</Table.Td>
                        </Table.Tr>
                    ))}
                </Table.Tbody>
            </Table>

            <SegmentedControl
                fullWidth
                value={mode}
                onChange={v => setMode(v as SameAsTakeoverMode)}
                data={[
                    { value: 'a', label: t('takeover.from', { name: la }) },
                    { value: 'b', label: t('takeover.from', { name: lb }) },
                    { value: 'merge', label: t('takeover.merge') },
                ]}
            />
            <Text size="xs" c="dimmed">
                {mode === 'merge'
                    ? t('takeover.mergeText')
                    : t('takeover.sideText', { dropped: mode === 'a' ? lb : la, kept: mode === 'a' ? la : lb })}
            </Text>

            {mode === 'merge' && plan.conflicts.length > 0 && (
                <Alert color="orange" p="xs" title={t('takeover.conflictsTitle')}>
                    <Stack gap={6}>
                        {plan.conflicts.map(f => (
                            <Group key={f} justify="space-between" wrap="nowrap">
                                <Text size="sm">{fieldLabel(f)}</Text>
                                <SegmentedControl
                                    value={choice[f] ?? 'a'}
                                    onChange={v => setChoice(c => ({ ...c, [f]: v as 'a' | 'b' }))}
                                    data={[
                                        { value: 'a', label: plan.a.single[f]?.label ?? '–' },
                                        { value: 'b', label: plan.b.single[f]?.label ?? '–' },
                                    ]}
                                />
                            </Group>
                        ))}
                    </Stack>
                </Alert>
            )}

            {periodConflict && (
                <Alert color="red" p="xs" title={t('takeover.periodConflictTitle')}>
                    <Text size="sm">{periodConflict}</Text>
                    <Text size="xs" c="dimmed" mt={4}>
                        {t('takeover.periodConflictHint')}
                    </Text>
                </Alert>
            )}

            <Group justify="flex-end">
                <Button variant="default" onClick={onCancel}>{t('common:cancel')}</Button>
                <Button onClick={() => onApply(mode, choice)} disabled={periodConflict !== null}>{t('takeover.apply')}</Button>
            </Group>
        </Stack>
    );
}
