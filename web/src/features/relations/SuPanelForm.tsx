import {
    ActionIcon,
    Badge,
    Box,
    Button,
    Card,
    ColorSwatch,
    Grid,
    Group,
    Loader,
    Menu,
    Modal,
    Progress,
    Popover,
    ScrollArea,
    Select,
    SimpleGrid,
    Tabs,
    Stack,
    Text,
    SegmentedControl,
    Tooltip,
    UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue, useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { nanoid } from '@reduxjs/toolkit';
import {
    IconArrowsLeftRight,
    IconEqual,
    IconPlus,
    IconTrash,
    IconX,
    IconChartDots3,
    IconCube,
    IconMap,
} from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { i18n } from '../../i18n';

import { useAppDispatch, useAppSelector, useAppStore } from '../../state/hooks/redux';
import { useEdgeValidation } from '../../state/hooks/useEdgeValidation';
import { addEdge, removeEdge, removeManyEdges, selectEdges, upsertManyEdges } from '../../state/slices/graphSlice';
import {
    addGroup,
    addMember,
    addSubgroup,
    removeMember,
    selectAllGroups,
    selectGroupsForSu,
    selectAllGroupPhases,
    removeGroupPhaseMember,
} from '../../state/slices/groupSlice';
import {
    addPeriod,
    addSubPeriod,
    removePeriod,
    selectAllPeriods,
    selectPeriodChronology,
    selectPeriodsForSu,
} from '../../state/slices/periodSlice';
import { safePeriodStructureChange } from '../../state/thunks/periodLinkThunks';
import { pickColor } from '../../state/config/groupColors';
import { SU_LIMIT } from '../../state/config/projectConfig';
import { freeSuNumbers } from '../../state/utils/suNumbering';
import { QuickCreateModal, type QuickCreateKind, type QuickCreateRequest } from './QuickCreateModal';
import { SuPropertiesPanel, SuTypeRow } from '../properties/SuPropertiesPanel';
import {
    removeSameAsMember,
    removeSameAsPair,
    selectSameAsPairs,
    selectSameAsPairsForSu,
} from '../../state/slices/sameAsSlice';
import {
    removeContemporaryMember,
    removeContemporaryPair,
    selectContemporaryPairs,
    selectContemporaryPairsForSu,
} from '../../state/slices/contemporarySlice';
import { addSu, selectAllSus, upsertMany } from '../../state/slices/suSlice';
import { useCurrentSu } from '../su/currentSu';
import { AttrRow, SuHeader, SuNodeNav, TypeStyledSuTitle, useSuNav } from '../su/SuHeader';
import { colorOfTypeName, selectAllSuTypes, shapeOfTypeName } from '../../state/slices/suTypeSlice';
import { NeighborhoodView } from '../graph/NeighborhoodModal';
import { CloudRelationPanel } from './CloudRelationPanel';
import { GeoRelationPanel } from './GeoRelationPanel';
import type { RelPickMode } from './relationPick';
import {
    dropPeriodAssignment,
    safeAddPeriodMember,
    safeRemovePeriodMember,
    setPeriodBound,
    setImplicitPeriodBounds,
} from '../../state/thunks/periodThunks';
import { addEdgeIfValid } from '../../state/thunks/relationThunks';
import { buildRelationConflict, planCut, type ConflictSuggestion, type ConflictWorld, type CutPlan, type RelationConflict } from './relationConflict';
import { RelationConflictCard } from './RelationConflictCard';
import { CutRelationModal } from './CutRelationModal';
import { SuChip } from '../../app/components/SuChip';
import { CycleDiagram } from '../import/CycleDiagram';
import { useSameAsTakeover } from '../sameAs/useSameAsTakeover';
import { SameAsPeriodConflictAlert } from '../sameAs/SameAsPeriodConflictAlert';
import { useSameAsPeriodConflicts } from '../../state/hooks/useSameAsPeriodConflicts';
import { checkContemporaryPair, safeAddContemporaryPair } from '../../state/thunks/contemporaryThunks';
import { checkSameAsPair } from '../../state/thunks/sameAsThunks';
import { SuPicker, type SuPickOption, type SuPickStatus, type SuPickerTab } from '../../app/components/SuPicker';
import { useContemporaryConflictNotify } from '../sameAs/contemporaryConflictNotify';
import { buildSameAsRep, sameAsClassLabel, chronologicalReach } from '../../state/utils/sameAs';
import {
    computeRedundantEdgeIdsAcrossSameAs,
    findRedundancyPath,
} from '../../state/utils/graphValidation';
import type { Edge, ID, SU, SuTypeShape } from '../../state/types/domain';

type PreviewStatus =
    | 'new'         // SU doesn't exist yet — will be created
    | 'valid'       // existing SU, edge OK
    | 'redundant'   // edge would be added but is redundant (allowed, flagged)
    | 'cycle'       // would create a cycle
    | 'group-phase' // widerspräche der Gruppenphasen-Folge
    | 'same-as-period' // machte eine Datierung über eine Gleichsetzung widersprüchlich (2026-10-08)
    | 'period'      // stellte eine älter datierte SU über eine jünger datierte (2026-10-31)
    | 'contemporary' // schlösse einen Kreis über eine Zeitgleich-Klasse (2026-11-18)
    | 'duplicate'   // edge already exists
    | 'self-loop';  // same SU

interface PreviewItem {
    n: number;
    status: PreviewStatus;
    redundancyHint?: string;
}

function statusColor(status: PreviewStatus): string {
    switch (status) {
        case 'valid': return 'teal';
        case 'new': return 'blue';
        case 'redundant': return 'yellow';
        case 'contemporary':
            return 'orange';
        case 'cycle':
        case 'group-phase':
        case 'same-as-period':
        case 'period':
        case 'duplicate':
        case 'self-loop':
            return 'red';
    }
}

/** Border color for the input field, summarising the overall preview status. */
function previewBorderColor(items: PreviewItem[]): string | undefined {
    if (items.length === 0) return undefined;
    if (items.some(i => isRejected(i.status))) return 'var(--mantine-color-red-5)';
    if (items.some(i => i.status === 'redundant')) return 'var(--mantine-color-yellow-5)';
    return 'var(--mantine-color-teal-5)';
}

function statusLabel(status: PreviewStatus): string {
    switch (status) {
        case 'valid': return i18n.t('relations:status.valid');
        case 'new': return i18n.t('relations:status.new');
        case 'redundant': return i18n.t('relations:status.redundant');
        case 'cycle': return i18n.t('relations:status.cycle');
        case 'group-phase': return i18n.t('relations:status.groupPhase');
        case 'same-as-period': return i18n.t('relations:status.sameAsPeriod');
        case 'period': return i18n.t('relations:status.period');
        case 'contemporary': return i18n.t('relations:status.contemporary');
        case 'duplicate': return i18n.t('relations:status.duplicate');
        case 'self-loop': return i18n.t('relations:status.selfLoop');
    }
}

function isRejected(status: PreviewStatus): boolean {
    return status === 'cycle' || status === 'group-phase' || status === 'same-as-period' || status === 'period' || status === 'contemporary' || status === 'duplicate' || status === 'self-loop';
}

/**
 * Compare SU names — numeric ascending if both pure integers, otherwise
 * lexicographic. Pure-number names sort before non-number names.
 */
function compareSuNames(a: string, b: string): number {
    const aIsNum = /^\d+$/.test(a);
    const bIsNum = /^\d+$/.test(b);
    if (aIsNum && bIsNum) return parseInt(a, 10) - parseInt(b, 10);
    if (aIsNum) return -1;
    if (bIsNum) return 1;
    return a.localeCompare(b);
}

/**
 * Parse a comma-separated list of integers and ranges into a deduped, sorted array.
 *   "2,7,9-12,15"  → [2, 7, 9, 10, 11, 12, 15]
 *   "1-3"          → [1, 2, 3]
 *   "3-1"          → [1, 2, 3]   (auto-swap)
 *   "abc"          → []
 */
function parseNumberInput(input: string, max: number = SU_LIMIT): { numbers: number[]; truncated: boolean } {
    const out = new Set<number>();
    let truncated = false;
    outer: for (const raw of input.split(',')) {
        const part = raw.trim();
        if (!part) continue;
        const range = /^(\d+)\s*-\s*(\d+)$/.exec(part);
        if (range) {
            let a = parseInt(range[1], 10);
            let b = parseInt(range[2], 10);
            if (a > b) [a, b] = [b, a];
            for (let i = a; i <= b; i++) {
                // Deckel: ein Riesen-Intervall darf die Schleife nicht blockieren
                if (out.size >= max) { truncated = true; break outer; }
                out.add(i);
            }
            continue;
        }
        const single = /^(\d+)$/.exec(part);
        if (single) {
            if (out.size >= max) { truncated = true; break; }
            out.add(parseInt(single[1], 10));
        }
    }
    return { numbers: [...out].sort((a, b) => a - b), truncated };
}

/** Tipp-Pause, nach der die Vorschau rechnet (ms). */
const PREVIEW_DEBOUNCE_MS = 500;
/** Rechenzeit je Stück, bevor der Browser wieder dran ist (ms). */
const SLICE_MS = 12;
/** Ab so vielen Nummern: Fortschritts-Dialog + Sammel-Actions beim Anlegen. */
const BULK_MIN = 40;
/** Höchstzahl gezeichneter Vorschau-Plaketten. */
const PREVIEW_MAX_BADGES = 60;

type PreviewProgress = { done: number; total: number };
type ClassifyNumbers = (
    numbers: number[],
    mode: 'younger' | 'older',
    token: { cancelled: boolean },
    onProgress?: (done: number, total: number) => void,
) => Promise<PreviewItem[] | null>;

const NO_ITEMS: PreviewItem[] = [];

/**
 * Vorschau zur Eingabe: rechnet erst nach einer Tipp-Pause und gestückelt;
 * solange die Eingabe neuer ist als das Ergebnis, bleibt die Vorschau leer.
 */
function useRelationPreview(input: string, mode: 'younger' | 'older', classify: ClassifyNumbers) {
    const [debounced] = useDebouncedValue(input, PREVIEW_DEBOUNCE_MS);
    const [state, setState] = useState<{ input: string; items: PreviewItem[] }>({ input: '', items: NO_ITEMS });
    const [progress, setProgress] = useState<PreviewProgress | null>(null);
    useEffect(() => {
        const token = { cancelled: false };
        void (async () => {
            await Promise.resolve();
            if (token.cancelled) return;
            setProgress(null);
            const { numbers } = parseNumberInput(debounced);
            const items = numbers.length === 0
                ? NO_ITEMS
                : await classify(numbers, mode, token, (done, total) => setProgress({ done, total }));
            if (!items || token.cancelled) return;
            setProgress(null);
            setState({ input: debounced, items });
        })();
        return () => { token.cancelled = true; };
    }, [debounced, mode, classify]);
    const fresh = state.input === input;
    return {
        items: fresh ? state.items : NO_ITEMS,
        progress: !fresh && input === debounced ? progress : null,
    };
}

function PreviewRow({ items, progress }: { items: PreviewItem[]; progress: PreviewProgress | null }) {
    if (progress) {
        return (
            <Group gap={6} mt={2}>
                <Loader size={12} />
                <Text size="xs" c="dimmed">{i18n.t('relations:notify.previewChecking', progress)}</Text>
            </Group>
        );
    }
    if (items.length === 0) return null;
    const shown = items.length > PREVIEW_MAX_BADGES ? items.slice(0, PREVIEW_MAX_BADGES) : items;
    return (
        <Group gap={4} wrap="wrap" mt={2}>
            {shown.map((item, i) => (
                <Tooltip
                    key={`${item.n}-${i}`}
                    label={
                        statusLabel(item.status) +
                        (item.redundancyHint ? i18n.t('relations:status.via', { path: item.redundancyHint }) : '')
                    }
                    withArrow
                    position="top"
                >
                    <Badge
                        size="sm"
                        color={statusColor(item.status)}
                        variant="light"
                        style={{
                            textTransform: 'none',
                            opacity: isRejected(item.status) ? 0.7 : 1,
                            textDecoration: isRejected(item.status) ? 'line-through' : undefined,
                            cursor: 'help',
                        }}
                    >
                        {item.n}
                    </Badge>
                </Tooltip>
            ))}
            {items.length > shown.length && (
                <Text size="xs" c="dimmed">{i18n.t('relations:notify.previewMore', { count: items.length - shown.length })}</Text>
            )}
        </Group>
    );
}

/** Grauton für Kanten und Rahmen des Harris-Bilds im Panel (2026-11-22: nicht schwarz). */
const HARRIS_LINE = 'var(--mantine-color-gray-5)';

/** Rahmen um „jünger"/„älter" — die Kante des Knotens dockt mittig an (2026-11-22). */
function HarrisFrame({ side, grow = false, minHeight = 220, children, style, ...rest }: {
    side: 'top' | 'bottom';
    grow?: boolean;
    /** Mindesthöhe beim Füllen (Inspektor: niedriger). */
    minHeight?: number;
    children: ReactNode;
    style?: React.CSSProperties;
} & Omit<React.ComponentProps<'div'>, 'style' | 'children'>) {
    return (
        <Box
            mx="md"
            mt={side === 'top' ? 'md' : 0}
            mb={side === 'bottom' ? 'md' : 0}
            // `rest` trägt Ref, Klick und ARIA-Angaben, wenn der Rahmen das Ziel des Wählers ist (Inspektor).
            {...rest}
            style={{ border: `2px solid ${HARRIS_LINE}`, borderRadius: 'var(--mantine-radius-default)', ...(grow ? { flex: '1 1 0', minHeight, display: 'flex', flexDirection: 'column', overflow: 'hidden' } : null), ...style }}
        >
            {children}
        </Box>
    );
}

/**
 * Beschriftung der vier Rahmen am Knoten — jünger, älter, zeitgleich, gleich in
 * EINEM Schriftstil (2026-12-01: derselbe wie bei den Rahmen für zeitgleich
 * und gleich).
 */
function HarrisLabel({ children }: { children: ReactNode }) {
    return <Text c="dimmed" fw={600} tt="uppercase" style={{ fontSize: 10, lineHeight: '14px', whiteSpace: 'nowrap' }}>{children}</Text>;
}

/** Nodes-Seite: Pfeil-Knopf + Abstand zwischen Kästchen-Strich und Knoten (SuNodeNav compact). */
const NAV_REACH = 62;

/** Klick auf den HINTERGRUND eines Rahmens/Kästchens — nicht auf Chips, Knöpfe, Felder. */
function isBackgroundClick(e: React.MouseEvent<HTMLElement>): boolean {
    const el = e.target as HTMLElement;
    // Inhalte in Portalen (Popover) melden ihre Klicks über den React-Baum hierher.
    if (!e.currentTarget.contains(el)) return false;
    return !el.closest('button, a, input, textarea, [data-no-pick]');
}

/**
 * Kästchen neben dem Knoten (2026-11-30): links die ZEITGLEICHEN mit
 * einfachem Strich, rechts die GLEICHGESETZTEN mit Doppelstrich. Klick auf den
 * Hintergrund öffnet den jeweiligen Wähler.
 */
function HarrisSideBox({ kind, label, addTitle, wrap, clear, reach = 0, fill = false, children }: {
    /**
     * Inspektor (2026-12-01): das Kästchen füllt die Höhe der Knoten-Zeile,
     * und der Mistkübel hat darin keinen Platz — er erscheint erst nach einem
     * Klick in die rechte obere Ecke (`ClearCorner`).
     */
    fill?: boolean;
    kind: 'contemporary' | 'sameAs';
    label: string;
    addTitle: string;
    /** Hängt den Wähler an das Kästchen: bekommt das Kästchen als Funktion von „Wähler umschalten". */
    wrap: (box: (toggle: () => void) => ReactElement) => ReactNode;
    /** Mistkübel im Kopf (nur bei Inhalt): alle Verbindungen dieser Art lösen, mit Rückfrage. */
    clear?: { label: string; confirmLabel: string; onConfirm: () => void };
    /** Der Strich läuft so weit UNTER den Knoten-Bereich (Seite: hinter dem Pfeil-Knopf bis an den Knoten). */
    reach?: number;
    /** Chips (leer = leeres Kästchen). */
    children: ReactNode[];
}) {
    const line = kind === 'contemporary'
        ? <Box style={{ width: 18 + reach, marginRight: -reach, flexShrink: 0, alignSelf: 'center', height: 2, background: HARRIS_LINE }} />
        : <Box style={{ width: 18 + reach, marginLeft: -reach, flexShrink: 0, alignSelf: 'center', height: 8, borderTop: `2px solid ${HARRIS_LINE}`, borderBottom: `2px solid ${HARRIS_LINE}` }} />;
    // Volle verfügbare Breite neben dem Knoten (2026-11-30).
    const box = (toggle: () => void) => (
        <Box
            title={addTitle}
            onClick={e => { if (isBackgroundClick(e)) toggle(); }}
            style={{
                border: `2px solid ${HARRIS_LINE}`,
                borderRadius: 'var(--mantine-radius-default)',
                padding: '3px 6px 5px',
                flex: '1 1 0',
                minWidth: 0,
                cursor: 'pointer',
                position: 'relative',
                ...(fill ? { display: 'flex', flexDirection: 'column', minHeight: 0 } : null),
            }}
        >
            {/* Beschriftung mittig (2026-12-01); der Mistkübel steht daneben (Seite) bzw. hinter der Ecke (Inspektor). */}
            <Group gap={4} wrap="nowrap" justify="center" style={{ minHeight: 22, flexShrink: 0 }}>
                <HarrisLabel>{label}</HarrisLabel>
            </Group>
            {clear && children.length > 0 && (fill
                ? <ClearCorner {...clear} />
                : <Box style={{ position: 'absolute', top: 3, right: 6 }}><ClearRelationsButton {...clear} /></Box>)}
            {/* Leer: nur die Beschriftung (das „+" ist seit 2026-12-01 weg); die Höhe bleibt. */}
            <Group gap={4} wrap="wrap" align="flex-start" justify={fill ? 'center' : undefined} style={fill ? { flex: 1, minHeight: 22, overflowY: 'auto', alignContent: 'flex-start' } : { minHeight: 22, maxHeight: 92, overflowY: 'auto' }}>
                {children.map((chip, i) => <span key={i} data-no-pick style={{ display: 'inline-flex', maxWidth: '100%' }}>{chip}</span>)}
            </Group>
        </Box>
    );
    return kind === 'contemporary' ? <>{wrap(box)}{line}</> : <>{line}{wrap(box)}</>;
}

/**
 * Liste der jüngeren/älteren: auf der Seite füllt sie den Rest des Rahmens und
 * scrollt DARIN (2026-11-23: viele Einträge liefen über den Rahmen hinaus);
 * im Inspektor wächst sie bis 160 px.
 */
function RelationScroll({ fill, children }: { fill: boolean; children: ReactNode }) {
    if (fill) return <ScrollArea type="auto" style={{ flex: 1, minHeight: 0 }}>{children}</ScrollArea>;
    return <ScrollArea.Autosize mah={160}>{children}</ScrollArea.Autosize>;
}

/** Alle Relationen einer Seite löschen — mit Rückfrage (2026-11-26). */
function ClearRelationsButton({ label, confirmLabel, onConfirm }: { label: string; confirmLabel: string; onConfirm: () => void }) {
    const [opened, setOpened] = useState(false);
    return (
        <Popover opened={opened} onChange={setOpened} position="bottom-end" shadow="md" withinPortal>
            <Popover.Target>
                <Tooltip label={label}>
                    <ActionIcon variant="subtle" color="red" size="sm" aria-label={label} onClick={() => setOpened(o => !o)}>
                        <IconTrash size={14} />
                    </ActionIcon>
                </Tooltip>
            </Popover.Target>
            <Popover.Dropdown p="xs">
                <Button color="red" onClick={() => { setOpened(false); onConfirm(); }}>
                    {confirmLabel}
                </Button>
            </Popover.Dropdown>
        </Popover>
    );
}

/**
 * Mistkübel OHNE sichtbares Symbol (Inspektor, 2026-12-01: im Kästchen ist kein
 * Platz dafür, er erscheint erst beim Klick an den rechten oberen Rand des
 * Rahmens): unsichtbare Fläche in der rechten oberen Ecke des Kästchens; der Klick
 * zeigt den Lösch-Knopf mit Rückfrage-Text.
 */
function ClearCorner({ label, confirmLabel, onConfirm }: { label: string; confirmLabel: string; onConfirm: () => void }) {
    const [opened, setOpened] = useState(false);
    return (
        // Über der Ecke, damit das Kästchen sichtbar bleibt.
        <Popover opened={opened} onChange={setOpened} position="top-end" shadow="md" withinPortal>
            <Popover.Target>
                <Box
                    data-no-pick
                    role="button"
                    tabIndex={0}
                    title={label}
                    aria-label={label}
                    onClick={() => setOpened(o => !o)}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpened(o => !o); } }}
                    style={{ position: 'absolute', top: -2, right: -2, width: 26, height: 22, cursor: 'pointer', borderRadius: '0 6px 0 6px' }}
                />
            </Popover.Target>
            <Popover.Dropdown p="xs">
                <Button color="red" leftSection={<IconTrash size={14} />} onClick={() => { setOpened(false); onConfirm(); }}>
                    {confirmLabel}
                </Button>
            </Popover.Dropdown>
        </Popover>
    );
}

