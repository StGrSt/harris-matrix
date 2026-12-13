import type { AppDispatch, RootState } from '../store';
import type { ID } from '../types/domain';
import { removeEdge } from '../slices/graphSlice';
import { removeContemporaryMember } from '../slices/contemporarySlice';
import { removeGroupPhaseMember, removeMember } from '../slices/groupSlice';
import { addPeriodMembers, removePeriodMember } from '../slices/periodSlice';
import { addSameAsPair } from '../slices/sameAsSlice';
import { updateSu } from '../slices/suSlice';
import { canAddSameAsPair, type SameAsValidationResult } from '../utils/sameAs';
import { contemporaryClassOf } from '../utils/contemporary';
import { buildPeriodChronology } from '../utils/periodTree';
import { newSameAsPeriodConflicts, type SameAsPeriodInput } from '../utils/sameAsPeriods';
import { groupPhaseConflictOf } from './groupPhaseThunks';

type SameAsCheck =
    | SameAsValidationResult
    | { valid: false; reason: 'group-phase'; message: string; path?: undefined }
    /** 2026-10-08: die gewählte Übernahme widerspräche den Relationen der vereinten Einheit. */
    | { valid: false; reason: 'same-as-period'; message: string; path?: undefined };

/**
 * Prüfung einer Gleichsetzung OHNE Änderung: a/b identisch, schon in
 * derselben Klasse, chronologisch verbunden (eine SU kann nicht jünger/älter
 * als sie selbst sein) oder Widerspruch zur GRUPPENPHASEN-Folge
 * (`reason: 'group-phase'`, seit 2026-10-02).
 */
export const checkSameAsPair =
    (a: ID, b: ID) =>
    (_dispatch: AppDispatch, getState: () => RootState): SameAsCheck => {
        const state = getState();
        const edges = state.graph.edgeIds.map(id => state.graph.edgesById[id]);
        const result = canAddSameAsPair(state.sameAs.pairs, edges, a, b);
        if (!result.valid) return result;
        const conflict = groupPhaseConflictOf(state, { addSameAs: [{ a, b }] });
        if (conflict) return { valid: false, reason: 'group-phase', message: conflict.message };
        return result;
    };

/**
 * Validierte Gleichsetzung OHNE Übernahme-Entscheidung (= alles bleibt,
 * die Klasse vereint die Attribute beider Seiten). Gibt das
 * Validierungsergebnis zurück, damit die UI den Grund (inkl. Pfad) zeigt.
 */
export const safeAddSameAsPair =
    (a: ID, b: ID) =>
    (dispatch: AppDispatch): SameAsCheck => {
        const result = dispatch(checkSameAsPair(a, b));
        if (!result.valid) return result;
        const periodConflict = dispatch(previewSameAsTakeoverConflict(a, b, 'merge'));
        if (periodConflict) return { valid: false, reason: 'same-as-period', message: periodConflict };
        dispatch(addSameAsPair({ a, b }));
        return result;
    };

/**
 * Graph-Beschriftung einer Gleichsetzungs-Klasse (2026-10-08): `primaryId`
 * = nur diese SU, null = alle mit „=". Setzt `SU.sameAsLabel` an genau einem
 * Mitglied (bzw. keinem).
 */
export const setSameAsGraphLabel =
    (memberIds: ID[], primaryId: ID | null) =>
    (dispatch: AppDispatch, getState: () => RootState) => {
        const state = getState();
        for (const id of memberIds) {
            const su = state.su.byId[id];
            if (!su) continue;
            const want = id === primaryId ? true : undefined;
            if ((su.sameAsLabel ?? undefined) !== want) dispatch(updateSu({ id, changes: { sameAsLabel: want } }));
        }
    };

