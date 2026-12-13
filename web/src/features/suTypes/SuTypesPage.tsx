/**
 * Typen-Menü (2026-07-24): verwaltet die SU-Typen und ihre
 * Zeichenform im Graphen. Zwei feste Typen — 'Deposit' (Rechteck) und
 * 'Interface' (Ellipse) — plus benutzerdefinierte; die Form ist je Typ
 * umstellbar. `SU.type` referenziert den Typ-NAMEN: Löschen eines noch
 * benutzten Typs lässt die SUs unangetastet (Form fällt auf Rechteck
 * zurück), die Seite zeigt die Verwendungs-Zahl dazu an.
 *
 * SUBTYPEN (2026-09-05): jeder Typ — Deposit, Interface und
 * eigene — hat speicherbare Subtypen (früher die freie Deposit-Ansprache),
 * je mit OPTIONALEM eigenem Design: ohne eigene Form/Farbe erbt der Subtyp
 * vom Typ. `SU.subtype` referenziert den Subtyp-NAMEN; Umbenennen zieht die
 * SUs mit (Thunk), Löschen lässt sie unangetastet (zeichnen wie der Typ).
 *
 * AUFRÄUMEN (2026-11-06, nicht verwendete Typen/Subtypen löschen):
 * ein Knopf entfernt alle Typen ohne SU im AKTUELLEN Projekt und alle
 * Subtypen ohne SU in den übrigen Typen. Das Menü ist app-weit (Arbeits-
 * ordner-Einstellungen) — die Verwendung zählt aber nur dieses Projekt.
 */
import {
    ActionIcon,
    Badge,
    Box,
    Collapse,
    Modal,
    Button,
    Card,
    ColorInput,
    Divider,
    Group,
    Popover,
    SegmentedControl,
    SimpleGrid,
    Stack,
    Switch,
    Text,
    TextInput,
    ThemeIcon,
    Tooltip,
    UnstyledButton,
} from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconEraser, IconChevronDown, IconPencil, IconPlus, IconShape, IconTransfer, IconTrash, IconX } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '../../app/components/PageHeader';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { GROUP_COLORS, isHexColor } from '../../state/config/groupColors';
import { SU_TYPE_SHAPE_OPTIONS, shapePathD, shapePolygonPoints } from '../../state/config/suTypeShapes';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAllSus } from '../../state/slices/suSlice';
import {
    addSuSubtype,
    addSuType,
    removeSuSubtype,
    removeSuType,
    selectAllSuTypes,
    setSuSubtypeColor,
    setSuSubtypeShape,
    setSuTypeColor,
    setSuTypeShape,
} from '../../state/slices/suTypeSlice';
import { assignSuSubtype, renameSuSubtypeEverywhere, renameSuTypeEverywhere, setSuTypeForClass } from '../../state/thunks/suTypeThunks';
import { SuChip } from '../../app/components/SuChip';
import { SuPicker, type SuPickOption } from '../../app/components/SuPicker';
import { useSameAsTypeConfirm } from '../sameAs/useSameAsTypeConfirm';
import { useNavigate } from 'react-router-dom';
import { TemplateMenu } from '../templates/TemplateMenu';
import { TypeTransferModal } from './TypeTransferModal';
import { applySuTypeTemplate } from '../../state/thunks/templateThunks';
import { parseSuTypeTemplate, suTypesToTemplate } from '../../state/utils/templates';
import type { ID, SU, SuSubtypeDef, SuTypeDef, SuTypeShape } from '../../state/types/domain';

/**
 * Sortierung von Typen UND Subtypen (2026-11-12, alphabetisch und nach
 * Anzahl ihrer Mitglieder): wie angelegt · Name · Anzahl SUs (absteigend, bei
 * Gleichstand nach Name). Je Browser gemerkt.
 */
type TypeSortMode = 'menu' | 'name' | 'count';
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** Schlüssel der Verwendungs-Zählung je (Typ, Subtyp) — case-insensitiv wie die Auflösung. */
const usageKey = (type: string, subtype: string) => `${type.toLowerCase()}\u0000${subtype.toLowerCase()}`;

