import {
    ActionIcon,
    Alert,
    Badge,
    Box,
    Button,
    Checkbox,
    ColorInput,
    ColorSwatch,
    Divider,
    Group,
    Menu,
    Modal,
    Select,
    Stack,
    Switch,
    Text,
    TextInput,
    Textarea,
    Tooltip,
    UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
    IconChevronDown,
    IconChevronUp,
    IconEqual,
    IconInfoCircle,
    IconPencil,
    IconPlus,
    IconTransform,
    IconTrash,
    IconX,
} from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { SuPicker, type SuPickOption } from '../../app/components/SuPicker';
import { SuChip } from '../../app/components/SuChip';
import { GROUP_COLORS, isHexColor } from '../../state/config/groupColors';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import {
    addGroupPhase,
    removeGroupPhase,
    removeGroupPhaseContemporaryMember,
    removeGroupPhaseMember,
    selectAllGroupPhases,
    selectAllGroups,
    selectGroupPhaseContemporary,
    updateGroupPhase,
} from '../../state/slices/groupSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import {
    checkGroupPhaseMember,
    convertPhasesToSubgroups,
    convertSubgroupsToPhases,
    planPhasesToSubgroups,
    planSubgroupsToPhases,
    safeAddGroupPhaseContemporary,
    safeAddGroupPhaseMembers,
    safeMoveGroupPhase,
} from '../../state/thunks/groupPhaseThunks';
import { GROUP_NAME_MAX_LEN, type Group as HmaGroup, type GroupPhase, type ID } from '../../state/types/domain';

/** Hinweis der Library (layer-engine 2.5.0): `GP.contemporary.drawn` ist immer false — Text `structure:gp.notDrawnHint`. */

type PhaseForm = {
    name: string;
    description: string;
    ownColor: boolean;
    color: string;
    visible: boolean;
};

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/**
 * GRUPPENPHASEN einer Gruppe im Gruppen-Editor (2026-10-02): anlegen,
 * umbenennen, Farbe, Folge (jung → alt), Mitglieder, Schalter „Im Graph
 * anzeigen" je Gruppenphase, Zeitgleichsetzung mit Gruppenphasen anderer
 * Gruppen. Jede Änderung, die der Chronologie widersprechen kann, läuft über
 * die Thunks in `groupPhaseThunks.ts` — sie lehnen mit Klartext ab.
 */
