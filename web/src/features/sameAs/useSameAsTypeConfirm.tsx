/**
 * RÜCKFRAGE BEI TYP/SUBTYP-ÄNDERUNG AN GLEICHGESETZTEN SUs (2026-10-31:
 * wurde der Typ oder Subtyp einer SE geändert, die mit anderen SEs
 * gleichgesetzt war, galt die Änderung nur für diese eine —
 * jetzt fragt ein Dialog nach Bestätigung).
 *
 * `request(suIds, apply)` weitet die SUs auf ihre Gleichsetzungs-Klassen
 * aus. Kommen dadurch WEITERE SUs dazu, öffnet sich ein Dialog, der sie
 * nennt; „Für alle übernehmen" ruft `apply(targets)` mit der ganzen Klasse,
 * „Abbrechen" ändert NICHTS (eine Klasse mit ungleichen Typen darf es nicht
 * geben). Ohne weitere Mitglieder läuft `apply` sofort. Genutzt vom
 * Relationen-Screen (Typ-Select, Subtyp) und vom Knoten-Menü des Graphen.
 */
import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppStore } from '../../state/hooks/redux';
import type { ID } from '../../state/types/domain';
import { sameAsClassOf } from '../../state/utils/sameAsClass';

interface Pending {
    /** Angeklickte SUs (Namen) und die durch die Klasse hinzukommenden. */
    requested: string[];
    others: string[];
    targets: ID[];
    apply: (targets: ID[]) => void;
}

export function useSameAsTypeConfirm(): {
    request: (suIds: ID[], apply: (targets: ID[]) => void) => void;
    modal: ReactNode;
} {
    const { t } = useTranslation('common');
    const store = useAppStore();
    const [pending, setPending] = useState<Pending | null>(null);

    const request = useCallback((suIds: ID[], apply: (targets: ID[]) => void) => {
        const state = store.getState();
        const targets = sameAsClassOf(state, suIds);
        const requestedSet = new Set(suIds);
        const extra = targets.filter(id => !requestedSet.has(id));
        if (extra.length === 0) {
            apply(targets);
            return;
        }
        const name = (id: ID) => state.su.byId[id]?.name ?? id;
        setPending({
            requested: [...requestedSet].map(name),
            others: extra.map(name),
            targets,
            apply,
        });
    }, [store]);

    const modal = (
        <Modal opened={pending !== null} onClose={() => setPending(null)} title={t('sameAsType.title')} centered>
            {pending && (
                <Stack gap="md">
                    <Text size="sm">
                        {t('sameAsType.text', { su: pending.requested.join(', '), others: pending.others.join(', ') })}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setPending(null)}>{t('cancel')}</Button>
                        <Button
                            onClick={() => {
                                const p = pending;
                                setPending(null);
                                p.apply(p.targets);
                            }}
                        >
                            {t('sameAsType.apply')}
                        </Button>
                    </Group>
                </Stack>
            )}
        </Modal>
    );

    return { request, modal };
}
