/**
 * VERGLEICHSTEST REGELMODUL (Stufe 0 Pilot 2026-12-09, Stufe 1 Perioden/Schranken und
 * Stufe 2 Gleichsetzen/Zeitgleich/Gruppenphasen 2026-12-10)
 *
 *   npx tsx scripts/rules-parity.mts [--fuzz 200000] [--pfuzz 20000] [--cfuzz 20000] [--seed 1] [--big <snapshot.json>]
 *
 * Rechnet jede Funktion des Regelmoduls (`rules/`, als WebAssembly aus
 * `src/rules/hma_rules.wasm`) gegen ihre TypeScript-Fassung und vergleicht
 * die Ergebnisse vollständig (Werte, Schlüssel, Reihenfolge). Abnahme: null
 * Abweichungen, null unbeantwortete Aufrufe. Endet sonst mit Code 1.
 *
 *   A  Datensätze aus `--data <Ordner>` (`*.hma.json`; echte Relationen,
 *      Gleichsetzungen, Perioden, Zuweisungen, Schranken; dazu je Datensatz
 *      eine Fassung mit verknüpften und nicht datierenden Phasen)
 *   B  Zufallsfälle Relationen (kleine Id-Vorräte → viele Kreise, Duplikate,
 *      Selbst-Kanten, doppelte Kanten-Ids, Sonderzeichen, leere Id)
 *   B2 Zufallsfälle Perioden (`--pfuzz`: Bäume mit Kreisen, mehreren Müttern,
 *      doppelten und fremden Ids, verknüpft, nicht datierend, Schranken
 *      streng/nicht streng, mehrfach zugewiesene SUs, Zeit-Paare)
 *   B3 Zufallsfälle Klassen (`--cfuzz`: Zeitgleich-Paare stimmig und wild,
 *      Gruppenphasen geordnet und wild, Phasen-Paare, Ids, die wie die
 *      Schlüssel der Vorlage aussehen — „a→b", Trenner U+0001, Kopf-/Fuß-Knoten)
 *   C  Eingaben AUSSERHALB des Vertrags über die öffentlichen Funktionen
 *      (Zahl als Id, fehlendes Feld, einzelnes Surrogat, Bruch als Slot …):
 *      das Ergebnis muss dem der TypeScript-Fassung gleichen — oder beide werfen
 *   D  Zeiten je Aufruf auf einem großen Graphen (`--big`)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createWasmBackend } from '../src/rules/wasmBackend.ts';
import { canAddContemporaryPair, canAddContemporaryPairTs } from '../src/state/utils/contemporary.ts';
import {
    contemporaryBlockedCandidates, contemporaryBlockedCandidatesTs, contemporaryEdgeConflict, contemporaryEdgeConflictTs,
    type TimeWorld,
} from '../src/state/utils/contemporaryEdges.ts';
import { findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs } from '../src/state/utils/groupCascade.ts';
import {
    findGroupPhaseConflict, findGroupPhaseConflictTs, groupPhaseBlockedCandidates, groupPhaseBlockedCandidatesTs,
    type GroupPhaseWorld,
} from '../src/state/utils/groupPhases.ts';
import {
    computeRedundantEdgeIds,
    computeRedundantEdgeIdsAcrossSameAs,
    computeRedundantEdgeIdsAcrossSameAsTs,
    computeRedundantEdgeIdsTs,
    findForwardPath,
    findForwardPathTs,
    validateEdge,
    validateEdgeTs,
} from '../src/state/utils/graphValidation.ts';
import {
    boundPeriodForSlot, boundPeriodForSlotTs, boundsFromSlots, boundsFromSlotsTs, boundsInterval, boundsIntervalTs,
    checkGroupBounds, checkGroupBoundsTs, implicitGroupBounds, implicitGroupBoundsTs,
} from '../src/state/utils/implicitBounds.ts';
import { findLinkEnclosedSus, findLinkEnclosedSusTs, findPeriodViolations, findPeriodViolationsTs, suToPeriodOf } from '../src/state/utils/periodLinks.ts';
import {
    buildPeriodChronology, buildPeriodChronologyTs, canAddSubPeriod, canAddSubPeriodTs, periodLinkCandidate, periodLinkCandidateTs,
    type PeriodChronology,
} from '../src/state/utils/periodTree.ts';
import {
    canAssignSuToPeriod, canAssignSuToPeriodTs, canRemoveSuFromPeriod, canRemoveSuFromPeriodTs, canReorderPeriod, canReorderPeriodTs,
    computePeriodBounds, computePeriodBoundsTs, findCascadePeriodNodes, findCascadePeriodNodesTs, intrinsicPeriodBounds, intrinsicPeriodBoundsTs,
} from '../src/state/utils/periodValidation.ts';
import { findRelationPeriodConflict, findRelationPeriodConflictTs } from '../src/state/utils/relationPeriods.ts';
import { getRulesEngineInfo, registerRulesBackend } from '../src/state/utils/rulesEngine.ts';
import {
    buildProjectRulesCases, rulesCanon, rulesRng, runRulesSelfTest,
    type ClassRulesPart, type PeriodRulesPart, type ProjectPeriodData, type RulesCase, type RulesSelfTestResult,
} from '../src/state/utils/rulesSelfTest.ts';
import {
    buildSameAsRep, buildSameAsRepTs, canAddSameAsPair, canAddSameAsPairTs, chronologicalReach, chronologicalReachTs, collapseEdges,
} from '../src/state/utils/sameAs.ts';
import {
    findSameAsPeriodConflicts, findSameAsPeriodConflictsTs, impliedPeriodAssignments, impliedPeriodAssignmentsTs,
    type SameAsPeriodInput,
} from '../src/state/utils/sameAsPeriods.ts';
import type { ContemporaryPair, Edge, GroupPhase, ID, Period, SameAsPair, SU } from '../src/state/types/domain.ts';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string): string | undefined => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
};
const FUZZ = Number(arg('fuzz') ?? 200000);
const PFUZZ = Number(arg('pfuzz') ?? 20000);
const CFUZZ = Number(arg('cfuzz') ?? 20000);
const SEED = Number(arg('seed') ?? 1);
const BIG = arg('big');

// ─── Modul laden ────────────────────────────────────────────────────────────
const wasmPath = resolve(here, '../src/rules/hma_rules.wasm');
const wasmBytes = readFileSync(wasmPath);
const tLoad = performance.now();
const wasmModule = new WebAssembly.Module(wasmBytes);
const imports = WebAssembly.Module.imports(wasmModule);
const instance = new WebAssembly.Instance(wasmModule, {});
registerRulesBackend(createWasmBackend(instance), { loadMs: performance.now() - tLoad });
const info = getRulesEngineInfo()!;
console.log(`Modul: ${info.kind} ${info.version} · ${statSync(wasmPath).size} Bytes · übersetzt + gestartet in ${info.loadMs!.toFixed(1)} ms · Importe: ${imports.length}`);

let failed = false;
const total = { comparisons: 0, deviations: 0, unanswered: 0 };
const perOp: Record<string, { n: number; tsMs: number; nativeMs: number }> = {};
function absorb(name: string, r: RulesSelfTestResult, quiet = false): void {
    total.comparisons += r.comparisons;
    total.deviations += r.deviations;
    total.unanswered += r.unanswered;
    for (const [op, v] of Object.entries(r.perOp)) {
        const t = (perOp[op] ??= { n: 0, tsMs: 0, nativeMs: 0 });
        t.n += v.n; t.tsMs += v.tsMs; t.nativeMs += v.nativeMs;
    }
    if (r.deviations > 0 || r.unanswered > 0) {
        failed = true;
        console.log(`  ✗ ${name}: ${r.deviations} Abweichungen, ${r.unanswered} unbeantwortet`);
        for (const d of r.details) console.log(`      ${d}`);
    } else if (!quiet) {
        console.log(`  ✓ ${name}: ${r.comparisons} Vergleiche · TS ${r.tsMs.toFixed(0)} ms · Modul ${r.nativeMs.toFixed(0)} ms`);
    }
}

type BoundSu = PeriodRulesPart['sus'][number];
interface RawSu { id: ID; name?: string; youngerOrEqualPeriodId?: ID; olderOrEqualPeriodId?: ID; youngerBoundStrict?: boolean; olderBoundStrict?: boolean; youngerThanPeriodId?: ID; olderThanPeriodId?: ID }
interface ProjectLike {
    sus?: RawSu[]; edges?: Edge[]; sameAs?: SameAsPair[]; periods?: Partial<Period>[]; contemporary?: { id?: ID; a: ID; b: ID }[];
    groups?: { id: ID; members?: ID[] }[]; groupPhases?: GroupPhase[]; groupPhaseContemporary?: { a: ID; b: ID }[];
}

/** Perioden, Zuweisungen und Schranken eines Datensatzes (Library-Format „…ThanPeriodId" = streng). */
function periodDataOf(p: ProjectLike): ProjectPeriodData {
    const periods: Period[] = (p.periods ?? []).map(x => ({ color: '#888', ...x, id: x.id!, name: x.name ?? String(x.id), members: x.members ?? [] }) as Period);
    const sus: BoundSu[] = (p.sus ?? []).map(s => {
        const out: BoundSu = { id: s.id, name: s.name ?? String(s.id) };
        const y = s.youngerOrEqualPeriodId ?? s.youngerThanPeriodId;
        const o = s.olderOrEqualPeriodId ?? s.olderThanPeriodId;
        if (y !== undefined) { out.youngerOrEqualPeriodId = y; if (s.youngerBoundStrict || s.youngerThanPeriodId !== undefined) out.youngerBoundStrict = true; }
        if (o !== undefined) { out.olderOrEqualPeriodId = o; if (s.olderBoundStrict || s.olderThanPeriodId !== undefined) out.olderBoundStrict = true; }
        return out;
    });
    const contemporary = (p.contemporary ?? []).filter(c => typeof c?.a === 'string' && typeof c?.b === 'string')
        .map(c => (typeof c.id === 'string' ? { id: c.id, a: c.a, b: c.b } : { a: c.a, b: c.b }));
    // Stufe 4: der Datensatz selbst als roher Snapshot für die Import-Validierung
    return { sus, periods, contemporary, snapshot: p };
}

/** Tiefe je SU = längster Weg ab den jüngsten SUs (SUs in und hinter Kreisen behalten 0). Gleich tiefe SUs haben keinen Weg zueinander. */
function depthOf(suIds: ID[], edges: readonly { from: ID; to: ID }[]): Map<ID, number> {
    const indeg = new Map<ID, number>();
    const adj = new Map<ID, ID[]>();
    const depth = new Map<ID, number>();
    for (const id of suIds) { indeg.set(id, 0); depth.set(id, 0); adj.set(id, []); }
    for (const e of edges) {
        if (!indeg.has(e.from) || !indeg.has(e.to)) continue;
        adj.get(e.from)!.push(e.to);
        indeg.set(e.to, indeg.get(e.to)! + 1);
    }
    const queue = [...indeg.keys()].filter(id => indeg.get(id) === 0);
    for (let i = 0; i < queue.length; i++) {
        const u = queue[i];
        for (const v of adj.get(u)!) {
            depth.set(v, Math.max(depth.get(v)!, depth.get(u)! + 1));
            indeg.set(v, indeg.get(v)! - 1);
            if (indeg.get(v) === 0) queue.push(v);
        }
    }
    return depth;
}

