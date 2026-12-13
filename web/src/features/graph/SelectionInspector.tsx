import { openEditor } from '../../app/editorModal';
/**
 * AUSWAHL-INSPEKTOR (2026-11-30): bei Auswahl mehrerer Knoten die
 * Aktionen, die sich auf alle anwenden lassen, z. B. ein Attribut gemeinsam
 * setzen (mit Rückfrage bei unterschiedlichen Werten oder Zuordnungen),
 * dazu Zeitgleich und Gleichsetzen; auch für gemischte Auswahl aus
 * Knoten und Gruppen. Steht in der rechten
 * Spalte des Graph-Screens anstelle des SU-Inspektors, sobald mehr als EIN
 * Knoten oder eine Kante markiert ist (GraphView › ZoomableCanvas rendert ihn
 * per Portal und reicht Auswahl + Aktionen herein).
 *
 * GEMEINSAM SETZEN: jedes Feld zeigt den Wert nur, wenn ALLE markierten SUs
 * ihn teilen; sonst die Verteilung („A (2) · B (1) · nicht gesetzt (3)"). Würde
 * eine Eingabe unterschiedliche vorhandene Werte überschreiben, kommt erst die
 * Rückfrage: alle überschreiben · nur leere füllen · abbrechen.
 */
import { ActionIcon, Badge, Box, Button, Checkbox, ColorSwatch, Group, NumberInput, Paper, ScrollArea, Select, Stack, Text, Textarea, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowsLeftRight, IconArrowsVertical, IconBinaryTree, IconEqual, IconFileExport, IconFocus2, IconLink, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import { Fragment, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAttributeDefs, selectAttributeValues } from '../../state/slices/attributeSlice';
import { selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { removeManyEdges, selectEdges } from '../../state/slices/graphSlice';
import { selectAllGroups } from '../../state/slices/groupSlice';
import { selectAllPeriods, selectPeriodChronology } from '../../state/slices/periodSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { selectAllSuTypes } from '../../state/slices/suTypeSlice';
import { setSuAttributeForClass } from '../../state/thunks/attributeThunks';
import { ATTRIBUTE_LIMITS, type AttributeDef, type AttributeValue } from '../../state/types/domain';
import { formatAttributeValue, groupAttributeDefs } from '../../state/utils/attributes';
import { contemporaryClassOf } from '../../state/utils/contemporary';
import { buildSameAsRep } from '../../state/utils/sameAs';

export interface SelectionNode { id: string; name: string }
export interface SelectionGroup { id: string; name: string; color: string; virtual: boolean; memberIds: string[] }
export interface SelectionEdge { id: string; fromId: string; toId: string; fromName: string; toName: string }
/** Ganz markierte Gruppenphase bzw. Zeitgleich-Klasse (nur Anzeige). */
export interface SelectionUnit { id: string; label: string; color?: string; count: number }

export interface SelectionInspectorProps {
    width: number;
    /** Alle markierten Knoten (sortiert). */
    nodes: SelectionNode[];
    /** Ganz markierte Gruppen (oberste Ebene) und die übrigen Knoten. */
    groups: SelectionGroup[];
    looseNodes: SelectionNode[];
    phases: SelectionUnit[];
    classes: SelectionUnit[];
    edges: SelectionEdge[];
    onClose: () => void;
    onClear: () => void;
    onFlyTo: (nodeId: string) => void;
    onFlyToGroup: (group: SelectionGroup) => void;
    onDeselect: (nodeIds: string[]) => void;
    onDeselectEdges: (edgeIds: string[]) => void;
    onSelectNodes: (nodeIds: string[]) => void;
    /** Alle markierten Knoten zeitgleich setzen bzw. gleichsetzen. */
    onSetClass: (kind: 'contemporary' | 'sameAs') => void;
    onNewGroup: () => void;
    /** Ganze Auswahl in die Gruppe (ganz markierte Gruppen werden Untergruppen). */
    onAssignToGroup: (groupId: string) => void;
    onAssignPeriod: (periodId: string, nodeIds: string[]) => void;
    onAssignType: (typeName: string, subtype: string | undefined, nodeIds: string[]) => void;
    /** Übrige Funktionen des Kontextmenüs (s. GraphActions). */
    actions: GraphActionsProps;
}

const SEP = '\u0000';
const keyOf = (v: unknown) => (v === undefined ? '' : JSON.stringify(v));

interface Part { key: string; label: string; count: number; set: boolean }

/** Verteilung der Werte über die markierten SUs (gesetzte zuerst, häufigste vorn). */
function distribute<T>(ids: string[], valueOf: (id: string) => T | undefined, format: (v: T) => string, unsetLabel: string) {
    const parts = new Map<string, Part>();
    for (const id of ids) {
        const v = valueOf(id);
        const key = keyOf(v);
        const p = parts.get(key);
        if (p) p.count++;
        else parts.set(key, { key, label: v === undefined ? unsetLabel : format(v), count: 1, set: v !== undefined });
    }
    const list = [...parts.values()].sort((a, b) => Number(b.set) - Number(a.set) || b.count - a.count);
    return { parts: list, uniform: list.length <= 1 };
}

function SectionTitle({ children }: { children: ReactNode }) {
    return (
        <Text size="xs" fw={700} c="dimmed" tt="uppercase" mt="sm" mb={4} style={{ letterSpacing: '0.04em', borderBottom: '1px solid var(--mantine-color-default-border)' }}>
            {children}
        </Text>
    );
}

/** Rückfrage vor dem Überschreiben unterschiedlicher Werte. */
function ConfirmBox({ text, parts, onAll, allLabel, onEmpty, emptyLabel, onCancel }: {
    text: string;
    parts: Part[];
    onAll: () => void;
    allLabel: string;
    onEmpty?: () => void;
    emptyLabel?: string;
    onCancel: () => void;
}) {
    const { t } = useTranslation(['graph', 'common']);
    return (
        <Paper withBorder p={8} mt={4} radius="sm" style={{ borderLeft: '3px solid var(--mantine-color-orange-6)' }}>
            <Text size="xs" fw={600}>{text}</Text>
            <Text size="xs" c="dimmed" mb={6} style={{ overflowWrap: 'anywhere' }}>
                {parts.map(p => `${p.label} (${p.count})`).join(' · ')}
            </Text>
            <Group gap={6}>
                <Button size="compact-xs" color="orange" onClick={onAll}>{allLabel}</Button>
                {onEmpty && emptyLabel && <Button size="compact-xs" variant="default" onClick={onEmpty}>{emptyLabel}</Button>}
                <Button size="compact-xs" variant="default" onClick={onCancel}>{t('common:cancel')}</Button>
            </Group>
        </Paper>
    );
}

interface JointControl<T> {
    /** Alle markierten SUs teilen denselben Stand (auch: alle ohne Wert). */
    uniform: boolean;
    /** Der gemeinsame Wert; undefined bei „nicht gesetzt" oder unterschiedlich. */
    value: T | undefined;
    /** Platzhalter des Felds: „unterschiedliche Werte" bzw. „nicht gesetzt". */
    placeholder: string;
    request: (v: T | undefined) => void;
}

/**
 * EINE Zeile „gemeinsam setzen": Name links, Feld rechts, darunter Verteilung
 * und ggf. die Rückfrage.
 */
function JointRow<T>({ label, tooltip, ids, valueOf, format, apply, children }: {
    label: string;
    tooltip?: string;
    ids: string[];
    valueOf: (id: string) => T | undefined;
    format: (v: T) => string;
    apply: (ids: string[], v: T | undefined) => void;
    children: (ctl: JointControl<T>) => ReactNode;
}) {
    const { t } = useTranslation('graph');
    const unset = t('selInspector.unset');
    const { parts, uniform } = distribute(ids, valueOf, format, unset);
    const [pending, setPending] = useState<{ value: T | undefined; targets: string[]; empties: string[]; parts: Part[] } | null>(null);
    const value = uniform && ids.length > 0 ? valueOf(ids[0]) : undefined;

    function request(v: T | undefined) {
        const key = keyOf(v);
        const targets = ids.filter(id => keyOf(valueOf(id)) !== key);
        if (targets.length === 0) { setPending(null); return; }
        const conflicts = targets.filter(id => valueOf(id) !== undefined);
        // Kein Risiko: alle teilen denselben Stand, oder es wird nichts Gesetztes überschrieben.
        if (uniform || conflicts.length === 0) {
            setPending(null);
            apply(targets, v);
            return;
        }
        setPending({
            value: v,
            targets,
            empties: targets.filter(id => valueOf(id) === undefined),
            parts: distribute(conflicts, valueOf, format, unset).parts,
        });
    }

    return (
        <div style={{ display: 'contents' }}>
            <Tooltip label={tooltip} disabled={!tooltip} withArrow openDelay={300}>
                <Text size="xs" pt={5} style={{ overflowWrap: 'anywhere' }}>{label}</Text>
            </Tooltip>
            <div style={{ minWidth: 0 }}>
                {children({ uniform, value, placeholder: uniform ? unset : t('selInspector.mixed'), request })}
                {!uniform && !pending && (
                    <Text size="xs" c="orange" mt={2} style={{ overflowWrap: 'anywhere' }}>
                        {t('selInspector.mixedParts', { parts: parts.map(p => `${p.label} (${p.count})`).join(' · ') })}
                    </Text>
                )}
                {pending && (
                    <ConfirmBox
                        text={t('selInspector.confirmText', {
                            count: pending.targets.length - pending.empties.length,
                            value: pending.value === undefined ? unset : format(pending.value),
                        })}
                        parts={pending.parts}
                        allLabel={t('selInspector.confirmAll', { count: pending.targets.length })}
                        onAll={() => { apply(pending.targets, pending.value); setPending(null); }}
                        emptyLabel={t('selInspector.confirmEmpty', { count: pending.empties.length })}
                        onEmpty={pending.value !== undefined && pending.empties.length > 0
                            ? () => { apply(pending.empties, pending.value); setPending(null); }
                            : undefined}
                        onCancel={() => setPending(null)}
                    />
                )}
            </div>
        </div>
    );
}

/** Text-/Zahlenfeld mit Entwurf: übernimmt erst beim Verlassen bzw. mit Enter, und nur nach einer Änderung. */
function DraftText({ value, placeholder, onCommit }: { value: string; placeholder: string; onCommit: (v: string) => void }) {
    const [draft, setDraft] = useState(value);
    const [dirty, setDirty] = useState(false);
    const commit = () => {
        if (!dirty) return;
        setDirty(false);
        onCommit(draft.trim().slice(0, ATTRIBUTE_LIMITS.stringLen));
    };
    return (
        <Textarea
            autosize
            minRows={1}
            maxRows={5}
            maxLength={ATTRIBUTE_LIMITS.stringLen}
            placeholder={placeholder}
            value={draft}
            onChange={e => { setDraft(e.currentTarget.value); setDirty(true); }}
            onBlur={commit}
        />
    );
}

function DraftNumber({ value, placeholder, onCommit }: { value: number | undefined; placeholder: string; onCommit: (v: number | undefined) => void }) {
    const [draft, setDraft] = useState<number | string>(value ?? '');
    const [dirty, setDirty] = useState(false);
    const commit = () => {
        if (!dirty) return;
        setDirty(false);
        onCommit(typeof draft === 'number' && Number.isFinite(draft) ? draft : undefined);
    };
    return (
        <NumberInput
            w={140}
            placeholder={placeholder}
            value={draft}
            onChange={v => { setDraft(v); setDirty(true); }}
            onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        />
    );
}

function AttributeRow({ def, ids }: { def: AttributeDef; ids: string[] }) {
    const { t } = useTranslation(['graph', 'common']);
    const dispatch = useAppDispatch();
    const values = useAppSelector(selectAttributeValues);
    const words = { yes: t('common:yes'), no: t('common:no') };
    // Ja/Nein: „Nein" und „nicht gesetzt" sind dasselbe (wie im Merkmale-Feld).
    const valueOf = (id: string): AttributeValue | undefined => {
        const v = values[id]?.[def.id];
        return def.type === 'boolean' ? (v === true ? true : undefined) : v;
    };
    const apply = (targets: string[], v: AttributeValue | undefined) => {
        // Je SU über die ganze Gleichsetzungs-Klasse; ein Task = ein Undo-Schritt.
        for (const id of targets) dispatch(setSuAttributeForClass(id, def.id, v));
        notifications.show({ message: t('selInspector.attributeSet', { name: def.name, count: targets.length }) });
    };
    return (
        <JointRow<AttributeValue>
            label={def.name}
            tooltip={def.description}
            ids={ids}
            valueOf={valueOf}
            format={v => formatAttributeValue(v, words)}
            apply={apply}
        >
            {({ uniform, value, placeholder, request }) => {
                switch (def.type) {
                    case 'boolean':
                        return (
                            <Checkbox
                                mt={5}
                                checked={uniform && value === true}
                                indeterminate={!uniform}
                                label={!uniform ? t('selInspector.mixed') : value === true ? words.yes : words.no}
                                onChange={e => request(e.currentTarget.checked ? true : undefined)}
                            />
                        );
                    case 'number':
                        return (
                            <DraftNumber
                                key={keyOf(value) + String(uniform)}
                                value={typeof value === 'number' ? value : undefined}
                                placeholder={placeholder}
                                onCommit={request}
                            />
                        );
                    case 'enum':
                        return (
                            <Select
                                data={def.options ?? []}
                                value={typeof value === 'string' ? value : null}
                                onChange={v => request(v ?? undefined)}
                                placeholder={placeholder}
                                clearable
                                searchable
                            />
                        );
                    case 'string':
                        return (
                            <DraftText
                                key={keyOf(value) + String(uniform)}
                                value={typeof value === 'string' ? value : ''}
                                placeholder={placeholder}
                                onCommit={v => request(v || undefined)}
                            />
                        );
                }
            }}
        </JointRow>
    );
}

const GRID: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'fit-content(130px) minmax(0, 1fr)',
    columnGap: 'var(--mantine-spacing-sm)',
    rowGap: 6,
    alignItems: 'start',
};

export type GraphActionRel = 'juenger' | 'aelter' | 'contemporary' | 'sameAs';

/**
 * ÜBRIGE FUNKTIONEN DES KONTEXTMENÜS (2026-11-30; alle Funktionen des
 * Kontextmenüs stehen auch im Inspektor, ausgedünnt bei
 * Mehrfachauswahl): Relation zu anzuklickenden Ziel-SUs, virtuelle
 * Gruppe, Gruppenphase, aus Gruppe entfernen, zwischen Perioden einordnen,
 * Minigraph, Export. Wirkt auf die Markierung im Graphen. Steht im Auswahl-
 * Inspektor und — für EINE markierte SU — im Tab „Aktionen" des SU-Inspektors.
 */
export interface GraphActionsProps {
    /** Zahl der SUs, auf die die Aktionen wirken. */
    count: number;
    /** Startet den Modus „Ziel-SUs im Graphen anklicken". */
    onRelation: (rel: GraphActionRel) => void;
    onNeighborhood: () => void;
    onExport: () => void;
    onNewVirtualGroup: () => void;
    virtualGroups: { id: string; name: string }[];
    onAssignVirtualGroup: (groupId: string) => void;
    groupPhases: { id: string; label: string }[];
    onAssignGroupPhase: (phaseId: string) => void;
    /** Gruppen, in denen markierte SUs direkt liegen (leer = Abschnitt entfällt). */
    removableGroups: { id: string; name: string; color: string; count: number }[];
    onRemoveFromGroup: (groupId: string) => void;
    /** Schranken-Dialog; fehlt = nicht anbieten. */
    onBetweenPeriods?: () => void;
}

export function GraphActions(props: GraphActionsProps) {
    const { t } = useTranslation('graph');
    return (
        <>
            <SectionTitle>{t('selInspector.sectionRelation')}</SectionTitle>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <Button variant="default" leftSection={<IconLink size={14} />} onClick={() => props.onRelation('juenger')}>{t('selInspector.relYounger')}</Button>
                <Button variant="default" leftSection={<IconLink size={14} />} onClick={() => props.onRelation('aelter')}>{t('selInspector.relOlder')}</Button>
                <Button variant="default" leftSection={<IconArrowsLeftRight size={14} />} onClick={() => props.onRelation('contemporary')}>{t('selInspector.relContemporary')}</Button>
                <Button variant="default" leftSection={<IconEqual size={14} />} onClick={() => props.onRelation('sameAs')}>{t('selInspector.relSameAs')}</Button>
            </div>
            <Text size="xs" c="dimmed" mt={4}>{t('selInspector.relHint', { count: props.count })}</Text>

            <SectionTitle>{t('selInspector.sectionMoreGroups')}</SectionTitle>
            <Stack gap={6}>
                <Group gap={6} grow>
                    <Button variant="default" leftSection={<IconPlus size={14} />} onClick={props.onNewVirtualGroup}>{t('selInspector.newVirtualGroup')}</Button>
                </Group>
                {props.virtualGroups.length > 0 && (
                    <Select
                        data={props.virtualGroups.map(g => ({ value: g.id, label: g.name }))}
                        value={null}
                        onChange={v => { if (v) props.onAssignVirtualGroup(v); }}
                        placeholder={t('menu.addToVirtualGroup')}
                        searchable
                    />
                )}
                {props.groupPhases.length > 0 && (
                    <Select
                        data={props.groupPhases.map(p => ({ value: p.id, label: p.label }))}
                        value={null}
                        onChange={v => { if (v) props.onAssignGroupPhase(v); }}
                        placeholder={t('menu.addToGroupPhase')}
                        searchable
                    />
                )}
                {props.removableGroups.length > 0 && (
                    <Box>
                        <Text size="xs" c="dimmed" mb={2}>{t('menu.removeFromGroup')}</Text>
                        <Group gap={4}>
                            {props.removableGroups.map(g => (
                                <Button
                                    key={g.id}
                                    size="compact-xs"
                                    variant="default"
                                    leftSection={<ColorSwatch color={g.color} size={8} />}
                                    rightSection={<IconX size={10} />}
                                    onClick={() => props.onRemoveFromGroup(g.id)}
                                >
                                    {g.name}{g.count > 1 ? ` (${g.count})` : ''}
                                </Button>
                            ))}
                        </Group>
                    </Box>
                )}
                {props.onBetweenPeriods && (
                    <Button variant="default" leftSection={<IconArrowsVertical size={14} />} onClick={props.onBetweenPeriods}>
                        {t('menu.betweenPeriods')}
                    </Button>
                )}
            </Stack>

            <SectionTitle>{t('menu.sectionShow')}</SectionTitle>
            <Group gap={6} grow>
                <Button variant="default" leftSection={<IconBinaryTree size={14} />} onClick={props.onNeighborhood}>{t('selInspector.neighborhood')}</Button>
                <Button variant="default" leftSection={<IconFileExport size={14} />} onClick={props.onExport}>{t('selInspector.export')}</Button>
            </Group>
        </>
    );
}

export function SelectionInspector(props: SelectionInspectorProps) {
    const { width, nodes, groups, looseNodes, phases, classes, edges } = props;
    const { t } = useTranslation(['graph', 'common', 'structure']);
    const dispatch = useAppDispatch();
    const allSus = useAppSelector(selectAllSus);
    const allGroups = useAppSelector(selectAllGroups);
    const allPeriods = useAppSelector(selectAllPeriods);
    const chronology = useAppSelector(selectPeriodChronology);
    const typeDefs = useAppSelector(selectAllSuTypes);
    const attributeDefs = useAppSelector(selectAttributeDefs);
    const domainEdges = useAppSelector(selectEdges);
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);

    const nodeIds = useMemo(() => nodes.map(n => n.id), [nodes]);
    const suById = useMemo(() => new Map(allSus.map(s => [s.id, s])), [allSus]);

    // ── Zeitgleich / Gleichsetzen ────────────────────────────────────────
    /** Alle markierten Knoten liegen schon in EINER Zeitgleich-Klasse. */
    const alreadyContemporary = useMemo(() => {
        if (nodeIds.length < 2) return false;
        const cls = new Set(contemporaryClassOf(contemporaryPairs, nodeIds[0]));
        return nodeIds.every(id => cls.has(id));
    }, [nodeIds, contemporaryPairs]);

    // ── Gruppe ───────────────────────────────────────────────────────────
    const realGroups = useMemo(
        () => allGroups.filter(g => !g.virtual).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
        [allGroups],
    );
    const groupOfSu = useMemo(() => {
        const m = new Map<string, string>();
        for (const g of realGroups) for (const id of g.members) m.set(id, g.id);
        return m;
    }, [realGroups]);
    const groupName = (id: string) => allGroups.find(g => g.id === id)?.name ?? id;
    const looseIds = useMemo(() => looseNodes.map(n => n.id), [looseNodes]);
    const groupDist = distribute(looseIds, id => groupOfSu.get(id), groupName, t('selInspector.noGroup'));
    const commonGroup = groupDist.uniform && looseIds.length > 0 ? groupOfSu.get(looseIds[0]) : undefined;
    const [groupPending, setGroupPending] = useState<{ groupId: string; parts: Part[]; count: number } | null>(null);
    function requestGroup(groupId: string | null) {
        if (!groupId) return;
        // Vorsicht bei unterschiedlichen Zuordnungen: SUs aus ANDEREN Gruppen würden verschoben.
        const moved = looseIds.filter(id => groupOfSu.has(id) && groupOfSu.get(id) !== groupId);
        if (moved.length === 0 || (groupDist.uniform && groups.length === 0)) {
            setGroupPending(null);
            props.onAssignToGroup(groupId);
            return;
        }
        setGroupPending({
            groupId,
            count: moved.length,
            parts: distribute(moved, id => groupOfSu.get(id), groupName, t('selInspector.noGroup')).parts,
        });
    }
    const singleGroup = groups.length === 1 && !groups[0].virtual ? groups[0] : null;

    // ── Periode ──────────────────────────────────────────────────────────
    const periodOfSu = useMemo(() => {
        const m = new Map<string, string>();
        for (const p of allPeriods) for (const id of p.members) if (!m.has(id)) m.set(id, p.id);
        return m;
    }, [allPeriods]);
    const periodName = (id: string) => allPeriods.find(p => p.id === id)?.name ?? id;
    const periodData = useMemo(
        () => chronology.flat.flatMap(n => {
            const p = allPeriods.find(x => x.id === n.id);
            return p ? [{ value: p.id, label: `${'   '.repeat(n.depth)}${p.name}` }] : [];
        }),
        [chronology, allPeriods],
    );

    // ── Typ ──────────────────────────────────────────────────────────────
    const typeOf = (id: string): string | undefined => {
        const su = suById.get(id);
        if (!su?.type || su.type === 'other') return undefined;
        return `${su.type}${SEP}${su.subtype ?? ''}`;
    };
    const formatType = (v: string) => {
        const [type, sub] = v.split(SEP);
        return sub ? `${type} · ${sub}` : type;
    };
    const typeData = useMemo(() => {
        const out: { value: string; label: string }[] = [];
        for (const def of typeDefs) {
            out.push({ value: `${def.name}${SEP}`, label: def.name });
            for (const sub of def.subtypes ?? []) out.push({ value: `${def.name}${SEP}${sub.name}`, label: `${def.name} · ${sub.name}` });
        }
        return out;
    }, [typeDefs]);

    // ── Relationen (markierte Kanten) ────────────────────────────────────
    const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
    /** Relationen im Store hinter einer Layout-Kante (alle zwischen den beiden Gleichsetzungs-Klassen). */
    function domainEdgeIds(list: SelectionEdge[]): string[] {
        const rep = buildSameAsRep(sameAsPairs, allSus.map(s => s.id));
        const repOf = (id: string) => rep.get(id) ?? id;
        const wanted = new Set(list.map(e => `${e.fromId}|${e.toId}`));
        return domainEdges.filter(e => wanted.has(`${repOf(e.from)}|${repOf(e.to)}`)).map(e => e.id);
    }
    function deleteEdges(list: SelectionEdge[]) {
        const ids = domainEdgeIds(list);
        setConfirmDelete(null);
        if (ids.length === 0) return;
        dispatch(removeManyEdges(ids));
        props.onDeselectEdges(list.map(e => e.id));
        notifications.show({ message: t('selInspector.edgesDeleted', { count: ids.length }) });
    }

    const containers = groups.length + phases.length + classes.length;

    return (
        <Box
            component="aside"
            aria-label={t('selInspector.title')}
            style={{
                width,
                flexShrink: 0,
                display: 'flex',
                flexDirection: 'column',
                border: '1px solid var(--mantine-color-default-border)',
                borderRadius: 'var(--mantine-radius-md)',
                background: 'var(--mantine-color-body)',
                height: '100%',
                minHeight: 0,
            }}
        >
            <Group justify="space-between" align="flex-start" wrap="nowrap" px="md" pt="sm" pb={6}>
                <Box style={{ minWidth: 0 }}>
                    <Text size="xs" c="dimmed" fw={600} tt="uppercase" style={{ letterSpacing: '0.05em' }}>
                        {t('common:inspector.title')}
                    </Text>
                    <Text fw={700} size="xl" truncate>{t('selInspector.title')}</Text>
                    <Group gap={6} mt={2}>
                        {nodes.length > 0 && <Badge variant="default" size="sm">{t('selInspector.countSus', { count: nodes.length })}</Badge>}
                        {groups.length > 0 && <Badge variant="default" size="sm">{t('selInspector.countGroups', { count: groups.length })}</Badge>}
                        {phases.length > 0 && <Badge variant="default" size="sm">{t('selInspector.countPhases', { count: phases.length })}</Badge>}
                        {classes.length > 0 && <Badge variant="default" size="sm">{t('selInspector.countClasses', { count: classes.length })}</Badge>}
                        {edges.length > 0 && <Badge variant="default" size="sm">{t('selInspector.countEdges', { count: edges.length })}</Badge>}
                    </Group>
                </Box>
                <Group gap={4} wrap="nowrap">
                    <Button variant="default" onClick={props.onClear}>{t('selInspector.clear')}</Button>
                    <Tooltip label={t('common:inspector.close')}>
                        <ActionIcon variant="subtle" color="gray" onClick={props.onClose} aria-label={t('common:inspector.close')}>
                            <IconX size={16} />
                        </ActionIcon>
                    </Tooltip>
                </Group>
            </Group>

            <ScrollArea type="auto" style={{ flex: 1, minHeight: 0 }}>
                <Box px="md" pb="md">
                    {/* ── Markierte Relationen ── */}
                    {edges.length > 0 && (
                        <>
                            <SectionTitle>{t('selInspector.sectionEdges')}</SectionTitle>
                            <Stack gap={2}>
                                {edges.map(e => (
                                    <Group key={e.id} gap={4} wrap="nowrap" justify="space-between">
                                        <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>
                                            {t('selInspector.edgeLabel', { from: e.fromName, to: e.toName })}
                                        </Text>
                                        <Tooltip label={t('selInspector.edgeSelectEnds')} withArrow>
                                            <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => props.onSelectNodes([e.fromId, e.toId])} aria-label={t('selInspector.edgeSelectEnds')}>
                                                <IconFocus2 size={14} />
                                            </ActionIcon>
                                        </Tooltip>
                                        {confirmDelete === e.id ? (
                                            <Button size="compact-xs" color="red" onClick={() => deleteEdges([e])}>{t('selInspector.reallyDelete')}</Button>
                                        ) : (
                                            <Tooltip label={t('selInspector.edgeDelete')} withArrow>
                                                <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setConfirmDelete(e.id)} aria-label={t('selInspector.edgeDelete')}>
                                                    <IconTrash size={14} />
                                                </ActionIcon>
                                            </Tooltip>
                                        )}
                                    </Group>
                                ))}
                            </Stack>
                            {edges.length > 1 && (
                                <Button
                                    mt={6}
                                    size="compact-xs"
                                    variant={confirmDelete === 'all' ? 'filled' : 'default'}
                                    color={confirmDelete === 'all' ? 'red' : undefined}
                                    leftSection={<IconTrash size={12} />}
                                    onClick={() => (confirmDelete === 'all' ? deleteEdges(edges) : setConfirmDelete('all'))}
                                >
                                    {confirmDelete === 'all' ? t('selInspector.reallyDeleteAll', { count: edges.length }) : t('selInspector.edgeDeleteAll', { count: edges.length })}
                                </Button>
                            )}
                            <Text size="xs" c="dimmed" mt={4}>{t('selInspector.edgeHint')}</Text>
                        </>
                    )}

                    {/* ── Zeitgleich / Gleichsetzen ── */}
                    {nodes.length >= 2 && (
                        <>
                            <SectionTitle>{t('selInspector.sectionClass')}</SectionTitle>
                            <Group gap={6} grow>
                                <Button
                                    variant="default"
                                    leftSection={<IconArrowsLeftRight size={14} />}
                                    disabled={alreadyContemporary}
                                    onClick={() => props.onSetClass('contemporary')}
                                >
                                    {t('selInspector.setContemporary')}
                                </Button>
                                <Button
                                    variant="default"
                                    leftSection={<IconEqual size={14} />}
                                    onClick={() => props.onSetClass('sameAs')}
                                >
                                    {t('selInspector.setSameAs')}
                                </Button>
                            </Group>
                            <Text size="xs" c="dimmed" mt={4}>
                                {alreadyContemporary ? t('selInspector.alreadyContemporary') : t('selInspector.classHint', { count: nodes.length })}
                            </Text>
                        </>
                    )}

                    {/* ── Gruppen (auch: Knoten UND Gruppen markiert) ── */}
                    {nodes.length > 0 && (
                        <>
                            <SectionTitle>{t('selInspector.sectionGroups')}</SectionTitle>
                            {containers > 0 && (
                                <Stack gap={2} mb={6}>
                                    {groups.map(g => (
                                        <Group key={g.id} gap={6} wrap="nowrap">
                                            <ColorSwatch color={g.color} size={10} style={{ flexShrink: 0 }} />
                                            <Text size="sm" fw={600} truncate style={{ flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={() => props.onFlyToGroup(g)}>
                                                {g.name}
                                            </Text>
                                            <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>{t('selInspector.countSus', { count: g.memberIds.length })}</Text>
                                            <Button size="compact-xs" variant="subtle" onClick={() => openEditor('groups', g.id)}>
                                                {t('selInspector.openEditor')}
                                            </Button>
                                            <ActionIcon size="xs" variant="subtle" color="gray" onClick={() => props.onDeselect(g.memberIds)} aria-label={t('selection.removeGroup')}>
                                                <IconX size={11} />
                                            </ActionIcon>
                                        </Group>
                                    ))}
                                    {phases.map(p => (
                                        <Group key={`p-${p.id}`} gap={6} wrap="nowrap">
                                            <ColorSwatch color={p.color ?? '#868e96'} size={10} style={{ flexShrink: 0 }} />
                                            <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>{t('selInspector.phaseLabel', { name: p.label })}</Text>
                                            <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>{t('selInspector.countSus', { count: p.count })}</Text>
                                        </Group>
                                    ))}
                                    {classes.map(c => (
                                        <Group key={`c-${c.id}`} gap={6} wrap="nowrap">
                                            <IconArrowsLeftRight size={12} style={{ flexShrink: 0 }} />
                                            <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>{t('selInspector.classLabel', { names: c.label })}</Text>
                                        </Group>
                                    ))}
                                </Stack>
                            )}
                            {singleGroup && looseNodes.length > 0 && (
                                <Button fullWidth variant="default" mb={6} onClick={() => props.onAssignToGroup(singleGroup.id)}>
                                    {t('selInspector.addLooseToGroup', { count: looseNodes.length, group: singleGroup.name })}
                                </Button>
                            )}
                            <Group gap={6} wrap="nowrap" align="flex-start">
                                <Select
                                    style={{ flex: 1, minWidth: 0 }}
                                    data={realGroups.map(g => ({ value: g.id, label: g.name }))}
                                    value={groups.length === 0 ? commonGroup ?? null : null}
                                    onChange={requestGroup}
                                    placeholder={groups.length > 0 ? t('selInspector.groupTarget') : groupDist.uniform ? t('selInspector.noGroup') : t('selInspector.mixed')}
                                    searchable
                                    nothingFoundMessage={t('selInspector.noGroups')}
                                />
                                <Button variant="default" leftSection={<IconPlus size={14} />} onClick={props.onNewGroup}>
                                    {t('selInspector.newGroup')}
                                </Button>
                            </Group>
                            {!groupDist.uniform && !groupPending && (
                                <Text size="xs" c="orange" mt={2} style={{ overflowWrap: 'anywhere' }}>
                                    {t('selInspector.mixedParts', { parts: groupDist.parts.map(p => `${p.label} (${p.count})`).join(' · ') })}
                                </Text>
                            )}
                            {groups.length > 0 && (
                                <Text size="xs" c="dimmed" mt={2}>{t('selInspector.groupsBecomeSubgroups')}</Text>
                            )}
                            {groupPending && (
                                <ConfirmBox
                                    text={t('selInspector.groupConfirm', { count: groupPending.count, group: groupName(groupPending.groupId) })}
                                    parts={groupPending.parts}
                                    allLabel={t('selInspector.groupConfirmAll')}
                                    onAll={() => { const id = groupPending.groupId; setGroupPending(null); props.onAssignToGroup(id); }}
                                    onCancel={() => setGroupPending(null)}
                                />
                            )}
                        </>
                    )}

                    {/* ── Gemeinsame Zuordnungen ── */}
                    {nodes.length > 0 && (
                        <>
                            <SectionTitle>{t('selInspector.sectionAssign', { count: nodes.length })}</SectionTitle>
                            <div style={GRID}>
                                <JointRow<string>
                                    label={t('selInspector.type')}
                                    ids={nodeIds}
                                    valueOf={typeOf}
                                    format={formatType}
                                    apply={(ids, v) => {
                                        if (!v) return;
                                        const [type, sub] = v.split(SEP);
                                        props.onAssignType(type, sub || undefined, ids);
                                    }}
                                >
                                    {({ value, placeholder, request }) => (
                                        <Select
                                            data={value && !typeData.some(o => o.value === value) ? [...typeData, { value, label: formatType(value) }] : typeData}
                                            value={value ?? null}
                                            onChange={v => { if (v) request(v); }}
                                            placeholder={placeholder}
                                            searchable
                                            allowDeselect={false}
                                        />
                                    )}
                                </JointRow>
                                {periodData.length > 0 && (
                                    <JointRow<string>
                                        label={t('selInspector.period')}
                                        ids={nodeIds}
                                        valueOf={id => periodOfSu.get(id)}
                                        format={periodName}
                                        apply={(ids, v) => { if (v) props.onAssignPeriod(v, ids); }}
                                    >
                                        {({ value, placeholder, request }) => (
                                            <Select
                                                data={periodData}
                                                value={value ?? null}
                                                onChange={v => { if (v) request(v); }}
                                                placeholder={placeholder}
                                                searchable
                                                allowDeselect={false}
                                            />
                                        )}
                                    </JointRow>
                                )}
                            </div>
                        </>
                    )}

                    {/* ── Übrige Funktionen des Kontextmenüs ── */}
                    {nodes.length > 0 && <GraphActions {...props.actions} />}

                    {/* ── Attribute gemeinsam setzen ── */}
                    {nodes.length > 0 && attributeDefs.length > 0 && (
                        <>
                            <SectionTitle>{t('selInspector.sectionAttributes', { count: nodes.length })}</SectionTitle>
                            <div style={GRID}>
                                {groupAttributeDefs(attributeDefs).map((section, _i, all) => (
                                    <Fragment key={section.group ?? ''}>
                                        {(section.group || all.length > 1) && (
                                            <Text size="xs" fw={600} c="dimmed" mt={4} style={{ gridColumn: '1 / -1' }}>
                                                {section.group ?? t('structure:attributes.ungrouped')}
                                            </Text>
                                        )}
                                        {section.defs.map(def => <AttributeRow key={def.id} def={def} ids={nodeIds} />)}
                                    </Fragment>
                                ))}
                            </div>
                        </>
                    )}

                    {/* ── Markierte SUs ── */}
                    {nodes.length > 0 && (
                        <>
                            <SectionTitle>{t('selInspector.sectionSus', { count: nodes.length })}</SectionTitle>
                            <Group gap={4}>
                                {nodes.slice(0, 60).map(n => (
                                    <Badge
                                        key={n.id}
                                        variant="default"
                                        size="sm"
                                        style={{ cursor: 'pointer', textTransform: 'none' }}
                                        onClick={() => props.onFlyTo(n.id)}
                                        rightSection={
                                            <ActionIcon
                                                size={12}
                                                variant="transparent"
                                                color="gray"
                                                onClick={ev => { ev.stopPropagation(); props.onDeselect([n.id]); }}
                                                aria-label={t('selection.remove')}
                                            >
                                                <IconX size={10} />
                                            </ActionIcon>
                                        }
                                    >
                                        {n.name}
                                    </Badge>
                                ))}
                                {nodes.length > 60 && <Text size="xs" c="dimmed">{t('selInspector.more', { count: nodes.length - 60 })}</Text>}
                            </Group>
                        </>
                    )}
                </Box>
            </ScrollArea>
        </Box>
    );
}
