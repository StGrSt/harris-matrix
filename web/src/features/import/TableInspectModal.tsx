/**
 * „Datensatz ansehen": Button + Modal, das eine ImportTable komplett als
 * scrollbare Tabelle zeigt (sticky Header, Zeilennummern). Sehr große
 * Datensätze werden fürs Rendering gekappt (MAX_ROWS) — der Hinweis nennt
 * die nicht angezeigten Zeilen. Zellinhalte sind untrusted und werden von
 * React escaped gerendert (kein HTML).
 */

import { Badge, Button, Group, Modal, ScrollArea, Table, Text } from '@mantine/core';
import { IconEye } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ImportTable } from './pipeline/csv';

const MAX_ROWS = 1000;

export function TableInspectButton({ table, size = 'xs' }: { table: ImportTable; size?: string }) {
    const { t } = useTranslation('import');
    const [open, setOpen] = useState(false);
    const rows = table.rows.slice(0, MAX_ROWS);
    const hidden = table.rows.length - rows.length;

    return (
        <>
            <Button
                variant="default"
                size={size}
                leftSection={<IconEye size={14} />}
                onClick={() => setOpen(true)}
            >
                {t('table.inspect')}
            </Button>
            <Modal
                opened={open}
                onClose={() => setOpen(false)}
                size="90%"
                title={
                    <Group gap="xs">
                        <Text fw={600}>{table.name}</Text>
                        <Badge variant="light" color="gray">
                            {t('table.size', { rows: table.rows.length, cols: table.headers.length })}
                        </Badge>
                    </Group>
                }
            >
                <ScrollArea.Autosize mah="70vh" type="auto">
                    <Table withTableBorder withColumnBorders striped stickyHeader>
                        <Table.Thead>
                            <Table.Tr>
                                <Table.Th w={48}>#</Table.Th>
                                {table.headers.map(h => <Table.Th key={h}>{h}</Table.Th>)}
                            </Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                            {rows.map((r, i) => (
                                <Table.Tr key={i}>
                                    <Table.Td c="dimmed">{i + 1}</Table.Td>
                                    {table.headers.map((_, j) => <Table.Td key={j}>{r[j]}</Table.Td>)}
                                </Table.Tr>
                            ))}
                        </Table.Tbody>
                    </Table>
                </ScrollArea.Autosize>
                {hidden > 0 && (
                    <Text size="xs" c="dimmed" mt="xs">
                        {t('table.truncated', { max: MAX_ROWS, hidden })}
                    </Text>
                )}
            </Modal>
        </>
    );
}
