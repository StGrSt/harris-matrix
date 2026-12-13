/**
 * GEMEINSAMER SU-KOPF (2026-11-07: derselbe für Relationen und
 * Merkmale): EIN Suchfeld, Vor/Zurück-Pfeile, der SU-Name im Typ-Stil mit
 * Rechtsklick-Menü (Graph, Karte, Umbenennen) und die Pfeiltasten ←/→. Die
 * gewählte SU liegt global (`currentSu.ts`) — ein Wechsel hier gilt auf
 * beiden Seiten.
 */
import {
    ActionIcon,
    Box,
    Button,
    Card,
    Group,
    Menu,
    Modal,
    Checkbox,
    Tooltip,
    Stack,
    Text,
    TextInput,
    UnstyledButton,
} from '@mantine/core';
import {
    IconChartDots3,
    IconChevronLeft,
    IconChevronRight,
    IconCube,
    IconMap,
    IconPencil,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAttributeDefs, selectAttributeValues } from '../../state/slices/attributeSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { updateSu } from '../../state/slices/suSlice';
import { colorOfTypeName, selectAllSuTypes, shapeOfTypeName } from '../../state/slices/suTypeSlice';
import { nodeFillHex, readableTextColor } from '../../state/config/groupColors';
import { shapePathD, shapePolygonPoints } from '../../state/config/suTypeShapes';
import type { ID, SuTypeShape } from '../../state/types/domain';
import { attributeRings } from '../../state/utils/attributes';
import { buildSameAsRep } from '../../state/utils/sameAs';
import { ShapeRings } from '../graph/ShapeRings';
import { estimateTextWidth, shapeTextFraction } from '../graph/layout/nodeLabel';
import { SuGridPicker } from './SuGridPicker';
import type { CurrentSu } from './currentSu';

/**
 * Beschriftete Zeile (2026-10-31, ruhigere Fassung): links eine
 * ruhige Beschriftung in fester Breite, rechts die Felder/Pills linksbündig.
 * Gemeinsam für Relationen und Merkmale.
 */
export function AttrRow({ label, children }: { label: string; children: ReactNode }) {
    return (
        <Group align="flex-start" wrap="nowrap" gap="md">
            <Text size="xs" c="dimmed" fw={600} w={112} pt={5} style={{ flexShrink: 0 }}>
                {label}
            </Text>
            <Group gap={6} wrap="wrap" style={{ flex: 1, minWidth: 0 }}>
                {children}
            </Group>
        </Group>
    );
}

/** Abstand der Attribut-Umrandungen (px) — wie svgWriter/ShapeRings. */
const RING_STEP = 3;

/**
 * SU-Label im TYP-STIL (2026-08-02): der Name wird wie ein
 * Graph-Knoten in der Zeichenform seines Typs gezeichnet — Form + Füllfarbe
 * wie GraphView, nur größer. Breite aus der deterministischen Zeichen-Tabelle
 * des Layouts (estimateTextWidth) plus Form-Faktor (shapeTextFraction).
 */
export function TypeStyledSuTitle({ name, shape, color, rings }: {
    name: string;
    shape: SuTypeShape;
    color?: string;
    /** Umrandungen freier Attribute (2026-11-06: wie im Graph), innen → außen. */
    rings?: string[];
}) {
    const fontSize = 24;
    const h = 48;
    const textW = estimateTextWidth(name, fontSize) * 1.1;
    const w = Math.max(90, Math.ceil((textW + 24) / shapeTextFraction(shape)));
    const typeFill = nodeFillHex(color);
    const fill = typeFill ?? 'var(--mantine-color-body)';
    const stroke = 'var(--mantine-color-default-border)';
    const poly = shapePolygonPoints(shape, w, h);
    const pathD = shapePathD(shape, w, h);
    const pad = 2 + (rings?.length ?? 0) * RING_STEP;
    return (
        <svg width={w + 2 * pad} height={h + 2 * pad} style={{ display: 'block' }} aria-hidden>
            <g transform={`translate(${pad}, ${pad})`}>
                {shape === 'ELLIPSE' ? (
                    <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} fill={fill} stroke={stroke} strokeWidth={1.5} />
                ) : pathD ? (
                    <path d={pathD} fill={fill} stroke={stroke} strokeWidth={1.5} strokeLinejoin="round" />
                ) : poly ? (
                    <polygon points={poly} fill={fill} stroke={stroke} strokeWidth={1.5} strokeLinejoin="round" />
                ) : (
                    <rect width={w} height={h} rx={6} fill={fill} stroke={stroke} strokeWidth={1.5} />
                )}
                <ShapeRings shape={shape} width={w} height={h} colors={rings} step={RING_STEP} />
                <text
                    x={w / 2}
                    y={h / 2}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={fontSize}
                    fontWeight={700}
                    fill={typeFill ? readableTextColor(typeFill) : 'var(--mantine-color-text)'}
                    style={{ letterSpacing: 0.2 }}
                >
                    {name}
                </text>
            </g>
        </svg>
    );
}

