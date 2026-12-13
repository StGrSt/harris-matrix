import {
    ActionIcon,
    Badge,
    Box,
    Button,
    Card,
    Checkbox,
    Collapse,
    ColorInput,
    ColorSwatch,
    Divider,
    Group,
    Modal,
    Popover,
    ScrollArea,
    SegmentedControl,
    Stack,
    Switch,
    Text,
    TextInput,
    Textarea,
    ThemeIcon,
    UnstyledButton,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
    IconChevronDown,
    IconChevronUp,
    IconCornerDownRight,
    IconEye,
    IconEyeOff,
    IconPalette,
    IconPencil,
    IconPlus,
    IconTrash,
    IconBoxMultiple,
    IconX,
} from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { flashEditorSection, useEditorFocus } from '../../app/editorModal';

import { PageHeader } from '../../app/components/PageHeader';
import { ShowInGraphMenu, type ShowInGraphTarget } from '../../app/components/ShowInGraphMenu';
import { SuChip } from '../../app/components/SuChip';
import { SuPicker, type SuPickOption } from '../../app/components/SuPicker';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { GROUP_COLORS, isHexColor } from '../../state/config/groupColors';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { planGroupMembers, safeAddGroupMembers } from '../../state/thunks/groupThunks';
import { GroupAssignConfirmModal, type AssignConfirmData } from './GroupAssignConfirmModal';
import { GroupPhasesSection } from './GroupPhasesSection';
import {
    addGroup,
    addSubgroup,
    canAddSubgroup,
    removeGroup,
    removeMember,
    removeSubgroup,
    selectAllGroupPhases,
    selectAllGroups,
    setAllColors,
    setAllVisible,
    updateGroup,
} from '../../state/slices/groupSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { GROUP_NAME_MAX_LEN, clampGroupName, type Group as HmaGroup, type ID } from '../../state/types/domain';

type FormState = {
    name: string;
    description: string;
    color: string;
    visible: boolean;
    display: 'FRAME' | 'NODE_BORDER';
    /** Virtuelle Gruppe (2026-11-06): nur Anordnung, s. domain.ts › Group.virtual. */
    virtual: boolean;
    /** Voller Gruppenname; `name` ist der Anzeigename (≤ GROUP_NAME_MAX_LEN). */
    fullName: string;
    /** Anzeigename von Hand gesetzt — folgt dann nicht mehr dem vollen Namen. */
    nameTouched: boolean;
};

const EMPTY_FORM: FormState = {
    name: '',
    fullName: '',
    nameTouched: false,
    description: '',
    color: GROUP_COLORS[0],
    visible: true,
    display: 'FRAME',
    virtual: false,
};

/** Natürliche Sortierung: alphabetisch, Zahlen aufsteigend („Obj. 2" vor „Obj. 10"). */
const compareNames = (a: string, b: string) => a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' });

