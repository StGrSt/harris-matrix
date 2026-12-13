import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, Divider, FAB, IconButton, Text } from 'react-native-paper';

import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import {
    addGroup,
    addGroupPhase,
    addSubgroup,
    canAddSubgroup,
    removeGroup,
    removeGroupPhase,
    removeGroupPhaseContemporaryMember,
    removeGroupPhaseMember,
    removeMember,
    removeSubgroup,
    selectAllGroupPhases,
    selectAllGroups,
    selectGroupPhaseContemporary,
    updateGroup,
    updateGroupPhase,
} from '@hma/state/slices/groupSlice';
import { safeAddGroupPhaseContemporary, safeAddGroupPhaseMembers, safeMoveGroupPhase } from '@hma/state/thunks/groupPhaseThunks';
import { safeAddGroupMembers } from '@hma/state/thunks/groupThunks';
import type { Group, GroupPhase, ID } from '@hma/state/types/domain';
import { ConfirmDialog, TextDialog } from '../components/Dialogs';
import { ChoicePicker } from '../components/Pickers';
import { tm, tw } from '../core/i18n';
import { notify } from '../core/notify';
import { selectSuIndex } from '../relations/suIndex';
import { COLOR_CHOICES, ColorPicker, EmptyHint, MembersEditor, StructureRow } from './common';

type Dialog =
    | { kind: 'new' }
    | { kind: 'rename'; group: Group }
    | { kind: 'color'; group: Group }
    | { kind: 'subgroup'; group: Group }
    | { kind: 'delete'; group: Group }
    | { kind: 'newPhase'; group: Group }
    | { kind: 'renamePhase'; phase: GroupPhase }
    | { kind: 'deletePhase'; phase: GroupPhase }
    | { kind: 'phaseContemporary'; phase: GroupPhase }
    | null;

/** Alle SU-Ids einer Gruppe samt Untergruppen (transitiv). */
function effectiveMembers(byId: Map<ID, Group>, id: ID, seen = new Set<ID>()): ID[] {
    if (seen.has(id)) return [];
    seen.add(id);
    const g = byId.get(id);
    if (!g) return [];
    return [...g.members, ...(g.subgroupIds ?? []).flatMap(c => effectiveMembers(byId, c, seen))];
}

/**
 * Gruppen (Tab): Hierarchie wie der Gruppen-Editor der Web-App, je Gruppe
 * Mitglieder (Lücken-Kaskade über `safeAddGroupMembers`) und Gruppenphasen
 * (Folge jung → alt, `safeMoveGroupPhase`/`safeAddGroupPhaseMembers`/
 * `safeAddGroupPhaseContemporary` prüfen gegen die Chronologie).
 */
