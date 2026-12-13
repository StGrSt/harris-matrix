import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Divider, FAB } from 'react-native-paper';

import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import { addPeriod, addSubPeriod, removePeriod, removeSubPeriod, selectAllPeriods, selectPeriodChronology, updatePeriod } from '@hma/state/slices/periodSlice';
import { applyPeriodLink, planPeriodLink, safePeriodStructureChange } from '@hma/state/thunks/periodLinkThunks';
import { describeRejectedAssignments, safeAddPeriodMembers, safeRemovePeriodMember } from '@hma/state/thunks/periodThunks';
import type { ID, Period } from '@hma/state/types/domain';
import { canAddSubPeriod } from '@hma/state/utils/periodTree';
import type { UnknownAction } from '@reduxjs/toolkit';
import { ConfirmDialog, TextDialog } from '../components/Dialogs';
import { ChoicePicker } from '../components/Pickers';
import { tm, tw } from '../core/i18n';
import { notify } from '../core/notify';
import { periodRemoveFailureText } from '../relations/messages';
import { selectSuIndex } from '../relations/suIndex';
import { COLOR_CHOICES, ColorPicker, EmptyHint, MembersEditor, StructureRow } from './common';

type Dialog =
    | { kind: 'new'; insertAt?: number }
    | { kind: 'position' }
    | { kind: 'rename'; period: Period }
    | { kind: 'color'; period: Period }
    | { kind: 'sub'; period: Period }
    | { kind: 'delete'; period: Period }
    | null;

/**
 * Perioden (Tab): Chronologie-Baum (`selectPeriodChronology`, Reihenfolge =
 * Slots der Web-App), je Periode Mitglieder (`safeAddPeriodMembers` prüft die
 * topologische Ordnung, Zeitgleich-Propagation), Phasen (`addSubPeriod`),
 * undatiert, Verknüpfung mit der nächsten Periode (`planPeriodLink`).
 * Struktur-Änderungen laufen über `safePeriodStructureChange`, das
 * Verknüpfungs-Verletzungen vorab abweist.
 */
