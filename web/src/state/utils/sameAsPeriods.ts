/**
 * PERIODEN ÜBER ZEIT-KLASSEN HINWEG (2026-10-08 für Gleichsetzungen:
 * ein Validierungs-, kein Render-Problem — beim Import und in
 * der App abfangen, melden und Lösungsvorschlag machen; seit 2026-11-08
 * auch für ZEITGLEICHHEITEN: hat ein Zeitgleich-Mitglied einen Parent
 * mit zeitlicher Zuweisung, ist das eine obere Schranke für alle
 * zeitgleichen; hat ein anderes ein Child mit derselben Zuweisung, lässt
 * sich die Zuordnung aller zeitgleichen ableiten).
 *
 * Anlass 2026-10-08: eine Gleichsetzung A=B lag zwischen SUs einer Phase,
 * eine der beiden SUs war der Nachbar-Phase zugewiesen. Anlass 2026-11-08:
 * eine Zeitgleich-Klasse aus sechs Gliedern — ein Glied war einer jungen
 * Periode zugewiesen, drei andere liegen laut Relationen zwischen zwei
 * älteren; jede SU für sich war gültig, die Zeitgleichheit macht
 * die Klasse undatierbar, und das Layout zerriss sie (R4/R6, „zeitgleich
 * getrennt").
 *
 * MODELL: eine ZEIT-KLASSE = Vereinigung aller Gleichsetzungen und Zeit-
 * gleichheiten (gleichzeitig entstanden ⇒ ein Zeitpunkt). Die Relationen
 * aller Mitglieder gelten gemeinsam, Schranken gelten für die ganze Klasse,
 * und die Klasse kann nur EINE Datierung haben. Gerechnet wird auf dem nach
 * Klassen ZUSAMMENGEFASSTEN Graphen; gemeldet wird NUR, was die Klassen
 * verursachen — Zuweisungen, die schon ohne sie falsch sind, prüft die
 * normale Perioden-Validierung.
 *
 * Arten:
 * - 'disjoint': Mitglieder einer Klasse tragen Datierungen, die sich nicht
 *   überschneiden (Periode und eigene Phase passen zusammen).
 * - 'relation': eine Zuweisung liegt außerhalb dessen, was die Relationen der
 *   ganzen Klasse (bzw. über eine Klasse hinweg) erlauben — oder die Klasse
 *   hat gar keinen erlaubten Zeitraum (obere Schranke älter als untere).
 *
 * Dazu `impliedPeriodAssignments`: Zuweisungen, die aus Klasse und Schranken
 * FOLGEN (Klasse datiert ⇒ alle Mitglieder; Schranken schließen genau eine
 * Periode/Phase ein ⇒ diese) — für die Engine-Eingabe (Bänder) und Hinweise.
 *
 * Rein, ohne Store; O(V+E).
 */

import { i18n } from '../../i18n';
import type { ContemporaryPair, Edge, ID, Period, SameAsPair, SU } from '../types/domain';
import type { PeriodChronology } from './periodTree';
import { computePeriodBoundsTs, intrinsicPeriodBoundsTs, type IntrinsicBound, type PeriodBounds } from './periodValidation';
import { RULES_NONE } from './rulesEngine';
import { nativeFindSameAsPeriodConflicts, nativeImpliedPeriodAssignments } from './rulesClasses';
import { buildSameAsRepTs, sameAsClassMembers } from './sameAs';

type BoundSu = Pick<SU, 'id' | 'name' | 'youngerOrEqualPeriodId' | 'olderOrEqualPeriodId' | 'youngerBoundStrict' | 'olderBoundStrict'>;

export interface SameAsPeriodInput {
    sus: BoundSu[];
    edges: Pick<Edge, 'from' | 'to'>[];
    periods: Pick<Period, 'id' | 'name' | 'members'>[];
    sameAs: Pick<SameAsPair, 'a' | 'b'>[];
    /** Zeitgleichheiten (2026-11-08) — bilden mit den Gleichsetzungen die Zeit-Klassen. Fehlt = keine. */
    contemporary?: Pick<ContemporaryPair, 'a' | 'b'>[];
    chrono: PeriodChronology;
}