/**
 * Gruppenphasen für einen Datensatz: die eigenen, sonst je Gruppe (ohne
 * Gruppen: Abschnitte der nach Tiefe sortierten SUs) zwei bis drei Phasen in
 * der Reihenfolge der Relationen; `reversed` dreht jede zweite Gruppe um
 * (Widerspruch zur Stratigrafie) und setzt Phasen-Paare zwischen Gruppen.
 */
function withPhases(p: ProjectLike, data: ProjectPeriodData, reversed: boolean): ProjectPeriodData {
    if (Array.isArray(p.groupPhases) && p.groupPhases.length > 0) {
        return { ...data, groupPhases: p.groupPhases, groupPhaseContemporary: p.groupPhaseContemporary ?? [], groupMembers: (p.groups ?? []).map(g => g.members ?? []) };
    }
    const suIds = (p.sus ?? []).map(x => x.id);
    const depth = depthOf(suIds, p.edges ?? []);
    const byDepth = (a: ID, b: ID): number => (depth.get(a) ?? 0) - (depth.get(b) ?? 0);
    let groups = (p.groups ?? []).filter(g => Array.isArray(g.members) && g.members.length > 0).map(g => ({ id: g.id, members: g.members! }));
    if (groups.length === 0) {
        const sorted = [...suIds].sort(byDepth);
        const size = Math.max(2, Math.min(12, Math.floor(sorted.length / 4)));
        for (let k = 0; k < 4 && (k + 1) * size <= sorted.length; k++) {
            const start = Math.floor((k * (sorted.length - size)) / 3);
            groups.push({ id: `synth${k}`, members: sorted.slice(start, start + size) });
        }
    }
    const all = groups;
    groups = groups.slice(0, 12);
    const groupPhases: GroupPhase[] = [];
    groups.forEach((g, gi) => {
        const members = [...g.members].sort(byDepth);
        const k = members.length >= 6 ? 3 : members.length >= 2 ? 2 : 1;
        const chunks: ID[][] = [];
        for (let i = 0; i < k; i++) chunks.push(members.slice(Math.floor((i * members.length) / k), Math.floor(((i + 1) * members.length) / k)));
        if (reversed && gi % 2 === 1) chunks.reverse();
        chunks.forEach((m, i) => groupPhases.push({ id: `gp-${g.id}-${i}`, name: `Phase ${i + 1}`, groupId: g.id, members: m }));
    });
    const groupPhaseContemporary: { a: ID; b: ID }[] = [];
    if (reversed) for (let gi = 0; gi + 1 < groups.length; gi += 2) groupPhaseContemporary.push({ a: `gp-${groups[gi].id}-0`, b: `gp-${groups[gi + 1].id}-0` });
    return { ...data, groupPhases, groupPhaseContemporary, groupMembers: all.map(g => g.members) };
}

/** Dieselben Perioden mit verknüpften Subphasen (jede zweite mögliche) und einer nicht datierenden. */
function withLinks(data: ProjectPeriodData): ProjectPeriodData {
    const chrono = buildPeriodChronologyTs(data.periods, data.periods.map(p => p.id));
    let k = 0;
    const periods = data.periods.map((p, i): Period => {
        const out = { ...p };
        if (periodLinkCandidateTs(chrono, p.id) !== undefined && k++ % 2 === 0) out.linkedToNext = true;
        if (i === data.periods.length - 2) out.undated = true;
        return out;
    });
    return { ...data, periods };
}

// ─── A  Datensätze ──────────────────────────────────────────────────────────
console.log('\nA  Datensätze');
// Datensätze liegen nicht im Repo: Ordner über `--data` nennen.
const genDir = arg('data') === undefined ? undefined : resolve(arg('data')!);
if (genDir === undefined) console.log('  – übersprungen: kein Ordner genannt (--data <Ordner mit *.hma.json>)');
for (const file of genDir === undefined ? [] : readdirSync(genDir).filter(f => f.endsWith('.hma.json')).sort()) {
    let p: ProjectLike;
    try {
        const raw = JSON.parse(readFileSync(join(genDir!, file), 'utf8')) as { project?: ProjectLike } & ProjectLike;
        p = raw.project ?? raw;
    } catch (err) {
        console.log(`  – ${file}: nicht lesbar (${(err as Error).message.slice(0, 60)})`);
        continue;
    }
    if (!Array.isArray(p.sus) || !Array.isArray(p.edges)) { console.log(`  – ${file}: keine sus/edges`); continue; }
    // Datensätze im Library-Format tragen Relationen OHNE Id — außerhalb des
    // Vertrags: dort muss die öffentliche Funktion der TypeScript-Fassung
    // gleichen (das Modul gibt ab); für den Modul-Vergleich bekommen sie Ids.
    let edges = p.edges;
    let note = '';
    if (edges.some(e => typeof e.id !== 'string')) {
        const a = JSON.stringify([...computeRedundantEdgeIds(edges)]);
        const b = JSON.stringify([...computeRedundantEdgeIdsTs(edges)]);
        total.comparisons++;
        if (a !== b) { total.deviations++; failed = true; console.log(`  ✗ ${file}: Relationen ohne Id — öffentlich ${a} ≠ TS ${b}`); }
        edges = edges.map((e, i) => ({ ...e, id: typeof e.id === 'string' ? e.id : `e${i}` }));
        note = ', Relationen ohne Id: Rohdaten über TS gleich, Modul mit Ersatz-Ids';
    }
    const suIds = p.sus.map(s => s.id);
    const data = withPhases(p, periodDataOf(p), false);
    const cases = buildProjectRulesCases(suIds, edges, p.sameAs ?? [], 300, data);
    const linked = buildProjectRulesCases(suIds, edges, p.sameAs ?? [], 30, withPhases(p, withLinks(data), true))[0];
    linked.label = 'Projekt verknüpft';
    cases.push(linked);
    const bounds = data.sus.filter(s => s.youngerOrEqualPeriodId !== undefined || s.olderOrEqualPeriodId !== undefined).length;
    absorb(`${file} (${p.sus.length} SUs, ${edges.length} Relationen, ${(p.sameAs ?? []).length} Gleichsetzungen, ${data.periods.length} Perioden, ${bounds} SUs mit Schranken, ${data.contemporary.length} Zeitgleich, ${data.groupPhases?.length ?? 0} Gruppenphasen${note})`, runRulesSelfTest(cases));
}

// ─── B  Zufallsfälle ────────────────────────────────────────────────────────
console.log(`\nB  Zufallsfälle Relationen (${FUZZ}, Startwert ${SEED})`);
const rnd = rulesRng(SEED);
const int = (n: number): number => Math.floor(rnd() * n);
const ODD = ['', ' ', 'ä', 'Ω→', '"', '\\', '\n', '😀', '0', '00', 'null', 'a\u0000b', ' ', 'é', 'é', '__proto__', 'constructor', 'toString'];
/** Stufe 2: Ids, deren Verkettung mit den Trennern der Vorlage („→", U+0001) zusammenfällt, und Ids wie Kopf-/Fuß-Knoten. */
const ODD2 = ['a', 'b', 'c', 'a→b', 'b→c', 'a\u0001b', 'b\u0001c', '→', '\u0001', '\u0000gp-head:g0p0', '\u0000gp-foot:g0p0', '\u0000gp-head:', '\u0000gp-foot:a', '', 'ä', '10', '9', '__proto__'];
const PH_ODD = ['', 'a', 'b', 'a\u0001b', 'b\u0001c', 'g0p0', '\u0000gp-head:g0p0', 'x→y', '__proto__', '\u0001'];
function makeCase(i: number, withPeriods = false, withClasses = false): RulesCase {
    const oddPool = withClasses ? ODD2 : ODD;
    // meist kleine, dichte Graphen (viele Kreise/Duplikate), ab und zu größere
    const nIds = rnd() < 0.9 ? 1 + int(12) : 12 + int(withPeriods ? 60 : 200);
    const useOdd = rnd() < 0.15;
    const pool: ID[] = [];
    for (let k = 0; k < nIds; k++) pool.push(useOdd && rnd() < 0.5 ? oddPool[int(oddPool.length)] : `n${k}`);
    const pick = (): ID => pool[int(pool.length)];
    const density = rnd();
    const nEdges = int(Math.max(1, Math.round(nIds * (0.3 + density * 2.5))));
    const acyclic = rnd() < (withPeriods ? 0.75 : 0.45);
    const edges: Edge[] = [];
    for (let k = 0; k < nEdges; k++) {
        let a = int(pool.length), b = int(pool.length);
        if (acyclic && a > b) [a, b] = [b, a];
        if (acyclic && a === b && rnd() < 0.9) continue;
        // doppelte Kanten-Ids kommen im Set der Redundanz nur einmal vor
        const id = rnd() < 0.03 ? `e${int(k + 1)}` : `e${k}`;
        edges.push({ id, from: pool[a], to: pool[b] });
        if (rnd() < 0.04) edges.push({ id: `e${k}d`, from: pool[a], to: pool[b] });
    }
    const pairs: SameAsPair[] = [];
    const nPairs = rnd() < 0.3 ? 0 : int(Math.max(1, Math.round(nIds * 0.6)));
    for (let k = 0; k < nPairs; k++) pairs.push({ id: `p${k}`, a: pick(), b: rnd() < 0.05 ? `x${int(5)}` : pick() });
    let suOrder: ID[] | undefined;
    const r = rnd();
    if (r < 0.75) {
        suOrder = [...new Set(pool)];
        for (let k = suOrder.length - 1; k > 0; k--) { const j = int(k + 1); [suOrder[k], suOrder[j]] = [suOrder[j], suOrder[k]]; }
        if (rnd() < 0.3) suOrder = suOrder.slice(0, int(suOrder.length + 1)); // unvollständig
        if (rnd() < 0.2 && suOrder.length > 0) suOrder.push(suOrder[int(suOrder.length)]); // doppelt
    } else if (r < 0.8) {
        suOrder = [];
    }
    const probes: [ID, ID][] = [];
    const nProbes = 1 + int(6);
    for (let k = 0; k < nProbes; k++) probes.push([rnd() < 0.05 ? 'fremd' : pick(), rnd() < 0.05 ? 'fremd2' : pick()]);
    const out: RulesCase = { label: `#${i}`, edges, pairs, suOrder, probes };
    if (withPeriods) out.periods = makePeriodPart(pool);
    if (withClasses) out.classes = makeClassPart(pool, edges);
    return out;
}

