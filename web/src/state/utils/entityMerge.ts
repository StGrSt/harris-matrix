import { i18n } from '../../i18n';
import type { Group, ID, Period, ProjectSnapshot, SuTypeDef } from '../types/domain';
import type { ImportFinding } from './importValidation';

/**
 * Gruppen/Perioden/Typen eines Import-KANDIDATEN in ein bestehendes Projekt
 * einplanen (2026-09-14: der projekt-interne Import liest
 * alles über Gruppen, Subgruppen, Phasen, Perioden und Typen ein).
 * Reines Modul — Plan + Findings, keine Mutation; die Übernahme macht
 * `applyEntityMergePlan` (mergeThunks.ts).
 *
 * IDENTITÄT über NAMEN (wie beim SU-Merge): eine Kandidaten-Gruppe/-Periode
 * mit gleichem Namen wie eine vorhandene (case-insensitiv) ist DIESELBE;
 * Phasen werden zuerst unter der aufgelösten Mutter-Periode gesucht,
 * Untergruppen unter der Mutter-Gruppe. Mehrdeutige Namen werden nie
 * geraten (→ NEU + Finding); pro Entität ein manueller Override.
 *
 * MITGLIEDER: nur SUs, die im Projekt noch KEINE Gruppe bzw. Periode haben
 * (bestehende Zuweisungen werden nicht umgehängt — das wäre eine
 * inhaltliche Entscheidung über Bestandsdaten). Die eigentliche Zuweisung
 * läuft beim Anwenden über `safeAddGroupMembers` (Lücken-Kaskade) und
 * `safeAddPeriodMembers` (Chronologie-Validierung, Zeitgleich-Propagation)
 * — dieselben Wege wie die Editoren.
 *
 * CHRONOLOGIE neuer Perioden: eine neue oberste Periode wird hinter die
 * letzte im Kandidaten VOR ihr aufgelöste vorhandene Periode gestellt
 * (bzw. vor die nächste nach ihr; ohne Anker ans Ende = älteste). Neue
 * Phasen hängen an ihrer (neuen oder vorhandenen) Mutter. Die endgültige
 * Reihenfolge lässt sich im Perioden-Editor nachziehen.
 */

export interface EntityResolution {
    candidateId: ID;
    name: string;
    /** Pfad-Label „Periode C / Phase C2" (Anzeige). */
    label: string;
    /** Aufgelöste vorhandene Entität — null = wird neu angelegt. */
    targetId: ID | null;
    targetName?: string;
    via: 'exact' | 'override' | 'new' | 'ambiguous';
    /** Kandidaten-Mutter (Untergruppe/Phase). */
    parentCandidateId?: ID;
}

export interface EntityMergePlan {
    groups: EntityResolution[];
    periods: EntityResolution[];
    /** Kandidaten-Gruppen-id → Store-SU-ids der zuzuweisenden Mitglieder. */
    groupMembers: Map<ID, ID[]>;
    periodMembers: Map<ID, ID[]>;
    /** Mitglieder, die im Projekt schon eine (andere) Gruppe/Periode haben — nicht umgehängt. */
    skippedGroupMembers: number;
    skippedPeriodMembers: number;
    /** Kandidaten-Perioden-ids der obersten Ebene in Kandidaten-Chronologie. */
    periodRoots: ID[];
    /** Kandidaten-Perioden-id → Kinder (Kandidaten-ids) in Chronologie. */
    periodChildren: Map<ID, ID[]>;
    groupChildren: Map<ID, ID[]>;
    /** Typen/Subtypen, die im Typen-Menü fehlen. */
    newTypes: { name: string; shape?: SuTypeDef['shape']; color?: string }[];
    newSubtypes: { typeName: string; name: string; shape?: SuTypeDef['shape']; color?: string }[];
    findings: ImportFinding[];
}

export interface EntityMergeOptions {
    groupOverrides?: Map<ID, ID | 'new'>;
    periodOverrides?: Map<ID, ID | 'new'>;
}

export interface ExistingEntities {
    groups: Group[];
    periods: Period[];
    /** SU-id → Gruppen-id (direkte Mitgliedschaft). */
    suGroup: Map<ID, ID>;
    /** SU-id → Perioden-id. */
    suPeriod: Map<ID, ID>;
    suTypes: SuTypeDef[];
}

export interface CandidateTypes {
    name: string;
    shape?: SuTypeDef['shape'];
    color?: string;
    subtypes: { name: string; shape?: SuTypeDef['shape']; color?: string }[];
}