/**
 * Mini-Vorschau der Zeichenform: NUR der Rahmen mit einer Beispielzahl
 * darin (2026-08-02 — die dunkle Füllung verdeckte, wie eine
 * Beschriftung in der Form sitzt). Eine Typ-Farbe färbt den Rahmen.
 */
function ShapePreview({ shape, color }: { shape: SuTypeShape; color?: string }) {
    const stroke = color ?? 'currentColor';
    const poly = shapePolygonPoints(shape, 40, 20);
    const pathD = shapePathD(shape, 40, 20);
    return (
        <svg width={44} height={24} aria-hidden>
            {shape === 'ELLIPSE' ? (
                <ellipse cx={22} cy={12} rx={20} ry={10} fill="none" stroke={stroke} strokeWidth={1.5} />
            ) : pathD ? (
                <g transform="translate(2, 2)">
                    <path d={pathD} fill="none" stroke={stroke} strokeWidth={1.5} strokeLinejoin="round" />
                </g>
            ) : poly ? (
                <g transform="translate(2, 2)">
                    <polygon points={poly} fill="none" stroke={stroke} strokeWidth={1.5} strokeLinejoin="round" />
                </g>
            ) : (
                <rect x={2} y={2} width={40} height={20} rx={5} fill="none" stroke={stroke} strokeWidth={1.5} />
            )}
            <text
                x={22}
                y={12}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={10}
                fill="var(--mantine-color-text)"
            >
                123
            </text>
        </svg>
    );
}

/**
 * Form-Auswahl als GRAFISCHES Dropdown (2026-07-31, das Dropdown zeigt
 * die Formen selbst, nicht deren Namen): der Knopf zeigt
 * die aktuelle Form, das Dropdown ein Raster ALLER Formen — der Name
 * erscheint nur noch als Tooltip.
 */
function ShapePicker({
    value,
    onChange,
    label,
    ariaLabel,
}: {
    value: SuTypeShape;
    onChange: (shape: SuTypeShape) => void;
    label?: string;
    ariaLabel?: string;
}) {
    const { t } = useTranslation(['structure', 'common']);
    const [opened, setOpened] = useState(false);
    return (
        <div>
            {label && (
                <Text size="sm" fw={500} mb={4}>
                    {label}
                </Text>
            )}
            <Popover opened={opened} onChange={setOpened} position="bottom-start" withArrow shadow="md">
                <Popover.Target>
                    <UnstyledButton
                        onClick={() => setOpened(o => !o)}
                        aria-label={ariaLabel ?? t('types.chooseShape')}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '4px 8px',
                            border: '1px solid var(--mantine-color-default-border)',
                            borderRadius: 'var(--mantine-radius-sm)',
                            background: 'var(--mantine-color-body)',
                        }}
                    >
                        <ShapePreview shape={value} />
                        <IconChevronDown size={14} />
                    </UnstyledButton>
                </Popover.Target>
                <Popover.Dropdown p={8}>
                    <SimpleGrid cols={4} spacing={4}>
                        {SU_TYPE_SHAPE_OPTIONS.map(o => (
                            <Tooltip key={o.value} label={o.label} withArrow openDelay={300}>
                                <UnstyledButton
                                    onClick={() => {
                                        onChange(o.value);
                                        setOpened(false);
                                    }}
                                    aria-label={o.label}
                                    style={{
                                        padding: 4,
                                        borderRadius: 'var(--mantine-radius-default)',
                                        outline:
                                            o.value === value
                                                ? '2px solid var(--mantine-primary-color-filled)'
                                                : '1px solid transparent',
                                        background:
                                            o.value === value
                                                ? 'var(--mantine-primary-color-light)'
                                                : undefined,
                                    }}
                                >
                                    <ShapePreview shape={o.value} />
                                </UnstyledButton>
                            </Tooltip>
                        ))}
                    </SimpleGrid>
                </Popover.Dropdown>
            </Popover>
        </div>
    );
}

/**
 * Farb-Eingabe: Palette als Swatches + freie RGB-Wahl im Picker. Lokaler
 * Zwischenstand während des Tippens/Ziehens; in den Store geht nur ein
 * gültiger Hex-Wert (colorWithOpacity im Graph erwartet Hex). Für Typen
 * UND Subtypen — beim Subtyp heißt „leer" „wie der Typ".
 */