// ─── Übernahme beim Gleichsetzen (2026-10-08) ───────────────────────
//
// Beim Gleichsetzen fragt ein Dialog, welche Relationen und Zuordnungen
// übernommen werden: die von Knoten A, die von B oder beide
// zusammengeführt.
//
// Eine SEITE ist die bisherige Gleichsetzungs-Klasse von a bzw. b (ist a
// schon gleichgesetzt, gehören seine Partner dazu). MEHRWERTIGES
// (Relationen, Zeitgleichheiten, Gruppen, Gruppenphasen) wird bei „A" bzw.
// „B" auf der anderen Seite gelöscht, beim Zusammenführen vereinigt.
// EINWERTIGES (Periode, Typ + Subtyp, beide Schranken) gilt danach für die
// ganze Klasse: bei „A"/„B" der Wert dieser Seite, beim Zusammenführen der
// einzige vorhandene Wert, bei Widerspruch der gewählte.

export type SameAsTakeoverMode = 'a' | 'b' | 'merge';
export type SameAsSingleField = 'period' | 'type' | 'younger' | 'older';

export interface SameAsSideSummary {
    /** Mitglieder der Seite (die SU selbst + ihre bisherigen Gleichgesetzten). */
    members: ID[];
    edges: number;
    contemporaries: number;
    groupIds: ID[];
    groupPhaseIds: ID[];
    /** Einwertige Felder als vergleichbarer Schlüssel + Anzeige-Text. */
    single: Record<SameAsSingleField, { key: string; label: string } | null>;
}

export interface SameAsTakeoverPlan {
    a: SameAsSideSummary;
    b: SameAsSideSummary;
    /** Einwertige Felder, die auf beiden Seiten verschieden gesetzt sind. */
    conflicts: SameAsSingleField[];
}

function sameAsClassOf(state: RootState, id: ID): ID[] {
    // Zeitgleich- und Gleichsetzungs-Paare sind strukturgleich.
    return contemporaryClassOf(state.sameAs.pairs, id);
}

function summarizeSide(state: RootState, start: ID): SameAsSideSummary {
    const members = sameAsClassOf(state, start);
    const set = new Set(members);
    const edges = state.graph.edgeIds
        .map(id => state.graph.edgesById[id])
        .filter(e => set.has(e.from) || set.has(e.to)).length;
    const partners = new Set<ID>();
    for (const p of state.contemporary.pairs) {
        if (set.has(p.a) && !set.has(p.b)) partners.add(p.b);
        if (set.has(p.b) && !set.has(p.a)) partners.add(p.a);
    }
    const groupIds = state.group.allIds.filter(gid => state.group.byId[gid].members.some(m => set.has(m)));
    const groupPhaseIds = state.group.phaseIds.filter(pid => state.group.phasesById[pid].members.some(m => set.has(m)));
    const sus = members.map(id => state.su.byId[id]).filter(Boolean);
    const pName = (pid: ID) => state.period.byId[pid]?.name ?? pid;
    const periodId = state.period.allIds.find(pid => state.period.byId[pid].members.some(m => set.has(m)));
    const typed = sus.find(s => s.type && s.type !== 'other');
    const young = sus.find(s => s.youngerOrEqualPeriodId);
    const old = sus.find(s => s.olderOrEqualPeriodId);
    return {
        members,
        edges,
        contemporaries: partners.size,
        groupIds,
        groupPhaseIds,
        single: {
            period: periodId ? { key: periodId, label: pName(periodId) } : null,
            type: typed
                ? {
                      key: `${typed.type}|${typed.subtype ?? ''}`,
                      label: typed.subtype ? `${typed.type} / ${typed.subtype}` : typed.type!,
                  }
                : null,
            younger: young
                ? {
                      key: `${young.youngerOrEqualPeriodId}|${young.youngerBoundStrict ? 1 : 0}`,
                      label: `${young.youngerBoundStrict ? '<' : '≤'} ${pName(young.youngerOrEqualPeriodId!)}`,
                  }
                : null,
            older: old
                ? {
                      key: `${old.olderOrEqualPeriodId}|${old.olderBoundStrict ? 1 : 0}`,
                      label: `${old.olderBoundStrict ? '>' : '≥'} ${pName(old.olderOrEqualPeriodId!)}`,
                  }
                : null,
        },
    };
}

