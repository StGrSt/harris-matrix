import { ActionIcon, Alert, Badge, Button, Checkbox, ColorSwatch, Group, Modal, Select, Stack, Table, Text, Tooltip } from '@mantine/core';
import { IconCheck, IconEraser, IconInfoCircle, IconWand, IconX } from '@tabler/icons-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { SU } from '../../state/types/domain';
import { autoMap, extractKey, findSuByKey, patternFromGuess, patternFromSpan, type AutoMapResult, type LayerPattern } from './layerPattern';
import { suggestSu } from './suMatch';

/**
 * DXF-LAYER → SU (2026-11-08: Zuordnungsdialog, in dem der Anwender
 * die DXF-Layernamen auf die SE-Namen bzw. -Ids abbildet). Je Layer ein
 * SU-Select; vorbelegt mit der aktuellen Zuordnung, sonst der gemerkten
 * (Layer-Name → SU, `CloudDoc.mappings`), sonst einem Namens-Vorschlag
 * (`suMatch`), sonst AUTOMATISCH über die Nummer im Namen (`autoMap`,
 * 2026-11-09, möglichst einfach): beim Öffnen werden alle offenen Layer
 * über das Muster mit den meisten SU-Treffern vorbelegt; Statuszeile oben mit
 * Rückgängig. Der Zauberstab je Zeile ist die Korrektur: Nummern-Teil im Namen
 * markieren (oder raten lassen), Klick → gilt für alle ähnlichen Layer,
 * Ergebnis als Unterzeile direkt darunter. Radiergummi je Zeile leert.
 *
 * Der Dialog schreibt NICHT selbst in den Store: `onApply` liefert Zuordnung,
 * ausgeschlossene Zeilen und den Merken-Haken; der Aufrufer setzt um. So dient
 * er auch dem IMPORT (2026-11-09, im Zuordnungsdialog des Imports auch
 * Layer vom Import ausschließen): `importMode` zeigt je Zeile den Haken
 * „Importieren" und die Geometriezahl, Knöpfe „Importieren"/„Abbrechen".
 */

const NONE = '__none';

export interface MappingRow {
    /** Store-Layer-Id bzw. im Import-Modus der DXF-Layername. */
    id: string;
    name: string;
    color: string;
    suId: string | null;
    /** Geometrien im Import (nur Import-Modus). */
    count?: number;
}

export interface MappingResult {
    /** Zeilen-Id → SU-Id oder null. */
    su: Map<string, string | null>;
    /** Vom Import ausgeschlossene Zeilen (Import-Modus). */
    excluded: Set<string>;
    /** Zuordnung je Layer-Name merken. */
    remember: boolean;
}

type Source = 'current' | 'remembered' | 'suggested' | 'pattern' | null;

interface Hint {
    rowId: string;
    pattern: LayerPattern | null;
    hits: Map<string, string>;
    unmatched: { rowId: string; key: string }[];
    /** Vorheriger Stand der geänderten Zeilen (Rückgängig). */
    previous: Map<string, string | null>;
}

interface Props {
    opened: boolean;
    onClose: () => void;
    rows: readonly MappingRow[];
    sus: readonly SU[];
    mappings: Readonly<Record<string, string>>;
    title?: string;
    importMode?: boolean;
    onApply: (result: MappingResult) => void;
}