const lower = (s: string) => s.trim().toLowerCase();

function parentMap<T extends { id: ID }>(items: T[], childIds: (t: T) => ID[] | undefined): Map<ID, ID> {
    const out = new Map<ID, ID>();
    for (const it of items) for (const c of childIds(it) ?? []) if (!out.has(c)) out.set(c, it.id);
    return out;
}

function resolveTree<T extends { id: ID; name: string }>(
    kind: 'Gruppe' | 'Periode',
    candidates: T[],
    childIdsOf: (t: T) => ID[] | undefined,
    existing: T[],
    existingChildIdsOf: (t: T) => ID[] | undefined,
    overrides: Map<ID, ID | 'new'> | undefined,
    findings: ImportFinding[],
): { resolutions: EntityResolution[]; children: Map<ID, ID[]>; roots: ID[] } {
    const candById = new Map(candidates.map(c => [c.id, c]));
    const candParent = parentMap(candidates, childIdsOf);
    const existById = new Map(existing.map(e => [e.id, e]));
    const existParent = parentMap(existing, existingChildIdsOf);
    const existByName = new Map<string, T[]>();
    for (const e of existing) {
        const k = lower(e.name);
        (existByName.get(k) ?? existByName.set(k, []).get(k)!).push(e);
    }
    const children = new Map<ID, ID[]>();
    for (const c of candidates) {
        const kids = (childIdsOf(c) ?? []).filter(k => candById.has(k) && candParent.get(k) === c.id);
        children.set(c.id, kids);
    }
    const roots = candidates.filter(c => !candParent.has(c.id)).map(c => c.id);

    const labelOf = (id: ID): string => {
        const names: string[] = [];
        let cur: ID | undefined = id;
        const seen = new Set<ID>();
        while (cur !== undefined && !seen.has(cur)) {
            seen.add(cur);
            names.unshift(candById.get(cur)?.name ?? cur);
            cur = candParent.get(cur);
        }
        return names.join(' / ');
    };

    // Preorder, damit die Mutter vor dem Kind aufgelöst ist.
    const resolutions: EntityResolution[] = [];
    const targetOf = new Map<ID, ID | null>();
    const ambiguous: string[] = [];
    const visit = (id: ID) => {
        const c = candById.get(id)!;
        const parentCand = candParent.get(id);
        const parentTarget = parentCand !== undefined ? targetOf.get(parentCand) ?? null : null;
        const override = overrides?.get(id);
        let res: EntityResolution;
        const base = { candidateId: id, name: c.name, label: labelOf(id), parentCandidateId: parentCand };
        if (override === 'new') {
            res = { ...base, targetId: null, via: 'new' };
        } else if (override !== undefined) {
            const e = existById.get(override);
            res = e
                ? { ...base, targetId: e.id, targetName: e.name, via: 'override' }
                : { ...base, targetId: null, via: 'new' };
        } else {
            const k = lower(c.name);
            let hits = existByName.get(k) ?? [];
            // Unter der aufgelösten Mutter suchen — Phase „1" von „A" ist
            // nicht Phase „1" von „B".
            if (parentTarget !== null) {
                const under = hits.filter(h => existParent.get(h.id) === parentTarget);
                if (under.length > 0) hits = under;
            }
            if (hits.length === 1) {
                res = { ...base, targetId: hits[0].id, targetName: hits[0].name, via: 'exact' };
            } else if (hits.length > 1) {
                res = { ...base, targetId: null, via: 'ambiguous' };
                ambiguous.push(c.name);
            } else {
                res = { ...base, targetId: null, via: 'new' };
            }
        }
        targetOf.set(id, res.targetId);
        resolutions.push(res);
        for (const k of children.get(id) ?? []) visit(k);
    };
    for (const r of roots) visit(r);

    if (ambiguous.length > 0) {
        findings.push({
            severity: 'warning', code: 'merge-ambiguous-entity', resolution: 'kept',
            message: i18n.t(kind === 'Gruppe' ? 'validation:merge.ambiguousGroups' : 'validation:merge.ambiguousPeriods', {
                count: ambiguous.length,
                names: `${ambiguous.slice(0, 5).map(n => i18n.t('validation:q', { v: n })).join(', ')}${ambiguous.length > 5 ? ' …' : ''}`,
            }),
        });
    }
    return { resolutions, children, roots };
}