/** Übersicht beider Seiten für den Übernahme-Dialog (ändert nichts). */
export const planSameAsTakeover =
    (a: ID, b: ID) =>
    (_dispatch: AppDispatch, getState: () => RootState): SameAsTakeoverPlan => {
        const state = getState();
        const sa = summarizeSide(state, a);
        const sb = summarizeSide(state, b);
        const conflicts = (['period', 'type', 'younger', 'older'] as const).filter(f => {
            const x = sa.single[f], y = sb.single[f];
            return !!x && !!y && x.key !== y.key;
        });
        return { a: sa, b: sb, conflicts };
    };

/** Hat eine Seite überhaupt etwas, worüber zu entscheiden wäre? */
export function sideHasContent(s: SameAsSideSummary): boolean {
    return s.edges > 0 || s.contemporaries > 0 || s.groupIds.length > 0 || s.groupPhaseIds.length > 0
        || Object.values(s.single).some(v => v !== null);
}

/**
 * Datierung der vereinten Einheit vorab prüfen (2026-10-08: in der
 * App abfangen, melden und einen Lösungsvorschlag machen): Stand NACH der
 * gewählten Übernahme hypothetisch bauen und gegen die Relationen BEIDER
 * Seiten prüfen. Klartext des ersten neuen Widerspruchs oder null.
 */
export const previewSameAsTakeoverConflict =
    (
        a: ID,
        b: ID,
        mode: SameAsTakeoverMode,
        choice: Partial<Record<SameAsSingleField, 'a' | 'b'>> = {},
    ) =>
    (dispatch: AppDispatch, getState: () => RootState): string | null => {
        const state = getState();
        if (state.period.allIds.length === 0) return null;
        const plan = dispatch(planSameAsTakeover(a, b));
        const side = { a: plan.a, b: plan.b };
        const periods = state.period.allIds.map(id => state.period.byId[id]).filter(Boolean);
        const chrono = buildPeriodChronology(periods, state.period.allIds);
        const sus = state.su.allIds.map(id => state.su.byId[id]);
        const edges = state.graph.edgeIds.map(id => state.graph.edgesById[id]);
        const before: SameAsPeriodInput = { sus, edges, periods, sameAs: state.sameAs.pairs, contemporary: state.contemporary.pairs, chrono };

        const all = new Set([...plan.a.members, ...plan.b.members]);
        const winnerOf = (f: SameAsSingleField): 'a' | 'b' | null => {
            if (mode !== 'merge') return mode;
            if (plan.conflicts.includes(f)) return choice[f] ?? 'a';
            return plan.a.single[f] ? 'a' : plan.b.single[f] ? 'b' : null;
        };
        const loser = mode === 'merge' ? null : new Set(side[mode === 'a' ? 'b' : 'a'].members);
        const wp = winnerOf('period');
        const target = wp ? side[wp].single.period?.key : undefined;
        const boundSrc = (f: 'younger' | 'older') => {
            const w = winnerOf(f);
            if (!w) return undefined;
            return side[w].members.map(id => state.su.byId[id]).find(s =>
                s && (f === 'younger' ? s.youngerOrEqualPeriodId : s.olderOrEqualPeriodId));
        };
        const sy = boundSrc('younger');
        const so = boundSrc('older');
        const after: SameAsPeriodInput = {
            ...before,
            edges: loser ? edges.filter(e => !loser.has(e.from) && !loser.has(e.to)) : edges,
            periods: periods.map(p => {
                const members = p.members.filter(m => !all.has(m));
                return p.id === target ? { ...p, members: [...members, ...all] } : { ...p, members };
            }),
            sus: sus.map(s => all.has(s.id)
                ? {
                      ...s,
                      youngerOrEqualPeriodId: sy?.youngerOrEqualPeriodId,
                      youngerBoundStrict: sy?.youngerBoundStrict,
                      olderOrEqualPeriodId: so?.olderOrEqualPeriodId,
                      olderBoundStrict: so?.olderBoundStrict,
                  }
                : s),
            sameAs: [...state.sameAs.pairs, { id: '__preview', a, b }],
        };
        const fresh = newSameAsPeriodConflicts(before, after);
        return fresh.length > 0 ? fresh[0].message : null;
    };

/**
 * Gleichsetzung MIT Übernahme-Entscheidung. Erst die Prüfung (wie
 * `safeAddSameAsPair`), dann die Übernahme, dann das Paar — alles in EINEM
 * Task, also EIN Undo-Schritt.
 */
