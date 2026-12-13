/**
 * GLOBAL GEWÄHLTE SU (2026-11-07: ein einziges, gemeinsames Suchfeld
 * wählt die SE für Relationen und Merkmale, und die Wahl gilt
 * global). Die Seiten „Relationen" und „Merkmale" zeigen dieselbe
 * SU; ein Wechsel auf der einen gilt auf der anderen. Modul-Singleton wie das
 * frühere `persistedCurrentSuId` des Relationen-Panels — überlebt den Unmount
 * (Tab-Wechsel) — plus `useSyncExternalStore`, damit beide Seiten live folgen.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useSearchParams } from 'react-router-dom';

import { useAppSelector } from '../../state/hooks/redux';
import { selectAllSus } from '../../state/slices/suSlice';
import type { ID, SU } from '../../state/types/domain';

let currentId: ID | null = null;
/** true, wenn der letzte Wechsel automatisch war (erste SU als Vorgabe, gelöschte
 *  SU ersetzt) — der Graph übernimmt solche Wechsel NICHT als Auswahl
 *  (2026-11-18: sonst war beim Öffnen des Graphs immer eine SU gewählt). */
let currentAuto = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function getCurrentSuId(): ID | null {
    return currentId;
}

export function isCurrentSuAuto(): boolean {
    return currentAuto;
}

export function setCurrentSuId(id: ID | null, auto = false): void {
    if (id === currentId) return;
    currentId = id;
    currentAuto = auto;
    for (const l of listeners) l();
}

export function useCurrentSuId(): ID | null {
    return useSyncExternalStore(subscribe, getCurrentSuId, getCurrentSuId);
}

export interface CurrentSu {
    currentSu: SU | null;
    currentSuId: ID | null;
    /** Index in `allSus` (-1 ohne SU). */
    currentIndex: number;
    allSus: SU[];
    setCurrentSuId: (id: ID | null) => void;
}

/**
 * Aufgelöste aktuelle SU mit klarer Priorität: Ziel-SU aus `?su=<id>` (Graph-
 * Kontextmenü, Karte, Gruppen/Perioden-Listen) → gespeicherte Wahl, sofern
 * sie noch existiert → erste SU. Der Query-Param wird einmalig konsumiert
 * und aufgeräumt, damit die Navigation danach frei läuft. Der Abgleich mit
 * dem Singleton passiert im Effekt (kein Schreiben während des Renders —
 * die andere Seite hört ebenfalls zu).
 */
export function useCurrentSu(): CurrentSu {
    const allSus = useAppSelector(selectAllSus);
    const stored = useCurrentSuId();
    const [searchParams, setSearchParams] = useSearchParams();
    const suFromQuery = searchParams.get('su');
    const queryTargetId =
        suFromQuery && allSus.some(s => s.id === suFromQuery) ? suFromQuery : null;

    let resolved: ID | null = stored;
    if (allSus.length === 0) {
        resolved = null;
    } else if (queryTargetId) {
        resolved = queryTargetId;
    } else if (!stored || !allSus.some(s => s.id === stored)) {
        resolved = allSus[0].id;
    }

    useEffect(() => {
        if (resolved !== stored) setCurrentSuId(resolved, resolved !== queryTargetId);
    }, [resolved, stored, queryTargetId]);

    useEffect(() => {
        if (!queryTargetId) return;
        setSearchParams(
            prev => {
                const next = new URLSearchParams(prev);
                next.delete('su');
                return next;
            },
            { replace: true },
        );
    }, [queryTargetId, setSearchParams]);

    const currentSu = allSus.find(s => s.id === resolved) ?? null;
    const currentIndex = allSus.findIndex(s => s.id === resolved);
    return { currentSu, currentSuId: resolved, currentIndex, allSus, setCurrentSuId: id => setCurrentSuId(id) };
}
