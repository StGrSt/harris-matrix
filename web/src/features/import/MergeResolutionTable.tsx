import { Badge, Button, Group, Pagination, SegmentedControl, Select, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ID } from '../../state/types/domain';
import type { NodeResolution } from '../../state/utils/graphMerge';

const PAGE_SIZE = 100;
/** Höchstzahl gerenderter Optionen im Auswahlfeld (Rest per Suche). */
const OPTION_LIMIT = 100;

type Via = NodeResolution['via'];
const VIA_META: Record<Via, { labelKey: 'via.exact' | 'via.fuzzy' | 'via.override' | 'via.new' | 'via.ambiguous'; color: string }> = {
    exact: { labelKey: 'via.exact', color: 'teal' },
    fuzzy: { labelKey: 'via.fuzzy', color: 'blue' },
    override: { labelKey: 'via.override', color: 'grape' },
    new: { labelKey: 'via.new', color: 'gray' },
    ambiguous: { labelKey: 'via.ambiguous', color: 'orange' },
};

/**
 * SU-Abgleich der Übernahme (2026-11-11: bei 2000–3000 Einträgen belastete
 * die Darstellung den Speicher bis zum Absturz). Vorher rendert jede
 * Zeile ein eigenes Select mit ALLEN Projekt-SUs als Optionen (Zeilen × SUs
 * Objekte je Render). Jetzt: seitenweise (100 Zeilen), Filter nach Abgleich +
 * Suche, und nur die gerade bearbeitete Zeile hat ein Auswahlfeld — dessen
 * Optionsliste ist einmal berechnet und auf {@link OPTION_LIMIT} Treffer
 * begrenzt.
 */
export function MergeResolutionTable({ resolutions, sus, onOverride }: {
    resolutions: NodeResolution[];
    sus: { id: ID; name: string }[];
    onOverride: (name: string, target: ID | 'new') => void;
}) {
    const { t } = useTranslation('import');
    const [via, setVia] = useState<Via | 'all'>('all');
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [editing, setEditing] = useState<string | null>(null);

    const options = useMemo(
        () => [{ value: 'new', label: t('merge.createNew') }, ...sus.map(s => ({ value: s.id, label: `= ${s.name}` }))],
        [sus, t],
    );
    const counts = useMemo(() => {
        const c = new Map<Via, number>();
        for (const r of resolutions) c.set(r.via, (c.get(r.via) ?? 0) + 1);
        return c;
    }, [resolutions]);
    const visible = useMemo(() => {
        const q = search.trim().toLowerCase();
        return resolutions.filter(r =>
            (via === 'all' || r.via === via)
            && (!q || r.name.toLowerCase().includes(q) || (r.suName ?? '').toLowerCase().includes(q)));
    }, [resolutions, via, search]);
    const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
    const current = Math.min(page, pages);
    const rows = visible.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

    const viaOrder: Via[] = ['ambiguous', 'fuzzy', 'new', 'exact', 'override'];
    return (
        <Stack gap="xs">
            <Group gap="sm" align="flex-end">
                <SegmentedControl
                    value={via}
                    onChange={v => { setVia(v as Via | 'all'); setPage(1); }}
                    data={[
                        { value: 'all', label: t('merge.filterAll', { count: resolutions.length }) },
                        ...viaOrder.filter(v => counts.get(v)).map(v => ({ value: v, label: `${t(VIA_META[v].labelKey)} (${counts.get(v)})` })),
                    ]}
                />
                <TextInput
                    w={220}
                    leftSection={<IconSearch size={12} />}
                    placeholder={t('merge.search')}
                    value={search}
                    onChange={e => { setSearch(e.currentTarget.value); setPage(1); }}
                />
            </Group>
            <Table withTableBorder striped>
                <Table.Thead>
                    <Table.Tr>
                        <Table.Th>{t('merge.importName')}</Table.Th>
                        <Table.Th>{t('merge.matching')}</Table.Th>
                        <Table.Th>{t('merge.becomes')}</Table.Th>
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                    {rows.map(r => {
                        const meta = VIA_META[r.via];
                        return (
                            <Table.Tr key={r.name}>
                                <Table.Td fw={600}>{r.name}</Table.Td>
                                <Table.Td>
                                    <Badge variant="light" color={meta.color}>{t(meta.labelKey)}</Badge>
                                </Table.Td>
                                <Table.Td>
                                    {editing === r.name ? (
                                        <Select
                                            searchable
                                            autoFocus
                                            defaultDropdownOpened
                                            limit={OPTION_LIMIT}
                                            data={options}
                                            value={r.suId ?? 'new'}
                                            onChange={v => {
                                                if (v) onOverride(r.name, v === 'new' ? 'new' : v);
                                                setEditing(null);
                                            }}
                                            onDropdownClose={() => setEditing(null)}
                                        />
                                    ) : (
                                        <Group gap="xs" wrap="nowrap">
                                            <Text size="sm" c={r.suId ? undefined : 'dimmed'}>
                                                {r.suId ? `= ${r.suName ?? r.suId}` : t('merge.createNew')}
                                            </Text>
                                            <Button size="compact-xs" variant="subtle" onClick={() => setEditing(r.name)}>
                                                {t('merge.change')}
                                            </Button>
                                        </Group>
                                    )}
                                </Table.Td>
                            </Table.Tr>
                        );
                    })}
                </Table.Tbody>
            </Table>
            {visible.length === 0 && <Text size="sm" c="dimmed">{t('merge.noRows')}</Text>}
            {pages > 1 && (
                <Group justify="space-between">
                    <Text size="xs" c="dimmed">
                        {t('merge.rowsShown', { from: (current - 1) * PAGE_SIZE + 1, to: (current - 1) * PAGE_SIZE + rows.length, total: visible.length })}
                    </Text>
                    <Pagination size="sm" total={pages} value={current} onChange={setPage} />
                </Group>
            )}
        </Stack>
    );
}
