import { notifications } from '@mantine/notifications';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAllSus } from '../../state/slices/suSlice';
import { safeAddContemporaryPair, type SafeContemporaryResult } from '../../state/thunks/contemporaryThunks';
import type { ID } from '../../state/types/domain';
import { useContemporaryConflictNotify } from './contemporaryConflictNotify';
import { useSameAsTakeover } from './useSameAsTakeover';

type Invalid = Extract<SafeContemporaryResult, { valid: false }>;

/**
 * ZEITGLEICH / GLEICHSETZEN AUS DEN GEOMETRIE-ANSICHTEN (2D-Karte, 3D-Viewer;
 * 2026-11-08: Zeitgleich und Gleichsetzen sind in beiden Ansichten
 * möglich): `others` werden an die Klasse von `anchor` gehängt —
 * dieselben Regeln und Meldungen wie im Klassen-Editor
 * (`EquivalenceClassEditor.addToClass`): Gleichsetzen über den Übernahme-
 * Dialog (`useSameAsTakeover`, `modal` muss gerendert werden), Zeitgleich über
 * `safeAddContemporaryPair` mit Perioden-Konflikt-Meldung samt Maßnahmen.
 */
export function useAddToClass() {
    const { t } = useTranslation('structure');
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);
    const takeover = useSameAsTakeover();
    const notifyConflict = useContemporaryConflictNotify();
    const nameOf = (id: ID) => sus.find(s => s.id === id)?.name ?? id;

    function reasonText(r: Invalid): string {
        if (r.reason === 'group-phase') return r.message;
        if (r.reason === 'duplicate') return t('eq.reason.duplicateContemporary');
        if (r.reason === 'self') return t('eq.reason.self');
        if (r.reason === 'same-class') return t('eq.reason.sameClass');
        if (r.reason === 'period-conflict') return t('eq.reason.periodConflict');
        if (r.reason === 'chronological-path') {
            const path = r.path?.map(nameOf).join(' → ');
            return path ? t('eq.reason.chronologicalPath', { path }) : t('eq.reason.chronological');
        }
        return t('eq.reason.unknown');
    }

    /** Zeitgleich: Anzahl tatsächlich gesetzter Paare (Meldungen für Abgelehntes/Übernahmen kommen von hier). */
    function addContemporary(anchor: ID, others: ID[]): number {
        const failed: string[] = [];
        const propagated = new Set<ID>();
        let added = 0;
        for (const id of others) {
            const res = dispatch(safeAddContemporaryPair(anchor, id));
            if (res.valid) {
                added++;
                for (const p of res.propagate?.suIds ?? []) propagated.add(p);
                continue;
            }
            if (res.reason === 'period-conflict') {
                notifyConflict(res, anchor, id);
                continue;
            }
            failed.push(`${nameOf(id)}: ${reasonText(res)}`);
        }
        if (failed.length > 0) {
            notifications.show({ color: 'red', title: t('eq.contemporary.failTitle'), message: failed.join(' · '), autoClose: 10000 });
        }
        if (propagated.size > 0) {
            notifications.show({ color: 'teal', title: t('eq.periodTakenOver'), message: [...propagated].map(nameOf).join(', ') });
        }
        return added;
    }

    /** Gleichsetzen: nacheinander, je Paar ggf. Übernahme-Dialog (`modal`). */
    function addSameAs(anchor: ID, others: ID[]) {
        takeover.requestMany(anchor, others);
    }

    return { addContemporary, addSameAs, reasonText, modal: takeover.modal };
}
