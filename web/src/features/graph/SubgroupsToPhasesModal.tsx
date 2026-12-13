import { Alert, Box, Button, ColorSwatch, Group, Modal, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';

import type { SubgroupConversionPlan } from '../../state/thunks/groupPhaseThunks';

/**
 * ANGEBOT NACH DEM EINHÄNGEN GANZER GRUPPEN (2026-11-08): werden mehrere
 * Gruppen im Graph gewählt und einer neuen oder bestehenden
 * Muttergruppe zugewiesen, fragt der Dialog, ob sie zu Gruppenphasen
 * umgewandelt werden sollen (mit Validierung). Die Gruppen sind in diesem Moment bereits
 * Untergruppen der Mutter; der Plan kommt aus `planSubgroupsToPhases` (nur
 * direkte Untergruppen ohne eigene Untergruppen/Gruppenphasen, Folge aus der
 * Stratigrafie, Gesamtprüfung). „Belassen" lässt alles, wie es ist.
 */

export interface PhaseOffer {
    parentId: string;
    parentName: string;
    groups: { id: string; name: string; color: string }[];
    plan: SubgroupConversionPlan;
}

export function SubgroupsToPhasesModal({ offer, onKeep, onConvert }: {
    offer: PhaseOffer | null;
    onKeep: () => void;
    onConvert: (offer: PhaseOffer) => void;
}) {
    const { t } = useTranslation(['graph', 'common']);
    const plan = offer?.plan;
    const convertible = !!plan && plan.ordered.length > 0 && !plan.conflict;
    const groupOf = (id: string) => offer?.groups.find(g => g.id === id);
    return (
        <Modal opened={offer !== null} onClose={onKeep} title={t('phaseOffer.title')} centered>
            {offer && plan && (
                <Stack gap="sm">
                    <Text size="sm">{t('phaseOffer.question', { count: offer.groups.length, parent: offer.parentName })}</Text>
                    {plan.ordered.length > 0 && (
                        <Box>
                            <Text size="xs" c="dimmed" fw={600}>{t('phaseOffer.order')}</Text>
                            <Stack gap={2} mt={2}>
                                {plan.ordered.map((o, i) => (
                                    <Group key={o.groupId} gap={6} wrap="nowrap">
                                        <Text size="xs" c="dimmed" w={16}>{i + 1}.</Text>
                                        <ColorSwatch color={groupOf(o.groupId)?.color ?? '#868e96'} size={10} />
                                        <Text size="sm">{o.name}</Text>
                                        <Text size="xs" c="dimmed">{t('phaseOffer.members', { count: o.suIds.length })}</Text>
                                    </Group>
                                ))}
                            </Stack>
                        </Box>
                    )}
                    {plan.rejected.length > 0 && (
                        <Box>
                            <Text size="xs" c="dimmed" fw={600}>{t('phaseOffer.rejected')}</Text>
                            <Stack gap={2} mt={2}>
                                {plan.rejected.map(r => (
                                    <Group key={r.groupId} gap={6} wrap="nowrap" align="flex-start">
                                        <ColorSwatch color={groupOf(r.groupId)?.color ?? '#868e96'} size={10} mt={4} />
                                        <Text size="sm">{groupOf(r.groupId)?.name ?? r.groupId}</Text>
                                        <Text size="xs" c="dimmed">{r.message}</Text>
                                    </Group>
                                ))}
                            </Stack>
                        </Box>
                    )}
                    {plan.conflict && (
                        <Alert variant="light" color="red" p="xs" title={t('phaseOffer.conflictTitle')}>
                            <Text size="xs">{plan.conflict}</Text>
                            <Text size="xs" c="dimmed" mt={4}>{t('phaseOffer.conflictHint')}</Text>
                        </Alert>
                    )}
                    <Group justify="flex-end">
                        <Button variant="default" onClick={onKeep}>{t('phaseOffer.keep')}</Button>
                        <Button disabled={!convertible} onClick={() => onConvert(offer)}>
                            {t('phaseOffer.convert', { count: plan.ordered.length })}
                        </Button>
                    </Group>
                </Stack>
            )}
        </Modal>
    );
}
