import { notifications } from '@mantine/notifications';
import { useCallback, useState } from 'react';

import { i18n } from '../../i18n';
import type { useEdgeValidation } from '../../state/hooks/useEdgeValidation';
import { invalidEdgeReason } from '../graph/edgeReason';
import type { RelationPlan } from '../graph/RelationConfirmModal';

/**
 * Ketten-Modus in 2D und 3D (2026-11-10: eine Folge „jünger als"
 * (erstes Glied das jüngste) oder umgekehrt entsteht durch aufeinanderfolgendes
 * Klicken auf verschiedene Geometrien — 13, 2, 55, 23 → 13→2→55→23, mit
 * Validierung). Die Seite löst Geometrie → SU auf und ruft `add(suId)`; hier
 * liegt der gemeinsame Zustand (Richtung + Glieder), die Prüfung beim Anfügen
 * (jedes neue Paar gegen Graph UND die schon angefügten Paare — `validateMany`
 * prüft kumulativ) und der Prüfplan für den `RelationConfirmModal`.
 */
export type ChainDirection = 'firstYounger' | 'firstOlder';

export interface ChainDraft {
    direction: ChainDirection;
    /** Glieder in Klick-Reihenfolge (keine Dubletten). */
    suIds: string[];
}

type ValidateMany = ReturnType<typeof useEdgeValidation>['validateMany'];

/** Aufeinanderfolgende Paare, from = jünger (wie `addEdge(from, to, 'earlierThan')`). */
export function chainPairs(d: ChainDraft): { from: string; to: string }[] {
    const pairs: { from: string; to: string }[] = [];
    for (let i = 0; i + 1 < d.suIds.length; i++) {
        const a = d.suIds[i], b = d.suIds[i + 1];
        pairs.push(d.direction === 'firstYounger' ? { from: a, to: b } : { from: b, to: a });
    }
    return pairs;
}

export function useChainDraft(validateMany: ValidateMany, nameOf: (suId: string) => string) {
    const [chain, setChain] = useState<ChainDraft | null>(null);

    /** Modus an (Richtung bleibt vom letzten Mal). */
    const start = useCallback(() => setChain(c => ({ direction: c?.direction ?? 'firstYounger', suIds: [] })), []);
    const cancel = useCallback(() => setChain(null), []);
    /** Glieder leeren, Modus bleibt (nach dem Anlegen oder Esc). */
    const clear = useCallback(() => setChain(c => (c ? { ...c, suIds: [] } : c)), []);
    const undo = useCallback(() => setChain(c => (c ? { ...c, suIds: c.suIds.slice(0, -1) } : c)), []);
    const setDirection = useCallback((direction: ChainDirection) => setChain(c => (c ? { ...c, direction } : c)), []);

    /** Glied anfügen; false = abgelehnt (keine SU, schon in der Kette, Relation unzulässig) — mit Hinweis. */
    const add = useCallback((suId: string | null): boolean => {
        if (!chain) return false;
        if (!suId) {
            notifications.show({ color: 'yellow', message: i18n.t('chains:pick.noSu') });
            return false;
        }
        if (chain.suIds.includes(suId)) {
            notifications.show({ color: 'yellow', message: i18n.t('chains:pick.duplicate', { name: nameOf(suId) }) });
            return false;
        }
        const next = { ...chain, suIds: [...chain.suIds, suId] };
        if (chain.suIds.length > 0) {
            const results = validateMany(chainPairs(next));
            const last = results[results.length - 1];
            if (!last.valid) {
                const pair = chainPairs(next)[results.length - 1];
                notifications.show({
                    color: 'red',
                    title: i18n.t('chains:pick.invalid', { from: nameOf(pair.from), to: nameOf(pair.to) }),
                    message: invalidEdgeReason(last),
                });
                return false;
            }
        }
        setChain(next);
        return true;
    }, [chain, validateMany, nameOf]);

    /** Prüfplan für den Bestätigungsdialog (wie ChainsPage.openPlan); null bei < 2 Gliedern. */
    const plan = useCallback((): RelationPlan | null => {
        if (!chain || chain.suIds.length < 2) return null;
        const pairs = chainPairs(chain);
        const results = validateMany(pairs);
        const next: RelationPlan = { rel: chain.direction === 'firstYounger' ? 'juenger' : 'aelter', planned: [], skipped: [] };
        results.forEach((res, i) => {
            const { from, to } = pairs[i];
            if (res.valid) next.planned.push({ fromId: from, fromName: nameOf(from), toId: to, toName: nameOf(to), redundant: res.redundant });
            else next.skipped.push({ fromName: nameOf(from), toName: nameOf(to), reason: invalidEdgeReason(res) });
        });
        return next;
    }, [chain, validateMany, nameOf]);

    return { chain, start, cancel, clear, undo, setDirection, add, plan };
}
