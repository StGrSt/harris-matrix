import {
    Switch,
    ActionIcon,
    Badge,
    Box,
    Button,
    Card,
    Collapse,
    ColorInput,
    ColorSwatch,
    Divider,
    Group,
    Menu,
    Modal,
    Stack,
    Text,
    TextInput,
    Textarea,
    ThemeIcon,
    Tooltip,
    UnstyledButton,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
    IconArrowBarUp,
    IconCalendar,
    IconCalendarOff,
    IconChevronDown,
    IconChevronUp,
    IconLink,
    IconLinkOff,
    IconPencil,
    IconPlus,
    IconTrash,
} from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { PageHeader } from '../../app/components/PageHeader';
import { flashEditorSection, useEditorFocus } from '../../app/editorModal';
import { SuChip } from '../../app/components/SuChip';
import { SuPicker, type SuPickOption } from '../../app/components/SuPicker';
import { ShowInGraphMenu, type ShowInGraphTarget } from '../../app/components/ShowInGraphMenu';
import { TemplateMenu } from '../templates/TemplateMenu';
import { applyPeriodTemplate, type PeriodTemplateMode } from '../../state/thunks/templateThunks';
import { parsePeriodTemplate, periodsToTemplate } from '../../state/utils/templates';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { GROUP_COLORS, isHexColor } from '../../state/config/groupColors';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import {
    addPeriod,
    addSubPeriod,
    removeSubPeriod,
    removePeriod,
    selectAllPeriods,
    selectPeriodChronology,
    selectPeriodsInGraph,
    setPeriodsInGraph,
    updatePeriod,
} from '../../state/slices/periodSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { checkPeriodAssignments, describeRejectedAssignments, safeAddPeriodMembers, safeRemovePeriodMember } from '../../state/thunks/periodThunks';
import { applyPeriodLink, planPeriodLink, safePeriodStructureChange } from '../../state/thunks/periodLinkThunks';
import type { LinkEnclosedSu } from '../../state/utils/periodLinks';
import type { UnknownAction } from '@reduxjs/toolkit';
import type { ID, Period } from '../../state/types/domain';
import { periodLinkCandidate, type PeriodTreeNode } from '../../state/utils/periodTree';

type FormState = { name: string; description: string; color: string };

const EMPTY_FORM: FormState = {
    name: '',
    description: '',
    color: GROUP_COLORS[4],
};

/**
 * EINFÜGE-ZEILEN (2026-11-06): Perioden, Phasen und Subphasen entstehen
 * NUR noch über die „Einfügen"-Zeilen zwischen den Karten (und in einer Karte
 * ohne Kinder). Was eine Zeile anlegen kann, folgt aus den Nachbarn:
 * - zwischen zwei Knoten gleicher Tiefe nur dieselbe Art (Periode|Periode →
 *   Periode, Phase|Phase → Phase, Subphase|Subphase → Subphase);
 * - nach dem letzten Kind eines Teilbaums alles von der Tiefe des Vorgängers
 *   bis zur Tiefe des Nachfolgers (unter den Phasen einer Periode: Periode
 *   oder Phase; unter den Subphasen einer Phase: Phase oder Subphase);
 * - vor dem ersten Kind nur ein weiteres erstes Kind;
 * - in einer Karte ohne Kinder: das erste Kind.
 * Mehrere Arten → Rückfrage im Menü.
 */
interface InsertSpec {
    /** 0 = Periode, 1 = Phase, ≥ 2 = Subphase. */
    depth: number;
    /** Tiefe 0: Position in der Perioden-Liste. */
    insertAt?: number;
    /** Tiefe ≥ 1: Mutter und Geschwister davor (null = erstes Kind). */
    parentId?: ID;
    afterSiblingId?: ID | null;
}

const kindOf = (depth: number): 'period' | 'phase' | 'subphase' =>
    depth === 0 ? 'period' : depth === 1 ? 'phase' : 'subphase';