export const addSameAsPairWithTakeover =
    (
        a: ID,
        b: ID,
        mode: SameAsTakeoverMode,
        /** Nur bei 'merge': Gewinner je widersprüchlichem einwertigem Feld. */
        choice: Partial<Record<SameAsSingleField, 'a' | 'b'>> = {},
    ) =>
    (dispatch: AppDispatch, getState: () => RootState): SameAsCheck => {
        const check = dispatch(checkSameAsPair(a, b));
        if (!check.valid) return check;
        const periodConflict = dispatch(previewSameAsTakeoverConflict(a, b, mode, choice));
        if (periodConflict) return { valid: false, reason: 'same-as-period', message: periodConflict };
        const state = getState();
        const plan = dispatch(planSameAsTakeover(a, b));
        const side = { a: plan.a, b: plan.b };

        // 1) Mehrwertiges der verworfenen Seite löschen.
        if (mode !== 'merge') {
            const loser = side[mode === 'a' ? 'b' : 'a'];
            const set = new Set(loser.members);
            for (const id of state.graph.edgeIds) {
                const e = state.graph.edgesById[id];
                if (set.has(e.from) || set.has(e.to)) dispatch(removeEdge(id));
            }
            for (const m of loser.members) dispatch(removeContemporaryMember(m));
            for (const gid of loser.groupIds) {
                for (const m of loser.members) dispatch(removeMember({ groupId: gid, suId: m }));
            }
            for (const pid of loser.groupPhaseIds) {
                for (const m of loser.members) dispatch(removeGroupPhaseMember({ phaseId: pid, suId: m }));
            }
        }

        // 2) Einwertiges: Gewinner je Feld bestimmen und auf die ganze Klasse legen.
        const all = [...plan.a.members, ...plan.b.members];
        const winnerOf = (f: SameAsSingleField): 'a' | 'b' | null => {
            if (mode !== 'merge') return mode;
            if (plan.conflicts.includes(f)) return choice[f] ?? 'a';
            return plan.a.single[f] ? 'a' : plan.b.single[f] ? 'b' : null;
        };
        const winnerSu = (s: 'a' | 'b', pick: (id: ID) => boolean) =>
            side[s].members.map(id => getState().su.byId[id]).find(su => su && pick(su.id));

        // Periode
        {
            const w = winnerOf('period');
            const target = w ? side[w].single.period?.key : undefined;
            const cur = getState();
            for (const pid of cur.period.allIds) {
                for (const m of all) {
                    if (pid !== target && cur.period.byId[pid].members.includes(m)) {
                        dispatch(removePeriodMember({ periodId: pid, suId: m }));
                    }
                }
            }
            if (target) {
                const missing = all.filter(m => !getState().period.byId[target].members.includes(m));
                if (missing.length > 0) dispatch(addPeriodMembers({ periodId: target, suIds: missing }));
            }
        }
        // Typ + Subtyp
        {
            const w = winnerOf('type');
            const src = w ? winnerSu(w, id => { const t = getState().su.byId[id]?.type; return !!t && t !== 'other'; }) : undefined;
            for (const m of all) {
                dispatch(updateSu({ id: m, changes: { type: src?.type, subtype: src?.subtype } }));
            }
        }
        // Schranken
        {
            const wy = winnerOf('younger');
            const sy = wy ? winnerSu(wy, id => !!getState().su.byId[id]?.youngerOrEqualPeriodId) : undefined;
            const wo = winnerOf('older');
            const so = wo ? winnerSu(wo, id => !!getState().su.byId[id]?.olderOrEqualPeriodId) : undefined;
            for (const m of all) {
                dispatch(updateSu({
                    id: m,
                    changes: {
                        youngerOrEqualPeriodId: sy?.youngerOrEqualPeriodId,
                        youngerBoundStrict: sy?.youngerBoundStrict,
                        olderOrEqualPeriodId: so?.olderOrEqualPeriodId,
                        olderBoundStrict: so?.olderBoundStrict,
                    },
                }));
            }
        }

        // 3) Das Paar selbst.
        dispatch(addSameAsPair({ a, b }));
        return check;
    };
