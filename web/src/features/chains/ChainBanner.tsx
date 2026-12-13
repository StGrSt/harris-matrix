import { Alert, Button, Group, SegmentedControl, Text } from '@mantine/core';
import { IconArrowBackUp, IconTimeline } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';

import type { ChainDirection, ChainDraft } from './useChainDraft';

interface Props {
    chain: ChainDraft;
    nameOf: (suId: string) => string;
    onDirection: (d: ChainDirection) => void;
    onUndo: () => void;
    /** Prüfen → RelationConfirmModal (Seite). */
    onConfirm: () => void;
    onCancel: () => void;
}

/**
 * Leiste des Ketten-Modus in 2D und 3D (2026-11-10): Glieder in Klick-
 * Reihenfolge, Richtung (Anfang jünger/älter), letztes Glied zurück, Prüfen,
 * Abbrechen. Gleiches Muster wie die violette Relation-Leiste der Seiten.
 */
export function ChainBanner({ chain, nameOf, onDirection, onUndo, onConfirm, onCancel }: Props) {
    const { t } = useTranslation(['chains', 'graph', 'common']);
    const n = chain.suIds.length;
    return (
        <Alert color="teal" icon={<IconTimeline size={16} />} py={6}>
            <Group gap="sm" wrap="nowrap" align="center">
                <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>
                    {n === 0 ? t('pick.hintEmpty') : (
                        <>
                            <Text span fw={600}>{t('pick.label')}</Text>{' '}
                            {chain.suIds.map(nameOf).join(' → ')}
                            <Text span c="dimmed">{' · '}{t('preview.pairs', { count: n - 1 })}</Text>
                        </>
                    )}
                </Text>
                <SegmentedControl
                    value={chain.direction}
                    onChange={v => onDirection(v as ChainDirection)}
                    data={[
                        { value: 'firstYounger', label: t('direction.firstYounger') },
                        { value: 'firstOlder', label: t('direction.firstOlder') },
                    ]}
                />
                <Button variant="default" leftSection={<IconArrowBackUp size={14} />} disabled={n === 0} onClick={onUndo}>
                    {t('pick.undo')}
                </Button>
                <Button color="orange" disabled={n < 2} onClick={onConfirm}>
                    {t('graph:canvas.checkRelations', { n: Math.max(0, n - 1) })}
                </Button>
                <Button variant="default" onClick={onCancel}>{t('common:cancel')}</Button>
            </Group>
        </Alert>
    );
}