/** Datierter Nachbar im zusammengefassten Graphen, mit dem eine Zuweisung kollidiert. */
export interface SameAsPeriodWitness {
    /** Eine SU der Nachbar-Einheit, die die Datierung trägt. */
    suId: ID;
    /** Anzeigename der Einheit („65=67=69" bzw. „74"; Zeitgleiche mit „ ~ "). */
    label: string;
    periodId: ID;
    relation: 'über' | 'unter';
}

export interface SameAsPeriodConflict {
    kind: 'disjoint' | 'relation';
    /** Alle Mitglieder der Zeit-Klasse (bzw. nur die SU selbst). */
    members: ID[];
    /** Zuweisungen der Klasse (je Mitglied höchstens eine). */
    assignments: { suId: ID; periodId: ID }[];
    /** Wahrscheinlich falsche Zuweisungen (SU-Ids) — Lösungsvorschlag „lösen". */
    culprits: ID[];
    /** Datierte Nachbarn, die gegen die Schuldigen sprechen. */
    witnesses: SameAsPeriodWitness[];
    /** Klartext für Meldungen. */
    message: string;
}

/** Aus Klasse oder Schranken folgende Zuweisung einer nicht datierten SU. */
export interface ImpliedPeriodAssignment {
    suId: ID;
    periodId: ID;
    /** 'class' = ein Klassen-Mitglied ist datiert; 'bounds' = die Schranken schließen genau diese Periode/Phase ein. */
    via: 'class' | 'bounds';
}

const overlap = (a: { lo: number; hi: number }, b: { lo: number; hi: number }) => a.lo <= b.hi && b.lo <= a.hi;
const cmpName = (a: string, b: string) => a.localeCompare(b, 'de', { numeric: true });

/** Gemeinsamer Aufbau: Klassen, Datierungen je Einheit, zusammengefasster Graph, Schranken. */
interface ClassWorld {
    r: (id: ID) => ID;
    classes: Map<ID, ID[]>;
    nameOf: Map<ID, string>;
    periodName: Map<ID, string>;
    suToPeriod: Map<ID, ID>;
    repToPeriod: Map<ID, ID>;
    classAssignments: Map<ID, { suId: ID; periodId: ID }[]>;
    disjointClasses: Set<ID>;
    edgesC: Edge[];
    edgesRaw: Edge[];
    intrinsicC: Map<ID, IntrinsicBound>;
    intrinsicRaw: Map<ID, IntrinsicBound>;
    boundsC: Map<ID, PeriodBounds>;
    labelOf: (id: ID) => string;
    spanOf: (pid: ID) => { lo: number; hi: number };
    last: number;
}

