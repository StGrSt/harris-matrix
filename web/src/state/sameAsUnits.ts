/**
 * GLEICHSETZUNGS-KLASSE = EINHEIT IM STORE (2026-11-19, nach wiederholten
 * Fehlern bei Gleichsetzungen).
 *
 * Befund (Durchsicht aller Leser): Typ/Subtyp und Merkmale wurden schon für
 * die ganze Klasse geschrieben, Gruppen-, Perioden- und Gruppenphasen-
 * Zuordnungen aber nur an EINE SU — und ~20 Leser (Exporte, Editoren, Karte,
 * Klick auf Rahmen/Band im Graphen, Zähler) lasen sie je SU. Statt jeden
 * Leser klassen-bewusst zu machen, gilt die Regel jetzt an EINER Stelle, als
 * Hülle um den Root-Reducer:
 *
 *  1. ZUORDNEN/ENTFERNEN gilt für die ganze Klasse: `group/addMember(s)`,
 *     `group/removeMember`, `period/addPeriodMember(s)`,
 *     `period/removePeriodMember`, `group/addGroupPhaseMembers`,
 *     `group/removeGroupPhaseMember` werden auf alle Mitglieder erweitert
 *     (vor dem eigentlichen Reducer).
 *  2. ANGLEICHEN nach Gleichsetzen, Laden, Ersetzen und Rehydrieren: hat eine
 *     Klasse für Gruppe, Periode, Gruppenphase, Typ/Subtyp oder ein Merkmal
 *     genau EINEN Wert unter ihren Mitgliedern, bekommen die Mitglieder ohne
 *     Angabe diesen Wert. WIDERSPRECHEN sich Mitglieder, wird NICHTS geändert
 *     (das melden die vorhandenen Prüfungen, z. B. Datierung über
 *     Gleichsetzung).
 *
 * Nur SUs, die es im Store gibt (beim Projektwechsel kommen die Slices
 * nacheinander — alte Paare dürfen keine fremden Ids in neue Gruppen tragen).
 * Schranken (`…OrEqualPeriodId`) werden nicht angeglichen: Adapter und
 * SU-Panel nehmen ohnehin die engste Schranke der Klasse.
 */
import { createNextState, type Reducer, type UnknownAction } from '@reduxjs/toolkit';

import type { AttributeValue, ID, SameAsPair } from './types/domain';
import { buildSameAsRep } from './utils/sameAs';

/* eslint-disable @typescript-eslint/no-explicit-any -- arbeitet auf dem
   zusammengesetzten Root-Zustand, dessen Typ erst in storeCore entsteht */

const NORMALIZE_ON = new Set([
    'sameAs/addSameAsPair',
    'sameAs/replaceAllSameAs',
    'su/replaceAllSus',
    'group/replaceAllGroups',
    'group/replaceAllGroupPhases',
    'period/replaceAllPeriods',
    'attribute/replaceAllAttributes',
    'persist/REHYDRATE',
]);

/** Klassen (nur existierende SUs, nur ≥ 2 Mitglieder): SU → Mitgliederliste. */
function classesOf(state: any): Map<ID, ID[]> | null {
    const pairs: SameAsPair[] = state?.sameAs?.pairs ?? [];
    if (pairs.length === 0) return null;
    const exists = (id: ID) => !!state?.su?.byId?.[id];
    const rep = buildSameAsRep(pairs.filter(p => exists(p.a) && exists(p.b)));
    if (rep.size === 0) return null;
    const byRep = new Map<ID, ID[]>();
    for (const [su, r] of rep) {
        const list = byRep.get(r);
        if (list) list.push(su);
        else byRep.set(r, [su]);
    }
    const out = new Map<ID, ID[]>();
    for (const members of byRep.values()) {
        if (members.length < 2) continue;
        for (const m of members) out.set(m, members);
    }
    return out.size > 0 ? out : null;
}

const expand = (ids: readonly ID[], cls: Map<ID, ID[]>): ID[] => {
    const out = new Set<ID>();
    for (const id of ids) for (const m of cls.get(id) ?? [id]) out.add(m);
    return [...out];
};

/** Mitglieds-Aktionen auf die ganze Klasse erweitern; null = unverändert. */
function expandAction(state: any, action: UnknownAction): UnknownAction[] | null {
    const p = action.payload as any;
    switch (action.type) {
        case 'group/addMember':
        case 'group/addMembers':
        case 'period/addPeriodMember':
        case 'period/addPeriodMembers':
        case 'group/addGroupPhaseMembers':
        case 'group/removeMember':
        case 'period/removePeriodMember':
        case 'group/removeGroupPhaseMember':
            break;
        default:
            return null;
    }
    const cls = classesOf(state);
    if (!cls) return null;
    switch (action.type) {
        case 'group/addMember':
            return cls.has(p.suId) ? [{ type: 'group/addMembers', payload: { groupId: p.groupId, suIds: expand([p.suId], cls) } }] : null;
        case 'group/addMembers':
            return [{ ...action, payload: { ...p, suIds: expand(p.suIds, cls) } }];
        case 'period/addPeriodMember':
            return cls.has(p.suId) ? [{ type: 'period/addPeriodMembers', payload: { periodId: p.periodId, suIds: expand([p.suId], cls) } }] : null;
        case 'period/addPeriodMembers':
            return [{ ...action, payload: { ...p, suIds: expand(p.suIds, cls) } }];
        case 'group/addGroupPhaseMembers':
            return [{ ...action, payload: { ...p, suIds: expand(p.suIds, cls) } }];
        case 'group/removeMember':
            return (cls.get(p.suId) ?? [p.suId]).map(m => ({ ...action, payload: { ...p, suId: m } }));
        case 'period/removePeriodMember':
            return (cls.get(p.suId) ?? [p.suId]).map(m => ({ ...action, payload: { ...p, suId: m } }));
        case 'group/removeGroupPhaseMember':
            return (cls.get(p.suId) ?? [p.suId]).map(m => ({ ...action, payload: { ...p, suId: m } }));
    }
    return null;
}

