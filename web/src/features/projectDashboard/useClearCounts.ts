import { useMemo } from 'react';

import { useAppSelector } from '../../state/hooks/redux';
import { selectAttributeDefs, selectAttributeValues } from '../../state/slices/attributeSlice';
import { selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAllGroupPhases, selectAllGroups } from '../../state/slices/groupSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { selectAllSuTypes } from '../../state/slices/suTypeSlice';

export const CLEAR_MODE_KEYS = ['periods', 'groups', 'types', 'attributes'] as const;

/** „Struktur löschen": was es je Bereich zu löschen gibt — Zuordnungen zu SUs und Bestand. */
export function useClearCounts() {
    const sus = useAppSelector(selectAllSus);
    const edges = useAppSelector(selectEdges);
    const contemporary = useAppSelector(selectContemporaryPairs);
    const sameAs = useAppSelector(selectSameAsPairs);
    const periods = useAppSelector(selectAllPeriods);
    const groups = useAppSelector(selectAllGroups);
    const groupPhases = useAppSelector(selectAllGroupPhases);
    const types = useAppSelector(selectAllSuTypes);
    const attributeDefs = useAppSelector(selectAttributeDefs);
    const attributeValues = useAppSelector(selectAttributeValues);
    return useMemo(() => {
        const members = (list: { members: string[] }[]) => list.reduce((n, x) => n + x.members.length, 0);
        const counts = {
            relations: edges.length,
            contemporary: contemporary.length,
            sameAs: sameAs.length,
            periods: { assignments: members(periods), all: periods.length },
            groups: { assignments: members(groups) + members(groupPhases), all: groups.length },
            types: { assignments: sus.filter(s => s.type !== undefined || s.subtype !== undefined).length, all: types.length },
            attributes: {
                assignments: Object.values(attributeValues).reduce((n, v) => n + Object.keys(v).length, 0),
                all: attributeDefs.length,
            },
        };
        const total = counts.relations + counts.contemporary + counts.sameAs
            + CLEAR_MODE_KEYS.reduce((n, k) => n + counts[k].assignments + counts[k].all, 0);
        return { ...counts, total };
    }, [sus, edges, contemporary, sameAs, periods, groups, groupPhases, types, attributeDefs, attributeValues]);
}
