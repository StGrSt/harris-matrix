import { ActionIcon, Button, Checkbox, Group, Modal, Select, Stack, Text } from '@mantine/core';
import { IconPlus, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { GeoLayer } from './geoStore';

export type LayerRelationKind = 'younger' | 'older' | 'contemporary' | 'sameAs';

export interface LayerImportConfig {
    /** Spalte mit dem SU-Namen (Pflicht). */
    nameColumn: string;
    /** Spalte mit der externen Kennung (optional). */
    idColumn: string | null;
    /** Unbekannte SUs anlegen (Feature-Zeilen UND in Relationsspalten genannte). */
    createMissing: boolean;
    /** Spalten mit SU-Listen → Relation/Klasse zur SU der Zeile. */
    relations: { column: string; kind: LayerRelationKind }[];
}

interface Props {
    layer: GeoLayer | null;
    onClose: () => void;
    onApply: (cfg: LayerImportConfig) => void;
}

/**
 * ÜBERNAHME einer 2D-Ebene in die Projektdaten (2026-11-11; z. B. GeoPackage in
 * leerem Projekt — Attributfelder in die App-Datenstruktur übernehmen:
 * ID → SU, FeldX → ist jünger als …): je Feature eine SU (Name-Spalte, optional
 * Kennung), Relationsspalten mit SU-Listen (Trenner , ; | / Zeilenumbruch) als
 * jünger/älter/zeitgleich/gleich. Anwenden macht die Seite (SUs, Klassen,
 * Prüfplan für Kanten) und setzt die Schlüssel-Spalte der Ebene auf die Name-Spalte.
 */
export function LayerImportModal({ layer, onClose, onApply }: Props) {
    const { t } = useTranslation(['geo', 'common']);
    return (
        <Modal opened={layer !== null} onClose={onClose} title={layer ? t('layerImport.title', { name: layer.name }) : ''} centered size="lg">
            {layer && <ImportForm key={layer.id} layer={layer} onClose={onClose} onApply={onApply} />}
        </Modal>
    );
}

function ImportForm({ layer, onClose, onApply }: { layer: GeoLayer } & Omit<Props, 'layer'>) {
    const { t } = useTranslation(['geo', 'common']);
    const columns = layer.columns.map(c => ({ value: c, label: c }));
    const [nameColumn, setNameColumn] = useState<string | null>(layer.joinColumn ?? layer.columns[0] ?? null);
    const [idColumn, setIdColumn] = useState<string | null>(null);
    const [createMissing, setCreateMissing] = useState(true);
    const [relations, setRelations] = useState<{ column: string | null; kind: LayerRelationKind }[]>([]);
    const kinds: { value: LayerRelationKind; label: string }[] = [
        { value: 'younger', label: t('layerImport.kindYounger') },
        { value: 'older', label: t('layerImport.kindOlder') },
        { value: 'contemporary', label: t('layerImport.kindContemporary') },
        { value: 'sameAs', label: t('layerImport.kindSameAs') },
    ];
    const sample = (col: string | null) => {
        if (!col) return '';
        const vals = layer.features.map(f => f.props[col]).filter(v => v && v.trim()).slice(0, 3);
        return vals.length > 0 ? t('layerImport.sample', { values: vals.join(' | ') }) : t('layerImport.sampleEmpty');
    };
    const valid = !!nameColumn;
    return (
        <Stack gap="sm">
            <Text size="xs" c="dimmed">{t('layerImport.intro')}</Text>
            <Group grow align="flex-start">
                <Select label={t('layerImport.nameColumn')} description={sample(nameColumn)} data={columns} value={nameColumn} onChange={setNameColumn} searchable allowDeselect={false} />
                <Select label={t('layerImport.idColumn')} description={sample(idColumn)} data={columns} value={idColumn} onChange={setIdColumn} searchable clearable placeholder={t('layerImport.none')} />
            </Group>
            <Checkbox label={t('layerImport.createMissing')} description={t('layerImport.createMissingHint')} checked={createMissing} onChange={e => setCreateMissing(e.currentTarget.checked)} />
            <Stack gap={6}>
                <Group justify="space-between">
                    <Text size="sm" fw={600}>{t('layerImport.relations')}</Text>
                    <Button size="compact-xs" variant="default" leftSection={<IconPlus size={12} />} onClick={() => setRelations(r => [...r, { column: null, kind: 'younger' }])}>
                        {t('layerImport.addRelation')}
                    </Button>
                </Group>
                <Text size="xs" c="dimmed">{t('layerImport.relationsHint')}</Text>
                {relations.map((r, i) => (
                    <Group key={i} gap="xs" align="flex-end" wrap="nowrap">
                        <Select style={{ flex: 1 }} label={t('layerImport.column')} description={sample(r.column)} data={columns} value={r.column} onChange={v => setRelations(rs => rs.map((x, j) => (j === i ? { ...x, column: v } : x)))} searchable />
                        <Select style={{ flex: 1 }} label={t('layerImport.kind')} data={kinds} value={r.kind} onChange={v => v && setRelations(rs => rs.map((x, j) => (j === i ? { ...x, kind: v as LayerRelationKind } : x)))} allowDeselect={false} />
                        <ActionIcon variant="subtle" color="red" aria-label={t('common:delete')} onClick={() => setRelations(rs => rs.filter((_, j) => j !== i))}><IconX size={14} /></ActionIcon>
                    </Group>
                ))}
            </Stack>
            <Group justify="flex-end">
                <Button variant="default" onClick={onClose}>{t('common:cancel')}</Button>
                <Button disabled={!valid} onClick={() => nameColumn && onApply({ nameColumn, idColumn, createMissing, relations: relations.filter((r): r is { column: string; kind: LayerRelationKind } => !!r.column) })}>
                    {t('layerImport.apply')}
                </Button>
            </Group>
        </Stack>
    );
}