export function GroupPhasesSection({ group }: { group: HmaGroup }) {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const groups = useAppSelector(selectAllGroups);
    const allPhases = useAppSelector(selectAllGroupPhases);
    const pairs = useAppSelector(selectGroupPhaseContemporary);
    const allSus = useAppSelector(selectAllSus);

    const phases = useMemo(() => allPhases.filter(p => p.groupId === group.id), [allPhases, group.id]);
    const suName = useMemo(() => new Map(allSus.map(s => [s.id, s.name])), [allSus]);
    const groupById = useMemo(() => new Map(groups.map(g => [g.id, g])), [groups]);
    const phaseById = useMemo(() => new Map(allPhases.map(p => [p.id, p])), [allPhases]);

    /** SUs der Gruppe — direkt und über Untergruppen (nur sie können Mitglied werden). */
    const groupSus = useMemo(() => {
        const out = new Set<ID>();
        const seen = new Set<ID>();
        const stack = [group.id];
        while (stack.length > 0) {
            const gid = stack.pop()!;
            if (seen.has(gid)) continue;
            seen.add(gid);
            const g = groupById.get(gid);
            if (!g) continue;
            for (const m of g.members) out.add(m);
            stack.push(...(g.subgroupIds ?? []));
        }
        return out;
    }, [group.id, groupById]);

    /**
     * Untergruppen (alle Ebenen) mit ihren SUs — für „Untergruppe zuordnen"
     * je Gruppenphase (2026-11-07: auch Untergruppen als Ganzes einer
     * Gruppenphase zuordnen).
     */
    const descendantGroups = useMemo(() => {
        const out: { id: ID; name: string; suIds: ID[] }[] = [];
        const seen = new Set<ID>([group.id]);
        const stack = [...(group.subgroupIds ?? [])];
        while (stack.length > 0) {
            const gid = stack.pop()!;
            if (seen.has(gid)) continue;
            seen.add(gid);
            const g = groupById.get(gid);
            if (!g) continue;
            const suIds = new Set<ID>();
            const inner = [gid];
            const innerSeen = new Set<ID>();
            while (inner.length > 0) {
                const cur = inner.pop()!;
                if (innerSeen.has(cur)) continue;
                innerSeen.add(cur);
                const c = groupById.get(cur);
                if (!c) continue;
                for (const m of c.members) suIds.add(m);
                inner.push(...(c.subgroupIds ?? []));
            }
            out.push({ id: gid, name: g.name, suIds: [...suIds] });
            stack.push(...(g.subgroupIds ?? []));
        }
        return out.sort((a, b) => byName(a.name, b.name));
    }, [group.id, group.subgroupIds, groupById]);
    /** Direkte Untergruppen (Kandidaten der Umwandlung in Gruppenphasen). */
    const directSubgroups = useMemo(
        () => (group.subgroupIds ?? [])
            .map(id => groupById.get(id))
            .filter((g): g is HmaGroup => Boolean(g))
            .sort((a, b) => byName(a.name, b.name)),
        [group.subgroupIds, groupById],
    );

    /** SU → Gruppenphase (projektweit höchstens eine). */
    const phaseOfSu = useMemo(() => {
        const m = new Map<ID, GroupPhase>();
        for (const p of allPhases) for (const su of p.members) m.set(su, p);
        return m;
    }, [allPhases]);

    const phaseLabel = (p: GroupPhase) => `${groupById.get(p.groupId)?.name ?? '?'} · ${p.name}`;

    const [newName, setNewName] = useState('');
    const [editId, setEditId] = useState<ID | null>(null);
    const [form, setForm] = useState<PhaseForm | null>(null);
    const [zgPhaseId, setZgPhaseId] = useState<ID | null>(null);
    const [zgTarget, setZgTarget] = useState<string | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<GroupPhase | null>(null);
    /** Umwandlungs-Dialog: null = zu, sonst die gewählten Untergruppen. */
    const [convertSel, setConvertSel] = useState<Set<ID> | null>(null);
    /** Rückumwandlungs-Dialog (Gruppenphasen → Untergruppen, 2026-11-10): null = zu, sonst die gewählten Gruppenphasen. */
    const [revertSel, setRevertSel] = useState<Set<ID> | null>(null);

    const framed = group.visible !== false && (group.display ?? 'FRAME') === 'FRAME';

    function createPhase() {
        const name = newName.trim();
        if (!name) return;
        dispatch(addGroupPhase({ groupId: group.id, name }));
        setNewName('');
    }

    function openEdit(p: GroupPhase) {
        setEditId(p.id);
        setForm({
            name: p.name,
            description: p.description ?? '',
            ownColor: p.color !== undefined,
            color: p.color ?? group.color,
            visible: p.visible !== false,
        });
    }

    function saveEdit() {
        if (!editId || !form || !form.name.trim()) return;
        if (form.ownColor && !isHexColor(form.color)) return;
        dispatch(updateGroupPhase({
            id: editId,
            changes: {
                name: form.name,
                description: form.description,
                color: form.ownColor ? form.color : undefined,
                visible: form.visible,
            },
        }));
        setEditId(null);
        setForm(null);
    }

    function move(p: GroupPhase, direction: 'up' | 'down') {
        const conflict = dispatch(safeMoveGroupPhase(p.id, direction));
        if (conflict) {
            notifications.show({ color: 'red', title: t('gp.moveFailed'), message: conflict.message, autoClose: 12000 });
        }
    }

    /** Zuordnung von SUs (SU-Picker 2026-11-06, ganze Untergruppe 2026-11-07); meldet Mitnahme und Ablehnung. */
    function assignSus(phaseId: ID, suIds: ID[]) {
        const outcome = dispatch(safeAddGroupPhaseMembers(phaseId, suIds));
        const names = (ids: ID[]) => ids.map(id => suName.get(id) ?? id).sort(byName).join(', ');
        if (suIds.length > 1 && outcome.added.length > 0) {
            notifications.show({ message: t('gp.assignedCount', { count: outcome.added.length }) });
        }
        if (outcome.cascaded.length > 0) {
            notifications.show({
                message: t('gp.cascaded', { count: outcome.cascaded.length, names: names(outcome.cascaded) }),
            });
        }
        if (outcome.rejected.length > 0) {
            notifications.show({
                color: 'red',
                title: t('gp.rejected', { count: outcome.rejected.length }),
                message: outcome.rejected.map(r => `${suName.get(r.suId) ?? r.suId}: ${r.message}`).join(' · '),
                autoClose: 15000,
            });
        }
    }

    /**
     * SU-Picker je Gruppenphase: zur Wahl stehen die SUs der Gruppe (auch aus
     * Untergruppen). Mitglied, Prüfung lehnt ab, in anderer Gruppenphase, frei.
     */
    function phasePickerOptions(p: GroupPhase): SuPickOption[] {
        const memberSet = new Set(p.members);
        return allSus
            .filter(s => groupSus.has(s.id))
            .sort((a, b) => byName(a.name, b.name))
            .map((su): SuPickOption => {
                if (memberSet.has(su.id)) return { id: su.id, label: su.name, status: 'member' };
                const blocked = dispatch(checkGroupPhaseMember(p.id, su.id));
                if (blocked) return { id: su.id, label: su.name, status: 'blocked', hint: blocked };
                const cur = phaseOfSu.get(su.id);
                if (cur) {
                    return { id: su.id, label: su.name, status: 'elsewhere', hint: t('gp.currently', { name: cur.groupId === group.id ? cur.name : phaseLabel(cur) }) };
                }
                return { id: su.id, label: su.name, status: 'free' };
            });
    }

    function pickSu(p: GroupPhase, opt: SuPickOption) {
        if (opt.status === 'member') { dispatch(removeGroupPhaseMember({ phaseId: p.id, suId: opt.id })); return; }
        assignSus(p.id, [opt.id]);
    }

    /** Umwandlung ausführen (Plan wird im Thunk erneut geprüft). */
    function runConvert() {
        if (!convertSel || convertSel.size === 0) return;
        const plan = dispatch(convertSubgroupsToPhases(group.id, [...convertSel]));
        if (plan.conflict) {
            notifications.show({ color: 'red', title: t('gp.convertConflictTitle'), message: plan.conflict, autoClose: 15000 });
            return;
        }
        setConvertSel(null);
        notifications.show({ message: t('gp.convertDone', { count: plan.ordered.length }) });
    }
    const convertPlan = convertSel && convertSel.size > 0
        ? dispatch(planSubgroupsToPhases(group.id, [...convertSel]))
        : null;

    /** Rückumwandlung Gruppenphasen → Untergruppen („Objekte"). */
    function runRevert() {
        if (!revertSel || revertSel.size === 0) return;
        const done = dispatch(convertPhasesToSubgroups(group.id, phases.filter(p => revertSel.has(p.id)).map(p => p.id)));
        setRevertSel(null);
        const pairs = done.reduce((n, i) => n + i.pairs, 0);
        notifications.show({
            message: t('gp.revertDone', { count: done.length }) + (pairs > 0 ? ' ' + t('gp.revertPairsLost', { count: pairs }) : ''),
        });
    }
    const revertPlan = revertSel ? dispatch(planPhasesToSubgroups(group.id, phases.map(p => p.id))) : null;

    function confirmZg() {
        if (!zgPhaseId || !zgTarget) return;
        const result = dispatch(safeAddGroupPhaseContemporary(zgPhaseId, zgTarget));
        if (!result.valid) {
            notifications.show({ color: 'red', title: t('gp.zgFailed'), message: result.message, autoClose: 12000 });
            return;
        }
        setZgPhaseId(null);
        setZgTarget(null);
        notifications.show({
            color: 'blue',
            title: t('gp.zgDone'),
            message: t('gp.zgDoneText'),
        });
    }

    const zgPhase = zgPhaseId ? phaseById.get(zgPhaseId) : undefined;
    const zgPartnersOf = (id: ID): GroupPhase[] =>
        pairs
            .filter(p => p.a === id || p.b === id)
            .map(p => phaseById.get(p.a === id ? p.b : p.a))
            .filter((p): p is GroupPhase => Boolean(p));
    const zgOptions = zgPhase
        ? allPhases
            .filter(p => p.groupId !== zgPhase.groupId && !zgPartnersOf(zgPhase.id).some(x => x.id === p.id))
            .map(p => ({ value: p.id, label: phaseLabel(p) }))
        : [];
    const anyZg = phases.some(p => zgPartnersOf(p.id).length > 0);

    return (
        <Stack gap="xs" mt="md">
            <Divider
                label={phases.length > 0 ? t('gp.dividerCount', { count: phases.length }) : t('gp.divider')}
                labelPosition="left"
            />
            {!framed && phases.length > 0 && (
                <Text size="xs" c="orange">
                    {t('gp.notFramed')}
                </Text>
            )}
            {phases.length === 0 && (
                <Text size="sm" c="dimmed" fs="italic">
                    {t('gp.empty')}
                </Text>
            )}

            {phases.map((p, i) => {
                const hidden = p.visible === false;
                const partners = zgPartnersOf(p.id);
                const members = p.members
                    .map(id => ({ id, name: suName.get(id) ?? id }))
                    .sort((a, b) => byName(a.name, b.name));
                return (
                    <Box
                        key={p.id}
                        p="xs"
                        style={{
                            border: `1px dashed ${p.color ?? group.color}`,
                            borderRadius: 'var(--mantine-radius-sm)',
                        }}
                    >
                        <Group justify="space-between" wrap="nowrap" gap="xs">
                            <Group wrap="nowrap" gap="xs" style={{ minWidth: 0 }}>
                                <ColorSwatch color={p.color ?? group.color} size={12} />
                                <Text size="sm" fw={600} c={hidden ? 'dimmed' : undefined} truncate>{p.name}</Text>
                                <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                                    {t('gp.suCount', { count: p.members.length })}
                                </Text>
                            </Group>
                            <Group gap={2} wrap="nowrap">
                                <Tooltip label={hidden ? t('gp.bandHidden') : t('gp.bandShown')}>
                                    <Switch
                                        checked={!hidden}
                                        onChange={e => dispatch(updateGroupPhase({ id: p.id, changes: { visible: e.currentTarget.checked } }))}
                                        aria-label={t('gp.showInGraphAria', { name: p.name })}
                                    />
                                </Tooltip>
                                <ActionIcon variant="subtle" size="sm" disabled={i === 0} onClick={() => move(p, 'up')} aria-label={t('gp.moveUp')}>
                                    <IconChevronUp size={14} />
                                </ActionIcon>
                                <ActionIcon variant="subtle" size="sm" disabled={i === phases.length - 1} onClick={() => move(p, 'down')} aria-label={t('gp.moveDown')}>
                                    <IconChevronDown size={14} />
                                </ActionIcon>
                                <ActionIcon variant="subtle" size="sm" onClick={() => openEdit(p)} aria-label={t('gp.edit')}>
                                    <IconPencil size={14} />
                                </ActionIcon>
                                {/* Einzelne Gruppenphase → Untergruppe (2026-11-10): öffnet den Rückweg-Dialog nur mit dieser Phase. */}
                                <Tooltip label={t('gp.revertOne')}>
                                    <ActionIcon variant="subtle" size="sm" onClick={() => setRevertSel(new Set([p.id]))} aria-label={t('gp.revertOne')}>
                                        <IconTransform size={14} />
                                    </ActionIcon>
                                </Tooltip>
                                <ActionIcon variant="subtle" size="sm" color="red" onClick={() => setDeleteTarget(p)} aria-label={t('gp.delete')}>
                                    <IconTrash size={14} />
                                </ActionIcon>
                            </Group>
                        </Group>
                        {p.description && <Text size="xs" c="dimmed" mt={2}>{p.description}</Text>}

                        <Group gap={4} mt={6}>
                            {members.length === 0 && <Text size="xs" c="dimmed" fs="italic">{t('gp.noMembers')}</Text>}
                            {members.map(m => (
                                <SuChip
                                    key={m.id}
                                    label={m.name}
                                    color={p.color ?? group.color}
                                    onRemove={() => dispatch(removeGroupPhaseMember({ phaseId: p.id, suId: m.id }))}
                                />
                            ))}
                        </Group>

                        {partners.length > 0 && (
                            <Group gap={4} mt={6}>
                                <Text size="xs" c="dimmed">{t('gp.contemporaryWith')}</Text>
                                {partners.map(o => (
                                    <Badge key={o.id} variant="outline" size="sm" style={{ textTransform: 'none' }}>
                                        {phaseLabel(o)}
                                    </Badge>
                                ))}
                                <Tooltip label={t('gp.removeZgTooltip')}>
                                    <ActionIcon
                                        variant="subtle"
                                        size="sm"
                                        color="red"
                                        onClick={() => dispatch(removeGroupPhaseContemporaryMember(p.id))}
                                        aria-label={t('gp.removeZg')}
                                    >
                                        <IconX size={12} />
                                    </ActionIcon>
                                </Tooltip>
                            </Group>
                        )}

                        <Group gap="xs" mt={8}>
                            <SuPicker
                                size="compact-xs"
                                label={t('gp.assignSus')}
                                disabled={groupSus.size === 0}
                                buildOptions={() => phasePickerOptions(p)}
                                onPick={opt => pickSu(p, opt)}
                            />
                            {descendantGroups.length > 0 && (
                                <Menu shadow="md" position="bottom-start" withinPortal>
                                    <Menu.Target>
                                        <Button variant="default" size="compact-xs" leftSection={<IconPlus size={12} />}>
                                            {t('gp.assignSubgroup')}
                                        </Button>
                                    </Menu.Target>
                                    <Menu.Dropdown>
                                        {descendantGroups.map(sg => {
                                            const memberSet = new Set(p.members);
                                            const open = sg.suIds.filter(id => !memberSet.has(id));
                                            return (
                                                <Menu.Item
                                                    key={sg.id}
                                                    disabled={open.length === 0}
                                                    leftSection={<ColorSwatch color={groupById.get(sg.id)?.color ?? group.color} size={10} />}
                                                    onClick={() => assignSus(p.id, open)}
                                                >
                                                    {t('gp.assignSubgroupItem', { name: sg.name, count: sg.suIds.length })}
                                                    {open.length === 0 ? ` — ${t('gp.assignSubgroupAll')}` : ''}
                                                </Menu.Item>
                                            );
                                        })}
                                    </Menu.Dropdown>
                                </Menu>
                            )}
                            <Button
                                variant="default"
                                size="compact-xs"
                                leftSection={<IconEqual size={12} />}
                                onClick={() => { setZgTarget(null); setZgPhaseId(p.id); }}
                            >
                                {t('gp.setZg')}
                            </Button>
                        </Group>
                    </Box>
                );
            })}

            {anyZg && (
                <Alert variant="light" color="blue" p="xs" icon={<IconInfoCircle size={16} />}>
                    <Text size="xs">{t('gp.notDrawnHint')}</Text>
                </Alert>
            )}

            <Group gap="xs" align="flex-end">
                <TextInput
                    style={{ flex: 1 }}
                    placeholder={t('gp.newName')}
                    aria-label={t('gp.newName')}
                    maxLength={GROUP_NAME_MAX_LEN}
                    value={newName}
                    onChange={e => setNewName(e.currentTarget.value)}
                    onKeyDown={e => { if (e.key === 'Enter') createPhase(); }}
                />
                <Button variant="default" leftSection={<IconPlus size={12} />} onClick={createPhase} disabled={!newName.trim()}>
                    {t('gp.addButton')}
                </Button>
            </Group>
            {phases.length > 0 && (
                <Text size="xs" c="dimmed">
                    {t('gp.newHint')}
                </Text>
            )}
            {/* UNTERGRUPPEN → GRUPPENPHASEN (2026-11-07: Datensatz mit
                Obergruppe + Untergruppen, wo Gruppenphasen gemeint waren). */}
            <Group gap="xs">
                {directSubgroups.length > 0 && (
                    <Button
                        variant="default"
                        leftSection={<IconTransform size={12} />}
                        onClick={() => setConvertSel(new Set(directSubgroups.map(g => g.id)))}
                    >
                        {t('gp.convertButton')}
                    </Button>
                )}
                {/* GRUPPENPHASEN → UNTERGRUPPEN (2026-11-10: Rückweg der Umwandlung). */}
                {phases.length > 0 && (
                    <Button
                        variant="default"
                        leftSection={<IconTransform size={12} />}
                        onClick={() => setRevertSel(new Set(phases.map(p => p.id)))}
                    >
                        {t('gp.revertButton')}
                    </Button>
                )}
            </Group>

            <Modal
                opened={revertSel !== null}
                onClose={() => setRevertSel(null)}
                title={t('gp.revertTitle', { name: group.name })}
                centered
            >
                {revertSel && revertPlan && (
                    <Stack gap="sm">
                        <Text size="xs" c="dimmed">{t('gp.revertHint')}</Text>
                        <Group gap="xs">
                            <Button size="compact-xs" variant="subtle" onClick={() => setRevertSel(new Set(phases.map(p => p.id)))}>
                                {t('gp.convertSelectAll')}
                            </Button>
                            <Button size="compact-xs" variant="subtle" onClick={() => setRevertSel(new Set())}>
                                {t('gp.convertSelectNone')}
                            </Button>
                        </Group>
                        <Stack gap={4}>
                            {revertPlan.map(item => {
                                const notes: string[] = [];
                                if (item.wholeSubgroups.length > 0) notes.push(t('gp.revertSubgroups', { names: item.wholeSubgroups.join(', ') }));
                                if (item.kept > 0) notes.push(t('gp.revertKept', { count: item.kept }));
                                if (item.pairs > 0) notes.push(t('gp.revertPairs', { count: item.pairs }));
                                return (
                                    <Checkbox
                                        key={item.phaseId}
                                        checked={revertSel.has(item.phaseId)}
                                        onChange={e => {
                                            const on = e.currentTarget.checked;
                                            setRevertSel(prev => {
                                                const next = new Set(prev);
                                                if (on) next.add(item.phaseId); else next.delete(item.phaseId);
                                                return next;
                                            });
                                        }}
                                        label={
                                            <Group gap={6} wrap="nowrap">
                                                <ColorSwatch color={item.color} size={10} />
                                                <Text size="sm">{item.name}</Text>
                                                <Text size="xs" c="dimmed">{t('gp.convertMemberCount', { count: item.direct })}</Text>
                                            </Group>
                                        }
                                        description={notes.length > 0 ? notes.join(' · ') : undefined}
                                    />
                                );
                            })}
                        </Stack>
                        <Group justify="flex-end">
                            <Button variant="default" onClick={() => setRevertSel(null)}>{t('common:cancel')}</Button>
                            <Button onClick={runRevert} disabled={revertSel.size === 0}>
                                {t('gp.revertConfirm', { count: revertSel.size })}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            <Modal
                opened={convertSel !== null}
                onClose={() => setConvertSel(null)}
                title={t('gp.convertTitle', { name: group.name })}
                centered
            >
                {convertSel && (
                    <Stack gap="sm">
                        <Text size="xs" c="dimmed">{t('gp.convertHint')}</Text>
                        <Group gap="xs">
                            <Button size="compact-xs" variant="subtle" onClick={() => setConvertSel(new Set(directSubgroups.map(g => g.id)))}>
                                {t('gp.convertSelectAll')}
                            </Button>
                            <Button size="compact-xs" variant="subtle" onClick={() => setConvertSel(new Set())}>
                                {t('gp.convertSelectNone')}
                            </Button>
                        </Group>
                        <Stack gap={4}>
                            {directSubgroups.map(sg => {
                                const rejected = convertPlan?.rejected.find(r => r.groupId === sg.id);
                                const count = descendantGroups.find(d => d.id === sg.id)?.suIds.length ?? sg.members.length;
                                return (
                                    <Checkbox
                                        key={sg.id}
                                        checked={convertSel.has(sg.id)}
                                        onChange={e => {
                                            const on = e.currentTarget.checked;
                                            setConvertSel(prev => {
                                                const next = new Set(prev);
                                                if (on) next.add(sg.id); else next.delete(sg.id);
                                                return next;
                                            });
                                        }}
                                        label={
                                            <Group gap={6} wrap="nowrap">
                                                <ColorSwatch color={sg.color} size={10} />
                                                <Text size="sm">{sg.name}</Text>
                                                <Text size="xs" c="dimmed">{t('gp.convertMemberCount', { count })}</Text>
                                            </Group>
                                        }
                                        description={rejected ? rejected.message : undefined}
                                        error={rejected ? true : undefined}
                                    />
                                );
                            })}
                        </Stack>
                        {convertPlan && convertPlan.ordered.length > 0 && !convertPlan.conflict && (
                            <Box>
                                <Text size="xs" c="dimmed" fw={600}>{t('gp.convertOrderTitle')}</Text>
                                <Text size="sm">{convertPlan.ordered.map(o => o.name).join(' → ')}</Text>
                            </Box>
                        )}
                        {convertPlan?.conflict && (
                            <Alert variant="light" color="red" p="xs" title={t('gp.convertConflictTitle')}>
                                <Text size="xs">{convertPlan.conflict}</Text>
                            </Alert>
                        )}
                        <Group justify="flex-end">
                            <Button variant="default" onClick={() => setConvertSel(null)}>{t('common:cancel')}</Button>
                            <Button
                                onClick={runConvert}
                                disabled={!convertPlan || convertPlan.ordered.length === 0 || !!convertPlan.conflict}
                            >
                                {t('gp.convertConfirm', { count: convertPlan?.ordered.length ?? 0 })}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            {/* Bearbeiten */}
            <Modal opened={editId !== null && form !== null} onClose={() => { setEditId(null); setForm(null); }} title={t('gp.edit')} centered>
                {form && (
                    <Stack>
                        <TextInput
                            label={t('common:name')}
                            value={form.name}
                            onChange={e => { const v = e.currentTarget.value; setForm(f => f && { ...f, name: v }); }}
                            maxLength={GROUP_NAME_MAX_LEN}
                            description={t('gp.maxChars', { max: GROUP_NAME_MAX_LEN })}
                            data-autofocus
                        />
                        <Textarea
                            label={t('common:description')}
                            description={t('gp.optional')}
                            value={form.description}
                            onChange={e => { const v = e.currentTarget.value; setForm(f => f && { ...f, description: v }); }}
                            autosize
                            minRows={2}
                        />
                        <Switch
                            label={t('gp.ownColor')}
                            description={t('gp.ownColorHint')}
                            checked={form.ownColor}
                            onChange={e => { const c = e.currentTarget.checked; setForm(f => f && { ...f, ownColor: c }); }}
                        />
                        {form.ownColor && (
                            <Stack gap={4}>
                                <Group gap="xs">
                                    {GROUP_COLORS.map(c => (
                                        <UnstyledButton
                                            key={c}
                                            onClick={() => setForm(f => f && { ...f, color: c })}
                                            aria-label={t('color.swatch', { color: c })}
                                            style={{
                                                width: 28,
                                                height: 28,
                                                borderRadius: 14,
                                                background: c,
                                                border: form.color === c
                                                    ? '2px solid var(--mantine-color-text)'
                                                    : '2px solid transparent',
                                            }}
                                        />
                                    ))}
                                </Group>
                                <ColorInput
                                    placeholder={t('color.custom')}
                                    format="hex"
                                    value={form.color}
                                    onChange={v => setForm(f => f && { ...f, color: v })}
                                    error={isHexColor(form.color) ? undefined : t('color.invalid')}
                                    aria-label={t('color.custom')}
                                />
                            </Stack>
                        )}
                        <Switch
                            label={t('gp.showInGraph')}
                            description={t('gp.showInGraphHint')}
                            checked={form.visible}
                            onChange={e => { const c = e.currentTarget.checked; setForm(f => f && { ...f, visible: c }); }}
                        />
                        <Group justify="flex-end" mt="sm">
                            <Button variant="default" onClick={() => { setEditId(null); setForm(null); }}>{t('common:cancel')}</Button>
                            <Button onClick={saveEdit} disabled={!form.name.trim() || (form.ownColor && !isHexColor(form.color))}>
                                {t('common:save')}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            {/* Zeitgleich setzen */}
            <Modal
                opened={zgPhaseId !== null}
                onClose={() => setZgPhaseId(null)}
                title={t('gp.zgTitle', { name: zgPhase ? phaseLabel(zgPhase) : '' })}
                centered
            >
                <Stack>
                    <Alert variant="light" color="blue" icon={<IconInfoCircle size={16} />}>
                        {t('gp.notDrawnHint')}
                    </Alert>
                    <Select
                        label={t('gp.zgLabel')}
                        placeholder={zgOptions.length === 0 ? t('gp.zgNone') : t('gp.zgPlaceholder')}
                        data={zgOptions}
                        value={zgTarget}
                        onChange={setZgTarget}
                        searchable
                        disabled={zgOptions.length === 0}
                        nothingFoundMessage={t('gp.nothingFound')}
                    />
                    <Text size="xs" c="dimmed">
                        {t('gp.zgRule')}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setZgPhaseId(null)}>{t('common:cancel')}</Button>
                        <Button onClick={confirmZg} disabled={!zgTarget}>{t('gp.setZg')}</Button>
                    </Group>
                </Stack>
            </Modal>

            {/* Löschen */}
            <Modal opened={deleteTarget !== null} onClose={() => setDeleteTarget(null)} title={t('gp.delete')} centered size="sm">
                <Stack>
                    <Text>
                        <Trans t={t} i18nKey="gp.deleteConfirm" values={{ name: deleteTarget?.name ?? '' }} components={{ b: <Text component="span" fw={600} /> }} />
                    </Text>
                    <Text size="sm" c="dimmed">
                        {t('gp.deleteHint')}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setDeleteTarget(null)}>{t('common:cancel')}</Button>
                        <Button
                            color="red"
                            onClick={() => {
                                if (deleteTarget) dispatch(removeGroupPhase(deleteTarget.id));
                                setDeleteTarget(null);
                            }}
                        >
                            {t('common:delete')}
                        </Button>
                    </Group>
                </Stack>
            </Modal>
        </Stack>
    );
}
