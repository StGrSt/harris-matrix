/**
 * KONFLIKT-KASTEN im Relationen-Screen (2026-10-31): statt einer
 * verschwindenden Notification steht der Befund über dem Minigraph —
 * Titel, Text, Hinweise zu Gleichgesetzten/Zeitgleichen und die Maßnahmen
 * als Knöpfe („Relation A → B löschen", „Zuweisung von X lösen", …). Die
 * Zeichnung dazu macht der Minigraph (`NeighborhoodView › highlight`).
 * Rein darstellend; die Maßnahmen führt `SuPanelForm › applySuggestion` aus.
 */

import { ActionIcon, Button, Card, Group, Stack, Text, Tooltip } from '@mantine/core';
import { IconCheck, IconX } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';

import type { ConflictSuggestion, RelationConflict } from './relationConflict';

export function RelationConflictCard({
    conflict,
    resolved,
    labels,
    onSuggestion,
    onAddNow,
    onClose,
}: {
    conflict: RelationConflict;
    /** Nach einer Maßnahme/einem Schnitt frisch geprüft: die geplante Relation ist jetzt zulässig. */
    resolved: boolean;
    /** Anzeigenamen der beiden Enden (Einheiten). */
    labels: { from: string; to: string };
    onSuggestion: (s: ConflictSuggestion) => void;
    onAddNow: () => void;
    onClose: () => void;
}) {
    const { t } = useTranslation('relations');
    const rejected = conflict.kind !== 'redundant';
    const color = resolved ? 'teal' : rejected ? 'red' : 'yellow';
    return (
        <Card
            padding="sm"
            mb="sm"
            withBorder
            style={{ borderColor: `var(--mantine-color-${color}-6)`, borderWidth: 2 }}
        >
            <Group justify="space-between" align="flex-start" wrap="nowrap" mb={4}>
                <Text size="sm" fw={600} c={color}>
                    {resolved ? t('conflict.resolvedTitle') : conflict.title}
                </Text>
                <ActionIcon variant="subtle" color="gray" size="sm" aria-label={t('conflict.close')} onClick={onClose}>
                    <IconX size={14} />
                </ActionIcon>
            </Group>
            {resolved ? (
                <Stack gap="xs">
                    <Text size="sm">{t('conflict.resolvedText', labels)}</Text>
                    <Button leftSection={<IconCheck size={14} />} onClick={onAddNow}>
                        {t('conflict.addNow', labels)}
                    </Button>
                </Stack>
            ) : (
                <Stack gap="xs">
                    <Text size="sm">{conflict.message}</Text>
                    {conflict.kind === 'redundant' && conflict.planned.edgeId && (
                        <Text size="xs" c="dimmed">{t('conflict.redundantAdded')}</Text>
                    )}
                    {conflict.notes.map((n, i) => (
                        <Text key={i} size="xs" c="dimmed">{n}</Text>
                    ))}
                    <Text size="xs" fw={600} c="dimmed" mt={4}>
                        {conflict.kind === 'redundant' ? t('conflict.suggestionsRedundant') : t('conflict.suggestionsFor', labels)}
                    </Text>
                    {conflict.suggestions.length === 0 ? (
                        <Text size="xs" c="dimmed">{t('conflict.noSuggestions')}</Text>
                    ) : (
                        <Stack gap={4}>
                            {/* Reihenfolge = Gewichtung der Zyklus-Analyse, ohne
                                „wahrscheinlich"-Abzeichen (2026-10-31). */}
                            {conflict.suggestions.map((s, i) => {
                                const reasons = s.kind === 'drop-edge' ? s.reasons : [];
                                const button = (
                                    <Button
                                        variant="default"
                                        justify="flex-start"
                                        fullWidth
                                        onClick={() => onSuggestion(s)}
                                    >
                                        {s.label}
                                    </Button>
                                );
                                return reasons.length > 0 ? (
                                    <Tooltip key={i} multiline w={320} label={reasons.join(' · ')}>
                                        {button}
                                    </Tooltip>
                                ) : (
                                    <div key={i}>{button}</div>
                                );
                            })}
                        </Stack>
                    )}
                    {conflict.kind !== 'redundant' && <Text size="xs" c="dimmed">{t('conflict.plannedLegend')}</Text>}
                </Stack>
            )}
        </Card>
    );
}
