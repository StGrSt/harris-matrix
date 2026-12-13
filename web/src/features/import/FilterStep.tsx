import {
    Accordion,
    ActionIcon,
    Badge,
    Button,
    Card,
    Checkbox,
    Group,
    NumberInput,
    ScrollArea,
    SegmentedControl,
    Select,
    Stack,
    Text,
    TextInput,
} from '@mantine/core';
import { IconFilter, IconPlus, IconSearch, IconTrash } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ImportTable } from './pipeline/csv';
import {
    applyTableFilter,
    columnProfile,
    describeFilter,
    isActive,
    NUM_OP_SYMBOL,
    NUM_OPS,
    type ColumnFilter,
    type NumOp,
    type TableFilter,
} from './pipeline/rowFilter';
import { TableInspectButton } from './TableInspectModal';

/** Höchstzahl angezeigter Kategorien je Spalte (Rest per Suche eingrenzen). */
const MAX_SHOWN_VALUES = 300;

export interface FilterTable {
    key: string;
    table: ImportTable;
    /** Beschriftungen der Kategorien, für die die Tabelle steht (SUs, Relationen …). */
    categories: string[];
}

/**
 * Schritt „Filtern" (2026-11-11): je zugewiesener Tabelle jede Spalte
 * filterbar — numerisch über Vergleichs-Bedingungen, kategorisch über
 * An-/Abwählen der vorkommenden Werte.
 */
export function FilterStep({ tables, filters, setFilters, onBack, onContinue }: {
    tables: FilterTable[];
    filters: Record<string, TableFilter>;
    setFilters: (next: Record<string, TableFilter>) => void;
    onBack: () => void;
    onContinue: () => void;
}) {
    const { t } = useTranslation('import');
    const setTableFilter = (key: string, f: TableFilter) => setFilters({ ...filters, [key]: f });
    return (
        <Stack gap="md" mt="md">
            <Text size="sm" c="dimmed">{t('filter.intro')}</Text>
            {tables.map(ft => (
                <TableFilterCard
                    key={ft.key}
                    item={ft}
                    filter={filters[ft.key] ?? {}}
                    setFilter={f => setTableFilter(ft.key, f)}
                />
            ))}
            <Group justify="space-between">
                <Button variant="default" onClick={onBack}>{t('filter.back')}</Button>
                <Button onClick={onContinue}>{t('files.toMapping')}</Button>
            </Group>
        </Stack>
    );
}

function TableFilterCard({ item, filter, setFilter }: {
    item: FilterTable;
    filter: TableFilter;
    setFilter: (f: TableFilter) => void;
}) {
    const { t } = useTranslation('import');
    const [open, setOpen] = useState<string[]>([]);
    const filtered = useMemo(() => applyTableFilter(item.table, filter), [item.table, filter]);
    const activeCount = Object.values(filter).filter(isActive).length;
    const setColumn = (column: string, f: ColumnFilter | null) => {
        const next = { ...filter };
        if (f) next[column] = f; else delete next[column];
        setFilter(next);
    };
    return (
        <Card withBorder padding="sm">
            <Group justify="space-between" mb="xs" wrap="nowrap">
                <Group gap="xs">
                    <IconFilter size={16} />
                    <Text fw={600} size="sm">{item.table.name}</Text>
                    {item.categories.map(c => <Badge key={c} size="xs" variant="light">{c}</Badge>)}
                </Group>
                <Group gap="xs" wrap="nowrap">
                    <Text size="sm" c={filtered.rows.length < item.table.rows.length ? 'orange' : 'dimmed'}>
                        {t('filter.rows', { shown: filtered.rows.length, total: item.table.rows.length })}
                    </Text>
                    <TableInspectButton table={filtered} />
                    <Button variant="subtle" disabled={activeCount === 0} onClick={() => setFilter({})}>
                        {t('filter.resetAll')}
                    </Button>
                </Group>
            </Group>
            <Accordion multiple value={open} onChange={setOpen} variant="contained" chevronPosition="left">
                {item.table.headers.map(column => {
                    const f = filter[column];
                    const active = isActive(f);
                    return (
                        <Accordion.Item key={column} value={column}>
                            <Accordion.Control>
                                <Group gap="xs" wrap="nowrap">
                                    <Text size="sm" fw={active ? 600 : undefined}>{column}</Text>
                                    {active && f && (
                                        <Badge size="sm" color="orange" variant="light" style={{ textTransform: 'none' }}>
                                            {f.mode === 'categorical' && f.excluded.length > 3
                                                ? t('filter.excludedCount', { count: f.excluded.length })
                                                : describeFilter(f, t('filter.empty'))}
                                        </Badge>
                                    )}
                                </Group>
                            </Accordion.Control>
                            <Accordion.Panel>
                                {/* Nur offene Spalten rechnen/rendern — Tabellen mit vielen Spalten und Werten. */}
                                {open.includes(column) && (
                                    <ColumnFilterEditor
                                        table={item.table}
                                        column={column}
                                        filter={f}
                                        setFilter={next => setColumn(column, next)}
                                    />
                                )}
                            </Accordion.Panel>
                        </Accordion.Item>
                    );
                })}
            </Accordion>
        </Card>
    );
}