export function LayerMappingModal({ opened, onClose, rows, sus, mappings, title, importMode = false, onApply }: Props) {
    const { t } = useTranslation(['cloud', 'common']);
    const initial = useMemo(() => {
        const values = new Map<string, string | null>();
        const sources = new Map<string, Source>();
        for (const r of rows) {
            if (r.suId) { values.set(r.id, r.suId); sources.set(r.id, 'current'); continue; }
            const remembered = mappings[r.name];
            if (remembered && sus.some(s => s.id === remembered)) { values.set(r.id, remembered); sources.set(r.id, 'remembered'); continue; }
            const suggested = suggestSu(r.name, sus);
            values.set(r.id, suggested);
            sources.set(r.id, suggested ? 'suggested' : null);
        }
        const open = rows.filter(r => !values.get(r.id));
        const auto: AutoMapResult = autoMap(open, sus);
        for (const [id, a] of auto.assigned) { values.set(id, a.suId); sources.set(id, 'pattern'); }
        return { values, sources, auto, openCount: open.length };
    }, [rows, mappings, sus]);
    const [values, setValues] = useState(initial.values);
    const [sources, setSources] = useState(initial.sources);
    const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
    const [remember, setRemember] = useState(true);
    const [autoUndone, setAutoUndone] = useState(false);
    const [hint, setHint] = useState<Hint | null>(null);
    const [initialFor, setInitialFor] = useState(initial);
    if (initialFor !== initial) {
        setInitialFor(initial);
        setValues(initial.values);
        setSources(initial.sources);
        setExcluded(new Set());
        setAutoUndone(false);
        setHint(null);
    }
    const nameInputs = useRef(new Map<string, HTMLInputElement>());

    const suData = useMemo(
        () => [{ value: NONE, label: t('mapping.none') }, ...sus.map(s => ({ value: s.id, label: s.externalId && s.externalId !== s.name ? `${s.name} (${s.externalId})` : s.name })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))],
        [sus, t],
    );

    function setRows(entries: Iterable<[string, string | null]>, source: Source): Map<string, string | null> {
        const previous = new Map<string, string | null>();
        const list = [...entries];
        for (const [rowId] of list) previous.set(rowId, values.get(rowId) ?? null);
        setValues(prev => { const next = new Map(prev); for (const [rowId, suId] of list) next.set(rowId, suId); return next; });
        setSources(prev => { const next = new Map(prev); for (const [rowId] of list) next.set(rowId, source); return next; });
        return previous;
    }

    function undoAuto() {
        setRows([...initial.auto.assigned.keys()].map(id => [id, null] as [string, null]), null);
        setAutoUndone(true);
    }

    function undoHint() {
        if (!hint) return;
        const prev = hint.previous;
        setValues(p => { const next = new Map(p); for (const [rowId, suId] of prev) next.set(rowId, suId); return next; });
        setSources(p => { const next = new Map(p); for (const rowId of prev.keys()) next.set(rowId, initial.sources.get(rowId) ?? null); return next; });
        setHint(null);
    }

    /** Zauberstab: Nummer aus der Markierung oder geraten, sofort auf alle ähnlichen Layer anwenden. */
    function wand(row: MappingRow) {
        const input = nameInputs.current.get(row.id);
        const start = input?.selectionStart ?? 0, end = input?.selectionEnd ?? 0;
        const pattern = start !== end ? patternFromSpan(row.name, start, end) : patternFromGuess(row.name, sus);
        if (!pattern) { setHint({ rowId: row.id, pattern: null, hits: new Map(), unmatched: [], previous: new Map() }); return; }
        const hits = new Map<string, string>();
        const unmatched: Hint['unmatched'] = [];
        for (const r of rows) {
            const key = extractKey(pattern, r.name);
            if (!key) continue;
            const suId = findSuByKey(key, sus);
            if (suId) hits.set(r.id, suId); else unmatched.push({ rowId: r.id, key });
        }
        const previous = setRows(hits, 'pattern');
        setHint({ rowId: row.id, pattern, hits, unmatched, previous });
    }

    function toggleExcluded(rowId: string, include: boolean) {
        setExcluded(prev => { const next = new Set(prev); if (include) next.delete(rowId); else next.add(rowId); return next; });
    }

    /** Der Aufrufer schließt selbst (Import: Dialog weg + einfügen; sonst setMappingOpen(false)). */
    function apply() {
        onApply({ su: new Map(values), excluded: new Set(excluded), remember });
    }

    // Stabile Handler für die memoisierten Zeilen (2026-11-12: Import ruckelte —
    // vorher baute jeder Haken/jede Auswahl ALLE Zeilen samt SU-Select neu auf).
    const latest = useRef({ setRows, wand, toggleExcluded });
    useEffect(() => { latest.current = { setRows, wand, toggleExcluded }; });
    const rowActions = useMemo<RowActions>(() => ({
        pick: (rowId, suId) => { latest.current.setRows([[rowId, suId]], null); },
        wand: row => latest.current.wand(row),
        toggle: (rowId, include) => latest.current.toggleExcluded(rowId, include),
        registerInput: (rowId, el) => { if (el) nameInputs.current.set(rowId, el); else nameInputs.current.delete(rowId); },
    }), []);

    const keysText =(list: { key: string }[]) => list.slice(0, 6).map(u => `„${u.key}"`).join(', ') + (list.length > 6 ? ', …' : '');
    const showAuto = !autoUndone && initial.auto.assigned.size > 0;
    const showNone = initial.auto.assigned.size === 0 && initial.openCount > 0;
    const importCount = rows.length - excluded.size;

    return (
        <Modal opened={opened} onClose={onClose} title={title ?? t('mapping.title')} size="lg">
            <Stack gap="sm">
                <Text size="sm" c="dimmed">{t('mapping.intro')}</Text>
                {showAuto && (
                    <Alert color="teal" icon={<IconCheck size={16} />} py={6}>
                        <Group gap="sm" wrap="wrap" align="center">
                            <Text size="sm" style={{ flex: 1, minWidth: 220 }}>
                                {t('mapping.autoDone', { count: initial.auto.assigned.size, patterns: initial.auto.labels.join(', ') })}
                                {initial.auto.unmatched.length > 0 && <> {t('mapping.hintUnmatched', { count: initial.auto.unmatched.length, keys: keysText(initial.auto.unmatched) })}.</>}
                            </Text>
                            <Button size="compact-xs" variant="default" onClick={undoAuto}>{t('mapping.undo')}</Button>
                        </Group>
                    </Alert>
                )}
                {showNone && (
                    <Alert color="gray" icon={<IconInfoCircle size={16} />} py={6}>
                        <Text size="sm">{t('mapping.autoNone')}</Text>
                    </Alert>
                )}
                <Table fz="sm" verticalSpacing={4}>
                    <Table.Thead>
                        <Table.Tr>
                            {importMode && <Table.Th w={1} style={{ whiteSpace: 'nowrap' }}>{t('mapping.include')}</Table.Th>}
                            <Table.Th>{t('mapping.layer')}</Table.Th>
                            <Table.Th>{t('mapping.su')}</Table.Th>
                        </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                        {rows.map(r => {
                            const out = excluded.has(r.id);
                            return [
                                <MappingTableRow
                                    key={r.id}
                                    row={r}
                                    value={values.get(r.id) ?? null}
                                    source={sources.get(r.id) ?? null}
                                    out={out}
                                    importMode={importMode}
                                    suData={suData}
                                    actions={rowActions}
                                />,
                                hint?.rowId === r.id ? (
                                    <Table.Tr key={`${r.id}-hint`}>
                                        <Table.Td colSpan={importMode ? 3 : 2} pt={0} pb={6}>
                                            <Group gap="xs" wrap="wrap" align="center" px={6} py={4} style={{ borderRadius: 'var(--mantine-radius-default)', background: 'var(--mantine-color-teal-light)' }}>
                                                <Text size="xs" style={{ flex: 1, minWidth: 200 }}>
                                                    {!hint.pattern ? t('mapping.noNumber') : (
                                                        <>
                                                            <Text span ff="monospace" fw={600}>{hint.pattern.label}</Text>
                                                            {' — '}{t('mapping.hintApplied', { count: hint.hits.size })}
                                                            {hint.unmatched.length > 0 && <>{', '}{t('mapping.hintUnmatched', { count: hint.unmatched.length, keys: keysText(hint.unmatched) })}</>}
                                                        </>
                                                    )}
                                                </Text>
                                                {hint.previous.size > 0 && <Button size="compact-xs" variant="default" onClick={undoHint}>{t('mapping.undo')}</Button>}
                                                <ActionIcon size="sm" variant="subtle" color="gray" aria-label={t('common:close')} onClick={() => setHint(null)}><IconX size={14} /></ActionIcon>
                                            </Group>
                                        </Table.Td>
                                    </Table.Tr>
                                ) : null,
                            ];
                        })}
                    </Table.Tbody>
                </Table>
                <Checkbox label={t('mapping.remember')} checked={remember} onChange={e => setRemember(e.currentTarget.checked)} />
                <Group justify="flex-end" mt="xs" gap="xs">
                    {importMode && excluded.size > 0 && <Text size="xs" c="dimmed" style={{ flex: 1 }}>{t('mapping.excludedNote', { count: excluded.size })}</Text>}
                    <Button variant="default" onClick={onClose}>{importMode ? t('mapping.cancelImport') : t('common:cancel')}</Button>
                    <Button onClick={apply} disabled={importMode && importCount === 0}>{importMode ? t('mapping.importButton', { count: importCount }) : t('mapping.apply')}</Button>
                </Group>
            </Stack>
        </Modal>
    );
}