export function PeriodsTab() {
    const dispatch = useAppDispatch();
    const periods = useAppSelector(selectAllPeriods);
    const chrono = useAppSelector(selectPeriodChronology);
    const { byId: suById } = useAppSelector(selectSuIndex);
    const [dialog, setDialog] = useState<Dialog>(null);
    const [expanded, setExpanded] = useState<ID | null>(null);

    const byId = useMemo(() => new Map(periods.map(p => [p.id, p] as const)), [periods]);
    const rows = useMemo(() => chrono.flat.map(n => ({ period: byId.get(n.id), depth: n.depth })).filter((r): r is { period: Period; depth: number } => !!r.period), [chrono, byId]);
    const nameOf = (id: ID) => suById.get(id)?.name ?? id;
    const names = (ids: ID[]) => ids.map(nameOf).join(', ');

    const structure = (action: UnknownAction) => {
        const r = dispatch(safePeriodStructureChange(action));
        if (!r.ok) notify(tm('notPossible'), r.message, 'error');
        else if (r.linkNote) notify(tm('tabPeriods'), r.linkNote, 'info');
    };
    const addMember = (p: Period, suId: ID) => {
        const r = dispatch(safeAddPeriodMembers(p.id, [suId]));
        if (r.rejected.length) notify(tw('relations:notify.periodFailedTitle'), describeRejectedAssignments(r.rejected, nameOf), 'error');
        else if (r.propagated.length || r.cascaded.length) notify(tm('dating'), tm('propagated', { list: names([...r.propagated, ...r.cascaded]) }), 'info');
    };
    const removeMemberOf = (p: Period, suId: ID) => {
        const r = dispatch(safeRemovePeriodMember(p.id, suId));
        if (!r.valid) notify(tw('relations:notify.periodRemoveFailedTitle'), periodRemoveFailureText(r), 'error');
        else if (r.propagated?.length) notify(tw('relations:notify.periodRemovedTitle'), tw('relations:notify.periodPartnersRemoved', { list: names(r.propagated) }), 'info');
    };
    const link = (p: Period) => {
        const plan = dispatch(planPeriodLink(p.id));
        if (!plan.ok) {
            notify(tm('notPossible'), plan.message, 'error');
            return;
        }
        const r = dispatch(applyPeriodLink(p.id, plan.enclosed));
        if (r.message) notify(tm('notPossible'), r.message, 'error');
        else if (plan.enclosed.length) notify(tm('linkNext'), `${tm('linkTakeover', { count: plan.enclosed.length })}${r.rejected.length ? ` ${tm('rejected', { list: names(r.rejected) })}` : ''}`, 'info');
    };

    const subChoices = (p: Period) => periods.filter(c => canAddSubPeriod(periods, p.id, c.id).ok).map(c => ({ id: c.id, label: c.name }));
    const positionChoices = [{ id: '0', label: tm('insertStart') }, ...periods.map((p, i) => ({ id: String(i + 1), label: tm('insertAfter', { name: p.name }) }))];

    return (
        <View style={{ flex: 1 }}>
            <ScrollView contentContainerStyle={{ paddingBottom: 96 }}>
                {rows.length === 0 ? <EmptyHint text={tw('common:none')} /> : null}
                {rows.map(({ period: p, depth }) => {
                    const parentId = chrono.parentOf.get(p.id);
                    const undated = chrono.undated.has(p.id);
                    const flags = [undated ? tm('undated') : '', p.linkedToNext ? tm('linkedNext') : ''].filter(Boolean).join(' · ');
                    return (
                        <View key={p.id}>
                            <StructureRow
                                title={p.name}
                                description={`${tm('membersCount', { count: p.members.length })}${flags ? ` · ${flags}` : ''}${p.description ? ` · ${p.description}` : ''}`}
                                color={undated ? '#b0b8c1' : p.color}
                                depth={depth}
                                expanded={expanded === p.id}
                                onToggle={() => setExpanded(expanded === p.id ? null : p.id)}
                                actions={[
                                    { label: tm('rename'), icon: 'pencil-outline', onPress: () => setDialog({ kind: 'rename', period: p }) },
                                    { label: tm('color'), icon: 'palette-outline', onPress: () => setDialog({ kind: 'color', period: p }) },
                                    { label: tm('addSubPeriod'), icon: 'file-tree-outline', onPress: () => setDialog({ kind: 'sub', period: p }), disabled: subChoices(p).length === 0 },
                                    { label: tm('detach'), icon: 'link-off', onPress: () => structure(removeSubPeriod({ parentId: parentId!, childId: p.id })), disabled: parentId === undefined },
                                    { label: p.undated ? tm('unsetUndated') : tm('setUndated'), icon: 'calendar-question', onPress: () => structure(updatePeriod({ id: p.id, changes: { undated: !p.undated } })) },
                                    p.linkedToNext
                                        ? { label: tm('unlink'), icon: 'link-variant-off', onPress: () => structure(updatePeriod({ id: p.id, changes: { linkedToNext: false } })) }
                                        : { label: tm('linkNext'), icon: 'link-variant', onPress: () => link(p), disabled: depth > 0 },
                                    { label: tm('delete'), icon: 'delete-outline', onPress: () => setDialog({ kind: 'delete', period: p }), destructive: true },
                                ]}
                            >
                                <MembersEditor memberIds={p.members} onAdd={id => addMember(p, id)} onRemove={id => removeMemberOf(p, id)} chipColor={p.color} />
                            </StructureRow>
                            <Divider />
                        </View>
                    );
                })}
            </ScrollView>
            <FAB icon="plus" label={tm('newPeriod')} style={{ position: 'absolute', right: 16, bottom: 16 }} onPress={() => setDialog(periods.length ? { kind: 'position' } : { kind: 'new' })} />

            {dialog?.kind === 'position' ? (
                <ChoicePicker visible title={tm('pickPosition')} choices={positionChoices} onDismiss={() => setDialog(null)} onPick={id => setDialog({ kind: 'new', insertAt: Number(id) })} />
            ) : null}
            {dialog?.kind === 'new' ? (
                <TextDialog
                    visible
                    title={tm('newPeriod')}
                    onDismiss={() => setDialog(null)}
                    onSubmit={name => {
                        structure(addPeriod({ name, color: COLOR_CHOICES[periods.length % COLOR_CHOICES.length].id, insertAt: dialog.insertAt }));
                        setDialog(null);
                    }}
                />
            ) : null}
            {dialog?.kind === 'rename' ? (
                <TextDialog visible title={tm('rename')} initial={dialog.period.name} onDismiss={() => setDialog(null)} onSubmit={name => { structure(updatePeriod({ id: dialog.period.id, changes: { name } })); setDialog(null); }} />
            ) : null}
            <ColorPicker visible={dialog?.kind === 'color'} onDismiss={() => setDialog(null)} onPick={hex => { if (dialog?.kind === 'color') structure(updatePeriod({ id: dialog.period.id, changes: { color: hex } })); setDialog(null); }} />
            {dialog?.kind === 'sub' ? (
                <ChoicePicker visible title={tm('pickSubPeriod')} choices={subChoices(dialog.period)} onDismiss={() => setDialog(null)} onPick={childId => { structure(addSubPeriod({ parentId: dialog.period.id, childId })); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'delete' ? (
                <ConfirmDialog visible destructive title={tm('confirmDelete')} text={tm('deletePeriodText', { name: dialog.period.name })} onDismiss={() => setDialog(null)} onConfirm={() => { structure(removePeriod(dialog.period.id)); setDialog(null); }} />
            ) : null}
        </View>
    );
}
