import { Badge, Box, Button, Chip, Group, Modal, ScrollArea, Stack, Text, TextInput, UnstyledButton } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { IconLayoutGrid, IconPlus, IconSearch } from '@tabler/icons-react';
import { nanoid } from '@reduxjs/toolkit';
import { memo, useMemo, useState } from 'react';

import { SuRenumberModal } from './SuRenumberModal';
import { freeSuNumbers } from '../../state/utils/suNumbering';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { SU_LIMIT } from '../../state/config/projectConfig';
import { nodeFillHex, readableTextColor } from '../../state/config/groupColors';
import { shapePathD, shapePolygonPoints } from '../../state/config/suTypeShapes';
import { selectEdges } from '../../state/slices/graphSlice';
import { addSu, selectAllSus } from '../../state/slices/suSlice';
import { colorOfTypeName, selectAllSuTypes, shapeOfTypeName } from '../../state/slices/suTypeSlice';
import type { ID, SuTypeShape } from '../../state/types/domain';
import { fitLabel, fittedFontSize } from '../graph/layout/nodeLabel';

/** Zahlen numerisch, sonst alphabetisch; reine Zahlen zuerst (wie im Relationen-Screen). */
function compareSuNames(a: string, b: string): number {
    const aIsNum = /^\d+$/.test(a);
    const bIsNum = /^\d+$/.test(b);
    if (aIsNum && bIsNum) return parseInt(a, 10) - parseInt(b, 10);
    if (aIsNum) return -1;
    if (bIsNum) return 1;
    return a.localeCompare(b, undefined, { numeric: true });
}

const BTN_W = 112;
const BTN_H = 52;
const GAP = 6;

/**
 * Spaltenzahl als Vielfaches von 5 (2026-11-18, besser lesbar): so
 * viele Fünfergruppen, wie in die Breite passen; passt nicht einmal eine
 * Fünfergruppe, so viele Spalten wie eben gehen.
 */
function gridColumns(width: number): number {
    const fit = Math.max(1, Math.floor((width + GAP) / (BTN_W + GAP)));
    return fit >= 5 ? Math.floor(fit / 5) * 5 : fit;
}
const UNTYPED = '\u0000untyped';

/** Eine SU als Knopf in der Zeichenform ihres Typs (Form + Füllfarbe wie im Graphen). */
const ShapeButton = memo(function ShapeButton({ name, shape, color, current, connected, onPick }: {
    name: string;
    shape: SuTypeShape;
    color?: string;
    current: boolean;
    connected: boolean;
    onPick: () => void;
}) {
    const w = BTN_W - 8;
    const h = BTN_H - 8;
    const typeFill = nodeFillHex(color);
    const fill = typeFill ?? 'var(--mantine-color-body)';
    const stroke = current ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-gray-5)';
    const sw = current ? 3 : 1.5;
    const dash = connected ? undefined : '4 3';
    const poly = shapePolygonPoints(shape, w, h);
    const pathD = shapePathD(shape, w, h);
    const fontSize = Math.min(15, fittedFontSize(name, w, shape) * 1.35);
    const label = fitLabel(name, w, shape);
    const common = { fill, stroke, strokeWidth: sw, strokeDasharray: dash, strokeLinejoin: 'round' as const };
    return (
        <UnstyledButton
            onClick={onPick}
            aria-pressed={current}
            title={name}
            style={{ width: BTN_W, height: BTN_H, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 'var(--mantine-radius-default)' }}
            className="hma-su-grid-btn"
        >
            <svg width={w + 4} height={h + 4} aria-hidden style={{ display: 'block', overflow: 'visible' }}>
                <g transform="translate(2, 2)">
                    {shape === 'ELLIPSE' ? (
                        <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} {...common} />
                    ) : pathD ? (
                        <path d={pathD} {...common} />
                    ) : poly ? (
                        <polygon points={poly} {...common} />
                    ) : (
                        <rect width={w} height={h} rx={6} {...common} />
                    )}
                    <text
                        x={w / 2}
                        y={h / 2}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={fontSize}
                        fontWeight={current ? 700 : 600}
                        fill={typeFill ? readableTextColor(typeFill) : 'var(--mantine-color-text)'}
                    >
                        {label}
                    </text>
                </g>
            </svg>
        </UnstyledButton>
    );
});