export function planEntityMerge(
    existing: ExistingEntities,
    candidate: ProjectSnapshot,
    candidateTypes: CandidateTypes[],
    /** Kandidaten-SU-id → Store-SU-id (aus dem Graph-Merge-Plan). */
    suIdOf: Map<ID, ID>,
    options: EntityMergeOptions = {},
): EntityMergePlan {
    const findings: ImportFinding[] = [];

    const g = resolveTree(
        'Gruppe', candidate.groups, x => x.subgroupIds, existing.groups, x => x.subgroupIds,
        options.groupOverrides, findings,
    );
    const p = resolveTree(
        'Periode', candidate.periods, x => x.subPeriodIds, existing.periods, x => x.subPeriodIds,
        options.periodOverrides, findings,
    );

    // Mitglieder: Store-ids, nur noch nicht zugewiesene SUs.
    const groupTarget = new Map(g.resolutions.map(r => [r.candidateId, r.targetId]));
    const periodTarget = new Map(p.resolutions.map(r => [r.candidateId, r.targetId]));
    const groupMembers = new Map<ID, ID[]>();
    const periodMembers = new Map<ID, ID[]>();
    let skippedGroupMembers = 0;
    let skippedPeriodMembers = 0;
    const seenG = new Set<ID>();
    const seenP = new Set<ID>();
    for (const cg of candidate.groups) {
        const list: ID[] = [];
        for (const m of cg.members) {
            const sid = suIdOf.get(m);
            if (!sid || seenG.has(sid)) continue;
            seenG.add(sid);
            const owner = existing.suGroup.get(sid);
            if (owner !== undefined && owner !== groupTarget.get(cg.id)) { skippedGroupMembers++; continue; }
            if (owner === undefined) list.push(sid);
        }
        if (list.length > 0) groupMembers.set(cg.id, list);
    }
    for (const cp of candidate.periods) {
        const list: ID[] = [];
        for (const m of cp.members) {
            const sid = suIdOf.get(m);
            if (!sid || seenP.has(sid)) continue;
            seenP.add(sid);
            const owner = existing.suPeriod.get(sid);
            if (owner !== undefined && owner !== periodTarget.get(cp.id)) { skippedPeriodMembers++; continue; }
            if (owner === undefined) list.push(sid);
        }
        if (list.length > 0) periodMembers.set(cp.id, list);
    }
    if (skippedGroupMembers > 0) {
        findings.push({
            severity: 'info', code: 'merge-group-member-kept', resolution: 'kept',
            message: i18n.t('validation:merge.groupMemberKept', { count: skippedGroupMembers }),
        });
    }
    if (skippedPeriodMembers > 0) {
        findings.push({
            severity: 'info', code: 'merge-period-member-kept', resolution: 'kept',
            message: i18n.t('validation:merge.periodMemberKept', { count: skippedPeriodMembers }),
        });
    }

    // Typen: nur, was im Typen-Menü fehlt (case-insensitiv).
    const newTypes: EntityMergePlan['newTypes'] = [];
    const newSubtypes: EntityMergePlan['newSubtypes'] = [];
    for (const t of candidateTypes) {
        const def = existing.suTypes.find(d => lower(d.name) === lower(t.name));
        if (!def) {
            newTypes.push({ name: t.name, shape: t.shape, color: t.color });
            for (const s of t.subtypes) newSubtypes.push({ typeName: t.name, name: s.name, shape: s.shape, color: s.color });
            continue;
        }
        for (const s of t.subtypes) {
            const known = (def.subtypes ?? []).some(x => lower(x.name) === lower(s.name));
            if (!known) newSubtypes.push({ typeName: def.name, name: s.name, shape: s.shape, color: s.color });
        }
    }

    const newGroups = g.resolutions.filter(r => r.targetId === null).length;
    const newPeriods = p.resolutions.filter(r => r.targetId === null).length;
    if (newGroups + newPeriods + newTypes.length + newSubtypes.length > 0) {
        findings.push({
            severity: 'info', code: 'merge-entities-new', resolution: 'kept',
            message: i18n.t('validation:merge.entitiesNew', {
                groups: newGroups, periods: newPeriods, types: newTypes.length, subtypes: newSubtypes.length,
            }),
        });
    }

    return {
        groups: g.resolutions,
        periods: p.resolutions,
        groupMembers,
        periodMembers,
        skippedGroupMembers,
        skippedPeriodMembers,
        periodRoots: p.roots,
        periodChildren: p.children,
        groupChildren: g.children,
        newTypes,
        newSubtypes,
        findings,
    };
}