/** Zeitgleich-Paare und Gruppenphasen eines Zufallsfalls auf dem SU-Vorrat des Falls. */
function makeClassPart(suPool: ID[], edges: Edge[]): ClassRulesPart {
    const sus = [...new Set(suPool)];
    const pick = (): ID => (rnd() < 0.04 ? 'fremd' : sus[int(sus.length)]);
    const depth = depthOf(sus, edges);
    const layerOf = new Map<number, ID[]>();
    for (const id of sus) {
        const d = depth.get(id) ?? 0;
        const l = layerOf.get(d);
        if (l) l.push(id); else layerOf.set(d, [id]);
    }
    const layers = [...layerOf.values()].filter(l => l.length > 1);
    // „stimmig": Paare nur zwischen gleich tiefen SUs (kein Weg dazwischen)
    const coherent = rnd() < 0.6;
    const contemporary: ContemporaryPair[] = [];
    const nC = rnd() < 0.25 ? 0 : 1 + int(Math.max(1, Math.round(sus.length * 0.4)));
    for (let k = 0; k < nC; k++) {
        const id = rnd() < 0.05 ? `z${int(k + 1)}` : `z${k}`;
        if (coherent && layers.length > 0 && rnd() < 0.9) {
            const l = layers[int(layers.length)];
            contemporary.push({ id, a: l[int(l.length)], b: l[int(l.length)] });
        } else {
            contemporary.push({ id, a: pick(), b: pick() });
        }
    }
    const usePhOdd = rnd() < 0.1;
    const nG = rnd() < 0.15 ? 0 : 1 + int(3);
    const sorted = [...sus].sort((a, b) => (depth.get(a) ?? 0) - (depth.get(b) ?? 0));
    let groupPhases: GroupPhase[] = [];
    const memberSets: ID[][] = [];
    for (let g = 0; g < nG; g++) {
        const nPh = 1 + int(4);
        const ordered = rnd() < 0.6;
        // Gruppe = zusammenhängender Abschnitt der nach Tiefe sortierten SUs
        const size = Math.min(sorted.length, nPh + int(Math.max(1, sorted.length)));
        const start = int(sorted.length - size + 1);
        const own = sorted.slice(start, start + size);
        memberSets.push(rnd() < 0.5 ? own : [...own].reverse());
        for (let k = 0; k < nPh; k++) {
            let members: ID[];
            if (ordered) {
                members = own.slice(Math.floor((k * own.length) / nPh), Math.floor(((k + 1) * own.length) / nPh));
            } else {
                members = [];
                const n = int(4);
                for (let j = 0; j < n; j++) members.push(pick());
            }
            if (rnd() < 0.05 && members.length > 0) members.push(members[0]); // doppelt
            if (rnd() < 0.05) members.push(pick()); // fremd oder schon in einer anderen Phase
            const id = usePhOdd && rnd() < 0.5 ? PH_ODD[int(PH_ODD.length)] : `g${g}p${k}`;
            const name = rnd() < 0.1 ? ODD[int(ODD.length)] : rnd() < 0.2 ? `Ph ${int(3)}` : `Ph ${g}.${k}`;
            groupPhases.push({ id, name, groupId: rnd() < 0.03 ? 'gx' : `g${g}`, members });
        }
    }
    if (rnd() < 0.15) {
        // Phasen verschiedener Gruppen verschränkt (die Folge je Gruppe bleibt die der Liste)
        const mixed = [...groupPhases];
        for (let k = mixed.length - 1; k > 0; k--) { const j = int(k + 1); [mixed[k], mixed[j]] = [mixed[j], mixed[k]]; }
        groupPhases = mixed;
    }
    const groupPhaseContemporary: { a: ID; b: ID }[] = [];
    const nQ = groupPhases.length < 2 || rnd() < 0.5 ? 0 : 1 + int(3);
    for (let k = 0; k < nQ; k++) {
        groupPhaseContemporary.push({ a: rnd() < 0.05 ? 'gpx' : groupPhases[int(groupPhases.length)].id, b: groupPhases[int(groupPhases.length)].id });
    }
    return { contemporary, groupPhases, groupPhaseContemporary, memberSets, probeCount: 4 };
}

/** Perioden-Teil eines Zufallsfalls auf dem SU-Vorrat des Falls. */
function makePeriodPart(suPool: ID[]): PeriodRulesPart {
    const useOdd = rnd() < 0.12;
    let nP = rnd() < 0.06 ? 0 : rnd() < 0.9 ? 1 + int(9) : 10 + int(40);
    const ids: ID[] = [];
    for (let k = 0; k < nP; k++) ids.push(useOdd && rnd() < 0.4 ? ODD[int(ODD.length)] : `p${k}`);
    const pickP = (): ID => (nP === 0 || rnd() < 0.04 ? 'px' : ids[int(nP)]);
    // „wild": Kreise im Baum, mehrere Mütter, fremde und doppelte Phasen-Ids
    const wild = rnd() < 0.2;
    const list: Period[] = ids.map(id => ({ id, name: `P ${id}`, color: '#888', members: [] }));
    const sub = (i: number, id: ID): void => { (list[i].subPeriodIds ??= []).push(id); };
    const childShare = rnd();
    for (let k = 1; k < nP; k++) {
        if (rnd() < childShare) sub(wild ? int(nP) : int(k), ids[k]);
    }
    if (wild && nP > 0) {
        const extra = int(4);
        for (let k = 0; k < extra; k++) sub(int(nP), pickP());
    }
    // „geplant": Perioden mit Geschwister-Phasen (nur dort gibt es Verknüpfungen), stimmig datiert
    const planned = rnd() < 0.25;
    if (planned) {
        list.length = 0;
        ids.length = 0;
        const add = (id: ID, parent?: Period): Period => {
            const p: Period = { id, name: `P ${id}`, color: '#888', members: [] };
            list.push(p);
            ids.push(id);
            if (parent) (parent.subPeriodIds ??= []).push(id);
            return p;
        };
        const nTop = 2 + int(3);
        for (let t = 0; t < nTop; t++) {
            const top = add(`p${t}`);
            const nPh = int(5);
            for (let k = 0; k < nPh; k++) {
                const ph = add(`p${t}.${k}`, top);
                if (rnd() < 0.15) { add(`p${t}.${k}.0`, ph); add(`p${t}.${k}.1`, ph); }
            }
        }
        nP = list.length;
    }
    for (const p of list) {
        if (!p.subPeriodIds && rnd() < 0.3) p.subPeriodIds = [];
        if (rnd() < 0.07) p.undated = true; else if (rnd() < 0.1) p.undated = false;
        if (rnd() < 0.3) p.linkedToNext = true; else if (rnd() < 0.1) p.linkedToNext = false;
    }
    // Zuweisungen: meist eine Periode je SU, ab und zu zwei, doppelt, fremde SU
    const sus = [...new Set(suPool)];
    const assignShare = rnd();
    // „stimmig": SUs in der Reihenfolge des Vorrats (= Richtung der Relationen) auf die
    // Slot-Skala verteilt — Blatt, Mutter oder offen. Trifft Kaskade, Lösen und Verknüpfungen.
    const coherent = planned || (!wild && nP > 1 && rnd() < 0.4);
    if (coherent) {
        for (const p of list) if (rnd() < 0.5) p.linkedToNext = true;
        const chrono = buildPeriodChronologyTs(list, ids);
        const byId = new Map(list.map(p => [p.id, p]));
        const L = chrono.slots.length;
        sus.forEach((su, i) => {
            if (L === 0) return;
            const leaf = chrono.slots[Math.min(L - 1, Math.floor((i * L) / sus.length))];
            const r = rnd();
            if (r < 0.55) byId.get(leaf)!.members.push(su);
            else if (r < 0.7) byId.get(chrono.parentOf.get(leaf) ?? leaf)!.members.push(su);
            else if (r < 0.74) list[int(nP)].members.push(su);
        });
    } else if (nP > 0) {
        for (const su of sus) {
            if (rnd() < assignShare) list[int(nP)].members.push(su);
            if (rnd() < 0.04) list[int(nP)].members.push(su);
        }
        if (rnd() < 0.1) list[int(nP)].members.push('fremde-su');
    }
    // doppelter Perioden-Eintrag: Schlüssel-Position = erster, Datensatz = letzter
    if (nP > 0 && rnd() < 0.06) {
        const j = int(nP);
        const twin: Period = { ...list[j], members: rnd() < 0.5 ? [] : [...list[j].members].reverse() };
        if (rnd() < 0.5) twin.subPeriodIds = rnd() < 0.5 ? undefined : [pickP()];
        if (rnd() < 0.5) twin.undated = !list[j].undated;
        list.push(twin);
    }
    // Reihenfolge: meist wie die Liste, sonst gemischt, lückenhaft, mit fremden/doppelten Ids
    let allIds = list.map(p => p.id);
    const r = rnd();
    if (r < 0.3) for (let k = allIds.length - 1; k > 0; k--) { const j = int(k + 1); [allIds[k], allIds[j]] = [allIds[j], allIds[k]]; }
    if (rnd() < 0.1) allIds = allIds.slice(0, int(allIds.length + 1));
    if (rnd() < 0.1) allIds.splice(int(allIds.length + 1), 0, 'px');
    if (rnd() < 0.1 && allIds.length > 0) allIds.push(allIds[int(allIds.length)]);
    // Schranken
    const boundShare = rnd() < 0.3 ? 0 : rnd() * 0.6;
    const boundSus: BoundSu[] = sus.map(id => {
        const s: BoundSu = { id, name: `SU ${id}` };
        if (rnd() < boundShare) { s.youngerOrEqualPeriodId = pickP(); if (rnd() < 0.4) s.youngerBoundStrict = true; else if (rnd() < 0.1) s.youngerBoundStrict = false; }
        if (rnd() < boundShare) { s.olderOrEqualPeriodId = pickP(); if (rnd() < 0.4) s.olderBoundStrict = true; }
        if (rnd() < 0.02) s.olderBoundStrict = true; // streng ohne Periode
        return s;
    });
    if (rnd() < 0.05 && boundSus.length > 0) boundSus.push({ ...boundSus[int(boundSus.length)], olderOrEqualPeriodId: pickP() }); // doppelte SU
    const timePairs: { a: ID; b: ID }[] = [];
    const nPairs = rnd() < 0.4 ? 0 : int(Math.max(1, Math.round(sus.length * 0.4)));
    for (let k = 0; k < nPairs; k++) timePairs.push({ a: sus[int(sus.length)], b: rnd() < 0.05 ? 'fremd' : sus[int(sus.length)] });
    return { list, allIds, sus: boundSus, timePairs, probeCount: 4 };
}

{
    const t0 = performance.now();
    const BATCH = 2000;
    const hits = { cycle: 0, dup: 0, self: 0, redundant: 0, ok: 0, rep: 0, redIds: 0 };
    for (let done = 0; done < FUZZ; done += BATCH) {
        const cases: RulesCase[] = [];
        for (let i = done; i < Math.min(FUZZ, done + BATCH); i++) cases.push(makeCase(i));
        absorb(`Zufall ${done}…`, runRulesSelfTest(cases), true);
        // Abdeckung: was die Fälle tatsächlich auslösen
        for (const c of cases.slice(0, 200)) {
            for (const [a, b] of c.probes) {
                const v = validateEdgeTs(c.edges, a, b);
                if (!v.valid) { if (v.reason === 'would-create-cycle') hits.cycle++; else if (v.reason === 'duplicate') hits.dup++; else hits.self++; }
                else if (v.redundant) hits.redundant++; else hits.ok++;
            }
            if (buildSameAsRepTs(c.pairs, c.suOrder).size > 0) hits.rep++;
            if (computeRedundantEdgeIdsTs(c.edges).size > 0) hits.redIds++;
        }
    }
    console.log(`  ${failed ? '✗' : '✓'} ${FUZZ} Fälle in ${((performance.now() - t0) / 1000).toFixed(1)} s · Stichprobe: Kreis ${hits.cycle}, Duplikat ${hits.dup}, Selbst ${hits.self}, redundant ${hits.redundant}, frei ${hits.ok}, mit Klassen ${hits.rep}, mit redundanten Relationen ${hits.redIds}`);
}