export default function GroupsPage() {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const groups = useAppSelector(selectAllGroups);
    const allSus = useAppSelector(selectAllSus);
    /** Kandidaten des SU-Pickers, natürlich sortiert. */
    const sortedSus = useMemo(() => [...allSus].sort((a, b) => compareNames(a.name, b.name)), [allSus]);
    /** SU → Namen der Gruppen, in denen sie direkt Mitglied ist (SU-Picker: gelb = auch anderswo). */
    const groupsOfSu = useMemo(() => {
        const m = new Map<ID, string[]>();
        for (const g of groups) for (const id of g.members) (m.get(id) ?? m.set(id, []).get(id)!).push(g.name);
        return m;
    }, [groups]);
    const allPeriods = useAppSelector(selectAllPeriods);
    const groupPhases = useAppSelector(selectAllGroupPhases);
    const phaseCountByGroup = useMemo(() => {
        const m = new Map<ID, number>();
        for (const p of groupPhases) m.set(p.groupId, (m.get(p.groupId) ?? 0) + 1);
        return m;
    }, [groupPhases]);

    const [formOpened, { open: openForm, close: closeForm }] = useDisclosure(false);
    const [editingId, setEditingId] = useState<ID | null>(null);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);

    // GEWÜNSCHTE GRUPPE (`openEditor('groups', id)`, z. B. Graph-Kontextmenü „Gehe zu
    // Gruppen-Editor"; 2026-12-01 Editor als Dialog, vorher ?group= in der URL):
    // Karte aufklappen, hinscrollen, kurz hervorheben — je Wunsch einmal (`seq`).
    const editorFocus = useEditorFocus('groups');
    const navigate = useNavigate();
    const [expandedId, setExpandedId] = useState<ID | null>(editorFocus.focus);
    const [focusSeq, setFocusSeq] = useState(editorFocus.seq);
    if (focusSeq !== editorFocus.seq) {
        setFocusSeq(editorFocus.seq);
        if (editorFocus.focus) setExpandedId(editorFocus.focus);
    }
    useEffect(() => {
        if (!editorFocus.focus) return;
        return flashEditorSection(`[data-group-card="${CSS.escape(editorFocus.focus)}"]`);
    }, [editorFocus.focus, editorFocus.seq]);

    const [subgroupPickerGroupId, setSubgroupPickerGroupId] = useState<ID | null>(null);
    // Untergruppen-Picker: Mehrfach-Auswahl + Neuanlage (2026-07-26).
    const [selectedSubgroupIds, setSelectedSubgroupIds] = useState<Set<ID>>(new Set());
    const [newSubgroupName, setNewSubgroupName] = useState('');
    /** Ziehendes Kärtchen beim Drag&Drop-Verschachteln (Gruppen-id). */
    const [dragGroupId, setDragGroupId] = useState<ID | null>(null);
    /** „Alle gleich färben" (2026-11-06): Popover mit Farbwahl, Vorschlag = Farbe der ersten Gruppe. */
    const [allColorOpen, setAllColorOpen] = useState(false);
    const [allColor, setAllColor] = useState<string>(GROUP_COLORS[0]);
    // Rechtsklick auf eine Gruppen-Karte → „Im Graph anzeigen" (2026-08-01).
    const [graphMenu, setGraphMenu] = useState<ShowInGraphTarget | null>(null);
    /** Karte, über der gerade geschwebt wird (nur falls Ablegen erlaubt). */
    const [dropTargetId, setDropTargetId] = useState<ID | null>(null);
    // Zwischen-Knoten-Konflikt-Dialog (2026-07-26, wie GraphView).
    const [assignConfirm, setAssignConfirm] = useState<{
        data: AssignConfirmData;
        groupId: ID;
        suIds: ID[];
        conflictIds: ID[];
    } | null>(null);

    const [deleteTarget, setDeleteTarget] = useState<HmaGroup | null>(null);

    const groupById = useMemo(() => {
        const m = new Map<ID, HmaGroup>();
        for (const g of groups) m.set(g.id, g);
        return m;
    }, [groups]);

    // Verschachtelung als Baum: Wurzeln = Gruppen ohne Parent, Kinder direkt
    // unter ihrem Parent, eingerückt nach Tiefe. Single-Parent-Constraint im
    // Slice garantiert eindeutige Plätze; der seen-Guard schützt vor
    // korrupten Altdaten (Zyklen) und hängt Übriggebliebenes flach an.
    const groupTree = useMemo(() => {
        const childIds = new Set<ID>();
        for (const g of groups) for (const sid of g.subgroupIds ?? []) childIds.add(sid);
        const out: { group: HmaGroup; depth: number }[] = [];
        const seen = new Set<ID>();
        // Alphabetisch, Zahlen aufsteigend (2026-10-31) — auf jeder Ebene.
        const byName = (a: HmaGroup, b: HmaGroup) => compareNames(a.name, b.name);
        const visit = (g: HmaGroup, depth: number) => {
            if (seen.has(g.id)) return;
            seen.add(g.id);
            out.push({ group: g, depth });
            const children = (g.subgroupIds ?? [])
                .map(sid => groupById.get(sid))
                .filter((c): c is HmaGroup => Boolean(c))
                .sort(byName);
            for (const child of children) visit(child, depth + 1);
        };
        for (const g of [...groups].sort(byName)) if (!childIds.has(g.id)) visit(g, 0);
        for (const g of groups) if (!seen.has(g.id)) visit(g, 0);
        return out;
    }, [groups, groupById]);

    /** Untergruppe → Mutter (Single-Parent). Für die Ablage-Zone „aus der Übergruppe lösen" (2026-10-31). */
    const parentOf = useMemo(() => {
        const m = new Map<ID, ID>();
        for (const g of groups) for (const sid of g.subgroupIds ?? []) m.set(sid, g.id);
        return m;
    }, [groups]);
    const dragParentId = dragGroupId ? parentOf.get(dragGroupId) ?? null : null;
    const [detachHover, setDetachHover] = useState(false);
    function handleDetachDrop() {
        const childId = dragGroupId;
        const parentId = dragParentId;
        setDragGroupId(null);
        setDropTargetId(null);
        setDetachHover(false);
        if (!childId || !parentId) return;
        dispatch(removeSubgroup({ parentId, childId }));
        notifications.show({
            message: t('groups.dropDetached', {
                child: groupById.get(childId)?.name ?? childId,
                parent: groupById.get(parentId)?.name ?? parentId,
            }),
        });
    }

    const suToPeriodName = useMemo(() => {
        const m = new Map<ID, string>();
        for (const p of allPeriods) {
            for (const sid of p.members) {
                if (!m.has(sid)) m.set(sid, p.name);
            }
        }
        return m;
    }, [allPeriods]);

    function openCreate() {
        setEditingId(null);
        setForm(EMPTY_FORM);
        openForm();
    }

    function openEdit(g: HmaGroup) {
        setEditingId(g.id);
        setForm({
            name: g.name,
            fullName: g.fullName ?? g.name,
            nameTouched: g.fullName !== undefined && g.name !== clampGroupName(g.fullName),
            description: g.description ?? '',
            color: g.color,
            visible: g.visible !== false,
            display: g.display ?? 'FRAME',
            virtual: g.virtual === true,
        });
        openForm();
    }

    function handleSave() {
        const fullName = form.fullName.trim() || form.name.trim();
        const name = form.name.trim() || clampGroupName(fullName);
        if (!name || !isHexColor(form.color)) return;
        if (editingId) {
            dispatch(updateGroup({
                id: editingId,
                changes: {
                    name,
                    fullName,
                    description: form.description.trim() || undefined,
                    color: form.color,
                    visible: form.visible,
                    display: form.virtual ? 'FRAME' : form.display,
                    virtual: form.virtual || undefined,
                },
            }));
        } else {
            dispatch(addGroup({
                name,
                fullName,
                description: form.description.trim() || undefined,
                color: form.color,
                visible: form.visible,
                display: form.virtual ? 'FRAME' : form.display,
                virtual: form.virtual,
            }));
        }
        closeForm();
    }

    function confirmDelete() {
        if (!deleteTarget) return;
        dispatch(removeGroup(deleteTarget.id));
        setDeleteTarget(null);
    }

    // ── Untergruppen: Picker (mehrfach + Neuanlage) und Drag&Drop ────────
    function openSubgroupPicker(groupId: ID) {
        setSelectedSubgroupIds(new Set());
        setNewSubgroupName('');
        setSubgroupPickerGroupId(groupId);
    }

    function closeSubgroupPicker() {
        setSubgroupPickerGroupId(null);
        setSelectedSubgroupIds(new Set());
        setNewSubgroupName('');
    }

    function toggleSubgroup(id: ID) {
        setSelectedSubgroupIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }

    function confirmAddSubgroups() {
        if (!subgroupPickerGroupId || selectedSubgroupIds.size === 0) {
            closeSubgroupPicker();
            return;
        }
        // Reihenfolge egal: canAddSubgroup wurde je Kandidat gegen den
        // AKTUELLEN Stand geprüft; der Reducer prüft beim Anwenden erneut.
        for (const childId of selectedSubgroupIds) {
            dispatch(addSubgroup({ parentId: subgroupPickerGroupId, childId }));
        }
        closeSubgroupPicker();
    }

    /** Neue leere Gruppe anlegen und direkt als Untergruppe einhängen. */
    function createSubgroupFromInput() {
        const name = newSubgroupName.trim();
        if (!name || !subgroupPickerGroupId) return;
        const created = dispatch(addGroup({
            name,
            color: GROUP_COLORS[groups.length % GROUP_COLORS.length],
            visible: true,
        }));
        dispatch(addSubgroup({ parentId: subgroupPickerGroupId, childId: created.payload.id }));
        setNewSubgroupName('');
        notifications.show({ message: t('groups.subgroupCreated', { name }) });
    }

    /** Drop erlaubt? (kein Selbst-Drop, kein Zyklus, nicht schon Kind) */
    function canDrop(parentId: ID, childId: ID | null): boolean {
        return childId !== null && canAddSubgroup(groups, parentId, childId);
    }

    function handleDrop(parentId: ID) {
        const childId = dragGroupId;
        setDragGroupId(null);
        setDropTargetId(null);
        if (!childId) return;
        if (!canAddSubgroup(groups, parentId, childId)) {
            const child = groupById.get(childId)?.name ?? childId;
            const parent = groupById.get(parentId)?.name ?? parentId;
            notifications.show({
                color: 'orange',
                title: t('groups.dropFailed'),
                message:
                    childId === parentId
                        ? t('groups.dropSelf')
                        : (groupById.get(parentId)?.subgroupIds ?? []).includes(childId)
                            ? t('groups.dropAlready', { child, parent })
                            : t('groups.dropCycle', { child, parent }),
            });
            return;
        }
        dispatch(addSubgroup({ parentId, childId }));
        notifications.show({
            message: t('groups.dropDone', {
                child: groupById.get(childId)?.name ?? childId,
                parent: groupById.get(parentId)?.name ?? parentId,
            }),
        });
    }

    function doAddSus(groupId: ID, suIds: ID[], extra: ID[] = []) {
        const cascaded = dispatch(safeAddGroupMembers(groupId, [...suIds, ...extra]));
        if (cascaded.length > 0) {
            const names = cascaded
                .map(id => allSus.find(s => s.id === id)?.name ?? id)
                .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            notifications.show({
                message: t('groups.cascaded', { count: cascaded.length, names: names.join(', ') }),
            });
        }
    }

    /** SU-Picker (2026-11-06, einheitlich mit Perioden/Klassen): Mitglied, auch in anderen Gruppen, frei. */
    function groupPickerOptions(g: HmaGroup): SuPickOption[] {
        const memberSet = new Set(g.members);
        return sortedSus.map((su): SuPickOption => {
            if (memberSet.has(su.id)) return { id: su.id, label: su.name, status: 'member' };
            const others = (groupsOfSu.get(su.id) ?? []).filter(n => n !== g.name);
            if (others.length > 0) return { id: su.id, label: su.name, status: 'elsewhere', hint: t('groups.inGroups', { names: others.join(', ') }) };
            return { id: su.id, label: su.name, status: 'free' };
        });
    }

    /** Klick im SU-Picker: Mitglied → entfernen, sonst mit Zwischen-Knoten-Prüfung hinzufügen. */
    function pickSu(groupId: ID, opt: SuPickOption) {
        if (opt.status === 'member') {
            dispatch(removeMember({ groupId, suId: opt.id }));
            return;
        }
        const suIds = [opt.id];
        // Zwischen-Knoten-Prüfung (2026-07-26): Zwischen-SUs in fremden
        // Gruppen bzw. gebrochene fremde Rahmen → erst der Dialog.
        const plan = dispatch(planGroupMembers(groupId, suIds));
        if (plan.conflicts.length > 0 || plan.breaks.length > 0) {
            const suName = new Map(allSus.map(s => [s.id, s.name]));
            const grpName = new Map(groups.map(g => [g.id, g.name]));
            setAssignConfirm({
                data: {
                    targetName: grpName.get(groupId) ?? groupId,
                    conflicts: plan.conflicts.map(c => ({
                        suName: suName.get(c.suId) ?? c.suId,
                        groupName: grpName.get(c.groupId) ?? c.groupId,
                    })),
                    breaks: plan.breaks.map(b => ({
                        suName: suName.get(b.suId) ?? b.suId,
                        groupName: grpName.get(b.groupId) ?? b.groupId,
                    })),
                },
                groupId,
                suIds,
                conflictIds: plan.conflicts.map(c => c.suId),
            });
            return;
        }
        doAddSus(groupId, suIds);
    }

    return (
        <Stack gap="lg">
            <PageHeader
                title={t('groups.title')}
                subtitle={t('groups.subtitle')}
                actions={
                    <Button leftSection={<IconPlus size={16} />} onClick={openCreate}>
                        {t('groups.new')}
                    </Button>
                }
            />

            {/* Gruppen im Graph — Schalter wie im Perioden- und Zeitgleich-Editor (2026-11-09);
                an = alle Gruppen eingeblendet, aus = alle ausgeblendet; einzelne Gruppen weiter per Auge. */}
            <Switch
                label={t('groups.inGraph')}
                description={t('groups.inGraphHint')}
                checked={groups.length > 0 && groups.every(g => g.visible !== false)}
                disabled={groups.length === 0}
                onChange={e => dispatch(setAllVisible(e.currentTarget.checked))}
            />

            {groups.length === 0 ? (
                <Card padding={48}>
                    <Stack align="center" gap="md">
                        <ThemeIcon variant="light" size={56} radius="xl">
                            <IconBoxMultiple size={28} stroke={1.5} />
                        </ThemeIcon>
                        <Box ta="center">
                            <Text fw={500} mb={4}>{t('groups.emptyTitle')}</Text>
                            <Text size="sm" c="dimmed">
                                {t('groups.emptyText')}
                            </Text>
                        </Box>
                        <Button leftSection={<IconPlus size={16} />} onClick={openCreate}>
                            {t('groups.createFirst')}
                        </Button>
                    </Stack>
                </Card>
            ) : (
                <Stack gap="sm">
                    <Group gap="xs">
                        <Popover
                            opened={allColorOpen}
                            onChange={setAllColorOpen}
                            position="bottom-start"
                            shadow="md"
                            withinPortal
                            width={320}
                        >
                            <Popover.Target>
                                <Button
                                    variant="default"
                                    leftSection={<IconPalette size={14} />}
                                    onClick={() => { setAllColor(groups[0]?.color ?? GROUP_COLORS[0]); setAllColorOpen(o => !o); }}
                                >
                                    {t('groups.sameColorAll')}
                                </Button>
                            </Popover.Target>
                            <Popover.Dropdown>
                                <Stack gap="xs">
                                    <Text size="xs" c="dimmed">{t('groups.sameColorHint')}</Text>
                                    <Group gap="xs">
                                        {GROUP_COLORS.map(c => (
                                            <UnstyledButton
                                                key={c}
                                                onClick={() => setAllColor(c)}
                                                aria-label={t('color.swatch', { color: c })}
                                                style={{
                                                    width: 24,
                                                    height: 24,
                                                    borderRadius: 12,
                                                    background: c,
                                                    border: allColor.toLowerCase() === c.toLowerCase()
                                                        ? '2px solid var(--mantine-color-text)'
                                                        : '2px solid transparent',
                                                }}
                                            />
                                        ))}
                                    </Group>
                                    <ColorInput
                                        placeholder={t('color.custom')}
                                        format="hex"
                                        value={allColor}
                                        onChange={setAllColor}
                                        error={isHexColor(allColor) ? undefined : t('color.invalid')}
                                        aria-label={t('color.custom')}
                                    />
                                    <Group justify="flex-end">
                                        <Button
                                            disabled={!isHexColor(allColor)}
                                            onClick={() => { dispatch(setAllColors(allColor)); setAllColorOpen(false); }}
                                        >
                                            {t('groups.sameColorApply', { count: groups.length })}
                                        </Button>
                                    </Group>
                                </Stack>
                            </Popover.Dropdown>
                        </Popover>
                    </Group>
                    {/* Ablage-Zone „aus der Übergruppe lösen" (2026-10-31: Untergruppen
                        ließen sich hineinziehen, aber nicht wieder herausziehen) — erscheint nur,
                        während eine UNTERGRUPPE gezogen wird. */}
                    {dragGroupId && dragParentId && (
                        <Box
                            onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (!detachHover) setDetachHover(true); }}
                            onDragLeave={() => setDetachHover(false)}
                            onDrop={e => { e.preventDefault(); handleDetachDrop(); }}
                            p="md"
                            ta="center"
                            style={{
                                // Klebt beim Scrollen unter der Kopfzeile (2026-11-08: weiter unten in
                                // der Liste war die Zone nicht mehr erreichbar). Die Seite scrollt als Ganzes.
                                position: 'sticky',
                                top: 'calc(var(--app-shell-header-height, 56px) + var(--app-shell-padding, 16px))',
                                zIndex: 5,
                                border: '2px dashed var(--mantine-color-blue-5)',
                                borderRadius: 'var(--mantine-radius-default)',
                                background: detachHover ? 'var(--mantine-color-blue-light)' : 'var(--mantine-color-body)',
                                boxShadow: 'var(--mantine-shadow-sm)',
                            }}
                        >
                            <Text size="sm" c="blue">
                                {t('groups.dropDetachZone', {
                                    child: groupById.get(dragGroupId)?.name ?? dragGroupId,
                                    parent: groupById.get(dragParentId)?.name ?? dragParentId,
                                })}
                            </Text>
                        </Box>
                    )}
                    {groupTree.map(({ group: g, depth }) => {
                        const expanded = expandedId === g.id;
                        // Mitglieder und Untergruppen ebenfalls natürlich sortiert (2026-10-31).
                        const members = g.members
                            .map(id => allSus.find(s => s.id === id))
                            .filter((s): s is NonNullable<typeof s> => Boolean(s))
                            .sort((a, b) => compareNames(a.name, b.name));
                        const subgroups = (g.subgroupIds ?? [])
                            .map(id => groupById.get(id))
                            .filter((s): s is HmaGroup => Boolean(s))
                            .sort((a, b) => compareNames(a.name, b.name));
                        const isHidden = g.visible === false;
                        const phaseCount = phaseCountByGroup.get(g.id) ?? 0;

                        return (
                            <Card
                                key={g.id}
                                padding={0}
                                data-group-card={g.id}
                                // Drag&Drop-Verschachtelung (2026-07-26): Karte auf
                                // eine andere ziehen → Untergruppe. Erlaubnis prüft
                                // canAddSubgroup (Selbst-Drop, Zyklus, Dublette);
                                // unerlaubte Ziele zeigen kein Highlight und melden
                                // beim Ablegen den Grund.
                                draggable
                                onDragStart={e => {
                                    setDragGroupId(g.id);
                                    e.dataTransfer.effectAllowed = 'move';
                                    e.dataTransfer.setData('text/plain', g.id);
                                }}
                                onDragEnd={() => { setDragGroupId(null); setDropTargetId(null); }}
                                onDragOver={e => {
                                    if (!canDrop(g.id, dragGroupId)) return;
                                    e.preventDefault(); // erlaubt den Drop
                                    e.dataTransfer.dropEffect = 'move';
                                    if (dropTargetId !== g.id) setDropTargetId(g.id);
                                }}
                                onDragLeave={() => {
                                    if (dropTargetId === g.id) setDropTargetId(null);
                                }}
                                onDrop={e => { e.preventDefault(); handleDrop(g.id); }}
                                onContextMenu={e => {
                                    e.preventDefault();
                                    setGraphMenu({ x: e.clientX, y: e.clientY, kind: 'group', id: g.id, name: g.name });
                                }}
                                style={{
                                    ...(depth > 0 ? { marginLeft: depth * 28 } : {}),
                                    ...(dropTargetId === g.id
                                        ? { outline: `2px solid ${g.color}`, outlineOffset: 2 }
                                        : {}),
                                    ...(dragGroupId === g.id ? { opacity: 0.5 } : {}),
                                }}
                            >
                                <Box
                                    onClick={() => setExpandedId(expanded ? null : g.id)}
                                    style={{
                                        width: '100%',
                                        padding: 'var(--mantine-spacing-md)',
                                        cursor: 'pointer',
                                    }}
                                >
                                    <Group justify="space-between" wrap="nowrap">
                                        <Group wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                                            {depth > 0 && (
                                                <IconCornerDownRight
                                                    size={16}
                                                    color="var(--mantine-color-dimmed)"
                                                    style={{ flexShrink: 0, marginRight: -8 }}
                                                />
                                            )}
                                            <ColorSwatch color={g.color} size={18} />
                                            <Stack gap={0} style={{ minWidth: 0 }}>
                                                <Group gap={6} wrap="nowrap">
                                                    <Text fw={600} c={isHidden ? 'dimmed' : undefined} truncate>
                                                        {g.name}
                                                    </Text>
                                                    {g.virtual && <Badge size="xs" variant="outline" color="gray">{t('groups.virtualBadge')}</Badge>}
                                                </Group>
                                                {g.fullName && g.fullName !== g.name && (
                                                    <Text size="xs" c="dimmed" truncate title={g.fullName}>{g.fullName}</Text>
                                                )}
                                                <Text size="xs" c="dimmed">
                                                    {t('groups.suCount', { count: g.members.length })}
                                                    {subgroups.length > 0 &&
                                                        ` · ${t('groups.subgroupCount', { count: subgroups.length })}`}
                                                    {phaseCount > 0 &&
                                                        ` · ${t('groups.phaseCount', { count: phaseCount })}`}
                                                    {isHidden && ` · ${t('groups.hidden')}`}
                                                </Text>
                                            </Stack>
                                        </Group>
                                        <Group gap={4} wrap="nowrap">
                                            <ActionIcon
                                                variant="subtle"
                                                color={isHidden ? 'gray' : 'indigo'}
                                                onClick={e => {
                                                    e.stopPropagation();
                                                    dispatch(updateGroup({
                                                        id: g.id,
                                                        changes: { visible: isHidden },
                                                    }));
                                                }}
                                                aria-label={isHidden ? t('groups.show') : t('groups.hide')}
                                            >
                                                {isHidden ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                                            </ActionIcon>
                                            <ActionIcon
                                                variant="subtle"
                                                onClick={e => { e.stopPropagation(); openEdit(g); }}
                                                aria-label={t('common:edit')}
                                            >
                                                <IconPencil size={16} />
                                            </ActionIcon>
                                            <ActionIcon
                                                variant="subtle"
                                                color="red"
                                                onClick={e => { e.stopPropagation(); setDeleteTarget(g); }}
                                                aria-label={t('common:delete')}
                                            >
                                                <IconTrash size={16} />
                                            </ActionIcon>
                                            {expanded ? <IconChevronUp size={16} /> : <IconChevronDown size={16} />}
                                        </Group>
                                    </Group>
                                </Box>

                                <Collapse expanded={expanded}>
                                    <Box
                                        px="md"
                                        pb="md"
                                        style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}
                                    >
                                        <Stack gap="xs" mt="md">
                                            {subgroups.map(sg => (
                                                <Group key={sg.id} justify="space-between" wrap="nowrap">
                                                    <Group wrap="nowrap" gap="xs" style={{ minWidth: 0 }}>
                                                        <ColorSwatch color={sg.color} size={12} />
                                                        <Text size="sm" fw={500} truncate>{sg.name}</Text>
                                                        <Badge size="xs" variant="light">{t('common:group')}</Badge>
                                                    </Group>
                                                    <ActionIcon
                                                        variant="subtle"
                                                        size="sm"
                                                        color="red"
                                                        onClick={() => dispatch(removeSubgroup({ parentId: g.id, childId: sg.id }))}
                                                        aria-label={t('common:remove')}
                                                    >
                                                        <IconX size={14} />
                                                    </ActionIcon>
                                                </Group>
                                            ))}

                                            {members.length === 0 && subgroups.length === 0 ? (
                                                <Text size="sm" c="dimmed" fs="italic">{t('groups.noMembers')}</Text>
                                            ) : (
                                                /* Mitglieder als Chips wie im Relationen-Screen (2026-11-06: statt langer Liste). */
                                                <Group gap={6} wrap="wrap">
                                                    {members.map(su => (
                                                        <SuChip
                                                            key={su.id}
                                                            label={su.name}
                                                            color={g.color}
                                                            suffix={suToPeriodName.get(su.id)}
                                                            clickTitle={t('eq.openInRelations')}
                                                            onClick={() => navigate(`/app/project/relations?su=${encodeURIComponent(su.id)}`)}
                                                            onRemove={() => dispatch(removeMember({ groupId: g.id, suId: su.id }))}
                                                        />
                                                    ))}
                                                </Group>
                                            )}

                                            <Group gap="xs" mt="xs">
                                                <SuPicker
                                                    label={t('groups.addSu')}
                                                    buildOptions={() => groupPickerOptions(g)}
                                                    onPick={opt => pickSu(g.id, opt)}
                                                />
                                                <Button
                                                    variant="default"
                                                    leftSection={<IconPlus size={12} />}
                                                    onClick={() => openSubgroupPicker(g.id)}
                                                >
                                                    {t('groups.subgroups')}
                                                </Button>
                                            </Group>
                                        </Stack>
                                        {/* Gruppenphasen (2026-10-02). Eigener Zieh-Stopp: die Karte ist
                                            ziehbar (Verschachteln), in den Eingabefeldern soll die Maus
                                            aber Text markieren statt die Karte zu greifen. */}
                                        {expanded && (
                                            <Box
                                                draggable
                                                onDragStart={e => { e.preventDefault(); e.stopPropagation(); }}
                                            >
                                                {!g.virtual && <GroupPhasesSection group={g} />}
                                            </Box>
                                        )}
                                    </Box>
                                </Collapse>
                            </Card>
                        );
                    })}
                </Stack>
            )}

            {/* Rechtsklick-Menü: Sprung in den Graph (Flug zur Gruppe) */}
            <ShowInGraphMenu target={graphMenu} onClose={() => setGraphMenu(null)} />

            {/* Create / Edit Modal */}
            <Modal
                opened={formOpened}
                onClose={closeForm}
                title={editingId ? t('groups.edit') : t('groups.new')}
                centered
            >
                <Stack>
                    <TextInput
                        label={t('groups.fullName')}
                        value={form.fullName}
                        onChange={e => {
                            const v = e.currentTarget.value;
                            // Anzeigename folgt dem vollen Namen, bis er von Hand gesetzt wird.
                            setForm(f => ({ ...f, fullName: v, name: f.nameTouched ? f.name : clampGroupName(v) }));
                        }}
                        placeholder={t('groups.fullNamePlaceholder')}
                        maxLength={200}
                        data-autofocus
                    />
                    <TextInput
                        label={t('groups.displayName')}
                        value={form.name}
                        onChange={e => {
                            const v = e.currentTarget.value;
                            setForm(f => ({ ...f, name: v, nameTouched: true }));
                        }}
                        placeholder={clampGroupName(form.fullName) || t('groups.shortName')}
                        maxLength={GROUP_NAME_MAX_LEN}
                        description={t('groups.displayNameHint', { max: GROUP_NAME_MAX_LEN })}
                    />
                    <Textarea
                        label={t('common:description')}
                        description={t('gp.optional')}
                        value={form.description}
                        onChange={e => {
                            const v = e.currentTarget.value;
                            setForm(f => ({ ...f, description: v }));
                        }}
                        autosize
                        minRows={2}
                    />
                    <Stack gap={4}>
                        <Text size="sm" fw={500}>{t('common:color')}</Text>
                        <Group gap="xs">
                            {GROUP_COLORS.map(c => (
                                <UnstyledButton
                                    key={c}
                                    onClick={() => setForm(f => ({ ...f, color: c }))}
                                    aria-label={t('color.swatch', { color: c })}
                                    style={{
                                        width: 28,
                                        height: 28,
                                        borderRadius: 14,
                                        background: c,
                                        border:
                                            form.color === c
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
                            onChange={v => setForm(f => ({ ...f, color: v }))}
                            error={isHexColor(form.color) ? undefined : t('color.invalid')}
                            aria-label={t('color.custom')}
                        />
                    </Stack>
                    <Switch
                        label={t('groups.virtual')}
                        description={t('groups.virtualHint')}
                        checked={form.virtual}
                        onChange={e => { const c = e.currentTarget.checked; setForm(f => ({ ...f, virtual: c })); }}
                    />
                    {!form.virtual && (
                        <Stack gap={4}>
                            <Text size="sm" fw={500}>{t('groups.display')}</Text>
                            <SegmentedControl
                                fullWidth
                                value={form.display}
                                onChange={v => setForm(f => ({ ...f, display: v as FormState['display'] }))}
                                data={[
                                    { value: 'FRAME', label: t('groups.displayFrame') },
                                    { value: 'NODE_BORDER', label: t('groups.displayNodeBorder') },
                                ]}
                            />
                            <Text size="xs" c="dimmed">
                                {form.display === 'FRAME'
                                    ? t('groups.displayFrameHint')
                                    : t('groups.displayNodeBorderHint')}
                            </Text>
                        </Stack>
                    )}
                    <Switch
                        label={t('gp.showInGraph')}
                        checked={form.visible}
                        onChange={e => {
                            const checked = e.currentTarget.checked;
                            setForm(f => ({ ...f, visible: checked }));
                        }}
                    />
                    <Group justify="flex-end" mt="sm">
                        <Button variant="default" onClick={closeForm}>{t('common:cancel')}</Button>
                        <Button onClick={handleSave} disabled={!form.fullName.trim() && !form.name.trim()}>{t('common:save')}</Button>
                    </Group>
                </Stack>
            </Modal>

            {/* Subgroup Picker — MEHRFACH-Auswahl + Neuanlage (2026-07-26) */}
            <Modal
                opened={subgroupPickerGroupId !== null}
                onClose={closeSubgroupPicker}
                title={t('groups.addSubgroupsTitle')}
                centered
                size="md"
            >
                {(() => {
                    // Alphabetisch/numerisch sortiert (2026-11-07, Reihenfolge
                    // beim Hinzufügen von Untergruppen).
                    const eligible = subgroupPickerGroupId
                        ? groups
                            .filter(c => canAddSubgroup(groups, subgroupPickerGroupId, c.id))
                            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
                        : [];
                    return (
                        <Stack>
                            <Text size="sm" c="dimmed">
                                {t('groups.addSubgroupsHint')}
                            </Text>
                            <Group align="flex-end" gap="xs">
                                <TextInput
                                    style={{ flex: 1 }}
                                    label={t('groups.newSubgroup')}
                                    placeholder={t('groups.newSubgroupPlaceholder')}
                                    maxLength={GROUP_NAME_MAX_LEN}
                                    value={newSubgroupName}
                                    onChange={e => setNewSubgroupName(e.currentTarget.value)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') createSubgroupFromInput();
                                    }}
                                />
                                <Button
                                    leftSection={<IconPlus size={14} />}
                                    onClick={createSubgroupFromInput}
                                    disabled={!newSubgroupName.trim()}
                                >
                                    {t('common:create')}
                                </Button>
                            </Group>
                            <Divider />
                            <ScrollArea.Autosize mah={360}>
                                {eligible.length === 0 ? (
                                    <Text c="dimmed" fs="italic">{t('groups.noEligible')}</Text>
                                ) : (
                                    <Stack gap="xs">
                                        {eligible.map(c => (
                                            <Card key={c.id} padding="sm" withBorder>
                                                <Group wrap="nowrap">
                                                    <Checkbox
                                                        checked={selectedSubgroupIds.has(c.id)}
                                                        onChange={() => toggleSubgroup(c.id)}
                                                        aria-label={t('groups.select', { name: c.name })}
                                                    />
                                                    <ColorSwatch color={c.color} size={14} />
                                                    <Text style={{ flex: 1 }}>{c.name}</Text>
                                                    <Text size="xs" c="dimmed">
                                                        {t('groups.suCount', { count: c.members.length })}
                                                    </Text>
                                                </Group>
                                            </Card>
                                        ))}
                                    </Stack>
                                )}
                            </ScrollArea.Autosize>
                            <Group justify="flex-end">
                                <Button variant="default" onClick={closeSubgroupPicker}>
                                    {t('common:cancel')}
                                </Button>
                                <Button
                                    onClick={confirmAddSubgroups}
                                    disabled={selectedSubgroupIds.size === 0}
                                >
                                    {selectedSubgroupIds.size > 0
                                        ? t('groups.addN', { count: selectedSubgroupIds.size })
                                        : t('common:add')}
                                </Button>
                            </Group>
                        </Stack>
                    );
                })()}
            </Modal>

            {/* Delete Confirm */}
            <Modal
                opened={deleteTarget !== null}
                onClose={() => setDeleteTarget(null)}
                title={t('groups.deleteTitle')}
                centered
                size="sm"
            >
                <Stack>
                    <Text>
                        <Trans t={t} i18nKey="groups.deleteConfirm" values={{ name: deleteTarget?.name ?? '' }} components={{ b: <Text component="span" fw={600} /> }} />
                    </Text>
                    <Text size="sm" c="dimmed">
                        {t('groups.deleteHint')}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setDeleteTarget(null)}>{t('common:cancel')}</Button>
                        <Button color="red" onClick={confirmDelete}>{t('common:delete')}</Button>
                    </Group>
                </Stack>
            </Modal>

            {/* Zwischen-Knoten-Konflikt-Dialog (2026-07-26) */}
            <GroupAssignConfirmModal
                data={assignConfirm?.data ?? null}
                onCancel={() => setAssignConfirm(null)}
                onProceed={takeover => {
                    if (!assignConfirm) return;
                    doAddSus(
                        assignConfirm.groupId,
                        assignConfirm.suIds,
                        takeover ? assignConfirm.conflictIds : [],
                    );
                    setAssignConfirm(null);
                }}
            />
        </Stack>
    );
}

export const feature: Feature = {
    id: 'groups',
    modal: true,
    path: '/app/project/groups',
    layout: 'app',
    scope: 'project',
    element: <GroupsPage />,
    nav: {
        get label() {
            return i18n.t('structure:nav.groups');
        },
        Icon: IconBoxMultiple,
        order: 31,
        get section() {
            return i18n.t('common:navSection.structure');
        },
    },
};