export function GroupsTab() {
    const dispatch = useAppDispatch();
    const groups = useAppSelector(selectAllGroups);
    const phases = useAppSelector(selectAllGroupPhases);
    const phaseContemporary = useAppSelector(selectGroupPhaseContemporary);
    const { byId: suById } = useAppSelector(selectSuIndex);
    const [dialog, setDialog] = useState<Dialog>(null);
    const [expanded, setExpanded] = useState<ID | null>(null);

    const byId = useMemo(() => new Map(groups.map(g => [g.id, g] as const)), [groups]);
    const parentOf = useMemo(() => {
        const m = new Map<ID, ID>();
        for (const g of groups) for (const c of g.subgroupIds ?? []) m.set(c, g.id);
        return m;
    }, [groups]);
    /** Zeilen in Baumreihenfolge mit Tiefe. */
    const rows = useMemo(() => {
        const out: { group: Group; depth: number }[] = [];
        const walk = (g: Group, depth: number, seen: Set<ID>) => {
            if (seen.has(g.id)) return;
            seen.add(g.id);
            out.push({ group: g, depth });
            for (const c of g.subgroupIds ?? []) {
                const child = byId.get(c);
                if (child) walk(child, depth + 1, seen);
            }
        };
        const seen = new Set<ID>();
        for (const g of groups) if (!parentOf.has(g.id)) walk(g, 0, seen);
        for (const g of groups) walk(g, 0, seen);
        return out;
    }, [groups, byId, parentOf]);

    const names = (ids: ID[]) => ids.map(id => suById.get(id)?.name ?? id).join(', ');
    const phaseName = (p: GroupPhase) => p.fullName ?? p.name;

    const addMember = (g: Group, suId: ID) => {
        const cascaded = dispatch(safeAddGroupMembers(g.id, [suId]));
        if (cascaded.length) notify(tm('groups'), tm('cascaded', { list: names(cascaded) }), 'info');
    };
    const addPhaseMember = (p: GroupPhase, suId: ID) => {
        const r = dispatch(safeAddGroupPhaseMembers(p.id, [suId]));
        if (r.rejected.length) notify(tm('notAdded'), r.rejected.map(x => `${suById.get(x.suId)?.name ?? x.suId}: ${x.message}`).join(' · '), 'error');
        else if (r.cascaded.length) notify(tm('phases'), tm('cascaded', { list: names(r.cascaded) }), 'info');
    };
    const movePhase = (p: GroupPhase, dir: 'up' | 'down') => {
        const conflict = dispatch(safeMoveGroupPhase(p.id, dir));
        if (conflict) notify(tm('notPossible'), conflict.message, 'error');
    };

    const subgroupChoices = (g: Group) => groups.filter(c => canAddSubgroup(groups, g.id, c.id)).map(c => ({ id: c.id, label: c.fullName ?? c.name }));
    const phaseChoices = (p: GroupPhase) =>
        phases.filter(o => o.groupId !== p.groupId).map(o => ({ id: o.id, label: phaseName(o), description: byId.get(o.groupId)?.name }));

    return (
        <View style={{ flex: 1 }}>
            <ScrollView contentContainerStyle={{ paddingBottom: 96 }}>
                {rows.length === 0 ? <EmptyHint text={tw('common:none')} /> : null}
                {rows.map(({ group: g, depth }) => {
                    const own = phases.filter(p => p.groupId === g.id);
                    const effective = effectiveMembers(byId, g.id);
                    return (
                        <View key={g.id}>
                            <StructureRow
                                title={g.fullName ?? g.name}
                                description={`${tm('membersCount', { count: effective.length })}${own.length ? ` · ${own.length} ${tm('phases')}` : ''}${g.description ? ` · ${g.description}` : ''}`}
                                color={g.color}
                                depth={depth}
                                expanded={expanded === g.id}
                                onToggle={() => setExpanded(expanded === g.id ? null : g.id)}
                                actions={[
                                    { label: tm('rename'), icon: 'pencil-outline', onPress: () => setDialog({ kind: 'rename', group: g }) },
                                    { label: tm('color'), icon: 'palette-outline', onPress: () => setDialog({ kind: 'color', group: g }) },
                                    { label: tm('addSubgroup'), icon: 'file-tree-outline', onPress: () => setDialog({ kind: 'subgroup', group: g }), disabled: subgroupChoices(g).length === 0 },
                                    { label: tm('detach'), icon: 'link-off', onPress: () => dispatch(removeSubgroup({ parentId: parentOf.get(g.id)!, childId: g.id })), disabled: !parentOf.has(g.id) },
                                    { label: tm('newPhase'), icon: 'layers-plus', onPress: () => setDialog({ kind: 'newPhase', group: g }) },
                                    { label: tm('delete'), icon: 'delete-outline', onPress: () => setDialog({ kind: 'delete', group: g }), destructive: true },
                                ]}
                            >
                                <MembersEditor memberIds={g.members} onAdd={id => addMember(g, id)} onRemove={id => dispatch(removeMember({ groupId: g.id, suId: id }))} chipColor={g.color} />
                                {own.length > 0 ? (
                                    <View style={{ marginTop: 10 }}>
                                        <Text variant="labelLarge">{tm('phases')}</Text>
                                        {own.map((p, i) => {
                                            const contemporaryWith = phaseContemporary
                                                .filter(c => c.a === p.id || c.b === p.id)
                                                .map(c => phases.find(o => o.id === (c.a === p.id ? c.b : c.a)))
                                                .filter((o): o is GroupPhase => !!o);
                                            return (
                                                <View key={p.id} style={{ marginTop: 6, padding: 8, borderRadius: 8, backgroundColor: '#f1f3f6' }}>
                                                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                                                        <Text variant="titleSmall" style={{ flex: 1 }}>{phaseName(p)}</Text>
                                                        <IconButton icon="arrow-up" size={18} disabled={i === 0} onPress={() => movePhase(p, 'up')} accessibilityLabel={tm('moveUp')} />
                                                        <IconButton icon="arrow-down" size={18} disabled={i === own.length - 1} onPress={() => movePhase(p, 'down')} accessibilityLabel={tm('moveDown')} />
                                                        <IconButton icon="pencil-outline" size={18} onPress={() => setDialog({ kind: 'renamePhase', phase: p })} accessibilityLabel={tm('rename')} />
                                                        <IconButton icon="approximately-equal" size={18} onPress={() => setDialog({ kind: 'phaseContemporary', phase: p })} accessibilityLabel={tm('phaseContemporary')} />
                                                        <IconButton icon="delete-outline" size={18} onPress={() => setDialog({ kind: 'deletePhase', phase: p })} accessibilityLabel={tm('delete')} />
                                                    </View>
                                                    <MembersEditor memberIds={p.members} candidates={effective} onAdd={id => addPhaseMember(p, id)} onRemove={id => dispatch(removeGroupPhaseMember({ phaseId: p.id, suId: id }))} />
                                                    {contemporaryWith.length > 0 ? (
                                                        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
                                                            <Text style={{ flex: 1, opacity: 0.7 }}>≈ {contemporaryWith.map(o => `${byId.get(o.groupId)?.name ?? ''} › ${phaseName(o)}`).join(', ')}</Text>
                                                            <Button compact onPress={() => dispatch(removeGroupPhaseContemporaryMember(p.id))}>{tm('clearValue')}</Button>
                                                        </View>
                                                    ) : null}
                                                </View>
                                            );
                                        })}
                                    </View>
                                ) : null}
                            </StructureRow>
                            <Divider />
                        </View>
                    );
                })}
            </ScrollView>
            <FAB icon="plus" label={tm('newGroup')} style={{ position: 'absolute', right: 16, bottom: 16 }} onPress={() => setDialog({ kind: 'new' })} />

            {dialog?.kind === 'new' ? (
                <TextDialog visible title={tm('newGroup')} onDismiss={() => setDialog(null)} onSubmit={name => { dispatch(addGroup({ name, color: COLOR_CHOICES[groups.length % COLOR_CHOICES.length].id })); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'rename' ? (
                <TextDialog visible title={tm('rename')} initial={dialog.group.fullName ?? dialog.group.name} onDismiss={() => setDialog(null)} onSubmit={name => { dispatch(updateGroup({ id: dialog.group.id, changes: { name, fullName: name } })); setDialog(null); }} />
            ) : null}
            <ColorPicker visible={dialog?.kind === 'color'} onDismiss={() => setDialog(null)} onPick={hex => { if (dialog?.kind === 'color') dispatch(updateGroup({ id: dialog.group.id, changes: { color: hex } })); setDialog(null); }} />
            {dialog?.kind === 'subgroup' ? (
                <ChoicePicker visible title={tm('pickSubgroup')} choices={subgroupChoices(dialog.group)} onDismiss={() => setDialog(null)} onPick={childId => { dispatch(addSubgroup({ parentId: dialog.group.id, childId })); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'delete' ? (
                <ConfirmDialog visible destructive title={tm('confirmDelete')} text={tm('deleteGroupText', { name: dialog.group.fullName ?? dialog.group.name })} onDismiss={() => setDialog(null)} onConfirm={() => { dispatch(removeGroup(dialog.group.id)); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'newPhase' ? (
                <TextDialog visible title={tm('newPhase')} onDismiss={() => setDialog(null)} onSubmit={name => { dispatch(addGroupPhase({ groupId: dialog.group.id, name })); setExpanded(dialog.group.id); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'renamePhase' ? (
                <TextDialog visible title={tm('rename')} initial={phaseName(dialog.phase)} onDismiss={() => setDialog(null)} onSubmit={name => { dispatch(updateGroupPhase({ id: dialog.phase.id, changes: { name } })); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'deletePhase' ? (
                <ConfirmDialog visible destructive title={tm('confirmDelete')} text={tm('deletePhaseText', { name: phaseName(dialog.phase) })} onDismiss={() => setDialog(null)} onConfirm={() => { dispatch(removeGroupPhase(dialog.phase.id)); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'phaseContemporary' ? (
                <ChoicePicker
                    visible
                    title={tm('pickPhase')}
                    choices={phaseChoices(dialog.phase)}
                    onDismiss={() => setDialog(null)}
                    onPick={other => {
                        const r = dispatch(safeAddGroupPhaseContemporary(dialog.phase.id, other));
                        if (!r.valid) notify(tm('notPossible'), r.message, 'error');
                        setDialog(null);
                    }}
                />
            ) : null}
        </View>
    );
}