function buildClassWorld(input: SameAsPeriodInput): ClassWorld | null {
    const { sus, edges, periods, chrono } = input;
    const contemporary = input.contemporary ?? [];
    if ((input.sameAs.length === 0 && contemporary.length === 0) || chrono.slots.length === 0) return null;
    const suIds = sus.map(s => s.id);
    const idSet = new Set(suIds);
    const valid = (p: { a: ID; b: ID }) => idSet.has(p.a) && idSet.has(p.b) && p.a !== p.b;
    const sameAsPairs = input.sameAs.filter(valid);
    const zgPairs = contemporary.filter(valid);
    const pairs = [...sameAsPairs, ...zgPairs];
    if (pairs.length === 0) return null;
    const rep = buildSameAsRepTs(pairs.map((p, i) => ({ id: `p${i}`, ...p })), suIds);
    const r = (id: ID) => rep.get(id) ?? id;
    const classes = sameAsClassMembers(rep);
    // Nur Gleichsetzungen — für Beschriftungen („2=38 ~ 23").
    const sameAsRep = buildSameAsRepTs(sameAsPairs.map((p, i) => ({ id: `s${i}`, ...p })), suIds);
    const nameOf = new Map(sus.map(s => [s.id, s.name]));
    const periodName = new Map(periods.map(p => [p.id, p.name]));

    // Zuweisung je SU (erste Periode; nicht datierende haben keine Spanne).
    const suToPeriod = new Map<ID, ID>();
    for (const p of periods) {
        if (!chrono.span.has(p.id)) continue;
        for (const m of p.members) if (!suToPeriod.has(m)) suToPeriod.set(m, p.id);
    }
    const spanOf = (pid: ID) => chrono.span.get(pid)!;

    const labelOf = (id: ID): string => {
        const members = classes.get(r(id));
        if (!members) return nameOf.get(id) ?? id;
        const groups = new Map<ID, string[]>();
        for (const m of members) {
            const k = sameAsRep.get(m) ?? m;
            const list = groups.get(k);
            const n = nameOf.get(m) ?? m;
            if (list) list.push(n); else groups.set(k, [n]);
        }
        return [...groups.values()].map(g => g.sort(cmpName).join('=')).sort(cmpName).join(' ~ ');
    };

    // Zusammengefasster Graph.
    const seen = new Set<string>();
    const edgesC: Edge[] = [];
    for (const e of edges) {
        const a = r(e.from), b = r(e.to);
        if (a === b) continue;
        const k = `${a}→${b}`;
        if (seen.has(k)) continue;
        seen.add(k);
        edgesC.push({ id: k, from: a, to: b });
    }
    const edgesRaw: Edge[] = edges.map((e, i) => ({ id: `e${i}`, from: e.from, to: e.to }));

    // Datierung je Einheit: die ENGSTE, solange alle Mitglieds-Datierungen
    // sich überschneiden; widersprüchliche Klassen geben nichts weiter.
    const classAssignments = new Map<ID, { suId: ID; periodId: ID }[]>();
    for (const [rp, members] of classes) {
        classAssignments.set(rp, members.filter(m => suToPeriod.has(m)).map(m => ({ suId: m, periodId: suToPeriod.get(m)! })));
    }
    const disjointClasses = new Set<ID>();
    const repToPeriod = new Map<ID, ID>();
    for (const [id, pid] of suToPeriod) {
        const rp = r(id);
        if (!classes.has(rp)) repToPeriod.set(rp, pid);
    }
    for (const [rp, list] of classAssignments) {
        if (list.length === 0) continue;
        const allOverlap = list.every((x, i) => list.slice(i + 1).every(y => overlap(spanOf(x.periodId), spanOf(y.periodId))));
        if (!allOverlap) { disjointClasses.add(rp); continue; }
        const narrowest = [...list].sort((x, y) =>
            (spanOf(x.periodId).hi - spanOf(x.periodId).lo) - (spanOf(y.periodId).hi - spanOf(y.periodId).lo))[0];
        repToPeriod.set(rp, narrowest.periodId);
    }

    // Intrinsische Schranken: je Einheit der Schnitt.
    const intrinsicRaw = intrinsicPeriodBoundsTs(sus, chrono);
    const intrinsicC = new Map<ID, IntrinsicBound>();
    for (const [id, b] of intrinsicRaw) {
        const rp = r(id);
        const cur = intrinsicC.get(rp);
        intrinsicC.set(rp, {
            min: b.min === undefined ? cur?.min : cur?.min === undefined ? b.min : Math.max(cur.min, b.min),
            max: b.max === undefined ? cur?.max : cur?.max === undefined ? b.max : Math.min(cur.max, b.max),
        });
    }
    const boundsC = computePeriodBoundsTs(chrono, repToPeriod, edgesC, intrinsicC);
    return {
        r, classes, nameOf, periodName, suToPeriod, repToPeriod, classAssignments, disjointClasses,
        edgesC, edgesRaw, intrinsicC, intrinsicRaw, boundsC, labelOf, spanOf, last: chrono.slots.length - 1,
    };
}