/**
 * Senkrechte Verbindung wie eine Kante der Harris-Matrix. Ohne Richtungs-Wort
 * (2026-12-01) — die Richtung steht in den Rahmen („Jünger als …"/„Älter als …").
 */
function HarrisConnector() {
    return (
        <Box style={{ position: 'relative', height: 20 }}>
            <Box style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 2, marginLeft: -1, background: HARRIS_LINE }} />
        </Box>
    );
}

/**
 * Aktuelle SU als Knoten der Harris-Matrix zwischen „jünger" (oben) und
 * „älter" (unten) — 2026-11-22: sofort erkennbar, worum es geht.
 */
function HarrisNodeMarker({ name, shape, color, left, right, node, fill = false }: {
    /** Inspektor: die Zeile nimmt einen Teil der Höhe, die Kästchen strecken sich mit. */
    fill?: boolean;
    name: string;
    shape: SuTypeShape;
    color?: string;
    /** Links des Knotens: Kästchen der Zeitgleichen; rechts: der Gleichgesetzten (samt Strich). */
    left?: ReactNode;
    right?: ReactNode;
    /** Statt der bloßen Form: Knoten mit Pfeilen, Klick = SU-Wähler, Rechtsklick = Menü (Nodes-Seite). */
    node?: ReactNode;
}) {
    return (
        <Box aria-label={i18n.t('relations:panel.markerAria', { name })} style={fill ? { flex: '0.6 1 0', minHeight: 110, display: 'flex', flexDirection: 'column' } : undefined}>
            <HarrisConnector />
            {/* Knoten genau auf der Kante (mittlere Spalte); die Striche der Kästchen reichen bis an ihn. */}
            <Box px="md" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', alignItems: fill ? 'stretch' : 'center', ...(fill ? { flex: 1, minHeight: 0 } : null) }}>
                <Box style={{ display: 'flex', alignItems: fill ? 'stretch' : 'center', justifyContent: 'flex-end', minWidth: 0, minHeight: 0 }}>{left}</Box>
                <Box style={{ position: 'relative', zIndex: 1, alignSelf: 'center' }}>{node ?? <TypeStyledSuTitle name={name} shape={shape} color={color} />}</Box>
                <Box style={{ display: 'flex', alignItems: fill ? 'stretch' : 'center', minWidth: 0, minHeight: 0 }}>{right}</Box>
            </Box>
            <HarrisConnector />
        </Box>
    );
}

function RelationChip({
    name, isRedundant, onNavigate, onRemove,
}: {
    name: string;
    isRedundant: boolean;
    onNavigate: () => void;
    onRemove: () => void;
}) {
    const { t } = useTranslation(['relations', 'common']);
    // Design wie die Gleich-/Zeitgleich-Pills (2026-10-08): Umriss in
    // der Farbe, Punkt davor, transparenter Grund — eine Stufe größer, weil
    // die Relationen der Hauptinhalt des Panels sind. Redundant: gelb,
    // gestrichelt, durchgestrichen.
    // Ruhige Fassung (2026-10-31): neutraler Rand, Farbe nur als Punkt
    // (indigo = Relation, gelb = redundant), kleine Rundung.
    const color = isRedundant ? 'var(--mantine-color-yellow-7)' : 'var(--mantine-color-indigo-6)';
    return (
        <Group
            gap={6}
            wrap="nowrap"
            data-no-pick
            onClick={onNavigate}
            style={{
                border: `1px ${isRedundant ? 'dashed' : 'solid'} ${isRedundant ? color : 'var(--mantine-color-default-border)'}`,
                borderRadius: 4,
                padding: '3px 4px 3px 10px',
                background: 'var(--mantine-color-body)',
                cursor: 'pointer',
            }}
            title={isRedundant ? t('chip.redundantTitle') : t('chip.gotoSu')}
        >
            <Box style={{ width: 8, height: 8, borderRadius: 4, background: color, flexShrink: 0 }} />
            <Text
                size="sm"
                fw={500}
                component="span"
                c={isRedundant ? 'dimmed' : undefined}
                style={{ textDecoration: isRedundant ? 'line-through' : undefined }}
            >
                {name}
            </Text>
            <ActionIcon
                size={18}
                variant="transparent"
                onClick={e => { e.stopPropagation(); onRemove(); }}
                aria-label={t('common:remove')}
                c="dimmed"
            >
                <IconX size={12} />
            </ActionIcon>
        </Group>
    );
}

/** Chip wie überall (app/components/SuChip); der Name bleibt für die Lesbarkeit der Zeilen unten. */
const TagPill = SuChip;

type SideTab = 'mini' | 'properties' | 'assignments';

type ClassKind = 'sameAs' | 'contemporary';

/** Breite der vier Wähler am Panel (jünger, älter, zeitgleich, gleich) — EINE Form (2026-12-01). */
const PICKER_W = 760;

/** Ablehnungsgrund einer Gleichsetzung/Zeitgleichheit als Kurztext (Tooltip am Wähler-Knopf). */
function classReasonText(kind: ClassKind, r: { reason?: string; message?: string; path?: ID[] }, nameOf: (id: ID) => string): string {
    if (r.message && (r.reason === 'group-phase' || r.reason === 'same-as-period' || r.reason === 'period-conflict')) return r.message;
    if (r.reason === 'duplicate') return i18n.t(kind === 'sameAs' ? 'structure:eq.reason.duplicateSameAs' : 'structure:eq.reason.duplicateContemporary');
    if (r.reason === 'self') return i18n.t('structure:eq.reason.self');
    if (r.reason === 'same-class') return i18n.t('structure:eq.reason.sameClass');
    if (r.reason === 'period-conflict') return i18n.t('structure:eq.reason.periodConflict');
    if (r.reason === 'chronological-path') {
        const path = r.path?.map(nameOf).join(' → ');
        return path ? i18n.t('structure:eq.reason.chronologicalPath', { path }) : i18n.t('structure:eq.reason.chronological');
    }
    return i18n.t('structure:eq.reason.unknown');
}

/**
 * Ergebnis der TIEFEN Prüfung je Kandidat (null = erlaubt, sonst der Grund) —
 * modulweit und je Art, damit ein zweites Öffnen bei unverändertem Stand
 * nichts neu rechnet. Gilt genau für `key` (Art, SU, Daten-Stand).
 */
const classCheckCache: Record<ClassKind, { key: readonly unknown[]; results: Map<ID, string | null> }> = {
    sameAs: { key: [], results: new Map() },
    contemporary: { key: [], results: new Map() },
};
const sameKey = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * KANDIDATEN DER KÄSTCHEN-WÄHLER „gleich"/„zeitgleich" (2026-11-30: mit
 * Markierungen der Validierung; 2026-12-01: das Laden dauerte sehr
 * lang — gemessen mit 1000 SUs: zeitgleich 3,1 s bis zum ersten Bild, weil
 * JEDER Kandidat einzeln durch die volle Prüfung lief, bei jedem Neuzeichnen
 * wieder). Seither zweistufig:
 *   1. SOFORT: Mitglieder (blau) und alles, was chronologisch mit der SU
 *      verbunden ist (rot, EINE Suche für alle, `chronologicalReach`) — das
 *      ist der weitaus häufigste Ablehnungsgrund.
 *   2. IM HINTERGRUND, in Scheiben von 16 ms: die übrigen Kandidaten durch
 *      die volle Prüfung (Perioden, Zeit-Klasse, Gruppenphasen;
 *      `checkSameAsPair`/`checkContemporaryPair`). Solange das läuft, meldet
 *      `checking` true (Balken im Wähler); abgelehnte werden nachträglich rot.
 * Lesart wie im Klassen-Editor: gelb = schon in einer anderen Klasse.
 */
function useClassPickerOptions({ kind, anchorId, sus, edges, sameAsPairs, contemporaryPairs, memberIds }: {
    /** Offener Wähler, null = keiner (dann wird nichts gerechnet). */
    kind: ClassKind | null;
    anchorId: ID | null;
    /** Alle SUs in Anzeige-Reihenfolge. */
    sus: { id: ID; name: string }[];
    edges: { id: ID; from: ID; to: ID }[];
    sameAsPairs: { id: ID; a: ID; b: ID }[];
    contemporaryPairs: { id: ID; a: ID; b: ID }[];
    /** Schon verbundene SUs dieser Art (Klick löst). */
    memberIds: ID[];
}): { options: SuPickOption[]; checking: boolean } {
    const store = useAppStore();
    // Daten-Stand, von dem die tiefe Prüfung abhängt (Identität der Slices).
    const periodState = useAppSelector(st => st.period);
    const groupState = useAppSelector(st => st.group);
    const suState = useAppSelector(st => st.su);
    const [, setTick] = useState(0);

    const fast = useMemo(() => {
        if (!kind || !anchorId) return null;
        const names = new Map(sus.map(x => [x.id, x.name]));
        const nameOf = (id: ID) => names.get(id) ?? id;
        const classRep = buildSameAsRep(kind === 'sameAs' ? sameAsPairs : [...sameAsPairs, ...contemporaryPairs]);
        const reach = chronologicalReach(edges, classRep, anchorId);
        const partners = new Map<ID, ID[]>();
        for (const p of kind === 'sameAs' ? sameAsPairs : contemporaryPairs) {
            partners.set(p.a, [...(partners.get(p.a) ?? []), p.b]);
            partners.set(p.b, [...(partners.get(p.b) ?? []), p.a]);
        }
        const members = new Set(memberIds);
        /** Kandidaten, die noch durch die tiefe Prüfung müssen. */
        const open: ID[] = [];
        const options = sus.filter(x => x.id !== anchorId).map((x): SuPickOption => {
            if (members.has(x.id)) return { id: x.id, label: x.name, status: 'member' };
            const path = reach.pathTo(x.id);
            if (path) return { id: x.id, label: x.name, status: 'blocked', hint: i18n.t('structure:eq.reason.chronologicalPath', { path: path.map(nameOf).join(' → ') }) };
            open.push(x.id);
            const other = partners.get(x.id);
            if (other && other.length > 0) {
                return { id: x.id, label: x.name, status: 'elsewhere', hint: i18n.t('structure:eq.inClass', { names: other.map(nameOf).join(', ') }) };
            }
            return { id: x.id, label: x.name, status: 'free' };
        });
        return { options, open, nameOf };
    }, [kind, anchorId, sus, edges, sameAsPairs, contemporaryPairs, memberIds]);

    const key = useMemo(
        () => [kind, anchorId, edges, sameAsPairs, contemporaryPairs, periodState, groupState, suState] as const,
        [kind, anchorId, edges, sameAsPairs, contemporaryPairs, periodState, groupState, suState],
    );

    useEffect(() => {
        if (!fast || !kind || !anchorId) return;
        const cache = classCheckCache[kind];
        if (!sameKey(cache.key, key)) {
            cache.key = key;
            cache.results = new Map();
        }
        const results = cache.results;
        const todo = fast.open.filter(id => !results.has(id));
        if (todo.length === 0) return;
        let i = 0;
        let timer = 0;
        let shown = performance.now();
        const step = () => {
            const t0 = performance.now();
            while (i < todo.length && performance.now() - t0 < 16) {
                const id = todo[i++];
                // DIREKT aufgerufen, nicht über dispatch: die Prüfung liest nur, und jeder
                // dispatch läuft im Dev-Build durch die Unveränderlichkeits-Prüfung von
                // Redux Toolkit (gemessen: zwei Drittel der Zeit, ≈ 6 ms je Kandidat).
                const res = kind === 'sameAs'
                    ? checkSameAsPair(anchorId, id)(store.dispatch, store.getState)
                    : checkContemporaryPair(anchorId, id)(store.dispatch, store.getState);
                results.set(id, res.valid ? null : classReasonText(kind, res, fast.nameOf));
            }
            const done = i >= todo.length;
            // Zwischenstände höchstens alle 120 ms zeigen.
            if (done || performance.now() - shown > 120) {
                shown = performance.now();
                setTick(v => v + 1);
            }
            if (!done) timer = window.setTimeout(step, 0);
        };
        timer = window.setTimeout(step, 0);
        return () => window.clearTimeout(timer);
    }, [fast, kind, anchorId, key, store]);

    if (!fast || !kind) return { options: [], checking: false };
    const results = sameKey(classCheckCache[kind].key, key) ? classCheckCache[kind].results : null;
    const open = new Set(fast.open);
    const options = fast.options.map(o => {
        const r = open.has(o.id) ? results?.get(o.id) : undefined;
        return typeof r === 'string' ? { id: o.id, label: o.label, status: 'blocked' as const, hint: r } : o;
    });
    return { options, checking: fast.open.some(id => !results?.has(id)) };
}