// ─── B2  Zufallsfälle Perioden ──────────────────────────────────────────────
console.log(`\nB2 Zufallsfälle Perioden (${PFUZZ})`);
{
    const t0 = performance.now();
    const BATCH = 500;
    const failedBefore = failed;
    const hits: Record<string, number> = {};
    const hit = (k: string): void => { hits[k] = (hits[k] ?? 0) + 1; };
    for (let done = 0; done < PFUZZ; done += BATCH) {
        const cases: RulesCase[] = [];
        for (let i = done; i < Math.min(PFUZZ, done + BATCH); i++) cases.push(makeCase(i, true));
        absorb(`Perioden-Zufall ${done}…`, runRulesSelfTest(cases), true);
        // Abdeckung: was die Fälle tatsächlich auslösen (Stichprobe)
        for (const c of cases.slice(0, 60)) {
            const part = c.periods!;
            const chrono = buildPeriodChronologyTs(part.list, part.allIds);
            if (chrono.slots.length === 0) hit('ohne Slots');
            if (chrono.linkClassOf.size > 0) hit('mit Verknüpfung');
            if (chrono.undated.size > 0) hit('mit nicht datierend');
            if (chrono.flat.some(n => n.depth >= 2)) hit('Subphasen ≥ 2');
            if ([...chrono.span.values()].some(s => s.hi < s.lo)) hit('leere Spanne');
            const s2p = suToPeriodOf(part.list);
            const intr = intrinsicPeriodBoundsTs(part.sus, chrono);
            if (intr.size > 0) hit('mit Schranken');
            if (findPeriodViolationsTs(chrono, s2p, c.edges, part.sus).size > 0) hit('Widerspruch');
            for (const cls of new Set(chrono.linkClassOf.values())) {
                if (findLinkEnclosedSusTs(chrono, part.list, cls, c.edges, part.timePairs).length > 0) { hit('SUs zwischen Klassen-Phasen'); break; }
            }
            const su = part.sus[0]?.id ?? 'x';
            for (const p of part.list.slice(0, 4)) {
                const v = canAssignSuToPeriodTs(su, p.id, chrono, s2p, c.edges, intr);
                hit(v.valid ? 'Zuweisung frei' : `Zuweisung: ${v.reason}`);
                const o = canReorderPeriodTs(p.id, 'up', chrono, Object.fromEntries(part.list.map(q => [q.id, q])), c.edges);
                hit(o.valid ? 'Umordnen frei' : `Umordnen: ${o.reason}`);
                const a = canAddSubPeriodTs(part.list, p.id, part.list[part.list.length - 1].id);
                hit(a.ok ? 'Phase einhängen frei' : `Phase einhängen: ${a.reason}`);
            }
            for (const s of part.sus.slice(0, 6)) {
                const rm = canRemoveSuFromPeriodTs(s.id, chrono, s2p, c.edges);
                hit(rm.valid ? 'Lösen frei' : `Lösen: ${rm.reason}`);
                const p = part.list[part.list.length >> 1];
                if (p && findCascadePeriodNodesTs(s.id, p.id, chrono, s2p, c.edges).length > 0) hit('Kaskade nicht leer');
            }
            const bounds = computePeriodBoundsTs(chrono, s2p, c.edges, intr);
            const g = checkGroupBoundsTs({ olderOrEqualPeriodId: part.list[0]?.id, youngerOrEqualPeriodId: part.list[part.list.length - 1]?.id }, part.sus.slice(0, 4).map(s => s.id), bounds, chrono);
            hit(g.valid ? 'Gruppen-Schranke frei' : `Gruppen-Schranke: ${g.reason}`);
            for (const [from, to] of c.probes) {
                if (findRelationPeriodConflictTs({ sus: part.sus as SU[], periods: part.list, chrono }, c.edges, new Map(), from, to)) { hit('Relation gegen Datierung'); break; }
            }
        }
    }
    const bad = failed && !failedBefore;
    console.log(`  ${bad ? '✗' : '✓'} ${PFUZZ} Fälle in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    console.log(`     Stichprobe: ${Object.entries(hits).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
}

// ─── B3  Zufallsfälle Klassen ───────────────────────────────────────────────
console.log(`\nB3 Zufallsfälle Gleichsetzen, Zeitgleich, Gruppenphasen (${CFUZZ})`);
{
    const t0 = performance.now();
    const BATCH = 500;
    const failedBefore = failed;
    const hits: Record<string, number> = {};
    const hit = (k: string): void => { hits[k] = (hits[k] ?? 0) + 1; };
    for (let done = 0; done < CFUZZ; done += BATCH) {
        const cases: RulesCase[] = [];
        for (let i = done; i < Math.min(CFUZZ, done + BATCH); i++) cases.push(makeCase(i, true, true));
        absorb(`Klassen-Zufall ${done}…`, runRulesSelfTest(cases), true);
        // Abdeckung: was die Fälle tatsächlich auslösen (Stichprobe)
        for (const c of cases.slice(0, 60)) {
            const part = c.periods!;
            const cl = c.classes!;
            const chrono = buildPeriodChronologyTs(part.list, part.allIds);
            const inp: SameAsPeriodInput = { sus: part.sus, edges: c.edges, periods: part.list, sameAs: c.pairs, contemporary: cl.contemporary, chrono };
            const conflicts = findSameAsPeriodConflictsTs(inp);
            if (conflicts.length === 0) hit('Klassen-Datierung frei');
            for (const k of new Set(conflicts.map(x => x.kind))) hit(`Klassen-Datierung: ${k}`);
            for (const v of new Set(impliedPeriodAssignmentsTs(inp).map(x => x.via))) hit(`folgt aus: ${v}`);
            const timeRep = buildSameAsRepTs([...c.pairs, ...cl.contemporary]);
            const tw: TimeWorld = { timeRep, timeEdges: collapseEdges(c.edges, timeRep), contemporaryPairs: cl.contemporary };
            for (const [a, b] of c.probes.slice(0, 4)) {
                const s = canAddSameAsPairTs(c.pairs, c.edges, a, b);
                hit(s.valid ? 'Gleichsetzen frei' : `Gleichsetzen: ${s.reason}`);
                const z = canAddContemporaryPairTs(cl.contemporary, c.pairs, c.edges, part.list, a, b);
                hit(z.valid ? (z.propagate ? 'Zeitgleich frei + Übernahme' : 'Zeitgleich frei') : `Zeitgleich: ${z.reason}`);
                hit(contemporaryEdgeConflictTs(tw, a, b) ? 'Relation gegen Zeitgleich-Klasse' : 'Relation frei');
                if (contemporaryBlockedCandidatesTs(tw, a, 'incoming', part.sus.map(x => x.id)).size > 0) hit('gesperrte Kandidaten (Zeitgleich)');
            }
            const world: GroupPhaseWorld = { sus: part.sus, edges: c.edges, periods: part.list, sameAs: c.pairs, contemporary: cl.contemporary, groupPhases: cl.groupPhases, groupPhaseContemporary: cl.groupPhaseContemporary };
            const g = findGroupPhaseConflictTs(world);
            hit(g ? `Gruppenphasen: ${g.kind}` : cl.groupPhases.length === 0 ? 'ohne Gruppenphasen' : 'Gruppenphasen frei');
            const anchor = c.probes[0][0];
            if (groupPhaseBlockedCandidatesTs(world, anchor, 'outgoing', part.sus.map(x => x.id)).size > 0) hit('gesperrte Kandidaten (Gruppenphasen)');
            for (const m of cl.memberSets) {
                if (findEnclosedGroupCandidatesTs(m, c.edges, new Set()).length > 0) { hit('eingeschlossene SUs'); break; }
            }
        }
    }
    const bad = failed && !failedBefore;
    console.log(`  ${bad ? '✗' : '✓'} ${CFUZZ} Fälle in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    console.log(`     Stichprobe: ${Object.entries(hits).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
}

// ─── C  Außerhalb des Vertrags ──────────────────────────────────────────────
console.log('\nC  Eingaben außerhalb des Vertrags (öffentliche Funktionen, Modul an)');
{
    const outcome = (f: () => unknown): string => {
        try {
            return rulesCanon(f()) ?? 'undefined';
        } catch (err) {
            return `wirft ${(err as Error).constructor.name}`;
        }
    };
    const lone = 'a\ud800';
    const lone2 = 'a\ud801';
    const any = (v: unknown): never => v as never;
    const E = (id: unknown, from: unknown, to: unknown): Edge => ({ id, from, to }) as Edge;
    const base = [E('1', 'a', 'b'), E('2', 'b', 'c'), E('3', 'a', 'c')];
    const checks: [string, () => unknown, () => unknown][] = [
        ['Surrogat-Ids: Kante', () => validateEdge([E('1', lone, lone2), E('2', lone2, 'c')], 'c', lone), () => validateEdgeTs([E('1', lone, lone2), E('2', lone2, 'c')], 'c', lone)],
        ['Surrogat-Ids: Klassen', () => buildSameAsRep([{ id: 'p', a: lone, b: lone2 }]), () => buildSameAsRepTs([{ id: 'p', a: lone, b: lone2 }])],
        ['Surrogat-Ids: Redundanz', () => computeRedundantEdgeIds([E(lone, 'a', 'b'), E(lone2, 'b', 'c'), E('x', 'a', 'c')]), () => computeRedundantEdgeIdsTs([E(lone, 'a', 'b'), E(lone2, 'b', 'c'), E('x', 'a', 'c')])],
        ['Zahl als Id: Kante', () => validateEdge([E('1', 1, 2), E('2', 2, 3)], any(3), any(1)), () => validateEdgeTs([E('1', 1, 2), E('2', 2, 3)], any(3), any(1))],
        ['Zahl gegen Text: Kante', () => validateEdge([E('1', 1, '2'), E('2', '2', 3)], '3', '1'), () => validateEdgeTs([E('1', 1, '2'), E('2', '2', 3)], '3', '1')],
        ['fehlendes Feld: Kante', () => validateEdge([E('1', 'a', undefined), E('2', 'b', 'c')], 'c', 'a'), () => validateEdgeTs([E('1', 'a', undefined), E('2', 'b', 'c')], 'c', 'a')],
        ['fehlendes Feld: Weg', () => findForwardPath([E('1', 'a', undefined), E('2', undefined, 'c')], 'a', 'c', false), () => findForwardPathTs([E('1', 'a', undefined), E('2', undefined, 'c')], 'a', 'c', false)],
        ['Ziel undefined: Weg', () => findForwardPath(base, 'a', any(undefined), false), () => findForwardPathTs(base, 'a', any(undefined), false)],
        ['Zahl als Id: Klassen', () => buildSameAsRep([{ id: 'p', a: any(1), b: any(2) }, { id: 'q', a: any(2), b: '1' }], any([2, 1])), () => buildSameAsRepTs([{ id: 'p', a: any(1), b: any(2) }, { id: 'q', a: any(2), b: '1' }], any([2, 1]))],
        ['suOrder null: Klassen', () => buildSameAsRep([{ id: 'p', a: 'a', b: 'b' }], any(null)), () => buildSameAsRepTs([{ id: 'p', a: 'a', b: 'b' }], any(null))],
        ['Kanten-Id fehlt: Redundanz', () => computeRedundantEdgeIds([E(undefined, 'a', 'b'), E(undefined, 'b', 'c'), E(undefined, 'a', 'c')]), () => computeRedundantEdgeIdsTs([E(undefined, 'a', 'b'), E(undefined, 'b', 'c'), E(undefined, 'a', 'c')])],
        ['Zahl in rep: Redundanz', () => computeRedundantEdgeIdsAcrossSameAs(base, new Map(any([['b', 5]]))), () => computeRedundantEdgeIdsAcrossSameAsTs(base, new Map(any([['b', 5]])))],
        ['edges undefined: Kante', () => validateEdge(any(undefined), 'a', 'b'), () => validateEdgeTs(any(undefined), 'a', 'b')],
        ['pairs undefined: Klassen', () => buildSameAsRep(any(undefined)), () => buildSameAsRepTs(any(undefined))],
        ['Paar null: Klassen', () => buildSameAsRep(any([null])), () => buildSameAsRepTs(any([null]))],
    ];

    // ── Stufe 1: Perioden und Schranken ──
    const PP = (id: unknown, members: unknown, extra: Record<string, unknown> = {}): Period => ({ id, name: String(id), color: '#888', members, ...extra }) as Period;
    const pl: Period[] = [PP('A', ['a']), PP('B', ['b'], { subPeriodIds: ['B1', 'B2'] }), PP('B1', ['c'], { linkedToNext: true }), PP('B2', ['d']), PP('C', ['e', 'f'])];
    const pids = pl.map(p => p.id);
    const ch = buildPeriodChronologyTs(pl, pids);
    const s2p = suToPeriodOf(pl);
    const ed = [E('1', 'a', 'b'), E('2', 'b', 'c'), E('3', 'c', 'd'), E('4', 'd', 'e'), E('5', 'x', 'f')];
    const bs: BoundSu[] = [{ id: 'a', name: 'a', olderOrEqualPeriodId: 'B' }, { id: 'x', name: 'x', youngerOrEqualPeriodId: 'B1', youngerBoundStrict: true }, { id: 'e', name: 'e' }];
    const intr = intrinsicPeriodBoundsTs(bs, ch);
    const bounds = computePeriodBoundsTs(ch, s2p, ed, intr);
    const byId = Object.fromEntries(pl.map(p => [p.id, p]));
    const rbase = { sus: bs as SU[], periods: pl, chrono: ch };
    /** Chronologie mit einem veränderten Feld. */
    const chWith = (patch: Record<string, unknown>): PeriodChronology => ({ ...ch, ...patch }) as PeriodChronology;
    const pair = <T,>(name: string, pub: (...a: never[]) => T, ts: (...a: never[]) => T, ...args: unknown[]): void => {
        checks.push([name, () => pub(...(args as never[])), () => ts(...(args as never[]))]);
    };
    const chain: Period[] = [];
    for (let i = 0; i < 2100; i++) chain.push(PP(`k${i}`, [`s${i}`], i < 2099 ? { subPeriodIds: [`k${i + 1}`] } : {}));

    pair('Zahl als Perioden-Id: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [PP(1, ['a']), PP(2, ['b'], { subPeriodIds: [1] })], [1, 2]);
    pair('Zahl gegen Text: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [PP(1, ['a']), PP('1', ['b'])], ['1', 1]);
    pair('Surrogat-Perioden-Id: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [PP(lone, ['a']), PP(lone2, ['b'])], [lone2, lone]);
    pair('Phasen null: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [PP('A', ['a'], { subPeriodIds: null }), PP('B', [])], ['A', 'B']);
    pair('Zahl als Phase: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [PP('A', [], { subPeriodIds: [5, 'B'] }), PP('B', [])], ['A', 'B']);
    // eslint-disable-next-line no-sparse-arrays
    pair('Loch in Phasen: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [PP('A', [], { subPeriodIds: [, 'B'] }), PP('B', [])], ['A', 'B']);
    pair('nicht datierend = 1: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [PP('A', [], { undated: 1 }), PP('B', [], { undated: 0 }), PP('C', [], { undated: 'ja' })], ['A', 'B', 'C']);
    pair('verknüpft = Text: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [PP('M', [], { subPeriodIds: ['A', 'B'] }), PP('A', [], { linkedToNext: 'ja' }), PP('B', [], { linkedToNext: 1 })], ['M', 'A', 'B']);
    pair('Reihenfolge undefined: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, pl, undefined);
    pair('Reihenfolge mit Zahl: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, pl, ['C', 7, 'A']);
    pair('Perioden undefined: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, undefined, pids);
    pair('Periode null: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, [null], pids);
    pair('2100 Ebenen tief: Chronologie', buildPeriodChronology, buildPeriodChronologyTs, chain, chain.map(p => p.id));
    pair('Zahl: Partner', periodLinkCandidate, periodLinkCandidateTs, ch, 5);
    pair('undefined: Partner', periodLinkCandidate, periodLinkCandidateTs, ch, undefined);
    pair('Chronologie ohne flat: Partner', periodLinkCandidate, periodLinkCandidateTs, chWith({ flat: undefined }), 'B1');
    pair('Tiefe als Bruch: Partner', periodLinkCandidate, periodLinkCandidateTs, chWith({ flat: ch.flat.map(n => ({ ...n, depth: n.depth + 0.5 })) }), 'B1');
    pair('Zahl als Mutter: Phase einhängen', canAddSubPeriod, canAddSubPeriodTs, pl, 1, 'B');
    pair('Kind undefined: Phase einhängen', canAddSubPeriod, canAddSubPeriodTs, pl, 'B', undefined);
    pair('Phasen mit Zahl: Phase einhängen', canAddSubPeriod, canAddSubPeriodTs, [PP('A', [], { subPeriodIds: [3] }), PP('B', [])], 'B', 'A');
    pair('Schranke als Zahl: eigene Schranken', intrinsicPeriodBounds, intrinsicPeriodBoundsTs, [{ id: 'a', olderOrEqualPeriodId: 5 }], ch);
    pair('streng = 1: eigene Schranken', intrinsicPeriodBounds, intrinsicPeriodBoundsTs, [{ id: 'a', olderOrEqualPeriodId: 'B', olderBoundStrict: 1 }, { id: 'b', youngerOrEqualPeriodId: 'B', youngerBoundStrict: 'x' }], ch);
    pair('SU-Id Zahl: eigene Schranken', intrinsicPeriodBounds, intrinsicPeriodBoundsTs, [{ id: 7, olderOrEqualPeriodId: 'B' }], ch);
    pair('Schranke null: eigene Schranken', intrinsicPeriodBounds, intrinsicPeriodBoundsTs, [{ id: 'a', olderOrEqualPeriodId: null, youngerOrEqualPeriodId: 'C' }], ch);
    pair('Skala als Liste: eigene Schranken', intrinsicPeriodBounds, intrinsicPeriodBoundsTs, bs, ['A', 'B1', 'B2', 'C']);
    pair('Skala mit Zahl: eigene Schranken', intrinsicPeriodBounds, intrinsicPeriodBoundsTs, bs, ['A', 2, 'C']);
    pair('Skala undefined: eigene Schranken', intrinsicPeriodBounds, intrinsicPeriodBoundsTs, bs, undefined);
    pair('SUs undefined: eigene Schranken', intrinsicPeriodBounds, intrinsicPeriodBoundsTs, undefined, ch);
    pair('Zuweisung auf Zahl: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, new Map<string, unknown>([['a', 5], ['b', 'B']]), ed, intr);
    pair('Zuweisung als Objekt: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, { a: 'A' }, ed, intr);
    pair('Relation ohne from: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, [E('1', undefined, 'b'), E('2', 'b', 'c')], intr);
    pair('Relation ohne Id: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, [E(undefined, 'a', 'b'), E(undefined, 'b', 'c')], intr);
    pair('eigene Schranke NaN: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, ed, new Map([['a', { younger: NaN, older: 1 }]]));
    pair('eigene Schranke unendlich: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, ed, new Map([['a', { younger: -Infinity }], ['x', { older: Infinity }]]));
    pair('eigene Schranke Bruch: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, ed, new Map([['a', { younger: 0.5, older: 2.5 }]]));
    pair('eigene Schranke −0: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, ed, new Map([['a', { younger: -0, older: -0 }]]));
    pair('eigene Schranke Text: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, ed, new Map([['a', { younger: '1' }]]));
    pair('eigene Schranke leer: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, ed, new Map([['a', {}], ['b', { younger: undefined, older: undefined }]]));
    pair('eigene Schranke null: Schranken', computePeriodBounds, computePeriodBoundsTs, ch, s2p, ed, new Map([['a', null]]));
    pair('Slots mit Loch: Schranken', computePeriodBounds, computePeriodBoundsTs, chWith({ slots: ['A', undefined, 'C'] }), s2p, ed, intr);
    pair('Spanne NaN: Schranken', computePeriodBounds, computePeriodBoundsTs, chWith({ span: new Map([...ch.span].map(([k, v]) => [k, k === 'B' ? { lo: NaN, hi: v.hi } : v])) }), s2p, ed, intr);
    pair('Spanne Bruch: Schranken', computePeriodBounds, computePeriodBoundsTs, chWith({ span: new Map([...ch.span].map(([k, v]) => [k, { lo: v.lo + 0.5, hi: v.hi + 0.5 }])) }), s2p, ed, intr);
    pair('Spanne als Objekt: Schranken', computePeriodBounds, computePeriodBoundsTs, chWith({ span: Object.fromEntries(ch.span) }), s2p, ed, intr);
    pair('linkSpan fehlt: Schranken', computePeriodBounds, computePeriodBoundsTs, chWith({ linkSpan: undefined }), s2p, ed, intr);
    pair('Skala als Liste: Schranken', computePeriodBounds, computePeriodBoundsTs, ['A', 'B', 'C'], new Map([['a', 'A'], ['c', 'B'], ['e', 'C']]), ed, undefined);
    pair('Zahl als SU: Zuweisen', canAssignSuToPeriod, canAssignSuToPeriodTs, 1, 'B', ch, s2p, ed, intr);
    pair('Periode undefined: Zuweisen', canAssignSuToPeriod, canAssignSuToPeriodTs, 'a', undefined, ch, s2p, ed, intr);
    pair('Periode leer: Zuweisen', canAssignSuToPeriod, canAssignSuToPeriodTs, 'a', '', ch, s2p, ed, intr);
    pair('Skala als Liste: Zuweisen', canAssignSuToPeriod, canAssignSuToPeriodTs, 'b', 'C', ['A', 'B', 'C'], new Map([['a', 'A'], ['c', 'B']]), ed);
    pair('SU undefined: Lösen', canRemoveSuFromPeriod, canRemoveSuFromPeriodTs, undefined, ch, s2p, ed);
    pair('Zuweisung null: Lösen', canRemoveSuFromPeriod, canRemoveSuFromPeriodTs, 'c', ch, null, ed);
    pair('Richtung unbekannt: Umordnen', canReorderPeriod, canReorderPeriodTs, 'B', 'quer', ch, byId, ed);
    pair('Perioden-Tabelle lückenhaft: Umordnen', canReorderPeriod, canReorderPeriodTs, 'B', 'up', ch, { B: byId.B }, ed);
    pair('Mitglieder fehlen: Umordnen', canReorderPeriod, canReorderPeriodTs, 'B', 'down', ch, { ...byId, C: { id: 'C' } }, ed);
    pair('Mitglied als Zahl: Umordnen', canReorderPeriod, canReorderPeriodTs, 'C', 'up', ch, { ...byId, C: { members: [1, 'e'] } }, ed);
    pair('Perioden-Tabelle als Map: Umordnen', canReorderPeriod, canReorderPeriodTs, 'B', 'up', ch, new Map(Object.entries(byId)), ed);
    {
        // Perioden-Ids, die es am Objekt-Prototyp gibt: per Zuweisung (setzt bei `__proto__` den Prototyp) und geerbt
        const names = ['__proto__', 'constructor', 'toString', 'A'];
        const odd: Period[] = [PP('M', [], { subPeriodIds: names }), ...names.map((id, i) => PP(id, [['a', 'b', 'c', 'e'][i]]))];
        const oddCh = buildPeriodChronologyTs(odd, odd.map(p => p.id));
        const assigned: Record<string, Period> = {};
        for (const p of odd) assigned[p.id] = p;
        const partial: Record<string, Period> = { M: odd[0], A: odd[4] };
        const hidden: Record<string, Period> = { M: odd[0], A: odd[4] };
        Object.defineProperty(hidden, 'toString', { value: odd[3], enumerable: false });
        for (const id of names) {
            for (const dir of ['up', 'down']) {
                pair(`Tabelle per Zuweisung, ${id} ${dir}: Umordnen`, canReorderPeriod, canReorderPeriodTs, id, dir, oddCh, assigned, ed);
                pair(`Tabelle mit Geerbtem, ${id} ${dir}: Umordnen`, canReorderPeriod, canReorderPeriodTs, id, dir, oddCh, partial, ed);
                pair(`Tabelle nicht aufzählbar, ${id} ${dir}: Umordnen`, canReorderPeriod, canReorderPeriodTs, id, dir, oddCh, hidden, ed);
            }
        }
    }
    pair('Zahl als Periode: Kaskade', findCascadePeriodNodes, findCascadePeriodNodesTs, 'c', 3, ch, s2p, ed);
    pair('Relationen null: Kaskade', findCascadePeriodNodes, findCascadePeriodNodesTs, 'c', 'C', ch, s2p, null);
    pair('SU ohne Id: Widersprüche', findPeriodViolations, findPeriodViolationsTs, ch, s2p, ed, [{ olderOrEqualPeriodId: 'B' }, ...bs]);
    pair('SU null: Widersprüche', findPeriodViolations, findPeriodViolationsTs, ch, s2p, ed, [null]);
    pair('Klasse mit Zahl: SUs dazwischen', findLinkEnclosedSus, findLinkEnclosedSusTs, ch, pl, ['B1', 2], ed, []);
    pair('Paar ohne a: SUs dazwischen', findLinkEnclosedSus, findLinkEnclosedSusTs, ch, pl, ['B1', 'B2'], ed, [{ b: 'c' }]);
    pair('Paare null: SUs dazwischen', findLinkEnclosedSus, findLinkEnclosedSusTs, ch, pl, ['B1', 'B2'], ed, null);
    pair('Mitglieder fehlen: SUs dazwischen', findLinkEnclosedSus, findLinkEnclosedSusTs, ch, [{ id: 'B1' }, PP('B2', ['d'])], ['B1', 'B2'], ed, []);
    pair('Klasse undefined: SUs dazwischen', findLinkEnclosedSus, findLinkEnclosedSusTs, ch, pl, undefined, ed, []);
    pair('Zahl in rep: Relation gegen Datierung', findRelationPeriodConflict, findRelationPeriodConflictTs, rbase, ed, new Map([['b', 5]]), 'e', 'a');
    pair('Quelle undefined: Relation gegen Datierung', findRelationPeriodConflict, findRelationPeriodConflictTs, rbase, ed, new Map(), undefined, 'a');
    pair('SU ohne Name: Relation gegen Datierung', findRelationPeriodConflict, findRelationPeriodConflictTs, { ...rbase, sus: [{ id: 'a' }, { id: 'e' }] }, ed, new Map(), 'e', 'a');
    pair('rep als Objekt: Relation gegen Datierung', findRelationPeriodConflict, findRelationPeriodConflictTs, rbase, ed, { b: 'a' }, 'e', 'a');
    for (const slot of [1.5, NaN, -0, Infinity, -Infinity, '1', null, undefined, 2 ** 53, -1, 1e21]) {
        pair(`Slot ${String(slot)}: Schranken-Periode`, boundPeriodForSlot, boundPeriodForSlotTs, ch, 'younger', slot);
        pair(`Slot ${String(slot)}: Schranken aus Slots`, boundsFromSlots, boundsFromSlotsTs, ch, slot, slot);
    }
    pair('Seite unbekannt: Schranken-Periode', boundPeriodForSlot, boundPeriodForSlotTs, ch, 'quer', 1);
    pair('null: Schranken-Bereich', boundsInterval, boundsIntervalTs, null, ch);
    pair('Zahl als Periode: Schranken-Bereich', boundsInterval, boundsIntervalTs, { olderOrEqualPeriodId: 5 }, ch);
    pair('streng = 1: Schranken-Bereich', boundsInterval, boundsIntervalTs, { olderOrEqualPeriodId: 'B', olderBoundStrict: 1, youngerOrEqualPeriodId: 'C', youngerBoundStrict: 0 }, ch);
    pair('leere Periode: Schranken-Bereich', boundsInterval, boundsIntervalTs, { olderOrEqualPeriodId: '', youngerOrEqualPeriodId: 'B' }, ch);
    pair('Zahl als Mitglied: Gruppen-Schranken', implicitGroupBounds, implicitGroupBoundsTs, [1, 'a'], bounds, ch);
    // eslint-disable-next-line no-sparse-arrays
    pair('Loch in Mitgliedern: Gruppen-Schranken', implicitGroupBounds, implicitGroupBoundsTs, ['a', , 'c'], bounds, ch);
    pair('Schranke unendlich: Gruppen-Schranken', implicitGroupBounds, implicitGroupBoundsTs, ['a', 'c'], new Map([['a', { younger: -Infinity, older: Infinity }], ['c', { younger: NaN, older: 1.5 }]]), ch);
    pair('Schranken als Objekt: Gruppen-Schranken', implicitGroupBounds, implicitGroupBoundsTs, ['a'], { a: { younger: 0, older: 1 } }, ch);
    pair('Schranke ohne Felder: Gruppen-Schranken', implicitGroupBounds, implicitGroupBoundsTs, ['a', 'c'], new Map([['a', {}], ['c', { younger: null, older: null }]]), ch);
    pair('Mitglieder undefined: Gruppen-Prüfung', checkGroupBounds, checkGroupBoundsTs, { olderOrEqualPeriodId: 'B' }, undefined, bounds, ch);
    pair('Schranke Text: Gruppen-Prüfung', checkGroupBounds, checkGroupBoundsTs, { olderOrEqualPeriodId: 'B', youngerOrEqualPeriodId: 'C' }, ['a', 'e'], new Map([['a', { younger: '0', older: '1' }]]), ch);
    pair('Bereich als Text: Gruppen-Prüfung', checkGroupBounds, checkGroupBoundsTs, 'B', ['a'], bounds, ch);
    pair('streng = Text: Gruppen-Prüfung', checkGroupBounds, checkGroupBoundsTs, { olderOrEqualPeriodId: 'A', olderBoundStrict: 'ja' }, ['a', 'e'], bounds, ch);

    // ── Stufe 2: Gleichsetzen, Zeitgleich, Gruppenphasen ──
    {
        const named: BoundSu[] = ['a', 'b', 'c', 'd', 'e', 'f', 'x'].map(id => ({ id, name: `SU ${id}`, ...(id === 'x' ? { youngerOrEqualPeriodId: 'B1' } : {}) }));
        const sa: SameAsPair[] = [{ id: 's1', a: 'c', b: 'f' }];
        const zc: ContemporaryPair[] = [{ id: 'z1', a: 'b', b: 'x' }];
        const gps: GroupPhase[] = [
            { id: 'p1', name: 'P1', groupId: 'g', members: ['d', 'e'] },
            { id: 'p2', name: 'P2', groupId: 'g', members: ['a', 'b'] },
        ];
        const world: GroupPhaseWorld = { sus: named, edges: ed, periods: pl, sameAs: sa, contemporary: zc, groupPhases: gps, groupPhaseContemporary: [] };
        const sap: SameAsPeriodInput = { sus: named, edges: ed, periods: pl, sameAs: sa, contemporary: zc, chrono: ch };
        const tRep = buildSameAsRepTs([...sa, ...zc]);
        const tw: TimeWorld = { timeRep: tRep, timeEdges: collapseEdges(ed, tRep), contemporaryPairs: zc };
        const cand = ['a', 'b', 'c', 'd', 'e', 'f', 'x'];
        const W = (patch: Record<string, unknown>): GroupPhaseWorld => ({ ...world, ...patch }) as GroupPhaseWorld;
        const S = (patch: Record<string, unknown>): SameAsPeriodInput => ({ ...sap, ...patch }) as SameAsPeriodInput;
        const T = (patch: Record<string, unknown>): TimeWorld => ({ ...tw, ...patch }) as TimeWorld;
        /** Die Abfragen von `chronologicalReach` als vergleichbarer Wert. */
        const reach = (f: typeof chronologicalReach) => (edges: Edge[], rep: Map<ID, ID>, a: ID): unknown => {
            const r = f(edges, rep, a);
            return [...cand, 5 as unknown as ID, undefined as unknown as ID].map(b => [r.connected(b), r.pathTo(b)]);
        };
        function* gen(): Generator<ID> { yield 'a'; yield 'c'; }

        pair('Zahl als Id: Gleichsetzen', canAddSameAsPair, canAddSameAsPairTs, [{ id: 's', a: 1, b: 2 }], ed, 1, 'a');
        pair('Zahl gegen Text: Gleichsetzen', canAddSameAsPair, canAddSameAsPairTs, [{ id: 's', a: 'a', b: 1 }], ed, 'a', '1');
        pair('Paar ohne b: Gleichsetzen', canAddSameAsPair, canAddSameAsPairTs, [{ id: 's', a: 'a' }], ed, 'a', 'c');
        pair('Paare null: Gleichsetzen', canAddSameAsPair, canAddSameAsPairTs, null, ed, 'a', 'c');
        pair('Relationen undefined: Gleichsetzen', canAddSameAsPair, canAddSameAsPairTs, sa, undefined, 'a', 'c');
        pair('b undefined: Gleichsetzen', canAddSameAsPair, canAddSameAsPairTs, sa, ed, 'a', undefined);
        pair('Surrogat-Id: Gleichsetzen', canAddSameAsPair, canAddSameAsPairTs, [{ id: 's', a: lone, b: 'c' }], [E('1', lone2, 'c'), E('2', 'a', lone)], lone2, 'a');
        pair('Relation ohne to: Gleichsetzen', canAddSameAsPair, canAddSameAsPairTs, sa, [E('1', 'a', undefined), E('2', 'b', 'c')], 'a', 'c');
        pair('Zahl in rep: Reichweite', reach(chronologicalReach), reach(chronologicalReachTs), ed, new Map([['b', 5], ['x', 5]]), 'a');
        pair('rep als Objekt: Reichweite', reach(chronologicalReach), reach(chronologicalReachTs), ed, { b: 'x' }, 'a');
        pair('Start undefined: Reichweite', reach(chronologicalReach), reach(chronologicalReachTs), ed, tRep, undefined);
        pair('Start als Zahl: Reichweite', reach(chronologicalReach), reach(chronologicalReachTs), [E('1', 1, 'a'), E('2', 'a', 'b')], tRep, 1);
        pair('Relation ohne from: Reichweite', reach(chronologicalReach), reach(chronologicalReachTs), [E('1', undefined, 'b'), E('2', 'b', 'c')], tRep, 'b');
        for (const [name, pub, ts] of [
            ['Klassen-Datierung', findSameAsPeriodConflicts, findSameAsPeriodConflictsTs],
            ['Folge-Zuweisungen', impliedPeriodAssignments, impliedPeriodAssignmentsTs],
        ] as const) {
            pair<unknown>(`Name als Zahl: ${name}`, pub, ts, S({ sus: named.map(x => ({ ...x, name: 7 })) }));
            pair<unknown>(`SU ohne Name: ${name}`, pub, ts, S({ sus: named.map(x => ({ id: x.id })) }));
            pair<unknown>(`SU-Id als Zahl: ${name}`, pub, ts, S({ sus: [...named, { id: 9, name: 'neun' }] }));
            pair<unknown>(`Zeitgleich null: ${name}`, pub, ts, S({ contemporary: null }));
            pair<unknown>(`Zeitgleich mit Zahl: ${name}`, pub, ts, S({ contemporary: [{ a: 'b', b: 3 }] }));
            pair<unknown>(`Gleichsetzung ohne a: ${name}`, pub, ts, S({ sameAs: [{ b: 'c' }] }));
            pair<unknown>(`Periode ohne Name: ${name}`, pub, ts, S({ periods: pl.map(x => ({ id: x.id, members: x.members })) }));
            pair<unknown>(`Mitglied als Zahl: ${name}`, pub, ts, S({ periods: [PP('A', ['a', 4]), ...pl.slice(1)] }));
            pair<unknown>(`Perioden undefined: ${name}`, pub, ts, S({ periods: undefined }));
            pair<unknown>(`SUs null: ${name}`, pub, ts, S({ sus: null }));
            pair<unknown>(`Relation ohne to: ${name}`, pub, ts, S({ edges: [{ from: 'a' }, { from: 'b', to: 'c' }] }));
            pair<unknown>(`Spanne als Bruch: ${name}`, pub, ts, S({ chrono: chWith({ span: new Map([...ch.span].map(([k, v]) => [k, { lo: v.lo + 0.5, hi: v.hi + 0.5 }])) }) }));
            pair<unknown>(`Chronologie undefined: ${name}`, pub, ts, S({ chrono: undefined }));
            pair<unknown>(`Eingabe null: ${name}`, pub, ts, null);
        }
        pair('Zahl als Id: Zeitgleich', canAddContemporaryPair, canAddContemporaryPairTs, zc, sa, ed, pl, 1, 'a');
        pair('dieselbe SU: Zeitgleich', canAddContemporaryPair, canAddContemporaryPairTs, zc, sa, ed, pl, 'a', 'a');
        pair('Paar mit Zahl: Zeitgleich', canAddContemporaryPair, canAddContemporaryPairTs, [{ id: 'z', a: 'b', b: 2 }], sa, ed, pl, 'a', 'x');
        pair('Gleichsetzungen undefined: Zeitgleich', canAddContemporaryPair, canAddContemporaryPairTs, zc, undefined, ed, pl, 'a', 'x');
        pair('Perioden null: Zeitgleich', canAddContemporaryPair, canAddContemporaryPairTs, zc, sa, ed, null, 'a', 'f');
        pair('Mitglieder fehlen: Zeitgleich', canAddContemporaryPair, canAddContemporaryPairTs, zc, sa, ed, [{ id: 'A' }, PP('C', ['e', 'f'])], 'a', 'f');
        pair('Mitglied als Zahl: Zeitgleich', canAddContemporaryPair, canAddContemporaryPairTs, zc, sa, ed, [PP('A', ['a', 1]), PP('C', ['f'])], 'a', 'f');
        pair('Perioden-Id als Zahl: Zeitgleich', canAddContemporaryPair, canAddContemporaryPairTs, zc, sa, [], [PP(1, ['a']), PP(2, ['f'])], 'a', 'f');
        pair('Welt null: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, null, 'a', 'b');
        pair('timeRep als Objekt: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, T({ timeRep: { b: 'x' } }), 'x', 'a');
        pair('Paar ohne Id: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, T({ contemporaryPairs: [{ a: 'b', b: 'x' }] }), 'x', 'a');
        pair('Paar mit Zahl: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, T({ contemporaryPairs: [{ id: 'z', a: 'b', b: 4 }] }), 'x', 'a');
        pair('Quelle als Zahl: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, tw, 3, 'a');
        pair('geplant mit Zahl: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, tw, 'e', 'f', [{ from: 1, to: 'a' }, { from: 'c', to: 'x' }]);
        pair('geplant null: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, tw, 'x', 'a', null);
        pair('geplant fehlt: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, tw, 'x', 'a');
        pair('Relationen fehlen: Relation gegen Zeitgleich', contemporaryEdgeConflict, contemporaryEdgeConflictTs, T({ timeEdges: undefined }), 'x', 'a');
        pair('Richtung unbekannt: gesperrte Kandidaten', contemporaryBlockedCandidates, contemporaryBlockedCandidatesTs, tw, 'a', 'quer', cand);
        pair('Kandidat als Zahl: gesperrte Kandidaten', contemporaryBlockedCandidates, contemporaryBlockedCandidatesTs, tw, 'a', 'incoming', ['x', 2, 'e']);
        pair('Kandidaten undefined: gesperrte Kandidaten', contemporaryBlockedCandidates, contemporaryBlockedCandidatesTs, tw, 'a', 'outgoing', undefined);
        pair('Anker undefined: gesperrte Kandidaten', contemporaryBlockedCandidates, contemporaryBlockedCandidatesTs, tw, undefined, 'outgoing', cand);
        pair('Kandidaten als Menge: gesperrte Kandidaten', contemporaryBlockedCandidates, contemporaryBlockedCandidatesTs, tw, 'e', 'incoming', new Set(cand));
        pair('Gruppenphasen undefined: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ groupPhases: undefined }));
        pair('Name als Zahl: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ groupPhases: gps.map(x => ({ ...x, name: 3 })) }));
        pair('Mitglied als Zahl: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ groupPhases: [{ ...gps[0], members: ['d', 5] }, gps[1]] }));
        pair('Phase ohne Gruppe: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ groupPhases: gps.map(x => ({ id: x.id, name: x.name, members: x.members })) }));
        pair('Mitglieder fehlen: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ groupPhases: [{ id: 'p1', name: 'P1', groupId: 'g' }, gps[1]] }));
        pair('SU ohne Name: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ sus: named.map(x => ({ id: x.id })) }));
        pair('SU-Name als Zahl: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ sus: named.map((x, i) => ({ ...x, name: i })) }));
        pair('Phasen-Paare null: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ groupPhaseContemporary: null }));
        pair('Phasen-Paar mit Zahl: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ groupPhaseContemporary: [{ a: 'p1', b: 2 }] }));
        pair('Relation mit Zahl-Id: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ edges: ed.map((x, i) => ({ ...x, id: i })) }));
        pair('Relation ohne from: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ edges: [{ to: 'a' }, ...ed] }));
        pair('Perioden mit Zahl-Phase: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ periods: [PP('A', ['a'], { subPeriodIds: [5] }), ...pl.slice(1)] }));
        pair('Perioden undefined: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ periods: undefined }));
        pair('Welt null: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, null);
        pair('Schranke als Zahl: Gruppenphasen', findGroupPhaseConflict, findGroupPhaseConflictTs, W({ sus: [...named, { id: 'q', name: 'q', olderOrEqualPeriodId: 5 }] }));
        pair('Richtung unbekannt: gesperrte Kandidaten (Gruppenphasen)', groupPhaseBlockedCandidates, groupPhaseBlockedCandidatesTs, world, 'a', 'quer', cand);
        pair('Kandidaten als Menge: gesperrte Kandidaten (Gruppenphasen)', groupPhaseBlockedCandidates, groupPhaseBlockedCandidatesTs, world, 'e', 'incoming', new Set(cand));
        pair('Kandidat als Zahl: gesperrte Kandidaten (Gruppenphasen)', groupPhaseBlockedCandidates, groupPhaseBlockedCandidatesTs, world, 'e', 'incoming', ['a', 1]);
        pair('Anker undefined: gesperrte Kandidaten (Gruppenphasen)', groupPhaseBlockedCandidates, groupPhaseBlockedCandidatesTs, world, undefined, 'outgoing', cand);
        pair('Phase ohne Name: gesperrte Kandidaten (Gruppenphasen)', groupPhaseBlockedCandidates, groupPhaseBlockedCandidatesTs, W({ groupPhases: gps.map(x => ({ id: x.id, groupId: x.groupId, members: x.members })) }), 'e', 'incoming', cand);
        pair('Mitglieder als Text: eingeschlossene SUs', findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs, 'ac', ed, new Set());
        pair('Mitglied als Zahl: eingeschlossene SUs', findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs, ['a', 1, 'c'], ed, new Set());
        pair('gesperrt als Liste: eingeschlossene SUs', findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs, ['a', 'c'], ed, ['b']);
        pair('gesperrt als Map: eingeschlossene SUs', findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs, ['a', 'c'], ed, new Map([['b', 1]]));
        pair('gesperrt mit Zahl: eingeschlossene SUs', findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs, ['a', 'c'], ed, new Set([1, 'b']));
        pair('Relationen null: eingeschlossene SUs', findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs, ['a', 'c'], null, new Set());
        pair('Mitglieder undefined: eingeschlossene SUs', findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs, undefined, ed, new Set());
        pair('Relation ohne to: eingeschlossene SUs', findEnclosedGroupCandidates, findEnclosedGroupCandidatesTs, ['a', 'c'], [{ from: 'a' }, ...ed], new Set());
        // Ein Generator lässt sich nur einmal durchlaufen — je Seite ein eigener.
        checks.push(['Mitglieder als Generator: eingeschlossene SUs', () => findEnclosedGroupCandidates(gen(), ed, new Set()), () => findEnclosedGroupCandidatesTs(gen(), ed, new Set())]);
    }

    let bad = 0;
    for (const [name, pub, ts] of checks) {
        const a = outcome(pub), b = outcome(ts);
        total.comparisons++;
        if (a !== b) { bad++; total.deviations++; failed = true; console.log(`  ✗ ${name}: öffentlich ${a.slice(0, 300)} ≠ TS ${b.slice(0, 300)}`); }
    }
    const after = getRulesEngineInfo();
    console.log(`  ${bad === 0 ? '✓' : '✗'} ${checks.length} Fälle · Modul danach ${after ? 'weiter angemeldet' : 'ABGEMELDET'} · vom Modul abgelehnt: ${after?.failures ?? '–'}`);
    if (!after) failed = true;
}

// ─── D  Zeiten auf einem großen Graphen ─────────────────────────────────────
if (BIG) {
    console.log(`\nD  Zeiten je Aufruf (${BIG})`);
    const raw = JSON.parse(readFileSync(BIG, 'utf8')) as { input?: ProjectLike; project?: ProjectLike } & ProjectLike;
    const p = raw.input ?? raw.project ?? raw;
    const edges = (p.edges ?? []).map((e, i) => ({ ...e, id: e.id ?? `e${i}` }));
    const suIds = (p.sus ?? []).map(s => s.id);
    // Gleichsetzungen: jede 25. Relation als Paar ihrer Endpunkte wäre ein Kreis — stattdessen SUs ohne gemeinsame Relation paaren
    const pairs: SameAsPair[] = [];
    for (let i = 0; i + 1 < suIds.length; i += 40) pairs.push({ id: `p${i}`, a: suIds[i], b: suIds[i + 1] });
    const r2 = rulesRng(7);
    const probes: [ID, ID][] = [];
    for (let i = 0; i < 200; i++) probes.push([suIds[Math.floor(r2() * suIds.length)], suIds[Math.floor(r2() * suIds.length)]]);
    const data = withPhases({ ...p, edges }, periodDataOf(p), false);
    const big: RulesCase = { label: 'groß', edges, pairs, suOrder: suIds, probes };
    big.periods = { list: data.periods, allIds: data.periods.map(x => x.id), sus: data.sus, timePairs: data.contemporary, probeCount: 20 };
    const zg: ContemporaryPair[] = data.contemporary.map((x, i) => ({ id: x.id ?? `z${i}`, a: x.a, b: x.b }));
    big.classes = { contemporary: zg, groupPhases: data.groupPhases ?? [], groupPhaseContemporary: data.groupPhaseContemporary ?? [], memberSets: data.groupMembers ?? [], probeCount: 10 };
    const res = runRulesSelfTest([big]);
    absorb(`${suIds.length} SUs, ${edges.length} Relationen, ${pairs.length} Gleichsetzungen, ${data.periods.length} Perioden, ${data.contemporary.length} Zeitgleich, ${data.groupPhases?.length ?? 0} Gruppenphasen`, res);
    for (const [op, v] of Object.entries(res.perOp)) {
        if (v.n > 0) console.log(`     ${op.padEnd(18)} ${String(v.n).padStart(4)} Aufrufe · TS ${(v.tsMs / v.n).toFixed(3)} ms · Modul ${(v.nativeMs / v.n).toFixed(3)} ms je Aufruf`);
    }
    // Stufe 1 je Funktion (öffentliche Funktion mit Modul gegen TypeScript-Fassung)
    const list = data.periods;
    const allIds = list.map(x => x.id);
    const chrono = buildPeriodChronologyTs(list, allIds);
    const s2p = suToPeriodOf(list);
    const intr = intrinsicPeriodBoundsTs(data.sus, chrono);
    const bounds = computePeriodBoundsTs(chrono, s2p, edges, intr);
    const byId = Object.fromEntries(list.map(x => [x.id, x]));
    const su = suIds[Math.floor(suIds.length / 2)];
    const per = allIds[Math.floor(allIds.length / 2)];
    const cls = [...new Set(chrono.linkClassOf.values())][0] ?? allIds.slice(0, 2);
    const members = suIds.slice(0, 40);
    const rbase = { sus: data.sus as SU[], periods: list, chrono };
    const noRep = new Map<ID, ID>();
    const time = (name: string, pub: () => unknown, ts: () => unknown, reps: number): void => {
        pub(); ts();
        const t0 = performance.now();
        for (let i = 0; i < reps; i++) ts();
        const t1 = performance.now();
        for (let i = 0; i < reps; i++) pub();
        const t2 = performance.now();
        console.log(`     ${name.padEnd(28)} TS ${((t1 - t0) / reps).toFixed(3)} ms · Modul ${((t2 - t1) / reps).toFixed(3)} ms je Aufruf`);
    };
    time('buildPeriodChronology', () => buildPeriodChronology(list, allIds), () => buildPeriodChronologyTs(list, allIds), 200);
    time('periodLinkCandidate', () => periodLinkCandidate(chrono, per), () => periodLinkCandidateTs(chrono, per), 500);
    time('canAddSubPeriod', () => canAddSubPeriod(list, allIds[0], per), () => canAddSubPeriodTs(list, allIds[0], per), 200);
    time('intrinsicPeriodBounds', () => intrinsicPeriodBounds(data.sus, chrono), () => intrinsicPeriodBoundsTs(data.sus, chrono), 50);
    time('computePeriodBounds', () => computePeriodBounds(chrono, s2p, edges, intr), () => computePeriodBoundsTs(chrono, s2p, edges, intr), 20);
    time('canAssignSuToPeriod', () => canAssignSuToPeriod(su, per, chrono, s2p, edges, intr), () => canAssignSuToPeriodTs(su, per, chrono, s2p, edges, intr), 20);
    time('canRemoveSuFromPeriod', () => canRemoveSuFromPeriod(su, chrono, s2p, edges), () => canRemoveSuFromPeriodTs(su, chrono, s2p, edges), 20);
    time('canReorderPeriod', () => canReorderPeriod(per, 'up', chrono, byId, edges), () => canReorderPeriodTs(per, 'up', chrono, byId, edges), 20);
    time('findCascadePeriodNodes', () => findCascadePeriodNodes(su, per, chrono, s2p, edges), () => findCascadePeriodNodesTs(su, per, chrono, s2p, edges), 20);
    time('findPeriodViolations', () => findPeriodViolations(chrono, s2p, edges, data.sus), () => findPeriodViolationsTs(chrono, s2p, edges, data.sus), 20);
    time('findLinkEnclosedSus', () => findLinkEnclosedSus(chrono, list, cls, edges, data.contemporary), () => findLinkEnclosedSusTs(chrono, list, cls, edges, data.contemporary), 20);
    time('findRelationPeriodConflict', () => findRelationPeriodConflict(rbase, edges, noRep, probes[0][0], probes[0][1]), () => findRelationPeriodConflictTs(rbase, edges, noRep, probes[0][0], probes[0][1]), 20);
    time('boundPeriodForSlot', () => boundPeriodForSlot(chrono, 'older', 1), () => boundPeriodForSlotTs(chrono, 'older', 1), 2000);
    time('boundsFromSlots', () => boundsFromSlots(chrono, 0, 2), () => boundsFromSlotsTs(chrono, 0, 2), 2000);
    time('boundsInterval', () => boundsInterval({ olderOrEqualPeriodId: per }, chrono), () => boundsIntervalTs({ olderOrEqualPeriodId: per }, chrono), 2000);
    time('implicitGroupBounds', () => implicitGroupBounds(members, bounds, chrono), () => implicitGroupBoundsTs(members, bounds, chrono), 1000);
    time('checkGroupBounds', () => checkGroupBounds({ olderOrEqualPeriodId: per }, members, bounds, chrono), () => checkGroupBoundsTs({ olderOrEqualPeriodId: per }, members, bounds, chrono), 1000);
    // Stufe 2 je Funktion
    const [pa, pb] = probes[0];
    const sapIn: SameAsPeriodInput = { sus: data.sus, edges, periods: list, sameAs: pairs, contemporary: zg, chrono };
    const tRep = buildSameAsRepTs([...pairs, ...zg]);
    const tw: TimeWorld = { timeRep: tRep, timeEdges: collapseEdges(edges, tRep), contemporaryPairs: zg };
    const world: GroupPhaseWorld = { sus: data.sus, edges, periods: list, sameAs: pairs, contemporary: zg, groupPhases: data.groupPhases ?? [], groupPhaseContemporary: data.groupPhaseContemporary ?? [] };
    const cand = suIds.slice(0, 200);
    const grp = (data.groupMembers ?? [])[0] ?? members;
    const none = new Set<ID>();
    time('canAddSameAsPair', () => canAddSameAsPair(pairs, edges, pa, pb), () => canAddSameAsPairTs(pairs, edges, pa, pb), 20);
    time('chronologicalReach', () => chronologicalReach(edges, tRep, pa), () => chronologicalReachTs(edges, tRep, pa), 20);
    time('findSameAsPeriodConflicts', () => findSameAsPeriodConflicts(sapIn), () => findSameAsPeriodConflictsTs(sapIn), 10);
    time('impliedPeriodAssignments', () => impliedPeriodAssignments(sapIn), () => impliedPeriodAssignmentsTs(sapIn), 10);
    time('canAddContemporaryPair', () => canAddContemporaryPair(zg, pairs, edges, list, pa, pb), () => canAddContemporaryPairTs(zg, pairs, edges, list, pa, pb), 20);
    time('contemporaryEdgeConflict', () => contemporaryEdgeConflict(tw, pa, pb), () => contemporaryEdgeConflictTs(tw, pa, pb), 20);
    time('contemporaryBlockedCandidates', () => contemporaryBlockedCandidates(tw, pa, 'incoming', cand), () => contemporaryBlockedCandidatesTs(tw, pa, 'incoming', cand), 20);
    time('findGroupPhaseConflict', () => findGroupPhaseConflict(world), () => findGroupPhaseConflictTs(world), 10);
    time('groupPhaseBlockedCandidates', () => groupPhaseBlockedCandidates(world, pa, 'incoming', cand), () => groupPhaseBlockedCandidatesTs(world, pa, 'incoming', cand), 10);
    time('findEnclosedGroupCandidates', () => findEnclosedGroupCandidates(grp, edges, none), () => findEnclosedGroupCandidatesTs(grp, edges, none), 20);
}

// ─── Summe ──────────────────────────────────────────────────────────────────
console.log('\nSumme');
for (const [op, v] of Object.entries(perOp)) {
    console.log(`  ${op.padEnd(18)} ${String(v.n).padStart(9)} Vergleiche · TS ${v.tsMs.toFixed(0)} ms · Modul ${v.nativeMs.toFixed(0)} ms`);
}
console.log(`  ${total.comparisons} Vergleiche · ${total.deviations} Abweichungen · ${total.unanswered} unbeantwortet`);
if (failed) { console.log('NICHT BESTANDEN'); process.exit(1); }
console.log('BESTANDEN: null Abweichungen');