export function findSameAsPeriodConflicts(input: SameAsPeriodInput): SameAsPeriodConflict[] {
    const native = nativeFindSameAsPeriodConflicts(input);
    return native !== RULES_NONE ? native : findSameAsPeriodConflictsTs(input);
}

/** TypeScript-Fassung von `findSameAsPeriodConflicts`. */
export function findSameAsPeriodConflictsTs(input: SameAsPeriodInput): SameAsPeriodConflict[] {
    const w = buildClassWorld(input);
    if (!w) return [];
    const { r, classes, nameOf, periodName, suToPeriod, repToPeriod, classAssignments, disjointClasses, edgesC, edgesRaw, intrinsicC, intrinsicRaw, boundsC, labelOf, spanOf, last } = w;
    const { chrono } = input;
    const boundsRaw = computePeriodBoundsTs(chrono, suToPeriod, edgesRaw, intrinsicRaw);
    const allowedOf = (b: PeriodBounds | undefined) => ({ lo: b?.younger ?? 0, hi: b?.older ?? last });
    const fits = (pid: ID, allowed: { lo: number; hi: number }) => overlap(spanOf(pid), allowed);

    // Zeugen: nächste datierte Einheiten über/unter, die der Spanne widersprechen.
    const succ = new Map<ID, ID[]>();
    const pred = new Map<ID, ID[]>();
    for (const e of edgesC) {
        (succ.get(e.from) ?? succ.set(e.from, []).get(e.from)!).push(e.to);
        (pred.get(e.to) ?? pred.set(e.to, []).get(e.to)!).push(e.from);
    }
    const carrierOf = (rp: ID): ID | undefined => {
        const members = classes.get(rp);
        if (!members) return suToPeriod.has(rp) ? rp : undefined;
        const pid = repToPeriod.get(rp);
        return members.find(m => suToPeriod.get(m) === pid);
    };
    /** Nächste datierte Einheiten in einer Richtung; `clash` filtert (undefined = alle). */
    const nearestDated = (rp: ID, adj: Map<ID, ID[]>, relation: 'über' | 'unter', clash?: (span: { lo: number; hi: number }) => boolean): SameAsPeriodWitness[] => {
        const out: SameAsPeriodWitness[] = [];
        const visited = new Set<ID>([rp]);
        const queue = [rp];
        while (queue.length > 0 && visited.size < 2000 && out.length < 6) {
            const u = queue.shift()!;
            for (const x of adj.get(u) ?? []) {
                if (visited.has(x)) continue;
                visited.add(x);
                const xp = repToPeriod.get(x);
                if (xp === undefined) { queue.push(x); continue; }
                if (!clash) { out.push({ suId: carrierOf(x) ?? x, label: labelOf(x), periodId: xp, relation }); continue; }
                // Die Schranke kann von einer datierten Einheit HINTER anderen
                // datierten stammen (sie propagiert durch) — weitersuchen.
                if (clash(spanOf(xp))) out.push({ suId: carrierOf(x) ?? x, label: labelOf(x), periodId: xp, relation });
                else queue.push(x);
            }
        }
        return out;
    };
    const witnessesFor = (rp: ID, pid: ID): SameAsPeriodWitness[] => {
        const span = spanOf(pid);
        return [
            ...nearestDated(rp, pred, 'über', ws => ws.lo > span.hi),
            ...nearestDated(rp, succ, 'unter', ws => ws.hi < span.lo),
        ];
    };

    const out: SameAsPeriodConflict[] = [];
    const pName = (pid: ID) => i18n.t('validation:q', { v: periodName.get(pid) ?? pid });
    const witnessText = (list: SameAsPeriodWitness[]) => list.slice(0, 3).map(x => `${x.label} ${pName(x.periodId)}`).join(', ') || '—';

    // 1) Klassen.
    for (const [rp, members] of classes) {
        const list = classAssignments.get(rp) ?? [];
        const label = labelOf(rp);
        const bc = boundsC.get(rp);
        // Kein erlaubter Zeitraum: über der Klasse liegt Älteres als unter ihr
        // (2026-11-08) — unabhängig davon, ob ein Mitglied datiert ist.
        if (bc && bc.younger !== null && bc.older !== null && bc.younger > bc.older) {
            const above = nearestDated(rp, pred, 'über');
            const below = nearestDated(rp, succ, 'unter');
            out.push({
                kind: 'relation',
                members,
                assignments: list,
                culprits: list.map(x => x.suId),
                witnesses: [...above, ...below],
                message: i18n.t('validation:sameAsPeriods.emptyInterval', { label, above: witnessText(above), below: witnessText(below) }),
            });
            continue;
        }
        if (list.length === 0) continue;
        const allowed = allowedOf(bc);
        if (disjointClasses.has(rp)) {
            const bad = list.filter(x => !fits(x.periodId, allowed)).map(x => x.suId);
            // Passen einige zu den Relationen, sind die übrigen die Schuldigen;
            // sonst lässt sich nichts entscheiden — dann alle als Kandidaten.
            const culprits = bad.length > 0 && bad.length < list.length ? bad : list.map(x => x.suId);
            out.push({
                kind: 'disjoint',
                members,
                assignments: list,
                culprits,
                witnesses: culprits.flatMap(c => witnessesFor(rp, suToPeriod.get(c)!)),
                message: i18n.t('validation:sameAsPeriods.disjoint', {
                    label,
                    list: list.map(x => `${nameOf.get(x.suId) ?? x.suId} ${pName(x.periodId)}`).join(', '),
                }),
            });
            continue;
        }
        const bad = list.filter(x => !fits(x.periodId, allowed));
        if (bad.length === 0) continue;
        const seenW = new Set<string>();
        const witnesses = bad.flatMap(x => witnessesFor(rp, x.periodId)).filter(x => {
            const k = `${x.suId}|${x.relation}`;
            if (seenW.has(k)) return false;
            seenW.add(k);
            return true;
        });
        out.push({
            kind: 'relation',
            members,
            assignments: list,
            culprits: bad.map(x => x.suId),
            witnesses,
            message: i18n.t('validation:sameAsPeriods.relation', {
                label,
                list: bad.map(x => `${nameOf.get(x.suId) ?? x.suId} ${pName(x.periodId)}`).join(', '),
                witnesses: witnessText(witnesses),
            }),
        });
    }

    // 2) Einzelne SUs, deren Zuweisung erst ÜBER eine Klasse hinweg
    //    widersprüchlich wird (ohne Klassen gültig). Klassen, die oben schon
    //    gemeldet sind, geben ihre (falsche) Datierung dabei NICHT weiter —
    //    sonst erschienen ihre Nachbarn als Mitschuldige.
    const flagged = new Set(out.map(c => r(c.members[0])));
    // Zeugen gemeldeter Klassen sind durch deren Meldung erklärt — nicht
    // zusätzlich als Einzelfall melden (sonst erscheinen bei einem leeren
    // Zeitraum die datierten Nachbarn oben und unten als Mitschuldige).
    const explained = new Set(out.flatMap(c => c.witnesses.map(x => x.suId)));
    const repToPeriod2 = new Map([...repToPeriod].filter(([rp]) => !flagged.has(rp)));
    const boundsC2 = computePeriodBoundsTs(chrono, repToPeriod2, edgesC, intrinsicC);
    for (const [id, pid] of suToPeriod) {
        if (classes.has(r(id)) || explained.has(id)) continue;
        if (!fits(pid, allowedOf(boundsRaw.get(id)))) continue; // Altfehler, nicht unseres
        if (fits(pid, allowedOf(boundsC2.get(id)))) continue;
        out.push({
            kind: 'relation',
            members: [id],
            assignments: [{ suId: id, periodId: pid }],
            culprits: [id],
            witnesses: witnessesFor(id, pid),
            message: i18n.t('validation:sameAsPeriods.single', { name: nameOf.get(id) ?? id, period: pName(pid) }),
        });
    }
    return out;
}