function ColumnFilterEditor({ table, column, filter, setFilter }: {
    table: ImportTable;
    column: string;
    filter: ColumnFilter | undefined;
    setFilter: (f: ColumnFilter | null) => void;
}) {
    const { t } = useTranslation('import');
    const profile = useMemo(() => columnProfile(table, column), [table, column]);
    const mode = filter?.mode ?? (profile.numeric ? 'numeric' : 'categorical');
    return (
        <Stack gap="xs">
            <Group gap="sm">
                {profile.numeric ? (
                    <SegmentedControl
                        value={mode}
                        onChange={v => setFilter(v === 'numeric' ? { mode: 'numeric', conditions: [] } : { mode: 'categorical', excluded: [] })}
                        data={[
                            { value: 'numeric', label: t('filter.numeric') },
                            { value: 'categorical', label: t('filter.categorical') },
                        ]}
                    />
                ) : (
                    <Text size="xs" c="dimmed">{t('filter.categoricalOnly')}</Text>
                )}
                {profile.numeric && (
                    <Text size="xs" c="dimmed">{t('filter.range', { min: profile.min, max: profile.max })}</Text>
                )}
                {isActive(filter) && (
                    <Button size="compact-xs" variant="subtle" onClick={() => setFilter(null)}>{t('filter.reset')}</Button>
                )}
            </Group>
            {mode === 'numeric' ? (
                <NumericEditor
                    conditions={filter?.mode === 'numeric' ? filter.conditions : []}
                    setConditions={conditions => setFilter({ mode: 'numeric', conditions })}
                />
            ) : (
                <CategoricalEditor
                    values={profile.values}
                    excluded={filter?.mode === 'categorical' ? filter.excluded : []}
                    setExcluded={excluded => setFilter({ mode: 'categorical', excluded })}
                />
            )}
        </Stack>
    );
}

function NumericEditor({ conditions, setConditions }: {
    conditions: { op: NumOp; value: number | null }[];
    setConditions: (c: { op: NumOp; value: number | null }[]) => void;
}) {
    const { t, i18n } = useTranslation('import');
    const decimalSeparator = i18n.language.startsWith('de') ? ',' : '.';
    const rows = conditions.length > 0 ? conditions : [{ op: 'ge' as NumOp, value: null }];
    const patch = (i: number, p: Partial<{ op: NumOp; value: number | null }>) =>
        setConditions(rows.map((c, j) => (j === i ? { ...c, ...p } : c)));
    return (
        <Stack gap={6}>
            {rows.map((c, i) => (
                <Group key={i} gap="xs" wrap="nowrap">
                    <Select
                        w={140}
                        allowDeselect={false}
                        value={c.op}
                        onChange={v => v && patch(i, { op: v as NumOp })}
                        data={NUM_OPS.map(op => ({ value: op, label: `${NUM_OP_SYMBOL[op]}  ${t(`filter.ops.${op}`)}` }))}
                    />
                    <NumberInput
                        w={160}
                        decimalSeparator={decimalSeparator}
                        placeholder={t('filter.valuePlaceholder')}
                        value={c.value ?? ''}
                        onChange={v => patch(i, { value: typeof v === 'number' && Number.isFinite(v) ? v : null })}
                    />
                    {rows.length > 1 && (
                        <ActionIcon variant="subtle" color="gray" onClick={() => setConditions(rows.filter((_, j) => j !== i))} aria-label={t('filter.removeCondition')}>
                            <IconTrash size={14} />
                        </ActionIcon>
                    )}
                </Group>
            ))}
            <Group gap="xs">
                <Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />}
                    onClick={() => setConditions([...rows, { op: 'le', value: null }])}>
                    {t('filter.addCondition')}
                </Button>
                <Text size="xs" c="dimmed">{t('filter.numericHint')}</Text>
            </Group>
        </Stack>
    );
}

function CategoricalEditor({ values, excluded, setExcluded }: {
    values: [string, number][];
    excluded: string[];
    setExcluded: (e: string[]) => void;
}) {
    const { t } = useTranslation('import');
    const [search, setSearch] = useState('');
    const ex = useMemo(() => new Set(excluded), [excluded]);
    const matching = useMemo(() => {
        const q = search.trim().toLowerCase();
        return q ? values.filter(([v]) => v.toLowerCase().includes(q)) : values;
    }, [values, search]);
    const shown = matching.slice(0, MAX_SHOWN_VALUES);
    const toggle = (v: string, on: boolean) => {
        const next = new Set(ex);
        if (on) next.delete(v); else next.add(v);
        setExcluded([...next]);
    };
    const setAll = (on: boolean) => {
        const next = new Set(ex);
        for (const [v] of matching) { if (on) next.delete(v); else next.add(v); }
        setExcluded([...next]);
    };
    return (
        <Stack gap={6}>
            <Group gap="xs">
                <TextInput
                    w={220}
                    leftSection={<IconSearch size={12} />}
                    placeholder={t('filter.search')}
                    value={search}
                    onChange={e => setSearch(e.currentTarget.value)}
                />
                <Button size="compact-xs" variant="subtle" onClick={() => setAll(true)}>{t('filter.selectAll')}</Button>
                <Button size="compact-xs" variant="subtle" onClick={() => setAll(false)}>{t('filter.selectNone')}</Button>
                <Text size="xs" c="dimmed">{t('filter.selected', { selected: values.length - excluded.length, total: values.length })}</Text>
            </Group>
            <ScrollArea.Autosize mah={260} type="auto">
                <Stack gap={4}>
                    {shown.map(([v, n]) => (
                        <Checkbox
                            key={v}
                            checked={!ex.has(v)}
                            onChange={e => toggle(v, e.currentTarget.checked)}
                            label={
                                <Text size="xs" span c={v ? undefined : 'dimmed'} fs={v ? undefined : 'italic'}>
                                    {v || t('filter.empty')} <Text span size="xs" c="dimmed">({n})</Text>
                                </Text>
                            }
                        />
                    ))}
                </Stack>
            </ScrollArea.Autosize>
            {matching.length > shown.length && (
                <Text size="xs" c="dimmed">{t('filter.moreValues', { count: matching.length - shown.length })}</Text>
            )}
        </Stack>
    );
}