/**
 * Nummer ohne SU (Lücke im Datensatz, 2026-11-18: fehlte etwa 314, war die SU
 * nicht wählbar — Lücken werden gefüllt): gestrichelter Knopf, Klick legt die SU an.
 */
const GapButton = memo(function GapButton({ name, onPick, title }: { name: string; onPick: () => void; title: string }) {
    return (
        <UnstyledButton
            onClick={onPick}
            title={title}
            style={{
                width: BTN_W - 8,
                height: BTN_H - 8,
                margin: 4,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                borderRadius: 'var(--mantine-radius-default)',
                border: '1.5px dashed var(--mantine-color-gray-5)',
                color: 'var(--mantine-color-dimmed)',
                fontSize: 14,
                fontWeight: 600,
            }}
            className="hma-su-grid-btn"
        >
            <IconPlus size={12} />
            {name}
        </UnstyledButton>
    );
});

/**
 * GROSSER SU-WÄHLER (2026-11-16: Auswahl aus einem großen, übersichtlichen
 * Feld von SU-Knöpfen; Form und Farbe des Typs
 * prägen schon den Knopf). Vollbild-nahes Modal mit allen SUs
 * als Knöpfe in Form/Farbe ihres Typs (Subtyp-Design hat Vorrang, wie im
 * Graphen), Suche, Typ-Filter, „nur verbundene“. Gestrichelt = ohne Relation.
 * Klick wählt und schließt; Enter in der Suche wählt den einzigen Treffer.
 */
export function SuGridPicker({ opened, onClose, currentId, onPick, title }: {
    opened: boolean;
    onClose: () => void;
    currentId: ID | null;
    onPick: (id: ID) => void;
    title?: string;
}) {
    const { t } = useTranslation('common');
    return (
        <Modal
            opened={opened}
            onClose={onClose}
            size="min(1400px, 96vw)"
            title={<Group gap="xs"><IconLayoutGrid size={18} /><Text fw={600}>{title ?? t('suGrid.title')}</Text></Group>}
            styles={{ body: { paddingTop: 4 } }}
        >
            {opened && <SuGridBody currentId={currentId} onPick={id => { onPick(id); onClose(); }} />}
        </Modal>
    );
}