/** Konflikte, die `after` NEU hat gegenüber `before` (für die Verhinderung). */
export function newSameAsPeriodConflicts(before: SameAsPeriodInput, after: SameAsPeriodInput, oldKeys?: Set<string>): SameAsPeriodConflict[] {
    const old = oldKeys ?? sameAsPeriodConflictKeys(before);
    return findSameAsPeriodConflicts(after).filter(c => !old.has(conflictKey(c)));
}

const conflictKey = (c: SameAsPeriodConflict) => `${c.kind}|${[...c.members].sort().join(',')}|${c.assignments.map(a => `${a.suId}:${a.periodId}`).sort().join(',')}`;

/**
 * Schlüssel der Konflikte eines Stands — für `newSameAsPeriodConflicts`, wenn
 * VIELE Änderungen gegen denselben Ausgangsstand geprüft werden (2026-12-01,
 * SU-Wähler „zeitgleich": je Kandidat wurde der unveränderte Stand neu gerechnet).
 */
export function sameAsPeriodConflictKeys(input: SameAsPeriodInput): Set<string> {
    return new Set(findSameAsPeriodConflicts(input).map(conflictKey));
}

/**
 * Zuweisungen, die für NICHT datierte SUs aus Zeit-Klasse und Schranken
 * folgen (2026-11-08). Klassen mit Widerspruch (`findSameAsPeriodConflicts`)
 * geben nichts weiter. Schranken ergeben eine Zuweisung nur, wenn sie GENAU
 * die Spanne einer Periode/Phase einschließen (obere Schranke = ihr Anfang,
 * untere = ihr Ende); bei gleicher Spanne gewinnt der höhere Knoten (Periode
 * vor ihrer einzigen Phase).
 */