interface RowActions {
    pick: (rowId: string, suId: string | null) => void;
    wand: (row: MappingRow) => void;
    toggle: (rowId: string, include: boolean) => void;
    registerInput: (rowId: string, el: HTMLInputElement | null) => void;
}

interface RowProps {
    row: MappingRow;
    value: string | null;
    source: Source;
    out: boolean;
    importMode: boolean;
    suData: { value: string; label: string }[];
    actions: RowActions;
}

/** Eine Tabellenzeile; memoisiert — nur geänderte Zeilen rendern neu (2026-11-12). */
const MappingTableRow = memo(function MappingTableRow({ row: r, value: v, source: src, out, importMode, suData, actions }: RowProps) {
    const { t } = useTranslation(['cloud', 'common']);
    return (
        <Table.Tr style={out ? { opacity: 0.45 } : undefined}>
            {importMode && (
                <Table.Td>
                    <Checkbox aria-label={t('mapping.include')} checked={!out} onChange={e => actions.toggle(r.id, e.currentTarget.checked)} />
                </Table.Td>
            )}
            <Table.Td>
                <Group gap={6} wrap="nowrap">
                    <ColorSwatch color={r.color} size={12} />
                    <input
                        ref={el => actions.registerInput(r.id, el)}
                        readOnly
                        value={r.name}
                        title={r.name}
                        aria-label={t('mapping.layer')}
                        style={{ flex: 1, minWidth: 0, maxWidth: 240, border: 0, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 'var(--mantine-font-size-sm)', padding: 0, outline: 'none', textDecoration: out ? 'line-through' : undefined }}
                    />
                    {typeof r.count === 'number' && <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{r.count}</Text>}
                    <Tooltip label={t('mapping.wand')} multiline w={260}>
                        <ActionIcon variant="subtle" size="sm" aria-label={t('mapping.wand')} disabled={out} onClick={() => actions.wand(r)}>
                            <IconWand size={14} />
                        </ActionIcon>
                    </Tooltip>
                </Group>
            </Table.Td>
            <Table.Td>
                <Group gap="xs" wrap="nowrap">
                    <Select
                        data={suData}
                        value={v ?? NONE}
                        onChange={val => actions.pick(r.id, val && val !== NONE ? val : null)}
                        searchable
                        allowDeselect={false}
                        disabled={out}
                        nothingFoundMessage={t('selection.nothing')}
                        style={{ flex: 1 }}
                    />
                    {src === 'suggested' && <Badge size="xs" variant="light" color="blue">{t('mapping.suggested')}</Badge>}
                    {src === 'remembered' && <Badge size="xs" variant="light" color="grape">{t('mapping.remembered')}</Badge>}
                    {src === 'pattern' && <Badge size="xs" variant="light" color="teal">{t('mapping.patternBadge')}</Badge>}
                    <Tooltip label={t('mapping.clear')}>
                        <ActionIcon variant="subtle" size="sm" color="gray" aria-label={t('mapping.clear')} disabled={out || v === null} onClick={() => actions.pick(r.id, null)}>
                            <IconEraser size={14} />
                        </ActionIcon>
                    </Tooltip>
                </Group>
            </Table.Td>
        </Table.Tr>
    );
});