function SuGridBody({ currentId, onPick }: { currentId: ID | null; onPick: (id: ID) => void }) {
    const { t } = useTranslation('common');
    const sus = useAppSelector(selectAllSus);
    const { ref: gridRef, width: gridWidth } = useElementSize();
    const edges = useAppSelector(selectEdges);
    const typeDefs = useAppSelector(selectAllSuTypes);
    const [query, setQuery] = useState('');
    const [types, setTypes] = useState<string[]>([]);
    const [connectedOnly, setConnectedOnly] = useState(false);
    const dispatch = useAppDispatch();

    const connected = useMemo(() => {
        const s = new Set<ID>();
        for (const e of edges) { s.add(e.from); s.add(e.to); }
        return s;
    }, [edges]);

    const items = useMemo(() => sus
        .map(su => ({
            id: su.id,
            name: su.name,
            typeKey: su.type && su.type !== 'other' ? su.type : UNTYPED,
            shape: shapeOfTypeName(typeDefs, su.type, su.subtype),
            color: colorOfTypeName(typeDefs, su.type, su.subtype),
        }))
        .sort((a, b) => compareSuNames(a.name, b.name)), [sus, typeDefs]);

    // Lücken zwischen kleinster und größter Nummer — wo der Bereich liegt, bestimmen die
    // Daten (2026-12-01; vorher bei SU_LIMIT abgeschnitten), höchstens SU_LIMIT Knöpfe.
    const gaps = useMemo(
        () => freeSuNumbers(items.map(it => it.name), SU_LIMIT).gaps.map(String),
        [items],
    );
    const [renumberOpen, setRenumberOpen] = useState(false);

    const typeCounts = useMemo(() => {
        const m = new Map<string, number>();
        for (const it of items) m.set(it.typeKey, (m.get(it.typeKey) ?? 0) + 1);
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
    }, [items]);

    const q = query.trim().toLowerCase();
    const shown = items.filter(it =>
        (!q || it.name.toLowerCase().includes(q))
        && (types.length === 0 || types.includes(it.typeKey))
        && (!connectedOnly || connected.has(it.id) || it.id === currentId));
    // Lücken nur ohne Typ-/Verbunden-Filter; in die Nummernfolge einsortiert.
    const shownGaps = types.length === 0 && !connectedOnly ? gaps.filter(n => !q || n.includes(q)) : [];
    type Cell = { kind: 'su'; it: (typeof items)[number] } | { kind: 'gap'; name: string };
    const cells: Cell[] = [
        ...shown.map(it => ({ kind: 'su' as const, it })),
        ...shownGaps.map(name => ({ kind: 'gap' as const, name })),
    ].sort((a, b) => compareSuNames(a.kind === 'su' ? a.it.name : a.name, b.kind === 'su' ? b.it.name : b.name));
    const pickGap = (name: string) => {
        const id = nanoid();
        dispatch(addSu({ label: name, id }));
        onPick(id);
    };

    return (
        <Stack gap="sm">
            <Group gap="sm" wrap="wrap" align="center">
                <TextInput
                    data-autofocus
                    leftSection={<IconSearch size={16} />}
                    placeholder={t('suGrid.search')}
                    aria-label={t('suGrid.search')}
                    value={query}
                    onChange={e => setQuery(e.currentTarget.value)}
                    onKeyDown={e => {
                        if (e.key !== 'Enter' || cells.length !== 1) return;
                        const only = cells[0];
                        if (only.kind === 'su') onPick(only.it.id);
                        else pickGap(only.name);
                    }}
                    size="md"
                    style={{ flex: '1 1 260px', maxWidth: 420 }}
                />
                <Chip checked={connectedOnly} onChange={setConnectedOnly} size="sm">
                    {t('suGrid.connectedOnly')}
                </Chip>
                <Text size="sm" c="dimmed" ml="auto">{t('suGrid.count', { shown: shown.length, total: items.length })}</Text>
                <Button variant="default" onClick={() => setRenumberOpen(true)}>{t('suGrid.renumber')}</Button>
            </Group>
            <SuRenumberModal opened={renumberOpen} onClose={() => setRenumberOpen(false)} />
            {typeCounts.length > 1 && (
                <Chip.Group multiple value={types} onChange={setTypes}>
                    <Group gap={6} wrap="wrap">
                        <Text size="xs" c="dimmed" fw={600}>{t('suGrid.types')}</Text>
                        {typeCounts.map(([key, n]) => (
                            <Chip key={key} value={key} size="xs" variant="outline">
                                {key === UNTYPED ? t('suGrid.untyped') : key} · {n}
                            </Chip>
                        ))}
                        {types.length > 0 && (
                            <Button size="compact-xs" variant="subtle" onClick={() => setTypes([])}>{t('suGrid.allTypes')}</Button>
                        )}
                    </Group>
                </Chip.Group>
            )}
            <ScrollArea.Autosize mah="calc(100vh - 260px)" type="auto">
                {cells.length === 0 ? (
                    <Text c="dimmed" ta="center" py="xl">{t('suGrid.none')}</Text>
                ) : (
                    <Box ref={gridRef} style={{ display: 'grid', gridTemplateColumns: `repeat(${gridColumns(gridWidth)}, ${BTN_W}px)`, gap: GAP, justifyContent: 'center', paddingBottom: 8 }}>
                        {cells.map(c => c.kind === 'gap' ? (
                            <GapButton key={`gap:${c.name}`} name={c.name} title={t('suGrid.gapCreate', { name: c.name })} onPick={() => pickGap(c.name)} />
                        ) : (
                            <ShapeButton
                                key={c.it.id}
                                name={c.it.name}
                                shape={c.it.shape}
                                color={c.it.color}
                                current={c.it.id === currentId}
                                connected={connected.has(c.it.id)}
                                onPick={() => onPick(c.it.id)}
                            />
                        ))}
                    </Box>
                )}
            </ScrollArea.Autosize>
            <Group gap="md">
                <Badge variant="outline" color="gray" size="sm" style={{ borderStyle: 'dashed' }}>{t('suGrid.legendUnconnected')}</Badge>
                {gaps.length > 0 && (
                    <Badge variant="outline" color="gray" size="sm" leftSection={<IconPlus size={10} />} style={{ borderStyle: 'dashed', color: 'var(--mantine-color-dimmed)' }}>
                        {t('suGrid.legendGap', { count: gaps.length })}
                    </Badge>
                )}
            </Group>
        </Stack>
    );
}