function ColorControl({
    value,
    placeholder,
    ariaLabel,
    resetLabel,
    onCommit,
}: {
    value?: string;
    placeholder: string;
    ariaLabel: string;
    resetLabel: string;
    onCommit: (color: string | undefined) => void;
}) {
    const [draft, setDraft] = useState(value ?? '');
    const commit = (v: string) => {
        if (isHexColor(v)) onCommit(v);
    };
    return (
        <Group gap={4} wrap="nowrap">
            <ColorInput
                w={130}
                placeholder={placeholder}
                format="hex"
                swatches={GROUP_COLORS}
                swatchesPerRow={8}
                value={draft}
                onChange={setDraft}
                onChangeEnd={commit}
                onBlur={() => commit(draft)}
                aria-label={ariaLabel}
            />
            {value && (
                <Tooltip label={resetLabel} withArrow>
                    <ActionIcon
                        variant="subtle"
                        color="gray"
                        size="sm"
                        onClick={() => {
                            setDraft('');
                            onCommit(undefined);
                        }}
                        aria-label={resetLabel}
                    >
                        <IconX size={14} />
                    </ActionIcon>
                </Tooltip>
            )}
        </Group>
    );
}

/** Inline-Umbenennen (Typ und Subtyp): Stift → Textfeld, Enter/Blur übernimmt, Escape verwirft. */
function InlineName({
    name,
    bold,
    ariaLabel,
    tooltip,
    onRename,
}: {
    name: string;
    bold?: boolean;
    ariaLabel: string;
    tooltip: string;
    onRename: (name: string) => void;
}) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(name);
    const commit = () => {
        const next = draft.trim();
        setEditing(false);
        if (!next || next === name) { setDraft(name); return; }
        onRename(next);
    };
    return editing ? (
        <TextInput
            value={draft}
            autoFocus
            onChange={e => setDraft(e.currentTarget.value)}
            onBlur={commit}
            onKeyDown={e => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') { setDraft(name); setEditing(false); }
            }}
            aria-label={ariaLabel}
        />
    ) : (
        <Group gap={6} wrap="nowrap">
            <Text fw={bold ? 600 : 500} size={bold ? undefined : 'sm'}>{name}</Text>
            <Tooltip label={tooltip} withArrow>
                <ActionIcon
                    variant="subtle"
                    size="sm"
                    onClick={() => { setDraft(name); setEditing(true); }}
                    aria-label={ariaLabel}
                >
                    <IconPencil size={14} />
                </ActionIcon>
            </Tooltip>
        </Group>
    );
}

/**
 * SUs DIREKT ZUWEISEN (2026-11-12, im Typen-Editor lassen sich Typen und
 * Subtypen gleich den SUs zuweisen, wie bei Perioden und
 * Gruppen): Mitglieder als Chips (aufklappbar — Typen haben oft hunderte
 * SUs), SU-Picker wie dort. Ohne `sub` gilt die Zeile dem Typ (Zuweisen setzt
 * den Typ, ein Subtyp eines anderen Typs entfällt; Entfernen löscht Typ und
 * Subtyp), mit `sub` dem Subtyp (Zuweisen setzt Typ + Subtyp; Entfernen
 * löscht nur den Subtyp). Immer für die ganze Gleichsetzungs-Klasse, mit
 * Rückfrage (`useSameAsTypeConfirm`), wie im Relationen-Screen.
 */