function InsertButton({ options, onPick }: { options: InsertSpec[]; onPick: (spec: InsertSpec) => void }) {
    const { t } = useTranslation(['structure', 'common']);
    const kindWord = (depth: number) => t(`common:${kindOf(depth)}`);
    const single = options.length === 1 ? options[0] : null;
    const row = (
        <UnstyledButton
            onClick={single ? () => onPick(single) : undefined}
            style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '4px 12px',
                width: '100%',
                color: 'var(--mantine-color-dimmed)',
                fontSize: 'var(--mantine-font-size-xs)',
            }}
        >
            <Box style={{ flex: 1, height: 1, background: 'var(--mantine-color-default-border)' }} />
            <Group gap={4}>
                <IconPlus size={12} />
                <Text size="xs" c="dimmed">
                    {single ? t('periods.insertKind', { kind: kindWord(single.depth) }) : t('periods.insert')}
                </Text>
                {!single && <IconChevronDown size={12} />}
            </Group>
            <Box style={{ flex: 1, height: 1, background: 'var(--mantine-color-default-border)' }} />
        </UnstyledButton>
    );
    if (single) return row;
    return (
        <Menu position="bottom" shadow="md" withinPortal>
            <Menu.Target>{row}</Menu.Target>
            <Menu.Dropdown>
                <Menu.Label>{t('periods.insertWhat')}</Menu.Label>
                {options.map(o => (
                    <Menu.Item key={o.depth} leftSection={<IconPlus size={12} />} onClick={() => onPick(o)}>
                        {kindWord(o.depth)}
                    </Menu.Item>
                ))}
            </Menu.Dropdown>
        </Menu>
    );
}

