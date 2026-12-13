import { ActionIcon, Box, Group, Text } from '@mantine/core';
import { IconX } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';

/**
 * SU-CHIP — die ruhige, eckige Pille des Relationen-Screens (2026-10-31:
 * neutraler Rand, Farbe nur als Punkt, kleine Rundung), seit 2026-11-06 als
 * gemeinsame Komponente (Mitglieder in Perioden, Gruppen, Gleich- und
 * Zeitgleich-Screens sollen dieselben Chips tragen statt langer Listen).
 */
export function SuChip({
    label, color, onRemove, path, onClick, clickTitle, suffix,
}: {
    label: string;
    /** CSS-Farbe des Punkts (Hex oder var(--mantine-color-…)). */
    color: string;
    /** Klick auf den Chip (z. B. zur SU springen). */
    onClick?: () => void;
    clickTitle?: string;
    /** Ohne: nur Anzeige, kein Entfernen-Knopf. */
    onRemove?: () => void;
    /**
     * Übergeordnete Ebenen, äußerste zuerst (2026-10-08: besser
     * ersichtlich, welche Gruppe, Untergruppe, Periode, Phase … zugeordnet
     * sind — vorher nur das innerste Element).
     */
    path?: string[];
    /** Gedämpfter Zusatz hinter dem Namen (z. B. die Periode der SU). */
    suffix?: string;
}) {
    const { t } = useTranslation('common');
    const hasPath = !!path && path.length > 0;
    return (
        <Group
            gap={6}
            wrap="nowrap"
            title={hasPath ? [...path, label].join(' › ') : clickTitle}
            onClick={onClick}
            style={{
                cursor: onClick ? 'pointer' : undefined,
                border: '1px solid var(--mantine-color-default-border)',
                borderRadius: 4,
                padding: '2px 4px 2px 8px',
                background: 'var(--mantine-color-body)',
                fontSize: 'var(--mantine-font-size-xs)',
            }}
        >
            <Box style={{ width: 8, height: 8, borderRadius: 4, background: color, flexShrink: 0 }} />
            <Text size="xs" component="span">
                {hasPath && (
                    <span style={{ color: 'var(--mantine-color-dimmed)' }}>{path.join(' › ')} › </span>
                )}
                <span style={{ fontWeight: 500 }}>{label}</span>
                {suffix && <span style={{ color: 'var(--mantine-color-dimmed)' }}> · {suffix}</span>}
            </Text>
            {onRemove ? (
                <ActionIcon
                    size={16}
                    variant="transparent"
                    onClick={e => { e.stopPropagation(); onRemove(); }}
                    aria-label={t('remove')}
                    c="dimmed"
                >
                    <IconX size={10} />
                </ActionIcon>
            ) : (
                <Box w={4} />
            )}
        </Group>
    );
}