/**
 * Wähler eines Kästchens („gleich"/„zeitgleich") — das Kästchen selbst ist das
 * Ziel. EIGENE Komponente, damit die Zwischenstände der Hintergrund-Prüfung nur
 * den Wähler neu zeichnen und nicht das ganze Panel (gemessen: sonst dauerte die
 * Prüfung von 750 Kandidaten 6 s statt gut 1 s).
 */
function ClassPicker({ kind, anchorId, title, box, onPick, opened, onOpenChange, tabs, ...data }: {
    kind: ClassKind;
    anchorId: ID;
    title: string;
    box: (toggle: () => void) => ReactElement;
    onPick: (opt: SuPickOption) => void;
    /** Zustand liegt im Panel (ein Wähler zur Zeit; schließt, wenn ein Dialog erscheint). */
    opened: boolean;
    onOpenChange: (opened: boolean) => void;
    tabs: SuPickerTab[];
    sus: { id: ID; name: string }[];
    edges: { id: ID; from: ID; to: ID }[];
    sameAsPairs: { id: ID; a: ID; b: ID }[];
    contemporaryPairs: { id: ID; a: ID; b: ID }[];
    memberIds: ID[];
}) {
    const pick = useClassPickerOptions({ kind: opened ? kind : null, anchorId, ...data });
    return (
        <SuPicker
            opened={opened}
            onOpenChange={onOpenChange}
            renderTarget={({ toggle }) => box(toggle)}
            position={kind === 'contemporary' ? 'bottom-start' : 'bottom-end'}
            // Reicht der Platz weder unter noch über dem Kästchen, rückt der Wähler ins Fenster
            // (über das Kästchen) statt hinaus — gemessen 2026-12-01: oben 172 px abgeschnitten.
            middlewares={{ flip: true, shift: { crossAxis: true, padding: 8 } }}
            width={PICKER_W}
            wide
            searchAlways
            title={title}
            tabs={tabs}
            buildOptions={() => pick.options}
            checking={pick.checking}
            onPick={onPick}
        />
    );
}

export interface SuPanelFormProps {
    /** 'page' = Relationen-Screen (Standard), 'inspector' = schmales Seitenpanel. */
    variant?: 'page' | 'inspector';
    /** Nur im Inspektor: Relationen (jünger/älter) oder Zuordnungen (Gruppen, Perioden, …). */
    section?: 'relations' | 'assignments';
}

