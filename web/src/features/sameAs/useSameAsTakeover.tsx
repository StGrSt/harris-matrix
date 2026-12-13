import { notifications } from '@mantine/notifications';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAllSus } from '../../state/slices/suSlice';
import {
    addSameAsPairWithTakeover,
    checkSameAsPair,
    planSameAsTakeover,
    sideHasContent,
} from '../../state/thunks/sameAsThunks';
import type { ID } from '../../state/types/domain';
import { SameAsTakeoverModal, type SameAsRequest } from './SameAsTakeoverModal';

/**
 * Ablauf für Aufrufer: `request(a, b)` bzw. `requestMany(anchor, ids)` prüft
 * jedes Paar; ungültig → Meldung, beide Seiten leer → sofort gleichsetzen,
 * sonst Dialog. Mehrere SUs werden NACHEINANDER an die Klasse von `anchor`
 * gehängt (je ein Dialog); Abbrechen beendet die ganze Folge.
 */
export function useSameAsTakeover() {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);
    const [pending, setPending] = useState<SameAsRequest | null>(null);
    const queue = useRef<{ anchor: ID; rest: ID[] } | null>(null);
    const nameOf = (id: ID) => sus.find(s => s.id === id)?.name ?? id;

    /** Nächstes Paar der Folge; läuft weiter, solange keins einen Dialog braucht. */
    function next() {
        for (;;) {
            const q = queue.current;
            if (!q || q.rest.length === 0) {
                queue.current = null;
                return;
            }
            const b = q.rest.shift()!;
            const a = q.anchor;
            const check = dispatch(checkSameAsPair(a, b));
            if (!check.valid) {
                const path = check.path?.map(nameOf).join(' → ');
                notifications.show({
                    color: 'red',
                    title: t('takeover.notPossible'),
                    message:
                        check.reason === 'group-phase' ? check.message
                        : check.reason === 'duplicate' ? t('takeover.duplicate', { a: nameOf(a), b: nameOf(b) })
                        : check.reason === 'self' ? t('takeover.self')
                        : t('takeover.connected', { a: nameOf(a), b: nameOf(b), path }),
                });
                continue;
            }
            const plan = dispatch(planSameAsTakeover(a, b));
            if (!sideHasContent(plan.a) && !sideHasContent(plan.b)) {
                const res = dispatch(addSameAsPairWithTakeover(a, b, 'merge'));
                if (!res.valid && 'message' in res && res.message) {
                    notifications.show({ color: 'red', title: t('takeover.notPossible'), message: res.message });
                }
                continue;
            }
            setPending({ a, b, plan });
            return;
        }
    }

    function requestMany(anchor: ID, ids: ID[]) {
        queue.current = { anchor, rest: [...ids] };
        next();
    }
    const request = (a: ID, b: ID) => requestMany(a, [b]);

    const modal = (
        <SameAsTakeoverModal
            request={pending}
            nameOf={nameOf}
            onCancel={() => {
                queue.current = null;
                setPending(null);
            }}
            onApply={(mode, choice) => {
                if (!pending) return;
                const res = dispatch(addSameAsPairWithTakeover(pending.a, pending.b, mode, choice));
                if (!res.valid) {
                    notifications.show({
                        color: 'red',
                        title: t('takeover.notPossible'),
                        message: 'message' in res && res.message ? res.message : t('takeover.dataChanged'),
                    });
                }
                setPending(null);
                next();
            }}
        />
    );
    /** open: der Übernahme-Dialog steht gerade (Aufrufer schließen dann ihren Wähler). */
    return { request, requestMany, modal, open: pending !== null };
}