function TypeMembers({ def, sub, sus }: { def: SuTypeDef; sub?: SuSubtypeDef; sus: SU[] }) {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const { request, modal } = useSameAsTypeConfirm();
    const [open, setOpen] = useState(false);

    const typeKey = def.name.toLowerCase();
    const subKey = sub?.name.toLowerCase();
    const members = useMemo(
        () => sus.filter(su => su.type?.toLowerCase() === typeKey && (subKey === undefined || su.subtype?.toLowerCase() === subKey)),
        [sus, typeKey, subKey],
    );
    const color = sub?.color ?? def.color ?? 'var(--mantine-color-gray-5)';

    function assign(ids: ID[]) {
        request(ids, targets => {
            if (sub) dispatch(assignSuSubtype(targets, def.name, sub.name));
            else dispatch(setSuTypeForClass(targets, def.name, undefined));
        });
    }

    function remove(id: ID) {
        request([id], targets => {
            if (sub) dispatch(assignSuSubtype(targets, def.name, ''));
            else dispatch(setSuTypeForClass(targets, undefined, undefined));
        });
    }

    function buildOptions(): SuPickOption[] {
        const memberIds = new Set(members.map(m => m.id));
        return sus.map((su): SuPickOption => {
            if (memberIds.has(su.id)) return { id: su.id, label: su.name, status: 'member' };
            const sameType = su.type?.toLowerCase() === typeKey;
            // Beim Subtyp ist eine SU desselben Typs ohne Subtyp „frei".
            const differs = su.type && (!sameType || (sub && su.subtype));
            if (differs) {
                const cur = su.subtype ? `${su.type} › ${su.subtype}` : su.type!;
                return { id: su.id, label: su.name, status: 'elsewhere', hint: t('types.currently', { name: cur }) };
            }
            return { id: su.id, label: su.name, status: 'free' };
        });
    }

    return (
        <Stack gap={6} pl={sub ? 'md' : 0}>
            {modal}
            <Group gap="xs">
                <SuPicker
                    label={sub ? t('types.assignSusSubtype') : t('types.assignSus')}
                    buildOptions={buildOptions}
                    onPick={opt => (opt.status === 'member' ? remove(opt.id) : assign([opt.id]))}
                    legend={{ elsewhere: t('types.legendElsewhere') }}
                />
                {members.length > 0 && (
                    <Button
                        variant="subtle"
                        color="gray"
                        rightSection={<IconChevronDown size={12} style={{ transform: open ? 'rotate(180deg)' : undefined }} />}
                        onClick={() => setOpen(o => !o)}
                    >
                        {open ? t('types.hideSus') : t('types.showSus', { count: members.length })}
                    </Button>
                )}
            </Group>
            <Collapse expanded={open && members.length > 0}>
                <Group gap={6} wrap="wrap">
                    {members.map(su => (
                        <SuChip
                            key={su.id}
                            label={su.name}
                            color={color}
                            clickTitle={t('eq.openInRelations')}
                            onClick={() => navigate(`/app/project/relations?su=${encodeURIComponent(su.id)}`)}
                            onRemove={() => remove(su.id)}
                        />
                    ))}
                </Group>
            </Collapse>
        </Stack>
    );
}

/** Eine Subtyp-Zeile: Name, Verwendung, eigene Form (optional), eigene Farbe (optional), Löschen. */
function SubtypeRow({ def, sub, usageCount, sus }: { def: SuTypeDef; sub: SuSubtypeDef; usageCount: number; sus: SU[] }) {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const shape = sub.shape ?? def.shape;
    const color = sub.color ?? def.color;

    function rename(name: string) {
        const { ok, migrated } = dispatch(renameSuSubtypeEverywhere(def.id, sub.id, name));
        if (!ok) {
            notifications.show({
                color: 'orange',
                title: t('types.notRenamed'),
                message: t('types.subtypeTaken', { name, type: def.name }),
            });
            return;
        }
        notifications.show({
            color: 'teal',
            message:
                t('types.subtypeRenamed', { from: sub.name, to: name }) +
                (migrated > 0 ? ` · ${t('types.migrated', { count: migrated })}` : ''),
        });
    }

    return (
        <Stack gap={4}>
        <Group justify="space-between" wrap="wrap" gap="xs" pl="md">
            <Group gap="sm">
                <ShapePreview shape={shape} color={color} />
                <div>
                    <InlineName
                        name={sub.name}
                        ariaLabel={t('types.renameSubtypeAria', { name: sub.name })}
                        tooltip={t('types.renameSubtypeTooltip')}
                        onRename={rename}
                    />
                    <Text size="xs" c="dimmed">
                        {usageCount === 0 ? t('types.unused') : t('types.suCount', { count: usageCount })}
                        {!sub.shape && !sub.color ? ` · ${t('types.designAsType')}` : ''}
                    </Text>
                </div>
            </Group>
            <Group gap="sm" wrap="wrap">
                <Group gap={6} wrap="nowrap">
                    <Switch
                        label={t('types.ownShape')}
                        checked={sub.shape !== undefined}
                        onChange={e =>
                            dispatch(setSuSubtypeShape({
                                typeId: def.id,
                                subtypeId: sub.id,
                                shape: e.currentTarget.checked ? def.shape : undefined,
                            }))
                        }
                    />
                    {sub.shape !== undefined && (
                        <ShapePicker
                            value={sub.shape}
                            onChange={s => dispatch(setSuSubtypeShape({ typeId: def.id, subtypeId: sub.id, shape: s }))}
                            ariaLabel={t('types.subtypeShapeAria', { name: sub.name })}
                        />
                    )}
                </Group>
                <ColorControl
                    key={sub.color ?? ''}
                    value={sub.color}
                    placeholder={t('types.asType')}
                    ariaLabel={t('types.subtypeColorAria', { name: sub.name })}
                    resetLabel={t('types.subtypeColorReset')}
                    onCommit={c => dispatch(setSuSubtypeColor({ typeId: def.id, subtypeId: sub.id, color: c }))}
                />
                <Tooltip
                    label={
                        usageCount > 0
                            ? t('types.deleteSubtypeUsed')
                            : t('types.deleteSubtype')
                    }
                    withArrow
                >
                    <ActionIcon
                        variant="subtle"
                        color="red"
                        size="sm"
                        onClick={() => {
                            dispatch(removeSuSubtype({ typeId: def.id, subtypeId: sub.id }));
                            if (usageCount > 0) {
                                notifications.show({
                                    color: 'yellow',
                                    title: t('types.subtypeDeleted'),
                                    message: t('types.subtypeDeletedText', { count: usageCount, name: sub.name, type: def.name }),
                                });
                            }
                        }}
                        aria-label={t('types.deleteSubtypeAria', { name: sub.name })}
                    >
                        <IconTrash size={14} />
                    </ActionIcon>
                </Tooltip>
            </Group>
        </Group>
        <TypeMembers def={def} sub={sub} sus={sus} />
        </Stack>
    );
}