/** Feste Breite des SU-Felds — Pfeile und Titel springen beim Wechsel nicht. */
const TITLE_BOX_W = 300;

const CONNECTED_ONLY_KEY = 'hma.suHeader.connectedOnly';

/**
 * Navigation zwischen SUs (Pfeile, Pfeiltasten, „nur verbundene") samt Form/
 * Farbe/Umrandungen des Titels — EINMAL je Seite aufrufen und an `SuHeader`
 * und `SuNodeNav` reichen (2026-11-22: der Knoten in der Mitte der
 * Nodes-Seite navigiert wie der Kopf). `keys` = Pfeiltasten ← → anmelden.
 */
// eslint-disable-next-line react-refresh/only-export-components -- Hook gehört zu den Komponenten dieser Datei
export function useSuNav(current: CurrentSu, onNavigate?: () => void, keys = true) {
    const { currentSu, allSus, setCurrentSuId } = current;
    const suTypeDefs = useAppSelector(selectAllSuTypes);
    const allSameAsPairs = useAppSelector(selectSameAsPairs);
    const attributeDefs = useAppSelector(selectAttributeDefs);
    const attributeValues = useAppSelector(selectAttributeValues);

    // NUR VERBUNDENE SEs (2026-11-11: Kästchen bei Merkmale und Relationen,
    // das die Navigation auf verbundene SEs beschränkt): Suche und Pfeile laufen dann nur
    // über SUs mit mindestens einer Relation; die gezeigte SU bleibt immer dabei.
    // Wahl bleibt im Browser (localStorage).
    const edges = useAppSelector(selectEdges);
    const [connectedOnly, setConnectedOnly] = useState(() => {
        try { return localStorage.getItem(CONNECTED_ONLY_KEY) === '1'; } catch { return false; }
    });
    const connectedIds = useMemo(() => {
        const ids = new Set<ID>();
        for (const e of edges) { ids.add(e.from); ids.add(e.to); }
        return ids;
    }, [edges]);
    const navSus = useMemo(
        () => (connectedOnly ? allSus.filter(s => connectedIds.has(s.id) || s.id === currentSu?.id) : allSus),
        [connectedOnly, allSus, connectedIds, currentSu?.id],
    );
    const navIndex = currentSu ? navSus.findIndex(s => s.id === currentSu.id) : -1;
    function toggleConnectedOnly(on: boolean) {
        setConnectedOnly(on);
        try { localStorage.setItem(CONNECTED_ONLY_KEY, on ? '1' : '0'); } catch { /* privates Fenster */ }
    }

    function select(id: ID) {
        setCurrentSuId(id);
        onNavigate?.();
    }
    function gotoIndex(i: number) {
        if (navSus.length === 0) return;
        const wrapped = ((i % navSus.length) + navSus.length) % navSus.length;
        select(navSus[wrapped].id);
    }
    function gotoPrev() { gotoIndex(navIndex < 0 ? 0 : navIndex - 1); }
    function gotoNext() { gotoIndex(navIndex < 0 ? 0 : navIndex + 1); }

    useEffect(() => {
        if (!keys) return;
        function onKey(e: KeyboardEvent) {
            const target = e.target;
            if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
            if (e.key === 'ArrowLeft') gotoPrev();
            else if (e.key === 'ArrowRight') gotoNext();
        }
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [navSus, navIndex, keys]);

    // Typ-Auflösung fürs Label — wie am Graph-Knoten (Regel 2026-08-01): über
    // die ganze same-as-Klasse, die eigene SU gewinnt.
    const sameAsRepAll = useMemo(
        () => buildSameAsRep(allSameAsPairs, allSus.map(s => s.id)),
        [allSameAsPairs, allSus],
    );
    const titleTypeName = useMemo(() => {
        if (!currentSu) return undefined;
        if (currentSu.type && currentSu.type !== 'other') return currentSu.type;
        const myRep = sameAsRepAll.get(currentSu.id) ?? currentSu.id;
        for (const s of allSus) {
            if (s.id === currentSu.id || (sameAsRepAll.get(s.id) ?? s.id) !== myRep) continue;
            if (s.type && s.type !== 'other') return s.type;
        }
        return undefined;
    }, [currentSu, sameAsRepAll, allSus]);
    const titleShape = shapeOfTypeName(suTypeDefs, titleTypeName, currentSu?.subtype);
    const titleColor = colorOfTypeName(suTypeDefs, titleTypeName, currentSu?.subtype);
    const attrRings = useMemo(
        () => attributeRings(attributeDefs, attributeValues, allSus, allSameAsPairs),
        [attributeDefs, attributeValues, allSus, allSameAsPairs],
    );

    return {
        current,
        select,
        gotoPrev,
        gotoNext,
        canStep: navSus.length >= 2,
        connectedOnly,
        toggleConnectedOnly,
        connectedCount: connectedIds.size,
        titleShape,
        titleColor,
        rings: currentSu ? attrRings.get(sameAsRepAll.get(currentSu.id) ?? currentSu.id) : undefined,
    };
}
export type SuNav = ReturnType<typeof useSuNav>;

/**
 * Pfeil ← | SU-Titel in Typ-Form | Pfeil →. LINKSKLICK auf den Titel öffnet den
 * großen SU-Wähler (2026-11-22 — ersetzt den Knopf „SU wählen"),
 * RECHTSKLICK das Aktions-Menü (Graph/2D/3D zeigen, umbenennen).
 */
export function SuNodeNav({ nav, compact = false }: { nav: SuNav; compact?: boolean }) {
    const { t } = useTranslation('common');
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const { currentSu, allSus } = nav.current;
    const { titleShape, titleColor, gotoPrev, gotoNext, select } = nav;

    // Großer SU-Wähler (2026-11-16: großes Feld aus SU-Knöpfen).
    const [gridOpen, setGridOpen] = useState(false);

    // Aktions-Menü am SU-Titel: öffnet auf RECHTSKLICK (2026-09-17, wie im
    // Graph). Mantine kennt keinen contextmenu-Trigger, darum gesteuert:
    // `onChange` lässt nur ÖFFNEN durch, was vorher angemeldet wurde.
    const [suMenuOpen, setSuMenuOpen] = useState(false);
    const suMenuArmed = useRef(false);

    // UMBENENNEN (2026-10-22): Name ist überall nur Anzeige, die Daten hängen
    // an der id. Verboten: leer oder (ohne Groß/Klein) schon vergeben.
    const [renameOpen, setRenameOpen] = useState(false);
    const [renameValue, setRenameValue] = useState('');
    const renameError = useMemo(() => {
        if (!renameOpen || !currentSu) return null;
        const v = renameValue.trim();
        if (!v) return t('suHeader.renameEmpty');
        const clash = allSus.find(s => s.id !== currentSu.id && s.name.trim().toLowerCase() === v.toLowerCase());
        return clash ? t('suHeader.renameDuplicate', { name: clash.name }) : null;
    }, [renameOpen, renameValue, currentSu, allSus, t]);
    function commitRename() {
        if (!currentSu || renameError) return;
        const v = renameValue.trim();
        if (v !== currentSu.name) dispatch(updateSu({ id: currentSu.id, changes: { name: v } }));
        setRenameOpen(false);
    }

    if (!currentSu) return null;

    return (
        <>
                <SuGridPicker opened={gridOpen} onClose={() => setGridOpen(false)} currentId={currentSu.id} onPick={select} />
                <Group gap={compact ? 'sm' : 'lg'} align="center" wrap="nowrap">
                    <ActionIcon
                        variant="default"
                        onClick={gotoPrev}
                        disabled={!nav.canStep}
                        aria-label={t('suHeader.prevSu')}
                    >
                        <IconChevronLeft size={20} />
                    </ActionIcon>
                    <Menu
                        position="bottom"
                        withArrow
                        shadow="md"
                        opened={suMenuOpen}
                        onChange={o => {
                            if (o && !suMenuArmed.current) return;
                            suMenuArmed.current = false;
                            setSuMenuOpen(o);
                        }}
                    >
                        <Menu.Target>
                            <UnstyledButton
                                aria-label={t('suHeader.suActionsAria', { name: currentSu.name })}
                                aria-haspopup="menu"
                                onClick={() => setGridOpen(true)}
                                onContextMenu={e => {
                                    e.preventDefault();
                                    suMenuArmed.current = true;
                                    setSuMenuOpen(true);
                                }}
                                style={{ minWidth: compact ? 120 : TITLE_BOX_W, minHeight: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
                                title={t('suHeader.suTitle', { name: currentSu.name })}
                            >
                                <TypeStyledSuTitle
                                    name={currentSu.name}
                                    shape={titleShape}
                                    color={titleColor}
                                    rings={nav.rings}
                                />
                            </UnstyledButton>
                        </Menu.Target>
                        <Menu.Dropdown>
                            <Menu.Label>{t('suHeader.menuLabel', { name: currentSu.name })}</Menu.Label>
                            <Menu.Item
                                leftSection={<IconChartDots3 size={14} />}
                                onClick={() => navigate(`/app/project/graph?su=${encodeURIComponent(currentSu.id)}`)}
                            >
                                {t('suHeader.showInGraph')}
                            </Menu.Item>
                            <Menu.Item
                                leftSection={<IconMap size={14} />}
                                onClick={() => navigate(`/app/project/map?su=${encodeURIComponent(currentSu.id)}`)}
                            >
                                {t('suHeader.showOnMap')}
                            </Menu.Item>
                            <Menu.Item
                                leftSection={<IconCube size={14} />}
                                onClick={() => navigate(`/app/project/cloud?su=${encodeURIComponent(currentSu.id)}`)}
                            >
                                {t('suHeader.showIn3d')}
                            </Menu.Item>
                            <Menu.Item
                                leftSection={<IconPencil size={14} />}
                                onClick={() => { setRenameValue(currentSu.name); setRenameOpen(true); }}
                            >
                                {t('suHeader.rename')}
                            </Menu.Item>
                        </Menu.Dropdown>
                    </Menu>
                    <ActionIcon
                        variant="default"
                        onClick={gotoNext}
                        disabled={!nav.canStep}
                        aria-label={t('suHeader.nextSu')}
                    >
                        <IconChevronRight size={20} />
                    </ActionIcon>
                </Group>

            <Modal
                opened={renameOpen}
                onClose={() => setRenameOpen(false)}
                title={t('suHeader.renameTitle', { name: currentSu.name })}
                size="sm"
            >
                <Stack gap="sm">
                    <TextInput
                        data-autofocus
                        label={t('suHeader.renameLabel')}
                        value={renameValue}
                        error={renameError}
                        onChange={e => setRenameValue(e.currentTarget.value)}
                        onKeyDown={e => { if (e.key === 'Enter') commitRename(); }}
                    />
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setRenameOpen(false)}>{t('cancel')}</Button>
                        <Button disabled={!!renameError || renameValue.trim() === currentSu.name} onClick={commitRename}>
                            {t('suHeader.renameSave')}
                        </Button>
                    </Group>
                </Stack>
            </Modal>
        </>
    );
}

export function SuHeader({ nav }: { nav: SuNav }) {
    const { t } = useTranslation('common');
    if (!nav.current.currentSu) return null;
    return (
        <Card padding="sm">
            {/* FESTE MITTE (2026-11-17: SU-Feld fix und zentral, Suchfeld weg —
                es gibt den SU-Wähler): Raster 1fr | auto | 1fr, Titel in fester Breite. */}
            <Box style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', alignItems: 'center', gap: 'var(--mantine-spacing-md)' }}>
                <Group gap="md" wrap="wrap">
                <Tooltip label={t('suHeader.connectedOnlyHint')} multiline w={280}>
                    <Checkbox
                        label={t('suHeader.connectedOnly', { count: nav.connectedCount })}
                        checked={nav.connectedOnly}
                        onChange={e => nav.toggleConnectedOnly(e.currentTarget.checked)}
                    />
                </Tooltip>
                </Group>
                <SuNodeNav nav={nav} />
                <Text size="xs" c="dimmed" ta="right">
                    {t('suHeader.keyboardHint')}
                </Text>
            </Box>
        </Card>
    );
}
