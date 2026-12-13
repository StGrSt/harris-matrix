import { useMemo } from 'react';

import { useAppSelector } from '../../state/hooks/redux';
import { selectEdges } from '../../state/slices/graphSlice';

/**
 * Gemeinsames der 2D-/3D-Reiter im Relationen-Screen (2026-11-10:
 * rechter Bereich mit den Reitern Minigraph / 2D / 3D; jüngere oder ältere
 * Relationen auch per Klick auf Geometrien wie in 2D und 3D).
 * Klick-Modus: anzeigen (Panel springt zur SU) | jüngere setzen | ältere setzen
 * — „jünger"/„älter" immer relativ zur gerade gezeigten SU.
 */
export type PickMode = 'show' | 'younger' | 'older';

/**
 * Was ein Klick auf eine Geometrie setzt. „contemporary"/„sameAs" gibt es nur
 * als festen Modus (2026-12-01: Reiter 2D/3D der Wähler „zeitgleich"/„gleich"
 * am SU-Panel) — dort ohne Rahmen-Werkzeug, je Klick eine SU.
 */
export type RelPickMode = 'younger' | 'older' | 'contemporary' | 'sameAs';

export const isClassPickMode = (m: PickMode | RelPickMode): m is 'contemporary' | 'sameAs' => m === 'contemporary' || m === 'sameAs';

export const EMPTY_CHAIN: ReadonlyMap<string, number> = new Map();

/** Direkt verbundene SUs der gezeigten SU: Kante zu ihr = jünger, Kante von ihr = älter. */
export function useRelatedSus(suId: string): ReadonlyMap<string, 'younger' | 'older'> {
    const edges = useAppSelector(selectEdges);
    return useMemo(() => {
        const m = new Map<string, 'younger' | 'older'>();
        for (const e of edges) {
            if (e.to === suId) m.set(e.from, 'younger');
            else if (e.from === suId) m.set(e.to, 'older');
        }
        return m;
    }, [edges, suId]);
}