function TypeRow({
    def,
    usageCount,
    usageBySubtype,
    sus,
    sortMode,
}: {
    def: SuTypeDef;
    usageCount: number;
    usageBySubtype: Map<string, number>;
    sortMode: TypeSortMode;
    /** Alle SUs, natürlich sortiert (SU-Picker). */
    sus: SU[];
}) {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const [newSub, setNewSub] = useState('');

    // Umbenennen benutzerdefinierter Typen (2026-07-26):
    // Inline-Feld statt Modal. Der Thunk zieht `SU.type` aller betroffenen
    // SUs mit — sonst verwaisten sie (Form/Farbe fielen zurück).
    function rename(name: string) {
        const { ok, migrated } = dispatch(renameSuTypeEverywhere(def.id, name));
        if (!ok) {
            notifications.show({
                color: 'orange',
                title: t('types.notRenamed'),
                message: t('types.typeTaken', { name }),
            });
            return;
        }
        notifications.show({
            color: 'teal',
            message:
                t('types.typeRenamed', { from: def.name, to: name }) +
                (migrated > 0 ? ` · ${t('types.migrated', { count: migrated })}` : ''),
        });
    }

    function addSubtype() {
        const name = newSub.trim();
        if (!name) return;
        if ((def.subtypes ?? []).some(s => s.name.toLowerCase() === name.toLowerCase())) {
            notifications.show({ color: 'red', title: t('types.subtypeExists'), message: t('types.subtypeExistsText', { name, type: def.name }) });
            return;
        }
        dispatch(addSuSubtype({ typeId: def.id, name }));
        setNewSub('');
    }

    const subtypes = useMemo(() => {
        const list = [...(def.subtypes ?? [])];
        const count = (s: SuSubtypeDef) => usageBySubtype.get(usageKey(def.name, s.name)) ?? 0;
        if (sortMode === 'name') list.sort((a, b) => byName(a.name, b.name));
        else if (sortMode === 'count') list.sort((a, b) => count(b) - count(a) || byName(a.name, b.name));
        return list;
    }, [def, usageBySubtype, sortMode]);

    return (
        <Card padding="sm" withBorder>
            <Group justify="space-between" wrap="wrap" gap="xs">
                <Group gap="sm">
                    <ShapePreview shape={def.shape} color={def.color} />
                    <div>
                        <Group gap={6}>
                            <InlineName
                                name={def.name}
                                bold
                                ariaLabel={t('types.renameTypeAria', { name: def.name })}
                                tooltip={t('types.renameTypeTooltip')}
                                onRename={rename}
                            />
                        </Group>
                        <Text size="xs" c="dimmed">
                            {usageCount === 0
                                ? t('types.unused')
                                : t('types.suCount', { count: usageCount })}
                            {subtypes.length > 0 ? ` · ${t('types.subtypeCount', { count: subtypes.length })}` : ''}
                        </Text>
                    </div>
                </Group>
                <Group gap="xs">
                    <ShapePicker
                        value={def.shape}
                        onChange={shape => dispatch(setSuTypeShape({ id: def.id, shape }))}
                        ariaLabel={t('types.typeShapeAria', { name: def.name })}
                    />
                    <ColorControl
                        key={def.color ?? ''}
                        value={def.color}
                        placeholder={t('types.default')}
                        ariaLabel={t('types.typeColorAria', { name: def.name })}
                        resetLabel={t('types.typeColorReset')}
                        onCommit={c => dispatch(setSuTypeColor({ id: def.id, color: c }))}
                    />
                    {(
                        <Tooltip
                            label={
                                usageCount > 0
                                    ? t('types.deleteTypeUsed')
                                    : t('types.deleteType')
                            }
                            withArrow
                        >
                            <ActionIcon
                                variant="subtle"
                                color="red"
                                onClick={() => {
                                    dispatch(removeSuType(def.id));
                                    if (usageCount > 0) {
                                        notifications.show({
                                            color: 'yellow',
                                            title: t('types.typeDeleted'),
                                            message: t('types.typeDeletedText', { count: usageCount, name: def.name }),
                                        });
                                    }
                                }}
                                aria-label={t('types.deleteTypeAria', { name: def.name })}
                            >
                                <IconTrash size={16} />
                            </ActionIcon>
                        </Tooltip>
                    )}
                </Group>
            </Group>

            <Box mt="xs">
                <TypeMembers def={def} sus={sus} />
            </Box>

            {/* Subtypen (2026-09-05): Liste + Neuanlage. Ein Subtyp ohne eigene
                Form/Farbe erbt vom Typ — der Umschalter „eigene Form" und die
                Farbe mit „wie Typ" sind das optionale eigene Design. */}
            <Divider my="xs" label={t('types.subtypes')} labelPosition="left" />
            <Stack gap="xs">
                {subtypes.length === 0 && (
                    <Text size="xs" c="dimmed" pl="md">{t('types.noSubtypes')}</Text>
                )}
                {subtypes.map(sub => (
                    <SubtypeRow
                        key={sub.id}
                        def={def}
                        sub={sub}
                        usageCount={usageBySubtype.get(usageKey(def.name, sub.name)) ?? 0}
                        sus={sus}
                    />
                ))}
                <Group gap="xs" pl="md" align="flex-end">
                    <TextInput
                        placeholder={t('types.newSubtype', { name: def.name })}
                        value={newSub}
                        onChange={e => setNewSub(e.currentTarget.value)}
                        onKeyDown={e => { if (e.key === 'Enter') addSubtype(); }}
                        style={{ flex: '1 1 200px', maxWidth: 280 }}
                        aria-label={t('types.newSubtype', { name: def.name })}
                    />
                    <Button variant="default" leftSection={<IconPlus size={14} />} onClick={addSubtype} disabled={!newSub.trim()}>
                        {t('types.createSubtype')}
                    </Button>
                </Group>
            </Stack>
        </Card>
    );
}