export function impliedPeriodAssignments(input: SameAsPeriodInput): ImpliedPeriodAssignment[] {
    const native = nativeImpliedPeriodAssignments(input);
    return native !== RULES_NONE ? native : impliedPeriodAssignmentsTs(input);
}

/** TypeScript-Fassung von `impliedPeriodAssignments`. */
export function impliedPeriodAssignmentsTs(input: SameAsPeriodInput): ImpliedPeriodAssignment[] {
    const w = buildClassWorld(input);
    if (!w) return [];
    const { r, classes, suToPeriod, repToPeriod, disjointClasses, boundsC } = w;
    const flagged = new Set(findSameAsPeriodConflictsTs(input).map(c => r(c.members[0])));
    const bySpan = new Map<string, ID>();
    for (const node of input.chrono.flat) {
        const span = input.chrono.span.get(node.id);
        if (!span) continue;
        const k = `${span.lo}-${span.hi}`;
        if (!bySpan.has(k)) bySpan.set(k, node.id);
    }
    const out: ImpliedPeriodAssignment[] = [];
    for (const su of input.sus) {
        if (suToPeriod.has(su.id)) continue;
        const rp = r(su.id);
        if (flagged.has(rp) || disjointClasses.has(rp)) continue;
        if (classes.has(rp) && repToPeriod.has(rp)) {
            out.push({ suId: su.id, periodId: repToPeriod.get(rp)!, via: 'class' });
            continue;
        }
        const b = boundsC.get(rp);
        if (!b || b.younger === null || b.older === null || b.younger > b.older) continue;
        const pid = bySpan.get(`${b.younger}-${b.older}`);
        if (pid) out.push({ suId: su.id, periodId: pid, via: 'bounds' });
    }
    return out;
}