export function SuPanelForm({ variant = 'page', section = 'relations' }: SuPanelFormProps = {}) {
    // Global gewählte SU (2026-11-07): gemeinsam mit „Merkmale" — Suche,
    // Pfeile und Titel-Menü liegen im SuHeader (features/su).
    const current = useCurrentSu();
    const { currentSu, currentSuId: resolvedSuId, setCurrentSuId } = current;
    const { t } = useTranslation(['relations', 'common']);
    const dispatch = useAppDispatch();
    const allSus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const allGroups = useAppSelector(selectAllGroups);
    const allPeriods = useAppSelector(selectAllPeriods);
    const suTypeDefs = useAppSelector(selectAllSuTypes);
    // Perioden-Baum (Phasen, 2026-07-27) für die Schranken-Auswahl.
    const periodChronology = useAppSelector(selectPeriodChronology);
    const { validate, classifyCandidates } = useEdgeValidation();

    const suById = useMemo(() => new Map(allSus.map(s => [s.id, s])), [allSus]);
    // Sortierte Kandidatenliste (alle SUs) einmal je Datenstand, nicht je Panel.
    const sortedSus = useMemo(
        () => allSus.slice().sort((a, b) => compareSuNames(a.name, b.name)),
        [allSus],
    );

    const groupsSelector = useMemo(
        () => selectGroupsForSu(resolvedSuId ?? ''),
        [resolvedSuId],
    );
    const periodsSelector = useMemo(
        () => selectPeriodsForSu(resolvedSuId ?? ''),
        [resolvedSuId],
    );
    const sameAsSelector = useMemo(
        () => selectSameAsPairsForSu(resolvedSuId ?? ''),
        [resolvedSuId],
    );
    const contemporarySelector = useMemo(
        () => selectContemporaryPairsForSu(resolvedSuId ?? ''),
        [resolvedSuId],
    );
    const suGroups = useAppSelector(groupsSelector);
    const suPeriods = useAppSelector(periodsSelector);
    const suSameAsPairs = useAppSelector(sameAsSelector);
    const allSameAsPairs = useAppSelector(selectSameAsPairs);
    const suContemporaryPairs = useAppSelector(contemporarySelector);

    // Gleichgesetzte SUs sind DIESELBE Einheit → das Panel zeigt Gruppen/
    // Perioden der ganzen Klasse. Geerbte Einträge tragen „(=<SU>)" und
    // werden beim Entfernen auf der tragenden SU entfernt.
    const classMemberIds = useMemo(() => {
        if (!resolvedSuId || allSameAsPairs.length === 0) return [];
        const rep = buildSameAsRep(allSameAsPairs);
        const myRep = rep.get(resolvedSuId);
        if (myRep === undefined) return [];
        const out: ID[] = [];
        for (const [su, r] of rep) if (r === myRep && su !== resolvedSuId) out.push(su);
        return out;
    }, [resolvedSuId, allSameAsPairs]);

    const inheritedGroups = useMemo(() => {
        const own = new Set(suGroups.map(g => g.id));
        const out: { group: (typeof allGroups)[number]; viaId: ID }[] = [];
        for (const g of allGroups) {
            if (own.has(g.id)) continue;
            const via = classMemberIds.find(m => g.members.includes(m));
            if (via) out.push({ group: g, viaId: via });
        }
        return out;
    }, [allGroups, suGroups, classMemberIds]);

    const inheritedPeriods = useMemo(() => {
        const own = new Set(suPeriods.map(p => p.id));
        const out: { period: (typeof allPeriods)[number]; viaId: ID }[] = [];
        for (const p of allPeriods) {
            if (own.has(p.id)) continue;
            const via = classMemberIds.find(m => p.members.includes(m));
            if (via) out.push({ period: p, viaId: via });
        }
        return out;
    }, [allPeriods, suPeriods, classMemberIds]);

    /** Vorfahren-Namen (äußerste zuerst) einer Gruppe bzw. Periode/Phase. */
    const groupPathOf = useMemo(() => {
        const parent = new Map<ID, ID>();
        for (const g of allGroups) for (const c of g.subgroupIds ?? []) parent.set(c, g.id);
        const name = new Map(allGroups.map(g => [g.id, g.name]));
        return (id: ID): string[] => {
            const out: string[] = [];
            const seen = new Set<ID>([id]);
            for (let p = parent.get(id); p && !seen.has(p); p = parent.get(p)) {
                seen.add(p);
                out.unshift(name.get(p) ?? p);
            }
            return out;
        };
    }, [allGroups]);
    const periodPathOf = useMemo(() => {
        const parent = new Map<ID, ID>();
        for (const p of allPeriods) for (const c of p.subPeriodIds ?? []) parent.set(c, p.id);
        const name = new Map(allPeriods.map(p => [p.id, p.name]));
        return (id: ID): string[] => {
            const out: string[] = [];
            const seen = new Set<ID>([id]);
            for (let p = parent.get(id); p && !seen.has(p); p = parent.get(p)) {
                seen.add(p);
                out.unshift(name.get(p) ?? p);
            }
            return out;
        };
    }, [allPeriods]);
    /** Datierungs-Widersprüche über Gleichsetzungen, die diese SU (bzw. ihre Klasse) betreffen. */
    const sameAsConflicts = useSameAsPeriodConflicts();
    const currentSameAsConflicts = useMemo(() => {
        if (!resolvedSuId) return [];
        const ids = new Set<ID>([resolvedSuId, ...classMemberIds]);
        return sameAsConflicts.filter(c => c.members.some(m => ids.has(m)));
    }, [sameAsConflicts, resolvedSuId, classMemberIds]);
    /** Gruppenphasen der SU bzw. ihrer Gleichsetzungs-Klasse (nur Anzeige). */
    const allGroupPhases = useAppSelector(selectAllGroupPhases);
    const suGroupPhases = useMemo(() => {
        if (!resolvedSuId) return [];
        const ids = new Set<ID>([resolvedSuId, ...classMemberIds]);
        return allGroupPhases.filter(gp => gp.members.some(m => ids.has(m)));
    }, [allGroupPhases, resolvedSuId, classMemberIds]);

    const availableGroups = allGroups.filter(g => !suGroups.some(sg => sg.id === g.id));
    const availablePeriods = allPeriods.filter(p => !suPeriods.some(sp => sp.id === p.id));


    const youngerItems = useMemo(() => {
        if (!currentSu) return [];
        return edges
            .filter(e => e.to === currentSu.id)
            .flatMap(e => {
                const found = suById.get(e.from);
                return found ? [{ su: found, edgeId: e.id }] : [];
            })
            .sort((a, b) => compareSuNames(a.su.name, b.su.name));
    }, [edges, suById, currentSu]);

    const olderItems = useMemo(() => {
        if (!currentSu) return [];
        return edges
            .filter(e => e.from === currentSu.id)
            .flatMap(e => {
                const found = suById.get(e.to);
                return found ? [{ su: found, edgeId: e.id }] : [];
            })
            .sort((a, b) => compareSuNames(a.su.name, b.su.name));
    }, [edges, suById, currentSu]);

    /**
     * Relationen der GLEICHGESETZTEN SUs (2026-10-08: Gleichsetzen führt
     * alle Attribute zusammen): dieselbe
     * Einheit, darum OHNE Herkunfts-Vermerk wie eigene gezeigt (ein „(=38)"
     * an 49 las sich als „49=38"). Eine Nachbar-SU, die schon eigen oder über
     * ein anderes Mitglied da ist, erscheint nur einmal. Entfernen löscht die
     * Kante der tragenden SU.
     */
    const inheritedEdgeItems = useMemo(() => {
        const younger: { su: (typeof allSus)[number]; edgeId: ID; viaId: ID; from: ID; to: ID }[] = [];
        const older: typeof younger = [];
        if (!currentSu || classMemberIds.length === 0) return { younger, older };
        const cls = new Set([currentSu.id, ...classMemberIds]);
        const via = new Set(classMemberIds);
        const seenY = new Set(edges.filter(e => e.to === currentSu.id).map(e => e.from));
        const seenO = new Set(edges.filter(e => e.from === currentSu.id).map(e => e.to));
        for (const e of edges) {
            if (cls.has(e.from) && cls.has(e.to)) continue;
            if (via.has(e.to) && !seenY.has(e.from)) {
                const found = suById.get(e.from);
                if (found) {
                    seenY.add(e.from);
                    younger.push({ su: found, edgeId: e.id, viaId: e.to, from: e.from, to: e.to });
                }
            } else if (via.has(e.from) && !seenO.has(e.to)) {
                const found = suById.get(e.to);
                if (found) {
                    seenO.add(e.to);
                    older.push({ su: found, edgeId: e.id, viaId: e.from, from: e.from, to: e.to });
                }
            }
        }
        younger.sort((a, b) => compareSuNames(a.su.name, b.su.name));
        older.sort((a, b) => compareSuNames(a.su.name, b.su.name));
        return { younger, older };
    }, [edges, suById, currentSu, classMemberIds]);

    /**
     * Zeitgleiche der ganzen Gleichsetzungs-Klasse (2026-10-08, Fall
     * „(A=B)~C~D": im Panel von A fehlten die Zeitgleichen, weil
     * die Paare an B hängen). Die der übrigen Klassen-Mitglieder ohne
     * Herkunfts-Vermerk, wie eigene.
     */
    const allContemporaryPairs = useAppSelector(selectContemporaryPairs);
    const inheritedContemporary = useMemo(() => {
        if (!currentSu || classMemberIds.length === 0) return [];
        const cls = new Set([currentSu.id, ...classMemberIds]);
        const own = new Set(suContemporaryPairs.map(p => (p.a === currentSu.id ? p.b : p.a)));
        const seen = new Set<ID>();
        const out: { pairId: ID; otherId: ID; viaId: ID }[] = [];
        for (const p of allContemporaryPairs) {
            const viaId = classMemberIds.includes(p.a) ? p.a : classMemberIds.includes(p.b) ? p.b : null;
            if (!viaId) continue;
            const otherId = viaId === p.a ? p.b : p.a;
            if (cls.has(otherId) || own.has(otherId) || seen.has(otherId)) continue;
            seen.add(otherId);
            out.push({ pairId: p.id, otherId, viaId });
        }
        return out;
    }, [allContemporaryPairs, suContemporaryPairs, currentSu, classMemberIds]);

    /** Perioden-Schranken der übrigen Klassen-Mitglieder (nur Anzeige). */
    const inheritedBounds = useMemo(() => {
        if (classMemberIds.length === 0) return [];
        const pName = (id: ID) => allPeriods.find(p => p.id === id)?.name ?? id;
        const out: string[] = [];
        for (const id of classMemberIds) {
            const s = suById.get(id);
            if (!s) continue;
            const parts: string[] = [];
            if (s.youngerOrEqualPeriodId) parts.push(`${s.youngerBoundStrict ? '<' : '≤'} ${pName(s.youngerOrEqualPeriodId)}`);
            if (s.olderOrEqualPeriodId) parts.push(`${s.olderBoundStrict ? '>' : '≥'} ${pName(s.olderOrEqualPeriodId)}`);
            if (parts.length > 0) out.push(`${s.name}: ${parts.join(', ')}`);
        }
        return out;
    }, [classMemberIds, suById, allPeriods]);

    /**
     * Nachbarn als EINHEIT (2026-10-08: 76 ist jünger als 38 und damit
     * auch als 2 — also erscheint 2 auch im Panel von 76):
     * eine gleichgesetzte Nachbar-SU erscheint als „2 = 38", je Einheit nur
     * einmal (eigene Relation vor geerbter).
     */
    const unitOf = useMemo(() => {
        const rep = buildSameAsRep(allSameAsPairs);
        const members = new Map<ID, ID[]>();
        for (const [su, r] of rep) {
            const list = members.get(r);
            if (list) list.push(su); else members.set(r, [su]);
        }
        return (id: ID): { key: ID; label: string } => {
            const r = rep.get(id);
            if (r === undefined) return { key: id, label: suById.get(id)?.name ?? id };
            const names = (members.get(r) ?? [id])
                .map(m => suById.get(m)?.name ?? m)
                .sort((a, b) => compareSuNames(a, b));
            return { key: r, label: names.join(' = ') };
        };
    }, [allSameAsPairs, suById]);
    const shownRelations = useMemo(() => {
        type Item = { su: (typeof allSus)[number]; edgeId: ID; from: ID; to: ID; label: string };
        const build = (own: { su: (typeof allSus)[number]; edgeId: ID }[], inherited: Omit<Item, 'label'>[], dir: 'younger' | 'older') => {
            const seen = new Set<ID>();
            const out: Item[] = [];
            const self = currentSu?.id ?? '';
            for (const it of own) {
                const u = unitOf(it.su.id);
                if (seen.has(u.key)) continue;
                seen.add(u.key);
                out.push({
                    ...it,
                    from: dir === 'younger' ? it.su.id : self,
                    to: dir === 'younger' ? self : it.su.id,
                    label: u.label,
                });
            }
            for (const it of inherited) {
                const u = unitOf(it.su.id);
                if (seen.has(u.key)) continue;
                seen.add(u.key);
                out.push({ ...it, label: u.label });
            }
            return out;
        };
        return {
            younger: build(youngerItems, inheritedEdgeItems.younger, 'younger'),
            older: build(olderItems, inheritedEdgeItems.older, 'older'),
        };
    }, [youngerItems, olderItems, inheritedEdgeItems, unitOf, currentSu]);

    // Redundanz auf KLASSEN-Ebene (2026-10-18): wie der Adapter beim Zeichnen —
    // sonst steht hier „direkt", was der Minigraph als indirekt zeigt.
    const sameAsRepAll = useMemo(() => buildSameAsRep(allSameAsPairs, allSus.map(s => s.id)), [allSameAsPairs, allSus]);
    const redundantIds = useMemo(
        () => computeRedundantEdgeIdsAcrossSameAs(edges, sameAsRepAll),
        [edges, sameAsRepAll],
    );

    // ─── Konflikt-Kasten + Schneidewerkzeug (2026-10-31) ──────────
    // Zyklus, Redundanz, Gruppenphasen-Folge und Datierung über Gleich-
    // setzungen werden nicht mehr nur gemeldet, sondern im Minigraph rechts
    // gezeichnet (beteiligte SUs/Relationen farbig, geplante Relation
    // gestrichelt) und mit Maßnahmen-Knöpfen versehen (`relationConflict.ts`).
    const conflictWorld = useMemo<ConflictWorld>(
        () => ({ sus: allSus, edges, periods: allPeriods, chrono: periodChronology, rep: sameAsRepAll, contemporaryPairs: allContemporaryPairs, groupPhases: allGroupPhases }),
        [allSus, edges, allPeriods, periodChronology, sameAsRepAll, allContemporaryPairs, allGroupPhases],
    );
    const [conflict, setConflict] = useState<RelationConflict | null>(null);
    /** Nach Maßnahme/Schnitt frisch geprüft: geplante Relation jetzt zulässig. */
    const [conflictResolved, setConflictResolved] = useState(false);
    /** Zähler je neuem Befund — `key` des Minigraphen, damit Stufe/Ausschnitt frisch starten. */
    const [conflictSeq, setConflictSeq] = useState(0);
    const [cutPlan, setCutPlan] = useState<{ plan: CutPlan; thenAdd: boolean; seq: number } | null>(null);
    const unitLabelOf = useCallback((id: ID) => {
        const r = sameAsRepAll.get(id) ?? id;
        const members = allSus.filter(s => (sameAsRepAll.get(s.id) ?? s.id) === r).map(s => s.id);
        return members.length > 1 ? sameAsClassLabel(members, suById) : suById.get(id)?.name ?? id;
    }, [sameAsRepAll, allSus, suById]);
    const conflictLabels = conflict ? { from: unitLabelOf(conflict.planned.from), to: unitLabelOf(conflict.planned.to) } : null;

    /** Befund zeigen; false = nichts Zeichenbares (Duplikat, Self-Loop, gültig). */
    function showConflict(planned: RelationConflict['planned'], result: ReturnType<typeof validate>): boolean {
        const c = buildRelationConflict(conflictWorld, planned, result);
        if (!c) return false;
        setConflict(c);
        setConflictResolved(false);
        setConflictSeq(n => n + 1);
        return true;
    }
    function closeConflict() {
        setConflict(null);
        setConflictResolved(false);
    }
    // SU-Navigation (Pfeile, Tasten, Wähler) — geteilt von Kopfzeile und Knoten in der Mitte; Tasten nur auf der Seite.
    const suNav = useSuNav(current, closeConflict, variant === 'page');

    // Nach einer Änderung am Projekt (Maßnahme, Schnitt, Rückgängig) den
    // offenen Befund neu bewerten: zulässig → „behoben" + Knopf „jetzt
    // anlegen"; sonst neuer Befund. Zustands-Updates im Mikrotask (s.
    // NeighborhoodView). Redundanz-Befunde bleiben stehen (Relation liegt vor).
    const conflictWorldRef = useRef(conflictWorld);
    useEffect(() => {
        if (!conflict || conflict.kind === 'redundant') {
            conflictWorldRef.current = conflictWorld;
            return;
        }
        if (conflictWorldRef.current === conflictWorld) return;
        conflictWorldRef.current = conflictWorld;
        const r = validate(conflict.planned.from, conflict.planned.to);
        let cancelled = false;
        Promise.resolve().then(() => {
            if (cancelled) return;
            if (r.valid) {
                setConflictResolved(true);
                return;
            }
            const c = buildRelationConflict(conflictWorld, conflict.planned, r);
            if (c) {
                setConflict(c);
                setConflictResolved(false);
            }
        });
        return () => { cancelled = true; };
    }, [conflict, conflictWorld, validate]);

    /** Geplante Relation frisch prüfen und anlegen (nach einer Maßnahme). */
    function tryAddPlanned() {
        if (!conflict || !conflictLabels) return;
        const { result, edgeId } = dispatch(addEdgeIfValid(conflict.planned.from, conflict.planned.to));
        if (edgeId) {
            notifications.show({
                color: 'teal',
                title: result.valid && result.redundant && result.redundancyPath
                    ? t('conflict.addedRedundant', { ...conflictLabels, path: result.redundancyPath.map(unitLabelOf).join(' → ') })
                    : t('conflict.added', conflictLabels),
                message: '',
            });
            closeConflict();
        } else {
            notifications.show({ color: 'red', title: t('conflict.stillBlocked'), message: (!result.valid && result.message) || '' });
        }
    }

    /** Schnitt vorbereiten: eindeutig → sofort, sonst Dialog (Gleichgesetzte, Zeitgleiche). */
    function requestCut(from: ID, to: ID, thenAdd: boolean) {
        const plan = planCut(conflictWorld, from, to);
        if (!plan) return;
        if (plan.direct.length === 1 && plan.contemporary.length === 0) {
            performCut([plan.direct[0].id], plan, thenAdd);
            return;
        }
        setCutPlan(prev => ({ plan, thenAdd, seq: (prev?.seq ?? 0) + 1 }));
    }
    function performCut(edgeIds: ID[], plan: CutPlan, thenAdd: boolean) {
        const chosen = new Set(edgeIds);
        const labels = [...plan.direct, ...plan.contemporary].filter(r => chosen.has(r.id)).map(r => r.label);
        for (const id of edgeIds) dispatch(removeEdge(id));
        notifications.show({ color: 'gray', title: t('conflict.cutDoneTitle'), message: labels.join(', ') });
        setCutPlan(null);
        if (thenAdd) tryAddPlanned();
    }

    function applySuggestion(sug: ConflictSuggestion) {
        if (!conflict || !conflictLabels) return;
        switch (sug.kind) {
            case 'drop-edge':
                requestCut(sug.from, sug.to, sug.thenAdd);
                return;
            case 'reverse': {
                const { result, edgeId } = dispatch(addEdgeIfValid(conflict.planned.to, conflict.planned.from));
                if (edgeId) {
                    notifications.show({ color: 'teal', title: t('conflict.added', { from: conflictLabels.to, to: conflictLabels.from }), message: '' });
                    // Umkehrung angelegt, aber redundant → Befund dazu (2026-10-31).
                    if (result.valid && result.redundant && showConflict({ from: conflict.planned.to, to: conflict.planned.from, edgeId }, result)) return;
                    closeConflict();
                } else {
                    notifications.show({ color: 'red', title: t('conflict.stillBlocked'), message: (!result.valid && result.message) || '' });
                }
                return;
            }
            case 'drop-period': {
                const res = dispatch(dropPeriodAssignment(sug.suId));
                if (res.removed.length > 1) {
                    notifications.show({
                        color: 'teal',
                        title: t('notify.periodRemovedTitle'),
                        message: t('notify.periodPartnersRemoved', { list: res.removed.filter(id => id !== sug.suId).map(suNameById).join(', ') }),
                    });
                }
                if (sug.thenAdd) tryAddPlanned();
                return;
            }
            case 'drop-group-phase':
                dispatch(removeGroupPhaseMember({ phaseId: sug.phaseId, suId: sug.suId }));
                if (sug.thenAdd) tryAddPlanned();
                return;
            case 'drop-contemporary':
                for (const id of sug.pairIds) dispatch(removeContemporaryPair(id));
                notifications.show({ color: 'gray', title: t('conflict.contemporaryDissolved'), message: '' });
                if (sug.thenAdd) tryAddPlanned();
                return;
            case 'drop-planned':
                dispatch(removeEdge(sug.edgeId));
                notifications.show({ color: 'gray', title: t('conflict.cutDoneTitle'), message: `${conflictLabels.from} → ${conflictLabels.to}` });
                closeConflict();
                return;
        }
    }

    /**
     * Pro Richtung: ALLE SUs (außer der aktuellen), sortiert numerisch
     * aufsteigend.
     *
     * Drei Marker pro Option:
     *   - isRelated: schon direkt in dieser Richtung verknüpft
     *   - isRedundant: indirekter Vorfahr/Nachkomme (Pfad existiert ohne
     *     direkte Kante) → hinzufügen wäre erlaubt, aber redundant
     *   - wouldCycle: das Anlegen würde einen Zyklus erzeugen
     *
     * Eingestuft wird via `classifyCandidates` (2026-09-04): zwei Breiten-
     * suchen für alle Kandidaten statt 2·N einzelner `validate`-Aufrufe —
     * und erst, wenn der jeweilige Picker offen ist. Vorher kostete jeder
     * Panelwechsel bei großen Graphen spürbar Zeit.
     */
    interface PickerOption {
        value: ID;
        label: string;
        isRelated: boolean;
        edgeId: ID | null;
        wouldCycle: boolean;
        /** Kreis über eine Zeitgleich-Klasse (2026-11-18). */
        contemporaryConflict: boolean;
        isRedundant: boolean;
        /** Nummer ohne SU (bis SU_LIMIT): Klick legt die SU an und setzt die Relation (2026-11-10). */
        isNew?: boolean;
    }

    // Popover-State für die SU-Picker (Grid mit Klick-Buttons pro Richtung).
    // Bewusst mit `useState` statt `useDisclosure`, weil Mantine v8 Popover
    // im controlled Modus `onChange(opened)` braucht — useDisclosure liefert
    // nur einzelne open/close/toggle Handler.
    /** Stufe der eingebetteten Nachbarschaft — Start 1, bleibt beim Weiterklicken. */
    const [neighborhoodDepth, setNeighborhoodDepth] = useState(1);
    /** Rechter Bereich: Minigraph | Merkmale | Zuordnungen (2026-11-22); ein Befund holt den Minigraph nach vorn. */
    const [sideTab, setSideTab] = useState<SideTab>('mini');
    const [conflictForTab, setConflictForTab] = useState<RelationConflict | null>(null);
    if (conflict !== conflictForTab) {
        setConflictForTab(conflict);
        if (conflict) setSideTab('mini');
    }
    /**
     * „als" statt „/gleich" (2026-10-08), solange auf der Seite noch keine
     * Periode gewählt ist — mit Periode gilt das Flag der SU.
     */
    const [strictDraft, setStrictDraft] = useState({ youngerOrEqual: false, olderOrEqual: false });
    /** Zeitgleiche dieser SU samt denen ihrer Gleichgesetzten (Kästchen-Wähler: blau, Klick löst). */
    const contemporaryMemberIds = useMemo(
        () => (currentSu
            ? [...suContemporaryPairs.map(p => (p.a === currentSu.id ? p.b : p.a)), ...inheritedContemporary.map(x => x.otherId)]
            : []),
        [suContemporaryPairs, inheritedContemporary, currentSu],
    );
    /**
     * Offener Wähler am Panel — höchstens einer (jünger, älter, zeitgleich, gleich).
     * Liegt hier, damit er sich schließt, sobald ein Dialog erscheint (2026-12-01:
     * das Auswahlfenster blieb über dem Bestätigungs-Dialog stehen).
     */
    const [openPicker, setOpenPicker] = useState<RelPickMode | null>(null);
    const togglePicker = (kind: RelPickMode) => (o: boolean) => setOpenPicker(cur => (o ? kind : cur === kind ? null : cur));
    const youngerPickerOpen = openPicker === 'younger';
    const olderPickerOpen = openPicker === 'older';

    const buildPickerOptions = useCallback((
        anchor: ID,
        direction: 'incoming' | 'outgoing',
        related: { su: { id: ID }; edgeId: ID }[],
    ): PickerOption[] => {
        const relatedMap = new Map(related.map(i => [i.su.id, i.edgeId]));
        const candidates = sortedSus.filter(s => s.id !== anchor);
        const status = classifyCandidates(anchor, direction, candidates.map(s => s.id));
        const out: PickerOption[] = candidates.map(s => {
            const isRelated = relatedMap.has(s.id);
            const st = isRelated ? 'ok' : status.get(s.id);
            return {
                value: s.id,
                label: s.name,
                isRelated,
                edgeId: relatedMap.get(s.id) ?? null,
                wouldCycle: st === 'cycle' || st === 'group-phase',
                contemporaryConflict: st === 'contemporary',
                isRedundant: st === 'redundant',
            };
        });
        // NOCH NICHT VORHANDENE NUMMERN bis SU_LIMIT (2026-11-10: der Wähler ging
        // nur bis 100 statt bis 1000 — das Projekt hatte 100 SUs): wie das
        // Textfeld legt ein Klick die SU an. Gestrichelt dargestellt.
        // Welche Nummern, bestimmen die Daten (2026-12-01, suNumbering.ts): Lücken im
        // vorhandenen Bereich, danach fortlaufend bis das Kontingent voll ist.
        const free = freeSuNumbers(sortedSus.map(s => s.name), SU_LIMIT);
        for (const n of [...free.gaps, ...free.following]) {
            const name = String(n);
            out.push({ value: `new:${name}`, label: name, isRelated: false, edgeId: null, wouldCycle: false, contemporaryConflict: false, isRedundant: false, isNew: true });
        }
        return out;
    }, [sortedSus, classifyCandidates]);

    const youngerPickerOptions = useMemo<PickerOption[]>(
        () => (currentSu && youngerPickerOpen
            ? buildPickerOptions(currentSu.id, 'incoming', youngerItems)
            : []),
        [buildPickerOptions, youngerItems, currentSu, youngerPickerOpen],
    );

    const olderPickerOptions = useMemo<PickerOption[]>(
        () => (currentSu && olderPickerOpen
            ? buildPickerOptions(currentSu.id, 'outgoing', olderItems)
            : []),
        [buildPickerOptions, olderItems, currentSu, olderPickerOpen],
    );

    /**
     * Bestimmt Variant + Farbe für einen Picker-Button anhand der drei Marker.
     *   - Direkt verknüpft        → filled blue  (an, aktiver Toggle)
     *   - Würde Zyklus erzeugen   → light red    (gesperrt, warnen)
     *   - Indirekt verknüpft      → light yellow (redundant, erlaubt — seit
     *                               2026-10-31 wie Chips/Vorschau gelb:
     *                               rot las sich wie gesperrt)
     *   - Sonst                   → default      (frei wählbar)
     */
    function pickerStatus(opt: PickerOption): SuPickStatus {
        if (opt.isNew) return 'new';
        if (opt.isRelated) return 'member';
        if (opt.wouldCycle) return 'blocked';
        // Kreis über eine Zeitgleich-Klasse (2026-11-18): orange — Klick öffnet den Befund mit „Zeitgleichheit lösen".
        if (opt.contemporaryConflict) return 'conflict';
        if (opt.isRedundant) return 'elsewhere';
        return 'free';
    }

    /** Klick im Picker — toggelt die Relation an oder aus. */
    function togglePickerOption(mode: 'younger' | 'older', opt: PickerOption) {
        if (opt.isRelated && opt.edgeId) {
            dispatch(removeEdge(opt.edgeId));
        } else if (opt.isNew) {
            // SU anlegen (wie das Textfeld), dann die Relation
            const existing = allSus.find(s => s.name === opt.label);
            const id = existing?.id ?? nanoid();
            if (!existing) dispatch(addSu({ label: opt.label, id }));
            addRelationDirect(mode, id);
        } else {
            addRelationDirect(mode, opt.value);
        }
    }

    /**
     * Wischen im Wähler (2026-11-26): bei gehaltener Maustaste wird jede
     * überfahrene SU hinzugefügt, sofern die Relation gültig ist — still, ohne
     * Befund/Meldung. Vorhandene bleiben, noch nicht angelegte Nummern nicht.
     * Beginnt das Wischen auf einer verknüpften SU, wird stattdessen abgewählt.
     */
    /*
     * Der Store ändert sich erst beim LOSLASSEN (im Graph-Screen rechnete
     * das Layout nach jeder überfahrenen SU neu): bis dahin nur vorgemerkt
     * (`pickerPending` färbt die Knöpfe), dann EIN `upsertManyEdges` bzw.
     * `removeManyEdges`.
     */
    const pickerDragRef = useRef<{
        start: PickerOption | null;
        dragged: boolean;
        add: Map<ID, Edge>;
        remove: Map<ID, ID>;
    }>({ start: null, dragged: false, add: new Map(), remove: new Map() });
    const [pickerPending, setPickerPending] = useState<{ add: Set<ID>; remove: Set<ID> } | null>(null);
    function pickerDragStart(opt: PickerOption) {
        pickerDragRef.current = { start: opt, dragged: false, add: new Map(), remove: new Map() };
        window.addEventListener('mouseup', () => {
            const drag = pickerDragRef.current;
            if (drag.add.size > 0) dispatch(upsertManyEdges([...drag.add.values()]));
            if (drag.remove.size > 0) dispatch(removeManyEdges([...drag.remove.values()]));
            drag.start = null;
            drag.add = new Map();
            drag.remove = new Map();
            setPickerPending(null);
        }, { once: true });
    }
    function dragMarkOption(mode: 'younger' | 'older', opt: PickerOption) {
        const drag = pickerDragRef.current;
        // Start auf einer verknüpften SU = Abwählen: überfahrene Relationen werden gelöscht.
        if (drag.start?.isRelated) {
            if (opt.isRelated && opt.edgeId) drag.remove.set(opt.value, opt.edgeId);
            return;
        }
        if (!currentSu || opt.isRelated || opt.isNew || opt.value === currentSu.id || drag.add.has(opt.value)) return;
        const fromId = mode === 'younger' ? opt.value : currentSu.id;
        const toId = mode === 'younger' ? currentSu.id : opt.value;
        if (validate(fromId, toId).valid) drag.add.set(opt.value, { id: nanoid(), from: fromId, to: toId, label: 'earlierThan' });
    }
    function pickerDragEnter(mode: 'younger' | 'older', opt: PickerOption, e: React.MouseEvent) {
        const drag = pickerDragRef.current;
        if ((e.buttons & 1) === 0 || !drag.start || drag.start.value === opt.value && !drag.dragged) return;
        if (!drag.dragged) {
            drag.dragged = true;
            dragMarkOption(mode, drag.start);
        }
        dragMarkOption(mode, opt);
        setPickerPending({ add: new Set(drag.add.keys()), remove: new Set(drag.remove.keys()) });
    }


    // ─── Inline relation inputs with live validation preview ────────────
    const [youngerInput, setYoungerInput] = useState('');
    const [olderInput, setOlderInput] = useState('');

    /**
     * Direkter Add-Path für die Select-Dropdown-Auswahl: validiert genau eine
     * SU und legt die Kante an (oder lehnt sie mit Notification ab).
     */
    function addRelationDirect(mode: 'younger' | 'older', targetSuId: ID) {
        if (!currentSu || targetSuId === currentSu.id) return;
        const fromId = mode === 'younger' ? targetSuId : currentSu.id;
        const toId = mode === 'younger' ? currentSu.id : targetSuId;

        const result = validate(fromId, toId);
        if (!result.valid) {
            // Zyklus / Gruppenphasen / Datierung: Befund im Minigraph (2026-10-31).
            if (showConflict({ from: fromId, to: toId }, result)) return;
            notifications.show({
                color: 'red',
                title: t('notify.notAdded'),
                message:
                    result.reason === 'duplicate' ? t('notify.duplicate')
                    : result.reason === 'self-loop' ? t('notify.selfLoop')
                    : result.message ?? t('notify.cycle'),
            });
            return;
        }
        const action = dispatch(addEdge(fromId, toId, 'earlierThan'));
        if (result.redundant && result.redundancyPath) {
            // Angelegt wie bisher; der Alternativpfad steht im Minigraph.
            showConflict({ from: fromId, to: toId, edgeId: action.payload.id }, result);
        }
    }

    /**
     * Mehrere Ziel-SUs auf einmal (Rahmen in den Reitern 2D/3D, 2026-11-10:
     * das Rahmensetzen ging in den Relationen nicht): jede einzeln geprüft,
     * gültige angelegt, erster zeichenbarer Befund in den Minigraph, Summe als Meldung.
     */
    function addRelationsDirect(mode: 'younger' | 'older', targetSuIds: ID[]) {
        if (!currentSu) return;
        const added: string[] = [];
        const skipped: string[] = [];
        let drawable: { from: ID; to: ID; result: ReturnType<typeof validate> } | null = null;
        for (const targetId of new Set(targetSuIds)) {
            if (targetId === currentSu.id) continue;
            const fromId = mode === 'younger' ? targetId : currentSu.id;
            const toId = mode === 'younger' ? currentSu.id : targetId;
            const result = validate(fromId, toId);
            const name = suById.get(targetId)?.name ?? targetId;
            if (!result.valid) {
                skipped.push(name);
                if (!drawable && result.reason !== 'duplicate' && result.reason !== 'self-loop') drawable = { from: fromId, to: toId, result };
                continue;
            }
            dispatch(addEdge(fromId, toId, 'earlierThan'));
            added.push(name);
        }
        if (drawable) showConflict({ from: drawable.from, to: drawable.to }, drawable.result);
        if (added.length === 0 && skipped.length === 0) return;
        if (added.length === 0) {
            notifications.show({ color: 'red', title: t('notify.nothingAddedTitle'), message: t('notify.nothingAddedMessage', { list: skipped.join(', ') }) });
        } else if (skipped.length > 0) {
            notifications.show({ color: 'orange', title: t('notify.partialTitle', { added: added.length, skipped: skipped.length }), message: t('notify.partialMessage', { list: skipped.join(', ') }) });
        } else {
            notifications.show({ message: t('geoPanel.boxAdded', { count: added.length, list: added.join(', ') }) });
        }
    }

    /** Erste SU je Name (wie vorher `allSus.find`), einmal je Datenstand. */
    const suByName = useMemo(() => {
        const m = new Map<string, (typeof allSus)[number]>();
        for (const s of allSus) if (!m.has(s.name)) m.set(s.name, s);
        return m;
    }, [allSus]);

    /**
     * Nummern einstufen — GESTÜCKELT (2026-11-22: „555-5" beim Tippen von
     * „555-559" prüfte 551 Relationen synchron, die App stockte): nach je
     * `SLICE_MS` Rechenzeit geht die Kontrolle an den Browser zurück.
     * null = abgebrochen (`token.cancelled`).
     */
    const classifyNumbers = useCallback<ClassifyNumbers>(async (numbers, mode, token, onProgress) => {
        if (!currentSu) return [];
        const classifyOne = (n: number): PreviewItem => {
            const name = String(n);
            if (name === currentSu.name) return { n, status: 'self-loop' };
            const existing = suByName.get(name);
            // New SU: creating + adding edge can never create a cycle on its own.
            if (!existing) return { n, status: 'new' };
            const fromId = mode === 'younger' ? existing.id : currentSu.id;
            const toId = mode === 'younger' ? currentSu.id : existing.id;
            const result = validate(fromId, toId);
            if (!result.valid) {
                const status: PreviewStatus =
                    result.reason === 'duplicate' ? 'duplicate'
                    : result.reason === 'self-loop' ? 'self-loop'
                    : result.reason === 'group-phase-order' ? 'group-phase'
                    : result.reason === 'same-as-period' ? 'same-as-period'
                    : result.reason === 'period' ? 'period'
                    : result.reason === 'contemporary' ? 'contemporary'
                    : 'cycle';
                return { n, status };
            }
            if (result.redundant && result.redundancyPath) {
                const names = result.redundancyPath.map(id => suById.get(id)?.name ?? id);
                return { n, status: 'redundant', redundancyHint: names.join(' → ') };
            }
            return { n, status: 'valid' };
        };
        const out: PreviewItem[] = [];
        let sliceStart = performance.now();
        for (let i = 0; i < numbers.length; i++) {
            out.push(classifyOne(numbers[i]));
            if (i < numbers.length - 1 && performance.now() - sliceStart > SLICE_MS) {
                onProgress?.(i + 1, numbers.length);
                await new Promise(resolve => setTimeout(resolve, 0));
                if (token.cancelled) return null;
                sliceStart = performance.now();
            }
        }
        return out;
    }, [currentSu, suByName, suById, validate]);

    // Vorschau erst nach einer Tipp-Pause (ein Intervall ist beim Tippen noch unvollständig).
    const youngerPreview = useRelationPreview(youngerInput, 'younger', classifyNumbers);
    const olderPreview = useRelationPreview(olderInput, 'older', classifyNumbers);

    /** Fortschritts-Dialog beim Anlegen großer Intervalle. */
    const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
    const submittingRef = useRef(false);

    function submitRelations(mode: 'younger' | 'older') {
        void runSubmit(mode);
    }

    /** Prüft die AKTUELLE Eingabe frisch (die Vorschau hinkt der Eingabe nach) und legt an. */
    async function runSubmit(mode: 'younger' | 'older') {
        if (!currentSu || submittingRef.current) return;
        const input = mode === 'younger' ? youngerInput : olderInput;
        const { numbers, truncated } = parseNumberInput(input);
        if (numbers.length === 0) {
            notifications.show({
                color: 'red',
                title: t('notify.invalidInputTitle'),
                message: t('notify.invalidInputMessage'),
            });
            return;
        }

        const big = numbers.length > BULK_MIN;
        submittingRef.current = true;
        let preview: PreviewItem[] | null;
        try {
            if (big) {
                setBulk({ done: 0, total: numbers.length });
                // Dialog erst zeichnen lassen
                await new Promise(resolve => setTimeout(resolve, 30));
            }
            preview = await classifyNumbers(numbers, mode, { cancelled: false }, big ? (done, total) => setBulk({ done, total }) : undefined);
        } finally {
            submittingRef.current = false;
            if (big) setBulk(null);
        }
        if (!preview) return;

        const added: number[] = [];
        const skipped: PreviewItem[] = [];
        const newSus: SU[] = [];
        const newEdges: Edge[] = [];

        for (const item of preview) {
            if (isRejected(item.status)) {
                skipped.push(item);
                continue;
            }
            const name = String(item.n);
            const existing = suByName.get(name);
            const targetId = existing?.id ?? nanoid();
            const fromId = mode === 'younger' ? targetId : currentSu.id;
            const toId = mode === 'younger' ? currentSu.id : targetId;
            if (!existing) newSus.push({ id: targetId, name });
            newEdges.push({ id: nanoid(), from: fromId, to: toId, label: 'earlierThan' });
            added.push(item.n);
        }

        if (big) {
            // Ein Schritt je Slice statt hunderter Einzel-Actions.
            if (newSus.length > 0) dispatch(upsertMany(newSus));
            if (newEdges.length > 0) dispatch(upsertManyEdges(newEdges));
        } else {
            const fresh = new Set(newSus.map(s => s.id));
            for (const e of newEdges) {
                const targetId = mode === 'younger' ? e.from : e.to;
                if (fresh.has(targetId)) dispatch(addSu({ label: newSus.find(s => s.id === targetId)!.name, id: targetId }));
                dispatch(addEdge(e.from, e.to, 'earlierThan'));
            }
        }

        if (mode === 'younger') setYoungerInput('');
        else setOlderInput('');

        if (truncated) {
            notifications.show({ color: 'orange', message: t('notify.inputCapped', { max: SU_LIMIT }) });
        }

        // Erster zeichenbarer Befund (Zyklus/Gruppenphasen/Datierung) in den Minigraph (2026-10-31).
        const drawable = skipped.find(i => i.status === 'cycle' || i.status === 'group-phase' || i.status === 'same-as-period' || i.status === 'period' || i.status === 'contemporary');
        const drawableSu = drawable ? suByName.get(String(drawable.n)) : undefined;
        if (drawableSu) {
            const fromId = mode === 'younger' ? drawableSu.id : currentSu.id;
            const toId = mode === 'younger' ? currentSu.id : drawableSu.id;
            showConflict({ from: fromId, to: toId }, validate(fromId, toId));
        }

        // Preview already shows per-item status; only summarise on submit.
        const skippedList = skipped.slice(0, 30).map(s => s.n).join(', ') + (skipped.length > 30 ? ', …' : '');
        if (skipped.length > 0 && added.length === 0) {
            notifications.show({
                color: 'red',
                title: t('notify.nothingAddedTitle'),
                message: t('notify.nothingAddedMessage', { list: skippedList }),
            });
        } else if (skipped.length > 0) {
            notifications.show({
                color: 'orange',
                title: t('notify.partialTitle', { added: added.length, skipped: skipped.length }),
                message: t('notify.partialMessage', { list: skippedList }),
            });
        }
    }

    // ─── Group / Period / same-as pickers ──────────────────────────────
    const [groupPickerOpened, { open: openGroupPicker, close: closeGroupPicker }] = useDisclosure(false);

    // ─── Schnell-Anlage (2026-11-10: Plus-Knopf neben Gruppen/Datierung:
    // neue Gruppe, Periode, Phase, Subphase anlegen und der SU zuweisen) ──────
    const [quickCreate, setQuickCreate] = useState<QuickCreateRequest | null>(null);
    const periodParentOf = useMemo(() => {
        const m = new Map<ID, ID>();
        for (const p of allPeriods) for (const c of p.subPeriodIds ?? []) m.set(c, p.id);
        return m;
    }, [allPeriods]);
    const periodDepth = (id: ID) => { let d = 0; let cur = periodParentOf.get(id); while (cur) { d++; cur = periodParentOf.get(cur); } return d; };
    const hasRootPeriods = allPeriods.some(p => periodDepth(p.id) === 0);
    const hasPhases = allPeriods.some(p => periodDepth(p.id) === 1);
    const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, undefined, { numeric: true });
    function openQuickCreate(kind: QuickCreateKind) {
        if (kind === 'group') {
            setQuickCreate({ kind, parents: allGroups.filter(g => !g.virtual).map(g => ({ value: g.id, label: g.name })).sort(byLabel), parentRequired: false, parentId: null });
            return;
        }
        if (kind === 'period') { setQuickCreate({ kind, parents: [], parentRequired: false }); return; }
        // Phase hängt an einer Periode (Tiefe 0), Subphase an einer Phase (Tiefe 1); Vorbelegung = Datierung der SU
        const depth = kind === 'phase' ? 0 : 1;
        const parents = allPeriods.filter(p => periodDepth(p.id) === depth).map(p => ({ value: p.id, label: p.name }));
        const own = new Set([...suPeriods.map(p => p.id), ...inheritedPeriods.map(x => x.period.id)]);
        const parentId = parents.find(p => own.has(p.value))?.value ?? null;
        setQuickCreate({ kind, parents, parentRequired: true, parentId });
    }
    function handleQuickCreate(name: string, parentId: string | null) {
        if (!currentSu || !quickCreate) return;
        const kind = quickCreate.kind;
        setQuickCreate(null);
        if (kind === 'group') {
            const created = dispatch(addGroup({ name, color: pickColor(allGroups.length) }));
            if (parentId) dispatch(addSubgroup({ parentId, childId: created.payload.id }));
            dispatch(addMember({ groupId: created.payload.id, suId: currentSu.id }));
            notifications.show({ message: t('quickCreate.done', { name }) });
            return;
        }
        const created = dispatch(addPeriod({ name, color: pickColor(allPeriods.length) }));
        if (parentId) {
            // Einhängen wie im Perioden-Editor: bei Datierungs-Widerspruch wieder entfernen
            const res = dispatch(safePeriodStructureChange(addSubPeriod({ parentId, childId: created.payload.id })));
            if (!res.ok) {
                dispatch(removePeriod(created.payload.id));
                notifications.show({ color: 'red', title: t('quickCreate.notPossible'), message: res.message });
                return;
            }
        }
        handleAddToPeriod(created.payload.id);
        notifications.show({ message: t('quickCreate.done', { name }) });
    }
    const [periodPickerOpened, { open: openPeriodPicker, close: closePeriodPicker }] = useDisclosure(false);
    const [sameAsPickerOpened, { open: openSameAsPicker, close: closeSameAsPicker }] = useDisclosure(false);
    const [contemporaryPickerOpened, { open: openContemporaryPicker, close: closeContemporaryPicker }] = useDisclosure(false);

    // ─── Klassen-bewusstes Löschen (2026-09-15) ───────────────────
    // Die Paarlisten sind transitiv abgeschlossen: in einer Klasse ab drei
    // Mitgliedern bliebe ein einzeln gelöschtes Paar über die anderen Paare
    // verbunden. Darum wird gefragt, WER die Klasse verlässt — diese SU
    // oder die Partner-SU; nur eine Zweier-Klasse löscht das Paar direkt.
    const [leaveClass, setLeaveClass] = useState<{
        kind: 'sameAs' | 'contemporary';
        pairId: ID;
        otherId: ID;
        /** SU, an der das Paar hängt (bei geerbten Zeitgleichen ein Gleichgesetzter). */
        ownerId: ID;
        memberIds: ID[];
    } | null>(null);
    function handleRemovePair(kind: 'sameAs' | 'contemporary', pairId: ID, otherId: ID, ownerId?: ID) {
        if (!currentSu) return;
        const owner = ownerId ?? currentSu.id;
        // Klasse = tragende SU + alle Partner (Liste ist abgeschlossen).
        const pairs = (kind === 'sameAs' ? allSameAsPairs : allContemporaryPairs)
            .filter(p => p.a === owner || p.b === owner);
        const memberIds = [owner, ...pairs.map(p => (p.a === owner ? p.b : p.a))];
        if (memberIds.length <= 2) {
            dispatch(kind === 'sameAs' ? removeSameAsPair(pairId) : removeContemporaryPair(pairId));
            return;
        }
        setLeaveClass({ kind, pairId, otherId, ownerId: owner, memberIds });
    }
    function confirmLeaveClass(leavingId: ID) {
        if (!leaveClass) return;
        dispatch(leaveClass.kind === 'sameAs' ? removeSameAsMember(leavingId) : removeContemporaryMember(leavingId));
        setLeaveClass(null);
    }

    /** Gleichsetzen mit Übernahme-Dialog (2026-10-08): von A, von B oder zusammenführen. */
    const sameAsTakeover = useSameAsTakeover();
    const notifyContemporaryConflict = useContemporaryConflictNotify();
    function handleAddSameAs(targetId: ID) {
        if (!currentSu) return;
        closeSameAsPicker();
        sameAsTakeover.request(currentSu.id, targetId);
    }

    function handleAddContemporary(targetId: ID) {
        if (!currentSu) return;
        const result = dispatch(safeAddContemporaryPair(currentSu.id, targetId));
        closeContemporaryPicker();
        if (!result.valid && result.reason === 'period-conflict') {
            // Meldung mit beiden Perioden und Maßnahmen (2026-10-22).
            notifyContemporaryConflict(result, currentSu.id, targetId);
        } else if (!result.valid) {
            const pathNames = result.path
                ?.map(id => allSus.find(s => s.id === id)?.name ?? id)
                .join(' → ');
            notifications.show({
                color: 'red',
                title: t('notify.contemporaryFailedTitle'),
                message:
                    result.reason === 'group-phase' ? result.message
                    : result.reason === 'duplicate' ? t('notify.contemporaryDuplicate')
                    : result.reason === 'self' ? t('notify.contemporarySelf')
                    : result.reason === 'same-class' ? t('notify.contemporarySameClass')
                    : t('notify.contemporaryPath', { path: pathNames }),
            });
        } else if (result.propagate) {
            notifications.show({
                color: 'teal',
                title: t('notify.periodTakenOverTitle'),
                message: t('notify.contemporaryPropagated', {
                    list: result.propagate.suIds
                        .map(id => allSus.find(s => s.id === id)?.name ?? id)
                        .join(', '),
                }),
            });
        }
    }

    function handleAddToGroup(groupId: ID) {
        if (!currentSu) return;
        dispatch(addMember({ groupId, suId: currentSu.id }));
        closeGroupPicker();
    }

    /**
     * Auswahl-Einträge der Schranken-Selects — Perioden UND Phasen
     * (2026-07-27). Phasen erscheinen eingerückt unter ihrer Mutter, damit
     * die Hierarchie im flachen Select ablesbar bleibt; das Präfix nennt die
     * Richtung, damit „≤"/„≥" nicht allein steht.
     */
    function periodBoundOptions(sign: string, hint: string) {
        return periodChronology.flat.map(node => {
            const p = allPeriods.find(x => x.id === node.id);
            const indent = node.depth > 0 ? `${' '.repeat(node.depth * 3)}└ ` : '';
            return {
                value: node.id,
                label: `${indent}${sign} ${p?.name ?? node.id} (${hint})`,
            };
        });
    }

    /**
     * Perioden-SCHRANKE setzen/leeren (2026-07-26): „jünger/
     * gleich" bzw. „älter/gleich" einer Periode — für SUs ohne eindeutige
     * Zuweisung. Läuft über den Thunk `setPeriodBound`: Validierung gegen
     * Relationen/Gegen-Schranke/Zuweisung + PROPAGATION auf verbundene
     * SUs (älter/gleich → alle Nachfahren, jünger/gleich → alle
     * Vorfahren). Beide Schranken auf derselben Periode → die Periode
     * wird direkt zugewiesen.
     */
    /** Wirksame Strenge einer Seite: Flag der SU, ohne Periode der Entwurf. */
    function boundStrict(kind: 'youngerOrEqual' | 'olderOrEqual'): boolean {
        if (!currentSu) return false;
        const pid = kind === 'youngerOrEqual' ? currentSu.youngerOrEqualPeriodId : currentSu.olderOrEqualPeriodId;
        if (pid === undefined) return strictDraft[kind];
        return !!(kind === 'youngerOrEqual' ? currentSu.youngerBoundStrict : currentSu.olderBoundStrict);
    }

    /** Schranken der gezeigten SU implizit setzen (`setImplicitPeriodBounds`). */
    function handleImplicitBounds() {
        if (!currentSu) return;
        const res = dispatch(setImplicitPeriodBounds(currentSu.id));
        const pName = (id: string) => allPeriods.find(p => p.id === id)?.name ?? id;
        if (res.dated) { notifications.show({ message: t('notify.implicitDated', { name: currentSu.name }) }); return; }
        if (res.set.length === 0) {
            notifications.show({ color: res.failed ? 'orange' : undefined, message: res.failed ? t('notify.boundFailedGeneric') : t('notify.implicitNothing') });
            return;
        }
        notifications.show({
            color: 'teal',
            title: t('notify.implicitSetTitle'),
            message: res.set
                .map(s => `${s.kind === 'olderOrEqual' ? t('bound.olderEq') : t('bound.youngerEq')} ${pName(s.periodId)}`)
                .join(' · '),
        });
    }

    /** Umschalter „≤ / <" bzw. „≥ / >": mit gesetzter Periode sofort neu setzen. */
    function handleSetBoundStrict(kind: 'youngerOrEqual' | 'olderOrEqual', strict: boolean) {
        if (!currentSu) return;
        setStrictDraft(d => ({ ...d, [kind]: strict }));
        const pid = kind === 'youngerOrEqual' ? currentSu.youngerOrEqualPeriodId : currentSu.olderOrEqualPeriodId;
        if (pid !== undefined) handleSetPeriodBound(kind, pid, strict);
    }

    function handleSetPeriodBound(
        kind: 'youngerOrEqual' | 'olderOrEqual',
        periodId: string | null,
        strict: boolean = boundStrict(kind),
    ) {
        if (!currentSu) return;
        const result = dispatch(setPeriodBound(currentSu.id, kind, periodId, strict));
        if (!result.valid) {
            const failed =
                result.failedSuId && result.failedSuId !== currentSu.id
                    ? allSus.find(s => s.id === result.failedSuId)?.name ?? result.failedSuId
                    : undefined;
            notifications.show({
                color: 'orange',
                title: t('notify.boundFailedTitle'),
                message: failed
                    ? t('notify.boundFailedContemporary', { name: failed })
                    : result.message
                        ? result.message
                    : t('notify.boundFailedGeneric'),
            });
            return;
        }
        // Zeitgleich-Übernahme (2026-07-27): die Klasse trägt die Schranke mit.
        if (result.contemporaries && result.contemporaries.length > 0) {
            const names = result.contemporaries
                .map(id => allSus.find(s => s.id === id)?.name ?? id)
                .slice(0, 8);
            notifications.show({
                color: 'teal',
                title: t('notify.boundContemporariesTitle'),
                message: t('notify.boundContemporariesMessage', {
                    count: result.contemporaries.length,
                    list: `${names.join(', ')}${result.contemporaries.length > names.length ? t('notify.listMore') : ''}`,
                }),
            });
        }
        if (result.propagated.length > 0) {
            const names = result.propagated
                .map(id => allSus.find(s => s.id === id)?.name ?? id)
                .slice(0, 8);
            notifications.show({
                color: 'teal',
                title: t('notify.boundPropagatedTitle'),
                message: t('notify.boundPropagatedMessage', {
                    count: result.propagated.length,
                    list: `${names.join(', ')}${result.propagated.length > names.length ? t('notify.listMore') : ''}`,
                }),
            });
        }
        const otherBound =
            kind === 'youngerOrEqual' ? currentSu.olderOrEqualPeriodId : currentSu.youngerOrEqualPeriodId;
        const otherStrict = boundStrict(kind === 'youngerOrEqual' ? 'olderOrEqual' : 'youngerOrEqual');
        if (
            periodId !== null &&
            !strict &&
            !otherStrict &&
            otherBound === periodId &&
            !suPeriods.some(p => p.id === periodId)
        ) {
            handleAddToPeriod(periodId);
        }
    }

    function handleAddToPeriod(periodId: ID) {
        if (!currentSu) return;
        const result = dispatch(safeAddPeriodMember(periodId, currentSu.id));
        closePeriodPicker();
        if (!result.valid) {
            const partner = result.failedSuId ? t('notify.contemporaryPartner', { name: suNameById(result.failedSuId) }) : '';
            notifications.show({
                color: 'red',
                title: t('notify.periodFailedTitle'),
                message:
                    (result.reason === 'same-as-period'
                        ? result.message ?? t('notify.periodSameAs')
                        : result.reason === 'group-phase-order'
                        ? t('notify.periodGroupPhase')
                        : result.reason === 'younger-su-has-older-period'
                            ? t('notify.periodYoungerHasOlder')
                            : t('notify.periodOlderHasYounger')) + partner,
            });
        } else if (result.propagated && result.propagated.length > 0) {
            notifications.show({
                color: 'teal',
                title: t('notify.periodTakenOverTitle'),
                message: t('notify.periodPartnersAssigned', { list: result.propagated.map(suNameById).join(', ') }),
            });
        }
    }

    function suNameById(id: ID): string {
        return allSus.find(s => s.id === id)?.name ?? id;
    }

    /** Periode einer gleichgesetzten SU entfernen — gleiche Validierung wie eigene. */
    function handleRemoveInheritedPeriod(periodId: ID, viaId: ID) {
        const result = dispatch(safeRemovePeriodMember(periodId, viaId));
        if (!result.valid) {
            notifications.show({
                color: 'red',
                title: t('notify.periodRemoveFailedTitle'),
                message: result.message,
            });
        }
    }

    function handleRemovePeriod(periodId: ID) {
        if (!currentSu) return;
        const result = dispatch(safeRemovePeriodMember(periodId, currentSu.id));
        if (!result.valid) {
            const partner = result.failedSuId ? t('notify.contemporaryPartner', { name: suNameById(result.failedSuId) }) : '';
            notifications.show({
                color: 'red',
                title: t('notify.periodRemoveFailedTitle'),
                message: result.message + partner,
            });
        } else if (result.propagated && result.propagated.length > 0) {
            notifications.show({
                color: 'teal',
                title: t('notify.periodRemovedTitle'),
                message: t('notify.periodPartnersRemoved', { list: result.propagated.map(suNameById).join(', ') }),
            });
        }
    }

    function handleChipClick(targetId: ID, edgeId: ID, fromId: ID, toId: ID) {
        if (redundantIds.has(edgeId)) {
            const path = findRedundancyPath(edges, fromId, toId);
            // Alternativpfad im Minigraph statt als Text (2026-10-31).
            if (path && showConflict({ from: fromId, to: toId, edgeId }, { valid: true, redundant: true, redundancyPath: path })) return;
        }
        setCurrentSuId(targetId);
    }

    // ─── Empty state (only if a legacy project has zero SUs) ───────────
    if (allSus.length === 0 || !currentSu) {
        return (
            <Card padding="xl">
                <Text c="dimmed" ta="center">
                    {t('common:suHeader.empty')}
                </Text>
            </Card>
        );
    }

    // Typ der Einheit (eigener, sonst der eines Gleichgesetzten) → Form und Farbe des Knotens.
    const nodeTypeName = currentSu.type && currentSu.type !== 'other'
        ? currentSu.type
        : classMemberIds.map(id => suById.get(id)?.type).find(tp => tp && tp !== 'other');
    const nodeShape = shapeOfTypeName(suTypeDefs, nodeTypeName, currentSu.subtype);
    const nodeColor = colorOfTypeName(suTypeDefs, nodeTypeName, currentSu.subtype);

    /**
     * Reiter 2D/3D ALLER vier Wähler (2026-11-22 jünger/älter, 2026-12-01 auch
     * zeitgleich/gleich): ein Klick auf eine Fläche/Geometrie setzt die Relation
     * dieser Art (`fixedMode`), geprüft wie der Klick auf den Knopf.
     */
    function geoPick(mode: RelPickMode, targetId: ID) {
        if (mode === 'sameAs') handleAddSameAs(targetId);
        else if (mode === 'contemporary') handleAddContemporary(targetId);
        else addRelationDirect(mode, targetId);
    }
    function geoPickMany(mode: RelPickMode, targetIds: ID[]) {
        if (mode === 'younger' || mode === 'older') addRelationsDirect(mode, targetIds);
    }
    const pickerTabs = (mode: RelPickMode): SuPickerTab[] => [
        {
            value: '2d',
            label: t('panel.tab2d'),
            icon: <IconMap size={14} />,
            content: () => <GeoRelationPanel fixedMode={mode} suId={currentSu!.id} suName={currentSu!.name} onPick={geoPick} onPickMany={geoPickMany} onShow={id => setCurrentSuId(id)} />,
        },
        {
            value: '3d',
            label: t('panel.tab3d'),
            icon: <IconCube size={14} />,
            content: () => <CloudRelationPanel fixedMode={mode} suId={currentSu!.id} suName={currentSu!.name} onPick={geoPick} onPickMany={geoPickMany} onShow={id => setCurrentSuId(id)} />,
        },
    ];

    /**
     * RAHMEN = ZIEL DES WÄHLERS (2026-11-30: Auswahlliste, Eingabefeld und
     * „+"-Knopf entfallen — der Wähler erscheint beim Klick auf den
     * Hintergrund des Rahmens und enthält das Eingabefeld; erst nur im
     * Inspektor, dann auch auf der Nodes-Seite): der Wähler steht neben dem
     * Rahmen (Inspektor links, Seite rechts). SEIT 2026-12-01 derselbe
     * `SuPicker` wie „zeitgleich"/„gleich" (eine Form für alle vier, mit
     * je eigener Validierung): Feld oben (filtert die Knöpfe,
     * Enter legt die Eingabe „1-3,7" an), Legende unten; das „+" und das
     * Einreichen beim Verlassen des Felds sind damit weg.
     */
    function renderPicker(mode: 'younger' | 'older', frame: ReactNode) {
        const options = mode === 'younger' ? youngerPickerOptions : olderPickerOptions;
        const preview = mode === 'younger' ? youngerPreview : olderPreview;
        const byId = new Map(options.map(o => [o.value, o]));
        return (
            <SuPicker
                opened={openPicker === mode}
                onOpenChange={togglePicker(mode)}
                renderTarget={({ toggle }) => (
                    <HarrisFrame
                        side={mode === 'younger' ? 'top' : 'bottom'}
                        // Auch der Inspektor füllt seine Höhe (2026-12-01: mehr Platz in der Höhe).
                        grow
                        minHeight={variant === 'page' ? 220 : 96}
                        title={t('panel.frameClickHint')}
                        style={{ cursor: 'pointer' }}
                        onClick={e => { if (isBackgroundClick(e)) toggle(); }}
                    >
                        {frame}
                    </HarrisFrame>
                )}
                position={variant === 'inspector' ? 'left-start' : 'right-start'}
                // Reicht der Platz daneben nicht, rückt der Wähler über den Rahmen statt aus dem Fenster.
                middlewares={{ flip: true, shift: { crossAxis: true, padding: 8 } }}
                width={PICKER_W}
                wide
                title={mode === 'younger' ? t('panel.youngerThan', { name: currentSu!.name }) : t('panel.olderThan', { name: currentSu!.name })}
                tabs={pickerTabs(mode)}
                listInput={{
                    value: mode === 'younger' ? youngerInput : olderInput,
                    onChange: mode === 'younger' ? setYoungerInput : setOlderInput,
                    onEnter: () => submitRelations(mode),
                    placeholder: t('panel.inputPlaceholder'),
                    borderColor: previewBorderColor(preview.items),
                    below: <PreviewRow items={preview.items} progress={preview.progress} />,
                }}
                legend={{ member: t('panel.legendLinked'), elsewhere: t('panel.legendIndirect') }}
                buildOptions={() => options.map((o): SuPickOption => ({
                    id: o.value,
                    label: o.label,
                    // Beim Wischen vorgemerkt: schon so gefärbt, wie es nach dem Loslassen aussieht.
                    status: pickerPending?.add.has(o.value) ? 'member'
                        : pickerPending?.remove.has(o.value) ? 'free'
                        : pickerStatus(o),
                }))}
                onOptionMouseDown={(o, e) => {
                    const opt = byId.get(o.id);
                    if (opt && e.button === 0) pickerDragStart(opt);
                }}
                onOptionMouseEnter={(o, e) => {
                    const opt = byId.get(o.id);
                    if (opt) pickerDragEnter(mode, opt, e);
                }}
                onPick={o => {
                    // Nach einem Wischen kein Umschalten der Start-SU.
                    const dragged = pickerDragRef.current.dragged;
                    pickerDragRef.current.dragged = false;
                    const opt = byId.get(o.id);
                    if (!dragged && opt) togglePickerOption(mode, opt);
                }}
            />
        );
    }

    const youngerSection = (
        <>
                {/* Younger section */}
                <Stack gap="xs" p="md" style={{ flex: 1, minHeight: 0 }}>
                    <Group justify="space-between" align="center" wrap="nowrap" gap="xs">
                        {/* Ohne Wähler-Knopf und Eingabefeld: Klick auf den Rahmen öffnet den Wähler (renderPicker). */}
                        <Group gap={4} wrap="nowrap">
                            <HarrisLabel>{t('panel.youngerThan', { name: currentSu.name })}</HarrisLabel>
                            {(youngerItems.length + inheritedEdgeItems.younger.length) > 0 && (
                                <ClearRelationsButton
                                    label={t('panel.clearYounger')}
                                    confirmLabel={t('panel.clearConfirm', { count: new Set([...youngerItems, ...inheritedEdgeItems.younger].map(i => i.edgeId)).size })}
                                    onConfirm={() => dispatch(removeManyEdges([...youngerItems, ...inheritedEdgeItems.younger].map(i => i.edgeId)))}
                                />
                            )}
                        </Group>
                    </Group>
                    <RelationScroll fill>
                        {shownRelations.younger.length === 0 ? (
                            <Text size="sm" c="dimmed" fs="italic">{t('panel.noYounger')}</Text>
                        ) : (
                            <Group gap="xs" wrap="wrap">
                                {shownRelations.younger.map(({ su, edgeId, from, to, label }) => (
                                    <RelationChip
                                        key={edgeId}
                                        name={label}
                                        isRedundant={redundantIds.has(edgeId)}
                                        onNavigate={() => handleChipClick(su.id, edgeId, from, to)}
                                        onRemove={() => dispatch(removeEdge(edgeId))}
                                    />
                                ))}
                            </Group>
                        )}
                    </RelationScroll>
                </Stack>
        </>
    );
    const middleSection = (
        <>

                {/* Mittelteil (2026-10-31, ruhigere Fassung): beschriftete Zeilen.
                    Seit 2026-11-07 nur noch Gruppen, Datierung, Gleichsetzung,
                    Zeitgleichheit und Schranken — Typ/Subtyp/Attribute unter „Merkmale". */}
                <Box py="lg" px="md">
                    <Stack gap="sm">
                        {/* Typ / Subtyp (2026-11-10: von Merkmale hierher). Seit 2026-11-30 auch
                            auf der Nodes-Seite hier: rechts des Knotens steht das Kästchen der Gleichgesetzten. */}
                        <SuTypeRow su={currentSu} />

                        <AttrRow label={t('panel.rowGroups')}>
                            {suGroups.map(g => (
                                <TagPill
                                    key={g.id}
                                    label={g.virtual ? t('panel.virtualGroupLabel', { name: g.name }) : g.name}
                                    path={groupPathOf(g.id)}
                                    color={g.color}
                                    onRemove={() => dispatch(removeMember({ groupId: g.id, suId: currentSu.id }))}
                                />
                            ))}
                            {inheritedGroups.map(({ group, viaId }) => (
                                <TagPill
                                    key={`inh-${group.id}`}
                                    label={group.virtual ? t('panel.virtualGroupLabel', { name: group.name }) : group.name}
                                    path={groupPathOf(group.id)}
                                    color={group.color}
                                    onRemove={() => dispatch(removeMember({ groupId: group.id, suId: viaId }))}
                                />
                            ))}
                            {suGroupPhases.map(gp => {
                                const g = allGroups.find(x => x.id === gp.groupId);
                                return (
                                    <TagPill
                                        key={`gp-${gp.id}`}
                                        label={t('panel.groupPhase', { name: gp.name })}
                                        path={g ? [...groupPathOf(g.id), g.name] : []}
                                        color={gp.color ?? g?.color ?? 'var(--mantine-color-dimmed)'}
                                    />
                                );
                            })}
                            {/* EIN „+“ (2026-11-17): bestehende oder neue Gruppe im Menü. */}
                            <Menu shadow="md" position="bottom-start" withinPortal>
                                <Menu.Target>
                                    <ActionIcon variant="default" aria-label={t('panel.addGroup')} title={t('panel.addGroup')}>
                                        <IconPlus size={16} />
                                    </ActionIcon>
                                </Menu.Target>
                                <Menu.Dropdown>
                                    <Menu.Item disabled={availableGroups.length === 0} onClick={openGroupPicker}>{t('panel.addGroupExisting')}</Menu.Item>
                                    <Menu.Item onClick={() => openQuickCreate('group')}>{t('quickCreate.newGroup')}</Menu.Item>
                                </Menu.Dropdown>
                            </Menu>
                        </AttrRow>

                        <AttrRow label={t('panel.rowPeriods')}>
                            {suPeriods.map(p => (
                                <TagPill
                                    key={p.id}
                                    label={p.name}
                                    path={periodPathOf(p.id)}
                                    color={p.color}
                                    onRemove={() => handleRemovePeriod(p.id)}
                                />
                            ))}
                            {inheritedPeriods.map(({ period, viaId }) => (
                                <TagPill
                                    key={`inh-${period.id}`}
                                    label={period.name}
                                    path={periodPathOf(period.id)}
                                    color={period.color}
                                    onRemove={() => handleRemoveInheritedPeriod(period.id, viaId)}
                                />
                            ))}
                            <Menu shadow="md" position="bottom-start" withinPortal>
                                <Menu.Target>
                                    <ActionIcon variant="default" aria-label={t('panel.addPeriod')} title={t('panel.addPeriod')}>
                                        <IconPlus size={16} />
                                    </ActionIcon>
                                </Menu.Target>
                                <Menu.Dropdown>
                                    <Menu.Item
                                        disabled={!(availablePeriods.length > 0 && suPeriods.length === 0 && inheritedPeriods.length === 0)}
                                        onClick={openPeriodPicker}
                                    >
                                        {t('panel.addPeriodExisting')}
                                    </Menu.Item>
                                    <Menu.Divider />
                                    <Menu.Item onClick={() => openQuickCreate('period')}>{t('quickCreate.newPeriod')}</Menu.Item>
                                    <Menu.Item disabled={!hasRootPeriods} onClick={() => openQuickCreate('phase')}>{t('quickCreate.newPhase')}</Menu.Item>
                                    <Menu.Item disabled={!hasPhases} onClick={() => openQuickCreate('subphase')}>{t('quickCreate.newSubphase')}</Menu.Item>
                                </Menu.Dropdown>
                            </Menu>
                        </AttrRow>

                        {/* Datierungs-Widerspruch über Gleichsetzungen (2026-10-08) */}
                        {currentSameAsConflicts.map((c, i) => (
                            <SameAsPeriodConflictAlert key={i} conflict={c} />
                        ))}

                        {/* Gleichsetzungen (same as) — Klasse wird im Graph als EIN Knoten gezeichnet */}
                        <AttrRow label={t('panel.rowSameAs')}>
                            {suSameAsPairs.map(p => {
                                const otherId = p.a === currentSu.id ? p.b : p.a;
                                const other = allSus.find(s => s.id === otherId);
                                return (
                                    <TagPill
                                        key={p.id}
                                        label={`= ${other?.name ?? otherId}`}
                                        color="var(--mantine-color-cyan-6)"
                                        onClick={() => setCurrentSuId(otherId)}
                                        clickTitle={t('chip.gotoSu')}
                                        onRemove={() => handleRemovePair('sameAs', p.id, otherId)}
                                    />
                                );
                            })}
                            <Button
                                variant="default"
                                leftSection={<IconEqual size={12} />}
                                onClick={openSameAsPicker}
                            >
                                {t('panel.sameAsWith')}
                            </Button>
                        </AttrRow>

                        {/* Zeitgleichheiten — Boxen nebeneinander mit Verbindungslinie */}
                        <AttrRow label={t('panel.rowContemporary')}>
                            {suContemporaryPairs.map(p => {
                                const otherId = p.a === currentSu.id ? p.b : p.a;
                                const other = allSus.find(s => s.id === otherId);
                                return (
                                    <TagPill
                                        key={p.id}
                                        label={`≈ ${unitOf(otherId).label || other?.name || otherId}`}
                                        color="var(--mantine-color-teal-6)"
                                        onClick={() => setCurrentSuId(otherId)}
                                        clickTitle={t('chip.gotoSu')}
                                        onRemove={() => handleRemovePair('contemporary', p.id, otherId)}
                                    />
                                );
                            })}
                            {inheritedContemporary.map(({ pairId, otherId, viaId }) => (
                                <TagPill
                                    key={`inh-${pairId}`}
                                    label={`≈ ${unitOf(otherId).label}`}
                                    color="var(--mantine-color-teal-6)"
                                    onClick={() => setCurrentSuId(otherId)}
                                    clickTitle={t('chip.gotoSu')}
                                    onRemove={() => handleRemovePair('contemporary', pairId, otherId, viaId)}
                                />
                            ))}
                            <Button
                                variant="default"
                                leftSection={<IconArrowsLeftRight size={12} />}
                                onClick={openContemporaryPicker}
                            >
                                {t('panel.contemporaryWith')}
                            </Button>
                        </AttrRow>

                        {/* Perioden-SCHRANKEN (2026-07-26): grenzen SUs ohne
                            eindeutige Periode chronologisch ein — Graph
                            platziert sie dann im erlaubten Bereich. */}
                        {allPeriods.length > 0 && (
                            <AttrRow label={t('panel.rowBounds')}>
                                {/* „als" vs. „/gleich" je Seite (2026-10-08). Reihenfolge
                                    (2026-11-19): JÜNGERE Schranke (≥ älter/gleich) links,
                                    ÄLTERE (≤ jünger/gleich) rechts. */}
                                {(['olderOrEqual', 'youngerOrEqual'] as const).map(kind => {
                                    const young = kind === 'youngerOrEqual';
                                    const strict = boundStrict(kind);
                                    const word = young
                                        ? (strict ? t('bound.youngerStrict') : t('bound.youngerEq'))
                                        : (strict ? t('bound.olderStrict') : t('bound.olderEq'));
                                    const sign = young ? (strict ? '<' : '≤') : (strict ? '>' : '≥');
                                    return (
                                        <Group key={kind} gap={4} wrap="nowrap">
                                            <Tooltip
                                                label={young ? t('bound.youngerTooltip') : t('bound.olderTooltip')}
                                                withArrow
                                                multiline
                                                w={260}
                                            >
                                                <SegmentedControl
                                                    aria-label={young ? t('bound.youngerAria') : t('bound.olderAria')}
                                                    data={young
                                                        ? [{ value: 'eq', label: '≤' }, { value: 'strict', label: '<' }]
                                                        : [{ value: 'eq', label: '≥' }, { value: 'strict', label: '>' }]}
                                                    value={strict ? 'strict' : 'eq'}
                                                    onChange={v => handleSetBoundStrict(kind, v === 'strict')}
                                                />
                                            </Tooltip>
                                            <Select
                                                w={220}
                                                clearable
                                                searchable={false}
                                                placeholder={t('bound.selectPlaceholder', { word: `${word[0].toUpperCase()}${word.slice(1)}` })}
                                                aria-label={t('bound.selectAria', { word })}
                                                data={periodBoundOptions(sign, word)}
                                                value={(young ? currentSu.youngerOrEqualPeriodId : currentSu.olderOrEqualPeriodId) ?? null}
                                                onChange={v => handleSetPeriodBound(kind, v)}
                                            />
                                        </Group>
                                    );
                                })}
                                {/* Schranken implizit setzen (2026-11-19): der Bereich, der aus
                                    den Relationen zu datierten Nachbarn ohnehin folgt. */}
                                <Tooltip label={t('bound.implicitTooltip')} withArrow multiline w={280}>
                                    <Button size="compact-xs" variant="default" onClick={handleImplicitBounds}>
                                        {t('bound.implicit')}
                                    </Button>
                                </Tooltip>
                            </AttrRow>
                        )}
                        {inheritedBounds.length > 0 && (
                            <Text size="xs" c="dimmed">
                                {t('panel.inheritedBounds', { list: inheritedBounds.join(' · ') })}
                            </Text>
                        )}
                    </Stack>
                </Box>
        </>
    );
    const olderSection = (
        <>

                {/* Older section */}
                <Stack gap="xs" p="md" style={{ flex: 1, minHeight: 0 }}>
                    <Group justify="space-between" align="center" wrap="nowrap" gap="xs">
                        <Group gap={4} wrap="nowrap">
                            <HarrisLabel>{t('panel.olderThan', { name: currentSu.name })}</HarrisLabel>
                            {(olderItems.length + inheritedEdgeItems.older.length) > 0 && (
                                <ClearRelationsButton
                                    label={t('panel.clearOlder')}
                                    confirmLabel={t('panel.clearConfirm', { count: new Set([...olderItems, ...inheritedEdgeItems.older].map(i => i.edgeId)).size })}
                                    onConfirm={() => dispatch(removeManyEdges([...olderItems, ...inheritedEdgeItems.older].map(i => i.edgeId)))}
                                />
                            )}
                        </Group>
                    </Group>
                    <RelationScroll fill>
                        {shownRelations.older.length === 0 ? (
                            <Text size="sm" c="dimmed" fs="italic">{t('panel.noOlder')}</Text>
                        ) : (
                            <Group gap="xs" wrap="wrap">
                                {shownRelations.older.map(({ su, edgeId, from, to, label }) => (
                                    <RelationChip
                                        key={edgeId}
                                        name={label}
                                        isRedundant={redundantIds.has(edgeId)}
                                        onNavigate={() => handleChipClick(su.id, edgeId, from, to)}
                                        onRemove={() => dispatch(removeEdge(edgeId))}
                                    />
                                ))}
                            </Group>
                        )}
                    </RelationScroll>
                </Stack>
        </>
    );
    // Kästchen neben dem Knoten (2026-11-30): Zeitgleiche links, Gleichgesetzte rechts.
    /** Klick im Kästchen-Wähler: Mitglied → lösen (wie das × am Chip), sonst hinzufügen (mit den üblichen Meldungen). */
    function pickClassOption(kind: 'sameAs' | 'contemporary', opt: SuPickOption) {
        if (opt.status !== 'member') {
            if (kind === 'sameAs') handleAddSameAs(opt.id);
            else handleAddContemporary(opt.id);
            return;
        }
        if (kind === 'sameAs') {
            const pair = suSameAsPairs.find(p => p.a === opt.id || p.b === opt.id);
            if (pair) handleRemovePair('sameAs', pair.id, opt.id);
            return;
        }
        const own = suContemporaryPairs.find(p => p.a === opt.id || p.b === opt.id);
        if (own) { handleRemovePair('contemporary', own.id, opt.id); return; }
        const inherited = inheritedContemporary.find(x => x.otherId === opt.id);
        if (inherited) handleRemovePair('contemporary', inherited.pairId, opt.id, inherited.viaId);
    }

    /** Wähler eines Kästchens — das Kästchen selbst ist das Ziel. */
    const classPicker = (kind: ClassKind) => (box: (toggle: () => void) => ReactElement) => (
        <ClassPicker
            kind={kind}
            anchorId={currentSu.id}
            title={kind === 'sameAs' ? t('picker.sameAsTitle', { name: currentSu.name }) : t('picker.contemporaryTitle', { name: currentSu.name })}
            box={box}
            onPick={opt => pickClassOption(kind, opt)}
            opened={openPicker === kind}
            onOpenChange={togglePicker(kind)}
            tabs={pickerTabs(kind)}
            sus={sortedSus}
            edges={edges}
            sameAsPairs={allSameAsPairs}
            contemporaryPairs={allContemporaryPairs}
            memberIds={kind === 'sameAs' ? classMemberIds : contemporaryMemberIds}
        />
    );

    /** Mistkübel der Kästchen (2026-11-30): diese SU (bzw. ihre Gleichsetzungs-Klasse) verlässt die Klasse. */
    const contemporaryCount = suContemporaryPairs.length + inheritedContemporary.length;
    function clearContemporary() {
        if (suContemporaryPairs.length > 0) dispatch(removeContemporaryMember(currentSu!.id));
        for (const viaId of new Set(inheritedContemporary.map(x => x.viaId))) dispatch(removeContemporaryMember(viaId));
    }

    const contemporaryBox = (reach: number) => (
        <HarrisSideBox
            kind="contemporary"
            reach={reach}
            fill={variant === 'inspector'}
            label={t('panel.boxContemporary')}
            addTitle={t('panel.contemporaryWith')}
            wrap={classPicker('contemporary')}
            clear={{ label: t('panel.clearContemporary'), confirmLabel: t('panel.clearContemporaryConfirm', { count: contemporaryCount }), onConfirm: clearContemporary }}
        >
            {[
                ...suContemporaryPairs.map(p => {
                    const otherId = p.a === currentSu.id ? p.b : p.a;
                    const other = allSus.find(x => x.id === otherId);
                    return (
                        <TagPill
                            key={p.id}
                            label={unitOf(otherId).label || other?.name || otherId}
                            color="var(--mantine-color-teal-6)"
                            onClick={() => setCurrentSuId(otherId)}
                            clickTitle={t('chip.gotoSu')}
                            onRemove={() => handleRemovePair('contemporary', p.id, otherId)}
                        />
                    );
                }),
                ...inheritedContemporary.map(({ pairId, otherId, viaId }) => (
                    <TagPill
                        key={`inh-${pairId}`}
                        label={unitOf(otherId).label}
                        color="var(--mantine-color-teal-6)"
                        onClick={() => setCurrentSuId(otherId)}
                        clickTitle={t('chip.gotoSu')}
                        onRemove={() => handleRemovePair('contemporary', pairId, otherId, viaId)}
                    />
                )),
            ]}
        </HarrisSideBox>
    );
    const sameAsBox = (reach: number) => (
        <HarrisSideBox
            kind="sameAs"
            reach={reach}
            fill={variant === 'inspector'}
            label={t('panel.boxSameAs')}
            addTitle={t('panel.sameAsWith')}
            wrap={classPicker('sameAs')}
            clear={{ label: t('panel.clearSameAs'), confirmLabel: t('panel.clearSameAsConfirm', { count: suSameAsPairs.length }), onConfirm: () => dispatch(removeSameAsMember(currentSu.id)) }}
        >
            {suSameAsPairs.map(p => {
                const otherId = p.a === currentSu.id ? p.b : p.a;
                const other = allSus.find(x => x.id === otherId);
                return (
                    <TagPill
                        key={p.id}
                        label={other?.name ?? otherId}
                        color="var(--mantine-color-cyan-6)"
                        onClick={() => setCurrentSuId(otherId)}
                        clickTitle={t('chip.gotoSu')}
                        onRemove={() => handleRemovePair('sameAs', p.id, otherId)}
                    />
                );
            })}
        </HarrisSideBox>
    );

    const conflictCard = (
        <>
                {conflict && conflictLabels && (
                    <RelationConflictCard
                        conflict={conflict}
                        resolved={conflictResolved}
                        labels={conflictLabels}
                        onSuggestion={applySuggestion}
                        onAddNow={tryAddPlanned}
                        onClose={closeConflict}
                    />
                )}
        </>
    );
    // Erscheint ein Dialog (Übernahme beim Gleichsetzen, „wer verlässt die Klasse", Schneiden,
    // Schnell-Anlage, Fortschritt), schließt der offene Wähler — er läge sonst darüber.
    const dialogOpen = bulk !== null || quickCreate !== null || cutPlan !== null || leaveClass !== null || sameAsTakeover.open;
    if (dialogOpen && openPicker) setOpenPicker(null);

    const modals = (
        <>
            <Modal
                opened={bulk !== null}
                onClose={() => {}}
                withCloseButton={false}
                closeOnClickOutside={false}
                closeOnEscape={false}
                centered
                size="sm"
                title={t('notify.bulkChecking')}
            >
                <Progress value={bulk ? (bulk.done / bulk.total) * 100 : 0} animated />
                <Text size="xs" c="dimmed" ta="center" mt={6}>{bulk ? t('notify.bulkProgress', bulk) : ''}</Text>
            </Modal>
            <QuickCreateModal request={quickCreate} onClose={() => setQuickCreate(null)} onCreate={handleQuickCreate} />

            {cutPlan && (
                <CutRelationModal
                    key={cutPlan.seq}
                    plan={cutPlan.plan}
                    onClose={() => setCutPlan(null)}
                    onConfirm={ids => performCut(ids, cutPlan.plan, cutPlan.thenAdd)}
                />
            )}

            {sameAsTakeover.modal}

            {/* Klassen-bewusstes Löschen: wer verlässt die Klasse? */}
            <Modal
                opened={leaveClass !== null}
                onClose={() => setLeaveClass(null)}
                title={leaveClass?.kind === 'sameAs' ? t('leave.sameAsTitle') : t('leave.contemporaryTitle')}
                size="sm"
            >
                {leaveClass && currentSu && (() => {
                    const nameOf = (id: ID) => allSus.find(s => s.id === id)?.name ?? id;
                    const rel = leaveClass.kind === 'sameAs' ? t('leave.sameAsRel') : t('leave.contemporaryRel');
                    return (
                        <Stack gap="sm">
                            <Text size="sm">
                                {t('leave.text', { members: leaveClass.memberIds.map(nameOf).join(', '), rel })}
                            </Text>
                            <Group justify="flex-end" gap="xs">
                                <Button variant="default" onClick={() => setLeaveClass(null)}>
                                    {t('common:cancel')}
                                </Button>
                                <Button variant="default" onClick={() => confirmLeaveClass(leaveClass.ownerId)}>
                                    {t('leave.leaves', { name: nameOf(leaveClass.ownerId) })}
                                </Button>
                                <Button onClick={() => confirmLeaveClass(leaveClass.otherId)}>
                                    {t('leave.leaves', { name: nameOf(leaveClass.otherId) })}
                                </Button>
                            </Group>
                        </Stack>
                    );
                })()}
            </Modal>

            {/* Group picker */}
            <Modal
                opened={groupPickerOpened}
                onClose={closeGroupPicker}
                title={t('picker.groupTitle')}
                centered
                size="sm"
            >
                <Stack>
                    {availableGroups.length === 0 ? (
                        <Text c="dimmed" fs="italic">
                            {t('picker.noMoreGroups')}
                        </Text>
                    ) : (
                        <Stack gap="xs">
                            {availableGroups.map(g => (
                                <UnstyledButton key={g.id} onClick={() => handleAddToGroup(g.id)}>
                                    <Card padding="sm">
                                        <Group>
                                            <ColorSwatch color={g.color} size={14} />
                                            <Text>{g.name}</Text>
                                        </Group>
                                    </Card>
                                </UnstyledButton>
                            ))}
                        </Stack>
                    )}
                </Stack>
            </Modal>

            {/* same-as picker */}
            <Modal
                opened={sameAsPickerOpened}
                onClose={closeSameAsPicker}
                title={t('picker.sameAsTitle', { name: currentSu.name })}
                centered
                size="sm"
            >
                <Stack gap="xs">
                    <Text size="xs" c="dimmed">
                        {t('picker.sameAsHelp')}
                    </Text>
                    <ScrollArea.Autosize mah={320}>
                        <SimpleGrid cols={5} spacing={6}>
                            {sortedSus
                                .filter(s => s.id !== currentSu.id)
                                .map(s => (
                                    <Button
                                        key={s.id}
                                        variant="default"
                                        onClick={() => handleAddSameAs(s.id)}
                                    >
                                        {s.name}
                                    </Button>
                                ))}
                        </SimpleGrid>
                    </ScrollArea.Autosize>
                </Stack>
            </Modal>

            {/* contemporary picker */}
            <Modal
                opened={contemporaryPickerOpened}
                onClose={closeContemporaryPicker}
                title={t('picker.contemporaryTitle', { name: currentSu.name })}
                centered
                size="sm"
            >
                <Stack gap="xs">
                    <Text size="xs" c="dimmed">
                        {t('picker.contemporaryHelp')}
                    </Text>
                    <ScrollArea.Autosize mah={320}>
                        <SimpleGrid cols={5} spacing={6}>
                            {sortedSus
                                .filter(s => s.id !== currentSu.id)
                                .map(s => (
                                    <Button
                                        key={s.id}
                                        variant="default"
                                        onClick={() => handleAddContemporary(s.id)}
                                    >
                                        {s.name}
                                    </Button>
                                ))}
                        </SimpleGrid>
                    </ScrollArea.Autosize>
                </Stack>
            </Modal>

            {/* Period picker */}
            <Modal
                opened={periodPickerOpened}
                onClose={closePeriodPicker}
                title={t('picker.periodTitle')}
                centered
                size="sm"
            >
                <Stack>
                    {availablePeriods.length === 0 ? (
                        <Text c="dimmed" fs="italic">
                            {t('picker.noMorePeriods')}
                        </Text>
                    ) : (
                        <Stack gap="xs">
                            {availablePeriods.map(p => (
                                <UnstyledButton key={p.id} onClick={() => handleAddToPeriod(p.id)}>
                                    <Card padding="sm">
                                        <Group>
                                            <ColorSwatch color={p.color} size={14} />
                                            <Text>{p.name}</Text>
                                        </Group>
                                    </Card>
                                </UnstyledButton>
                            ))}
                        </Stack>
                    )}
                </Stack>
            </Modal>
        </>
    );

    // SU-INSPEKTOR (2026-11-16: Design-Konzept„SU als Mittelpunkt“):
    // schmal, einspaltig, ohne SuHeader und ohne Minigraph-/2D-/3D-Spalte;
    // `section` wählt Relationen (jünger/älter) oder Zuordnungen (Mittelteil).
    if (variant === 'inspector') {
        return (
            // Relationen füllen die Höhe des Inspektors (2026-12-01): jünger · Knoten-Zeile · älter
            // teilen sie sich, die Kästchen „zeitgleich"/„gleich" strecken sich mit.
            <Stack gap="sm" style={section === 'relations' ? { flex: 1, minHeight: 0 } : undefined}>
                {conflictCard}
                <Card padding={0} style={section === 'relations' ? { flex: 1, minHeight: 380, display: 'flex', flexDirection: 'column' } : undefined}>
                    {section === 'assignments' ? middleSection : (
                        <>
                            {renderPicker('younger', youngerSection)}
                            <HarrisNodeMarker fill name={currentSu.name} shape={nodeShape} color={nodeColor} left={contemporaryBox(0)} right={sameAsBox(0)} />
                            {renderPicker('older', olderSection)}
                        </>
                    )}
                </Card>
                {modals}
            </Stack>
        );
    }

    return (
        <Stack gap="md">
            <SuHeader nav={suNav} />

            {/* Panel + Minigraph der aktuellen SU (2026-09-19: sofort
                sichtbar, ohne Kontextmenü; nur für die gerade gezeigte SU).
                Breit: nebeneinander, schmal: Minigraph darunter. */}
            {/* Beide Spalten gleich hoch (2026-11-22): die Rahmen links füllen die Höhe der rechten Spalte. */}
            <Grid gap="md" align="stretch">
            <Grid.Col span={{ base: 12, lg: 7 }} style={{ display: 'flex', flexDirection: 'column' }}>
            {/* The panel */}
            <Card padding={0} style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                {renderPicker('younger', youngerSection)}

                {/* Knoten der aktuellen SU in Typ-Form, unmittelbar zwischen jüngeren und älteren (2026-11-22). */}
                <HarrisNodeMarker name={currentSu.name} shape={nodeShape} color={nodeColor} left={contemporaryBox(NAV_REACH)} right={sameAsBox(NAV_REACH)} node={<SuNodeNav nav={suNav} compact />} />

                {renderPicker('older', olderSection)}
            </Card>
            </Grid.Col>
            <Grid.Col span={{ base: 12, lg: 5 }} style={{ display: 'flex', flexDirection: 'column' }}>
                {conflictCard}
                <Card padding="sm" style={{ flex: 1 }}>
                    {/* TABS (2026-11-22): Minigraph · Zuordnungen (Gruppen, Datierung,
                        Gleichsetzung, Zeitgleich, Schranken) · Merkmale — Reihenfolge wie im Inspektor. 2D/3D sitzen seither im Wähler „auswählen". */}
                    <Tabs value={sideTab} onChange={v => setSideTab((v as SideTab | null) ?? 'mini')} keepMounted>
                        <Tabs.List mb="xs">
                            <Tabs.Tab value="mini" leftSection={<IconChartDots3 size={14} />}>{t('panel.tabMini')}</Tabs.Tab>
                            <Tabs.Tab value="assignments">{t('panel.tabAssignments')}</Tabs.Tab>
                            <Tabs.Tab value="properties">{t('panel.tabProperties')}</Tabs.Tab>
                        </Tabs.List>
                        <Tabs.Panel value="properties">
                            <Stack gap="sm"><SuPropertiesPanel su={currentSu} /></Stack>
                        </Tabs.Panel>
                        <Tabs.Panel value="assignments">
                            {middleSection}
                        </Tabs.Panel>
                        <Tabs.Panel value="mini">
                    <Text size="sm" fw={600} mb="xs">
                        {conflict ? t('conflict.graphTitle') : t('panel.neighborhoodOf', { name: currentSu.name })}
                    </Text>
                    {/* Knoten klickbar, Start 1 Stufe, gewählte Stufe bleibt beim
                        Weiterklicken (2026-10-08). Bei einem Befund zeigt der
                        Minigraph die beteiligten Einheiten (Stufe 0, hervorgehoben,
                        geplante Relation gestrichelt); Schere = Relation löschen. */}
                    {conflict?.cycle ? (
                        /* Zyklus als Ring (CycleDiagram des Imports): der Minigraph kann den
                           Kreis nicht schließen (2026-10-31: darum ein echter
                           Kreis); Klick auf eine Relation = Schneiden. */
                        <CycleDiagram
                            analysis={conflict.cycle}
                            planned={{ from: sameAsRepAll.get(conflict.planned.from) ?? conflict.planned.from, to: sameAsRepAll.get(conflict.planned.to) ?? conflict.planned.to }}
                            onEdgeClick={(from, to) => requestCut(from, to, false)}
                        />
                    ) : (
                    <NeighborhoodView
                        key={conflict ? `conflict-${conflictSeq}` : currentSu.id}
                        focusIds={conflict ? conflict.nodes : [currentSu.id]}
                        compact
                        hideSelectionLevel={!conflict}
                        initialDepth={conflict ? 0 : neighborhoodDepth}
                        onDepthChange={conflict ? undefined : setNeighborhoodDepth}
                        onNodeClick={id => setCurrentSuId(id)}
                        highlight={conflict ? {
                            nodes: conflict.nodes,
                            edges: conflict.edges,
                            planned: conflict.planned,
                            color: conflict.kind === 'redundant' ? 'yellow' : 'red',
                        } : undefined}
                        onCutEdge={(fromRep, toRep) => requestCut(fromRep, toRep, false)}
                    />
                    )}
                        </Tabs.Panel>
                    </Tabs>
                </Card>
            </Grid.Col>
            </Grid>

            {modals}
        </Stack>
    );
}