export function SuTypesPage() {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const [transferOpen, setTransferOpen] = useState(false);
    const typeDefs = useAppSelector(selectAllSuTypes);
    const allSus = useAppSelector(selectAllSus);

    /** SU-Picker: natürlich sortiert, wie Perioden/Gruppen. */
    const sortedSus = useMemo(
        () => [...allSus].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
        [allSus],
    );

    const [name, setName] = useState('');
    const [shape, setShape] = useState<SuTypeShape>('RECT');
    const [color, setColor] = useState('');

    const usageByName = useMemo(() => {
        const map = new Map<string, number>();
        for (const su of allSus) {
            if (!su.type || su.type === 'other') continue;
            map.set(su.type, (map.get(su.type) ?? 0) + 1);
        }
        return map;
    }, [allSus]);
    const usageBySubtype = useMemo(() => {
        const map = new Map<string, number>();
        for (const su of allSus) {
            if (!su.type || !su.subtype) continue;
            const k = usageKey(su.type, su.subtype);
            map.set(k, (map.get(k) ?? 0) + 1);
        }
        return map;
    }, [allSus]);

    const [sortMode, setSortMode] = useLocalStorage<TypeSortMode>({
        key: 'hma-su-types-sort', defaultValue: 'menu', getInitialValueInEffect: false,
    });
    const orderedDefs = useMemo(() => {
        const list = [...typeDefs];
        const count = (d: SuTypeDef) => usageByName.get(d.name) ?? 0;
        if (sortMode === 'name') list.sort((a, b) => byName(a.name, b.name));
        else if (sortMode === 'count') list.sort((a, b) => count(b) - count(a) || byName(a.name, b.name));
        return list;
    }, [typeDefs, usageByName, sortMode]);

    /** Aufräum-Kandidaten: Typen ohne SU, Subtypen ohne SU (in verbleibenden Typen). */
    const [cleanupOpen, setCleanupOpen] = useState(false);
    const unused = useMemo(() => {
        const types = typeDefs.filter(d => !usageByName.has(d.name));
        const unusedTypeIds = new Set(types.map(d => d.id));
        const subtypes: { def: SuTypeDef; sub: SuSubtypeDef }[] = [];
        for (const def of typeDefs) {
            if (unusedTypeIds.has(def.id)) continue;
            for (const sub of def.subtypes ?? []) {
                if (!usageBySubtype.has(usageKey(def.name, sub.name))) subtypes.push({ def, sub });
            }
        }
        return { types, subtypes };
    }, [typeDefs, usageByName, usageBySubtype]);

    function cleanupUnused() {
        for (const { def, sub } of unused.subtypes) dispatch(removeSuSubtype({ typeId: def.id, subtypeId: sub.id }));
        for (const def of unused.types) dispatch(removeSuType(def.id));
        setCleanupOpen(false);
        notifications.show({
            color: 'teal',
            title: t('types.cleanupDone'),
            message: t('types.cleanupDoneText', { types: unused.types.length, subtypes: unused.subtypes.length }),
        });
    }

    function handleAdd() {
        const trimmed = name.trim();
        if (!trimmed) return;
        if (typeDefs.some(d => d.name.toLowerCase() === trimmed.toLowerCase())) {
            notifications.show({
                color: 'red',
                title: t('types.typeExists'),
                message: t('types.typeExistsText', { name: trimmed }),
            });
            return;
        }
        dispatch(addSuType({ name: trimmed, shape, color: isHexColor(color) ? color : undefined }));
        setName('');
        setColor('');
    }

    return (
        <Stack gap="md">
            <PageHeader
                title={t('types.title')}
                subtitle={t('types.subtitle')}
                actions={
                    <Group gap="xs">
                        {/* Typen aus anderem Projekt (2026-11-19). */}
                        <Tooltip label={t('types.transfer.openHint')} withArrow multiline maw={320}>
                            <Button variant="default" leftSection={<IconTransfer size={16} />} onClick={() => setTransferOpen(true)}>
                                {t('types.transfer.open')}
                            </Button>
                        </Tooltip>
                        <TypeTransferModal opened={transferOpen} onClose={() => setTransferOpen(false)} />
                        {/* Vorlagen je Unternehmen (2026-10-31): Typen-Menue mit Subtypen, Formen, Farben. */}
                        <TemplateMenu
                            kind="suTypes"
                            buildData={() => suTypesToTemplate(typeDefs)}
                            modes={[{ value: 'merge', label: t('templates.apply') }]}
                            onApply={data => {
                                const tpl = parseSuTypeTemplate(data);
                                if (!tpl) throw new Error(t('templates.invalid'));
                                const r = dispatch(applySuTypeTemplate(tpl));
                                return t('templates.typesApplied', { types: r.typesCreated, subtypes: r.subtypesCreated });
                            }}
                        />
                        <Button
                            variant="default"
                            leftSection={<IconEraser size={16} />}
                            disabled={unused.types.length === 0 && unused.subtypes.length === 0}
                            onClick={() => setCleanupOpen(true)}
                        >
                            {t('types.cleanupUnused')}
                        </Button>
                    </Group>
                }
            />

            <Modal opened={cleanupOpen} onClose={() => setCleanupOpen(false)} title={t('types.cleanupTitle')} centered>
                <Stack gap="sm">
                    <Text size="sm">{t('types.cleanupText', { types: unused.types.length, subtypes: unused.subtypes.length })}</Text>
                    {unused.types.length > 0 && (
                        <div>
                            <Text size="xs" fw={600} c="dimmed" mb={4}>{t('types.cleanupTypes')}</Text>
                            <Group gap={4}>
                                {unused.types.map(d => <Badge key={d.id} variant="default" size="sm">{d.name}</Badge>)}
                            </Group>
                        </div>
                    )}
                    {unused.subtypes.length > 0 && (
                        <div>
                            <Text size="xs" fw={600} c="dimmed" mb={4}>{t('types.cleanupSubtypes')}</Text>
                            <Group gap={4}>
                                {unused.subtypes.map(({ def, sub }) => (
                                    <Badge key={`${def.id}/${sub.id}`} variant="default" size="sm">{def.name} › {sub.name}</Badge>
                                ))}
                            </Group>
                        </div>
                    )}
                    <Text size="xs" c="dimmed">{t('types.cleanupHint')}</Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setCleanupOpen(false)}>{t('common:cancel')}</Button>
                        <Button color="red" onClick={cleanupUnused}>{t('types.cleanupApply')}</Button>
                    </Group>
                </Stack>
            </Modal>

            <Card padding="md" withBorder>
                <Group align="flex-end" wrap="wrap" gap="xs">
                    <TextInput
                        label={t('types.newType')}
                        placeholder={t('types.newTypePlaceholder')}
                        value={name}
                        onChange={e => setName(e.currentTarget.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter') handleAdd();
                        }}
                        style={{ flex: '1 1 220px', maxWidth: 320 }}
                    />
                    <ShapePicker
                        label={t('types.shape')}
                        value={shape}
                        onChange={setShape}
                    />
                    <ColorInput
                        label={t('common:color')}
                        description={t('gp.optional')}
                        w={160}
                        placeholder={t('types.default')}
                        format="hex"
                        swatches={GROUP_COLORS}
                        swatchesPerRow={8}
                        value={color}
                        onChange={setColor}
                    />
                    <Button leftSection={<IconPlus size={16} />} onClick={handleAdd} disabled={!name.trim()}>
                        {t('common:create')}
                    </Button>
                </Group>
            </Card>

            {typeDefs.length === 0 ? (
                <Card padding="xl">
                    <Stack align="center" gap="sm">
                        <ThemeIcon variant="light" size={56} radius="xl">
                            <IconShape size={28} stroke={1.5} />
                        </ThemeIcon>
                        <Text c="dimmed">{t('types.empty')}</Text>
                    </Stack>
                </Card>
            ) : (
                <Stack gap="xs">
                    <Group justify="flex-end">
                        <SegmentedControl
                            value={sortMode}
                            onChange={v => setSortMode(v as TypeSortMode)}
                            data={[
                                { value: 'menu', label: t('types.sortMenu') },
                                { value: 'name', label: t('types.sortName') },
                                { value: 'count', label: t('types.sortCount') },
                            ]}
                            aria-label={t('types.sortLabel')}
                        />
                    </Group>
                    {orderedDefs.map(def => (
                        <TypeRow
                            key={def.id}
                            def={def}
                            usageCount={usageByName.get(def.name) ?? 0}
                            usageBySubtype={usageBySubtype}
                            sus={sortedSus}
                            sortMode={sortMode}
                        />
                    ))}
                </Stack>
            )}
        </Stack>
    );
}

export const feature: Feature = {
    id: 'suTypes',
    modal: true,
    path: '/app/project/su-types',
    layout: 'app',
    scope: 'project',
    element: <SuTypesPage />,
    nav: {
        get label() {
            return i18n.t('structure:nav.suTypes');
        },
        Icon: IconShape,
        order: 34,
        get section() {
            return i18n.t('common:navSection.structure');
        },
    },
};