/** Eindeutige Angaben einer Klasse auf ihre Mitglieder ohne Angabe verteilen. */
function normalize(state: any): any {
    const cls = classesOf(state);
    if (!cls) return state;
    const classes = new Set(cls.values());
    return createNextState(state, (draft: any) => {
        // Gruppen (Single-Group: je SU höchstens eine).
        const groupOf = new Map<ID, ID>();
        for (const gid of draft.group?.allIds ?? []) for (const m of draft.group.byId[gid].members) if (!groupOf.has(m)) groupOf.set(m, gid);
        // Perioden (je SU höchstens eine).
        const periodOf = new Map<ID, ID>();
        for (const pid of draft.period?.allIds ?? []) for (const m of draft.period.byId[pid].members) if (!periodOf.has(m)) periodOf.set(m, pid);
        // Gruppenphasen (je SU höchstens eine).
        const phaseOf = new Map<ID, ID>();
        for (const pid of draft.group?.phaseIds ?? []) for (const m of draft.group.phasesById[pid].members) if (!phaseOf.has(m)) phaseOf.set(m, pid);

        const unique = <T>(members: ID[], get: (id: ID) => T | undefined, key: (v: T) => string = v => String(v)): T | undefined => {
            let found: T | undefined;
            let k: string | undefined;
            for (const m of members) {
                const v = get(m);
                if (v === undefined) continue;
                const kv = key(v);
                if (k === undefined) { found = v; k = kv; } else if (k !== kv) return undefined; // Widerspruch
            }
            return found;
        };

        for (const members of classes) {
            const g = unique(members, id => groupOf.get(id));
            if (g) for (const m of members) if (!groupOf.has(m)) { draft.group.byId[g].members.push(m); groupOf.set(m, g); }
            const per = unique(members, id => periodOf.get(id));
            if (per) for (const m of members) if (!periodOf.has(m)) { draft.period.byId[per].members.push(m); periodOf.set(m, per); }
            const ph = unique(members, id => phaseOf.get(id));
            if (ph) {
                const gid = draft.group.phasesById[ph].groupId;
                for (const m of members) if (!phaseOf.has(m) && groupOf.get(m) === gid) { draft.group.phasesById[ph].members.push(m); phaseOf.set(m, ph); }
            }
            // Typ/Subtyp: „ohne Typ" = leer oder Altwert 'other'.
            const typed = (id: ID) => {
                const su = draft.su.byId[id];
                return su && su.type && su.type !== 'other' ? { type: su.type as string, subtype: su.subtype as string | undefined } : undefined;
            };
            const t = unique(members, typed, v => `${v.type}\u0000${v.subtype ?? ''}`);
            if (t) for (const m of members) if (!typed(m)) { draft.su.byId[m].type = t.type; if (t.subtype) draft.su.byId[m].subtype = t.subtype; }
            // Merkmale je Definition.
            const values = draft.attribute?.values;
            if (values) {
                const defIds = new Set<ID>();
                for (const m of members) for (const d of Object.keys(values[m] ?? {})) defIds.add(d);
                for (const d of defIds) {
                    const v = unique<AttributeValue>(members, id => values[id]?.[d], x => JSON.stringify(x));
                    if (v === undefined) continue;
                    for (const m of members) {
                        if (values[m]?.[d] !== undefined) continue;
                        values[m] ??= {};
                        values[m][d] = v;
                    }
                }
            }
        }
    });
}

export function withSameAsUnits<S>(reducer: Reducer<S>): Reducer<S> {
    // Nach dem Rehydrieren mischt redux-persist die gespeicherten Daten erst
    // NACH dem inneren Reducer ein — angeglichen wird darum bei der nächsten
    // Aktion (dann liegt der geladene Arbeitsstand vor).
    let pendingAfterRehydrate = false;
    return ((state: S | undefined, action: UnknownAction) => {
        const expanded = state === undefined ? null : expandAction(state, action);
        let next = expanded ? expanded.reduce<S>((s, a) => reducer(s, a), state as S) : reducer(state, action);
        if (action.type === 'persist/REHYDRATE') pendingAfterRehydrate = true;
        else if (pendingAfterRehydrate) { pendingAfterRehydrate = false; next = normalize(next) as S; }
        if (NORMALIZE_ON.has(action.type)) next = normalize(next) as S;
        return next;
    }) as Reducer<S>;
}