export default function PeriodsPage() {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const periods = useAppSelector(selectAllPeriods);
    const periodsInGraph = useAppSelector(selectPeriodsInGraph);
    /** Perioden-Baum (Phasen, 2026-07-27) — Anzeige-Reihenfolge + Tiefe. */
    const periodChronology = useAppSelector(selectPeriodChronology);
    const allSus = useAppSelector(selectAllSus);

    const [formOpened, { open: openForm, close: closeForm }] = useDisclosure(false);
    const [editingId, setEditingId] = useState<ID | null>(null);
    /** Was das Formular anlegt (null = Bearbeiten). */
    const [insertSpec, setInsertSpec] = useState<InsertSpec | null>(null);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);

    // GEWÜNSCHTE PERIODE/PHASE (`openEditor('periods', id)`, 2026-12-01, z. B. Band-Menü im
    // Graphen): Karte aufklappen, hinscrollen, kurz hervorheben — je Wunsch einmal (`seq`).
    const editorFocus = useEditorFocus('periods');
    const [expandedId, setExpandedId] = useState<ID | null>(editorFocus.focus);
    const [focusSeq, setFocusSeq] = useState(editorFocus.seq);
    if (focusSeq !== editorFocus.seq) {
        setFocusSeq(editorFocus.seq);
        if (editorFocus.focus) setExpandedId(editorFocus.focus);
    }
    useEffect(() => {
        if (!editorFocus.focus) return;
        return flashEditorSection(`[data-period-card="${CSS.escape(editorFocus.focus)}"]`);
    }, [editorFocus.focus, editorFocus.seq]);
    // Rechtsklick auf eine Perioden-/Phasen-Karte → „Im Graph anzeigen" (2026-08-01).
    const [graphMenu, setGraphMenu] = useState<ShowInGraphTarget | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<Period | null>(null);
    /** Bestätigung ausstehend: Zuweisung enthält SUs, die bereits einer ANDEREN Periode zugeordnet sind */
    const [reassignTarget, setReassignTarget] = useState<{ periodId: ID; suIds: ID[] } | null>(null);
    /** Verknüpfen mit SUs dazwischen — Rückfrage zur Übernahme (2026-10-08). */
    const [linkDialog, setLinkDialog] = useState<{ periodId: ID; linkClass: ID[]; enclosed: LinkEnclosedSu[] } | null>(null);

    const navigate = useNavigate();
    const suName = (id: ID) => allSus.find(s => s.id === id)?.name ?? id;
    const periodName = (id: ID) => periods.find(p => p.id === id)?.name ?? id;
    /** Kandidaten des SU-Pickers, natürlich sortiert. */
    const sortedSus = useMemo(
        () => [...allSus].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
        [allSus],
    );

    /**
     * Baum-Änderung mit zeitlicher Validierung (verknüpfte Subphasen): neue
     * Datierungs-Widersprüche blockieren, verschobene Verknüpfungen werden
     * gemeldet. Ohne Verknüpfungen im Projekt wie bisher.
     */
    function runStructure(action: UnknownAction, opts?: { quietLinkNote?: boolean }): boolean {
        const res = dispatch(safePeriodStructureChange(action));
        if (!res.ok) {
            notifications.show({ color: 'red', title: t('periods.notPossible'), message: res.message });
            return false;
        }
        if (res.linkNote && !opts?.quietLinkNote) {
            notifications.show({ color: 'orange', title: t('periods.linkChanged'), message: res.linkNote });
        }
        return true;
    }

    function toggleLink(p: Period) {
        if (p.linkedToNext) {
            runStructure(updatePeriod({ id: p.id, changes: { linkedToNext: undefined } }), { quietLinkNote: true });
            return;
        }
        const plan = dispatch(planPeriodLink(p.id));
        if (!plan.ok) {
            notifications.show({ color: 'red', title: t('periods.linkFailed'), message: plan.message });
            return;
        }
        if (plan.enclosed.length > 0) {
            setLinkDialog({ periodId: p.id, linkClass: plan.linkClass, enclosed: plan.enclosed });
            return;
        }
        finishLink(p.id, []);
    }

    function finishLink(periodId: ID, takeOver: LinkEnclosedSu[]) {
        const res = dispatch(applyPeriodLink(periodId, takeOver));
        if (res.message) {
            notifications.show({ color: 'red', title: t('periods.linkFailed'), message: res.message });
            return;
        }
        if (res.rejected.length > 0) {
            notifications.show({
                color: 'orange',
                title: t('periods.linkPartial'),
                message: t('periods.linkPartialText', { names: res.rejected.map(suName).join(', ') }),
            });
        }
    }

    // SU → Name der aktuellen Periode (für die Auswahl-Labels: Umzuweisung sichtbar machen)
    const suToPeriodName = useMemo(() => {
        const m = new Map<ID, string>();
        for (const p of periods) {
            for (const sid of p.members) {
                if (!m.has(sid)) m.set(sid, p.name);
            }
        }
        return m;
    }, [periods]);

    const flat = periodChronology.flat;

    /** Einfüge-Möglichkeiten vor `flat[i]` (i = flat.length: ganz unten) — Regeln s. InsertSpec. */
    function insertOptionsAt(i: number): InsertSpec[] {
        const prev: PeriodTreeNode | undefined = flat[i - 1];
        const next: PeriodTreeNode | undefined = flat[i];
        const nextRoot = next && next.depth === 0 ? periods.findIndex(p => p.id === next.id) : -1;
        const rootInsertAt = nextRoot >= 0 ? nextRoot : periods.length;
        if (!prev) return [{ depth: 0, insertAt: rootInsertAt }];
        if (next && next.depth > prev.depth) return [{ depth: next.depth, parentId: prev.id, afterSiblingId: null }];
        // Vorfahren von prev je Tiefe (anc[prev.depth] = prev).
        const anc: PeriodTreeNode[] = [];
        let n: PeriodTreeNode | undefined = prev;
        while (n) {
            anc[n.depth] = n;
            const pid: ID | undefined = n.parentId;
            n = pid ? flat.find(x => x.id === pid) : undefined;
        }
        const dn = next ? next.depth : 0;
        const out: InsertSpec[] = [];
        for (let d = dn; d <= prev.depth; d++) {
            if (d === 0) out.push({ depth: 0, insertAt: rootInsertAt });
            else out.push({ depth: d, parentId: anc[d - 1].id, afterSiblingId: anc[d].id });
        }
        return out;
    }

    /** Formular für einen neuen Knoten; Kinder erben die Farbe der Mutter als Vorschlag. */
    function openInsert(spec: InsertSpec) {
        const parent = spec.parentId ? periods.find(p => p.id === spec.parentId) : undefined;
        setEditingId(null);
        setInsertSpec(spec);
        setForm({ name: '', description: '', color: parent?.color ?? EMPTY_FORM.color });
        openForm();
    }

    function openEdit(p: Period) {
        setEditingId(p.id);
        setInsertSpec(null);
        setForm({
            name: p.name,
            description: p.description ?? '',
            color: p.color,
        });
        openForm();
    }

    function handleSave() {
        const name = form.name.trim();
        if (!name || !isHexColor(form.color)) return;
        if (editingId) {
            dispatch(updatePeriod({
                id: editingId,
                changes: {
                    name,
                    description: form.description.trim() || undefined,
                    color: form.color,
                },
            }));
        } else {
            const spec = insertSpec ?? { depth: 0, insertAt: periods.length };
            const action = dispatch(addPeriod({
                name,
                description: form.description.trim() || undefined,
                color: form.color,
                insertAt: spec.depth === 0 ? spec.insertAt : undefined,
            }));
            // Als Phase/Subphase anlegen: direkt nach dem Erzeugen einhängen —
            // der Reducer setzt sie unter die Geschwister (afterSiblingId) und
            // an die passende Stelle der Chronologie.
            if (spec.parentId) {
                // Eine neue Phase kann den Partner einer Verknüpfung verschieben
                // (abgeleitet) — bei Widerspruch wieder entfernen.
                if (runStructure(addSubPeriod({ parentId: spec.parentId, childId: action.payload.id, afterSiblingId: spec.afterSiblingId }))) {
                    setExpandedId(spec.parentId);
                } else {
                    dispatch(removePeriod(action.payload.id));
                }
            }
        }
        closeForm();
    }

    function confirmDelete() {
        if (!deleteTarget) return;
        runStructure(removePeriod(deleteTarget.id));
        setDeleteTarget(null);
    }

    /**
     * SU-Picker (2026-11-06, einheitlich mit Gruppen/Klassen): Status je
     * Kandidat — Mitglied, Prüfung lehnt ab, anderswo zugeordnet, frei.
     * Die Vorschau lässt die teure Gleichsetzungs-Prüfung weg; der Schritt
     * selbst (`doAssign`) prüft voll und meldet.
     */
    function periodPickerOptions(p: Period): SuPickOption[] {
        const memberSet = new Set(p.members);
        const checks = dispatch(checkPeriodAssignments(p.id, sortedSus.filter(s => !memberSet.has(s.id)).map(s => s.id)));
        return sortedSus.map((su): SuPickOption => {
            if (memberSet.has(su.id)) return { id: su.id, label: su.name, status: 'member' };
            const check = checks.get(su.id);
            if (check && !check.valid) {
                return { id: su.id, label: su.name, status: 'blocked', hint: describeRejectedAssignments([{ suId: su.id, ...check }], suName) };
            }
            const cur = suToPeriodName.get(su.id);
            if (cur) return { id: su.id, label: su.name, status: 'elsewhere', hint: t('periods.currently', { name: cur }) };
            return { id: su.id, label: su.name, status: 'free' };
        });
    }

    /** Klick im SU-Picker: Mitglied → lösen, anderswo zugeordnet → Rückfrage, sonst zuweisen. */
    function pickSu(periodId: ID, opt: SuPickOption) {
        if (opt.status === 'member') { handleRemoveMember(periodId, opt.id); return; }
        if (suToPeriodName.has(opt.id)) { setReassignTarget({ periodId, suIds: [opt.id] }); return; }
        doAssign(periodId, [opt.id]);
    }

    function doAssign(periodId: ID, suIds: ID[]) {
        const result = dispatch(safeAddPeriodMembers(periodId, suIds));
        const acceptedCount = suIds.length - result.rejected.length;
        if (result.rejected.length > 0) {
            notifications.show({
                color: 'orange',
                title: acceptedCount > 0 ? t('periods.partiallyNotPossible') : t('periods.notPossible'),
                message: describeRejectedAssignments(result.rejected, id => allSus.find(s => s.id === id)?.name ?? id),
            });
        }
        if (result.cascaded.length > 0) {
            const cascadedNames = result.cascaded
                .map(id => allSus.find(s => s.id === id)?.name ?? id)
                .join(', ');
            notifications.show({
                color: 'teal',
                title: t('periods.cascadedTitle'),
                message: t('periods.cascadedText', { names: cascadedNames }),
            });
        }
    }

    function handleRemoveMember(periodId: ID, suId: ID) {
        const result = dispatch(safeRemovePeriodMember(periodId, suId));
        if (!result.valid) {
            notifications.show({
                color: 'orange',
                title: t('periods.notPossible'),
                message: result.message,
            });
        }
    }

    const formTitle = editingId
        ? t('periods.edit')
        : insertSpec?.parentId
            ? t('periods.newChildIn', {
                context: insertSpec.depth === 1 ? 'phase' : 'subphase',
                parent: periods.find(p => p.id === insertSpec.parentId)?.name ?? '',
            })
            : t('periods.newAt', { position: (insertSpec?.insertAt ?? periods.length) + 1 });

    return (
        <Stack gap="lg">
            <PageHeader
                title={t('periods.title')}
                subtitle={t('periods.subtitle')}
                actions={
                    <Group gap="xs">
                        {/* Vorlagen je Unternehmen (2026-10-31): Perioden-Baum ohne Mitglieder. */}
                        <TemplateMenu
                            kind="periods"
                            buildData={() => periodsToTemplate(periods)}
                            modes={[
                                { value: 'append', label: t('templates.periodsAppend') },
                                { value: 'replace', label: t('templates.periodsReplace') },
                            ]}
                            onApply={(data, mode) => {
                                const tpl = parsePeriodTemplate(data);
                                if (!tpl) throw new Error(t('templates.invalid'));
                                const r = dispatch(applyPeriodTemplate(tpl, mode as PeriodTemplateMode));
                                return mode === 'replace'
                                    ? t('templates.periodsReplaced', { added: r.added, removed: r.removed, bounds: r.boundsCleared })
                                    : t('templates.periodsApplied', { added: r.added });
                            }}
                        />
                    </Group>
                }
            />

            {/* Perioden/Phasen/Subphasen im Graph (2026-10-29: wie im Gruppen-Editor, nicht mehr im Graph-Screen). */}
            <Switch
                label={t('periods.inGraph')}
                description={t('periods.inGraphHint')}
                checked={periodsInGraph}
                onChange={e => dispatch(setPeriodsInGraph(e.currentTarget.checked))}
            />

            {periods.length === 0 && (
                <Card padding="xl">
                    <Stack align="center" gap="sm">
                        <ThemeIcon variant="light" size={48} radius="xl" color="grape">
                            <IconCalendar size={24} stroke={1.5} />
                        </ThemeIcon>
                        <Box ta="center">
                            <Text fw={500} mb={4}>{t('periods.emptyTitle')}</Text>
                            <Text size="sm" c="dimmed">
                                {t('periods.emptyText')}
                            </Text>
                        </Box>
                    </Stack>
                </Card>
            )}
                <Stack gap={0}>
                    <Group justify="space-between" mb="xs">
                        <Text size="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>{t('periods.younger')}</Text>
                        <Text size="xs" c="dimmed" tt="uppercase" fw={600} lts={0.4}>{t('periods.older')}</Text>
                    </Group>

                    {/* Einfüge-Zeile ganz oben — auch ohne Perioden (2026-11-06). */}
                    <InsertButton options={insertOptionsAt(0)} onPick={openInsert} />

                    {/* PHASEN-BAUM (2026-07-27): Preorder aus der Chronologie —
                        Phasen erscheinen eingerückt unter ihrer Mutter-Periode,
                        wie Untergruppen im Gruppen-Editor. Unter jeder Karte eine
                        Einfüge-Zeile; was sie anlegen kann, s. InsertSpec. */}
                    {flat.map((node, index) => {
                        const p = periods.find(x => x.id === node.id);
                        if (!p) return null;
                        const expanded = expandedId === p.id;
                        const isPhase = node.depth > 0;
                        // Subphasen (layer-engine ≥ 2.6.0): Kinder einer Phase —
                        // beliebig tief, im Datenmodell derselbe Typ.
                        // Die Wörter hängen an der Tiefe (i18n-Kontext): das Kind-Wort folgt
                        // aus dem eigenen — Periode → Phase, (Sub)phase → Subphase.
                        const selfKind = node.depth === 0 ? 'period' : node.depth === 1 ? 'phase' : 'subphase';
                        const childCount = t('periods.childCount', { context: selfKind, count: node.childIds.length });
                        const parentName = node.parentId
                            ? periods.find(x => x.id === node.parentId)?.name
                            : undefined;
                        // Verknüpfte Subphasen (layer-engine ≥ 2.11.0): Klasse und
                        // möglicher Partner (nächste Phase gleicher Tiefe).
                        const linkClass = periodChronology.linkClassOf.get(p.id);
                        const linkCandidateId = isPhase ? periodLinkCandidate(periodChronology, p.id) : undefined;
                        const linkCandidateName = linkCandidateId ? periods.find(x => x.id === linkCandidateId)?.name : undefined;
                        const nameOfPeriod = (id: ID) => periods.find(x => x.id === id)?.name ?? id;
                        const members = p.members
                            .map(id => allSus.find(s => s.id === id))
                            .filter((s): s is NonNullable<typeof s> => Boolean(s));

                        return (
                            <Box key={p.id} style={{ paddingLeft: node.depth * 26 }}>
                                <Card
                                    padding={0}
                                    my="xs"
                                    data-period-card={p.id}
                                    withBorder={isPhase}
                                    onContextMenu={e => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setGraphMenu({ x: e.clientX, y: e.clientY, kind: 'period', id: p.id, name: p.name });
                                    }}
                                >
                                    <Box
                                        onClick={() => {
                                            setExpandedId(expanded ? null : p.id);
                                        }}
                                        style={{
                                            width: '100%',
                                            padding: isPhase
                                                ? 'var(--mantine-spacing-xs) var(--mantine-spacing-md)'
                                                : 'var(--mantine-spacing-md)',
                                            cursor: 'pointer',
                                            borderLeft: isPhase ? `3px solid ${p.color}` : undefined,
                                        }}
                                    >
                                        <Group justify="space-between" wrap="nowrap">
                                            <Group wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                                                <ColorSwatch color={p.color} size={isPhase ? 14 : 18} />
                                                <Stack gap={0} style={{ minWidth: 0 }}>
                                                    <Group gap={6} wrap="nowrap">
                                                        <Text fw={isPhase ? 500 : 600} size={isPhase ? 'sm' : undefined} truncate>
                                                            {p.name}
                                                        </Text>
                                                        {isPhase && (
                                                            <Badge size="xs" variant="light" color="gray">
                                                                {t('periods.childOf', { context: selfKind, parent: parentName ?? '' })}
                                                            </Badge>
                                                        )}
                                                        {node.undated && (
                                                            <Badge size="xs" variant="light" color="orange">
                                                                {p.undated ? t('periods.undated') : t('periods.undatedInherited')}
                                                            </Badge>
                                                        )}
                                                        {node.childIds.length > 0 && (
                                                            <Badge size="xs" variant="light">
                                                                {childCount}
                                                            </Badge>
                                                        )}
                                                        {linkClass && (
                                                            <Tooltip label={t('periods.linkedTooltip')} withArrow>
                                                                <Badge size="xs" variant="light" color="grape" leftSection={<IconLink size={10} />}>
                                                                    {linkClass.map(nameOfPeriod).join(' = ')}
                                                                </Badge>
                                                            </Tooltip>
                                                        )}
                                                        {p.linkedToNext && !periodChronology.linkNext.has(p.id) && (
                                                            <Tooltip label={t('periods.linkOrphanTooltip')} withArrow>
                                                                <Badge size="xs" variant="light" color="orange" leftSection={<IconLinkOff size={10} />}>
                                                                    {t('periods.linkOrphan')}
                                                                </Badge>
                                                            </Tooltip>
                                                        )}
                                                    </Group>
                                                    <Text size="xs" c="dimmed">
                                                        {t('periods.suCount', { count: p.members.length })}
                                                        {node.childIds.length > 0 &&
                                                            ` ${t('periods.directUnknown', { context: selfKind })}`}
                                                    </Text>
                                                </Stack>
                                            </Group>
                                            <Group gap={4} wrap="nowrap">
                                                {isPhase && node.parentId && (
                                                    <Tooltip label={node.depth > 1 ? t('periods.detachFromPhase') : t('periods.detachFromPeriod')} withArrow>
                                                        <ActionIcon
                                                            variant="subtle"
                                                            onClick={e => {
                                                                e.stopPropagation();
                                                                runStructure(removeSubPeriod({
                                                                    parentId: node.parentId!,
                                                                    childId: p.id,
                                                                }));
                                                            }}
                                                            aria-label={t('periods.detachAria')}
                                                        >
                                                            <IconArrowBarUp size={16} />
                                                        </ActionIcon>
                                                    </Tooltip>
                                                )}
                                                {(p.linkedToNext || linkCandidateId) && (
                                                    <Tooltip
                                                        label={p.linkedToNext
                                                            ? (linkCandidateName
                                                                ? t('periods.unlinkWith', { name: linkCandidateName })
                                                                : t('periods.unlink'))
                                                            : t('periods.linkWithNext', { context: selfKind, name: linkCandidateName ?? '' })}
                                                        withArrow
                                                        multiline
                                                        w={280}
                                                    >
                                                        <ActionIcon
                                                            variant="subtle"
                                                            color={p.linkedToNext ? 'grape' : undefined}
                                                            onClick={e => {
                                                                e.stopPropagation();
                                                                toggleLink(p);
                                                            }}
                                                            aria-label={t('periods.linkAria')}
                                                        >
                                                            {p.linkedToNext ? <IconLink size={16} /> : <IconLinkOff size={16} />}
                                                        </ActionIcon>
                                                    </Tooltip>
                                                )}
                                                <Tooltip
                                                    label={p.undated
                                                        ? t('periods.undatedOff')
                                                        : t('periods.undatedOn')}
                                                    withArrow
                                                >
                                                    <ActionIcon
                                                        variant="subtle"
                                                        color={p.undated ? 'orange' : undefined}
                                                        onClick={e => {
                                                            e.stopPropagation();
                                                            runStructure(updatePeriod({ id: p.id, changes: { undated: !p.undated } }));
                                                        }}
                                                        aria-label={t('periods.undatedAria')}
                                                    >
                                                        {p.undated ? <IconCalendarOff size={16} /> : <IconCalendar size={16} />}
                                                    </ActionIcon>
                                                </Tooltip>
                                                <ActionIcon
                                                    variant="subtle"
                                                    onClick={e => { e.stopPropagation(); openEdit(p); }}
                                                    aria-label={t('common:edit')}
                                                >
                                                    <IconPencil size={16} />
                                                </ActionIcon>
                                                <ActionIcon
                                                    variant="subtle"
                                                    color="red"
                                                    onClick={e => { e.stopPropagation(); setDeleteTarget(p); }}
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
                                                {p.description && (
                                                    <Text size="sm" c="dimmed" fs="italic">{p.description}</Text>
                                                )}

                                                {/* PHASEN (2026-07-27): beschrifteter Einstieg —
                                                    das reine Icon in der Kopfzeile war nicht
                                                    auffindbar. */}
                                                <Text size="xs" c="dimmed" mb={4}>
                                                    {node.childIds.length === 0
                                                        ? t('periods.noChildren', { context: selfKind })
                                                        : t('periods.childrenBelow', { childCount })}
                                                </Text>
                                                {node.childIds.length === 0 && (
                                                    <InsertButton
                                                        options={[{ depth: node.depth + 1, parentId: p.id, afterSiblingId: null }]}
                                                        onPick={openInsert}
                                                    />
                                                )}
                                                <Divider />

                                                {/* Mitglieder als Chips wie im Relationen-Screen (2026-11-06: statt langer Liste). */}
                                                {members.length === 0 ? (
                                                    <Text size="sm" c="dimmed" fs="italic">{t('groups.noMembers')}</Text>
                                                ) : (
                                                    <Group gap={6} wrap="wrap">
                                                        {members.map(su => (
                                                            <SuChip
                                                                key={su.id}
                                                                label={su.name}
                                                                color={p.color}
                                                                clickTitle={t('eq.openInRelations')}
                                                                onClick={() => navigate(`/app/project/relations?su=${encodeURIComponent(su.id)}`)}
                                                                onRemove={() => handleRemoveMember(p.id, su.id)}
                                                            />
                                                        ))}
                                                    </Group>
                                                )}
                                                <Group gap="xs" mt="xs">
                                                    <SuPicker
                                                        label={t('periods.assignSus')}
                                                        buildOptions={() => periodPickerOptions(p)}
                                                        onPick={opt => pickSu(p.id, opt)}
                                                    />
                                                </Group>
                                                <Text size="xs" c="dimmed">
                                                    {t('periods.assignHint')}
                                                    {node.childIds.length > 0 &&
                                                        ` ${t('periods.directHint', { context: selfKind })}`}
                                                </Text>
                                            </Stack>
                                        </Box>
                                    </Collapse>
                                </Card>

                                <InsertButton options={insertOptionsAt(index + 1)} onPick={openInsert} />
                            </Box>
                        );
                    })}
                </Stack>

            {/* Rechtsklick-Menü: Sprung in den Graph (Flug zum Band) */}
            <ShowInGraphMenu target={graphMenu} onClose={() => setGraphMenu(null)} />

            {/* Create / Edit Modal */}
            <Modal opened={formOpened} onClose={closeForm} title={formTitle} centered>
                <Stack>
                    <TextInput
                        label={t('common:name')}
                        value={form.name}
                        onChange={e => {
                            const v = e.currentTarget.value;
                            setForm(f => ({ ...f, name: v }));
                        }}
                        placeholder={t('periods.namePlaceholder')}
                        data-autofocus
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
                    <Divider mt="xs" />
                    <Group justify="flex-end">
                        <Button variant="default" onClick={closeForm}>{t('common:cancel')}</Button>
                        <Button onClick={handleSave} disabled={!form.name.trim()}>{t('common:save')}</Button>
                    </Group>
                </Stack>
            </Modal>

            {/* Delete Confirm */}
            <Modal
                opened={deleteTarget !== null}
                onClose={() => setDeleteTarget(null)}
                title={t('periods.deleteTitle')}
                centered
                size="sm"
            >
                <Stack>
                    <Text>
                        <Trans t={t} i18nKey="groups.deleteConfirm" values={{ name: deleteTarget?.name ?? '' }} components={{ b: <Text component="span" fw={600} /> }} />
                    </Text>
                    <Text size="sm" c="dimmed">
                        {t('periods.deleteHint')}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setDeleteTarget(null)}>{t('common:cancel')}</Button>
                        <Button color="red" onClick={confirmDelete}>{t('common:delete')}</Button>
                    </Group>
                </Stack>
            </Modal>

            {/* Verknüpfen: SUs zwischen den Klassen-Phasen übernehmen? (2026-10-08) */}
            <Modal
                opened={linkDialog !== null}
                onClose={() => setLinkDialog(null)}
                title={linkDialog ? t('periods.linkDialogTitle', { names: linkDialog.linkClass.map(periodName).join(' = ') }) : ''}
                centered
                size="md"
            >
                {linkDialog && (
                    <Stack>
                        <Text size="sm">
                            {t('periods.linkDialogText', { count: linkDialog.enclosed.length })}
                        </Text>
                        <Stack gap={4} mah={260} style={{ overflowY: 'auto' }}>
                            {linkDialog.enclosed.map(e => (
                                <Text size="sm" key={e.suId}>
                                    <Text component="span" fw={600}>{suName(e.suId)}</Text>
                                    {`: ${e.fromPeriodId ? periodName(e.fromPeriodId) : t('periods.unassigned')} → ${periodName(e.targetId)}`}
                                </Text>
                            ))}
                        </Stack>
                        <Text size="sm" c="dimmed">
                            {t('periods.linkDialogHint')}
                        </Text>
                        <Group justify="flex-end">
                            <Button variant="default" onClick={() => setLinkDialog(null)}>{t('common:cancel')}</Button>
                            <Button
                                variant="default"
                                onClick={() => { finishLink(linkDialog.periodId, []); setLinkDialog(null); }}
                            >
                                {t('periods.linkOnly')}
                            </Button>
                            <Button
                                onClick={() => { finishLink(linkDialog.periodId, linkDialog.enclosed); setLinkDialog(null); }}
                            >
                                {t('periods.linkTakeover')}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            {/* Reassign Confirm — SUs mit bestehender Perioden-Zuordnung umziehen */}
            <Modal
                opened={reassignTarget !== null}
                onClose={() => setReassignTarget(null)}
                title={t('periods.reassignTitle')}
                centered
                size="sm"
            >
                {reassignTarget && (() => {
                    const targetName = periods.find(p => p.id === reassignTarget.periodId)?.name ?? '?';
                    const moves = reassignTarget.suIds.filter(id => suToPeriodName.has(id));
                    return (
                        <Stack>
                            <Text size="sm">
                                {t('periods.reassignText', { count: moves.length })}
                            </Text>
                            <Stack gap={4}>
                                {moves.map(id => (
                                    <Text size="sm" key={id}>
                                        <Text component="span" fw={600}>
                                            {allSus.find(s => s.id === id)?.name ?? id}
                                        </Text>
                                        {`: ${suToPeriodName.get(id)} → ${targetName}`}
                                    </Text>
                                ))}
                            </Stack>
                            <Text size="sm" c="dimmed">
                                {t('periods.reassignHint')}
                            </Text>
                            <Group justify="flex-end">
                                <Button variant="default" onClick={() => setReassignTarget(null)}>{t('common:cancel')}</Button>
                                <Button
                                    color="orange"
                                    onClick={() => {
                                        doAssign(reassignTarget.periodId, reassignTarget.suIds);
                                        setReassignTarget(null);
                                    }}
                                >
                                    {t('periods.reassign')}
                                </Button>
                            </Group>
                        </Stack>
                    );
                })()}
            </Modal>
        </Stack>
    );
}

export const feature: Feature = {
    id: 'periods',
    modal: true,
    path: '/app/project/periods',
    layout: 'app',
    scope: 'project',
    element: <PeriodsPage />,
    nav: {
        get label() {
            return i18n.t('structure:nav.periods');
        },
        Icon: IconCalendar,
        order: 30,
        get section() {
            return i18n.t('common:navSection.structure');
        },
    },
};
