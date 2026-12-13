/**
 * Adapter Domain-Daten → layer-engine → HarrisLayout.
 *
 * Reine, synchrone Funktion ohne DOM — läuft im Web Worker (layoutWorker.ts)
 * und in Node-Skripten. Die Geometrie der Engine wird 1:1 übernommen
 * (2026-09-03: kein Schrumpfen, kein Strecken) — Knoten sind NW×NH =
 * 44×26 px seit layer-engine 3.1.0 (vorher 34×19), wie in der Library-Demo; die einzige Transformation ist die
 * Verschiebung auf den Ursprung.
 *
 * Was VOR der Engine passiert (sie kennt das nicht):
 *   - Gleichsetzungen kollabieren (EIN Knoten „103=104"),
 *   - transitiv redundante Kanten entfallen (Harris-Konvention),
 *   - relationslose SUs entfallen (sofern `showUnconnectedSus` aus),
 *   - unsichtbare / NODE_BORDER-Gruppen werden nicht übergeben,
 *   - Gruppenphasen nur, wenn sie sichtbar sind und ihre Gruppe einen Rahmen
 *     hat; ihre Zeitgleich-Paare reicht die Engine nur durch (nicht gezeichnet),
 *   - jede Gruppe bekommt `minW` = Breite ihres Namens (Rahmen-Mindestbreite).
 * Was NACH der Engine passiert:
 *   - Kanten-Ids zurück auf unsere Edge-Ids; bei M1 die gemergten Segmente
 *     je Kante zum Polygonzug verketten (für Prüfbericht, Highlight,
 *     Anschluss-Punkte — NICHT zum Zeichnen),
 *   - die gemergten Segmente selbst 1:1 als `strokes` (Zeichenquelle wie in
 *     der Library-Demo: ein Trunk = ein Strich, 2026-09-10),
 *   - Kreuzungen an die hüpfende Kante, mit der Bogen-BREITE der Engine
 *     (das Bogen-DESIGN bleibt unseres, edgePath.ts),
 *   - Kanten ohne durchgehenden Weg über die Segmente als `fallback`
 *     markieren (points = `RT.raw`; wird NICHT gezeichnet, s. edgePath.ts),
 *   - KNOTEN-VERBREITERUNG (2026-09-03, wenn Platz
 *     ist): eine Box wächst seitlich, soweit ihr Name es
 *     braucht und KEIN Nachbar, keine Kante und kein fremder Rahmen im Weg
 *     ist; die Anschlüsse bleiben, wo die Engine sie gesetzt hat,
 *   - Bänder/Rahmen auf unsere Ids, Engine-Prüfung als `engine`.
 */

import type { EngineConstants, EngineResult, EngineSet, Geometry, HmaProject, PipelineParams, Routing } from './engine/layerEngineTypes';
import { EngineError, engineConstants, runLayoutLocal } from '../../../engine/localEngine';
import { LAYOUT_ABORTED } from './layoutErrors';

import type { ID, SU } from '../../../state/types/domain';
import { impliedPeriodAssignments } from '../../../state/utils/sameAsPeriods';
import { buildPeriodChronology, withoutUndatedPeriods, type PeriodChronology } from '../../../state/utils/periodTree';
import { boundSlot } from '../../../state/utils/periodValidation';
import { computeRedundantEdgeIds } from '../../../state/utils/graphValidation';
import { collapseSameAs } from '../../../state/utils/sameAs';
import type { LayoutInput, LayoutOptions, LayoutProgressCallback } from './layoutEngine';
import { createEngineLogClassifier } from './layoutProgress';
import { desiredGroupWidth, desiredNodeWidth } from './nodeLabel';
import { i18n } from '../../../i18n';

/**
 * Minimal-Typ für die Umgebungs-Erkennung im Snapshot (`run.env`). Dieser Code
 * läuft im Browser-Worker UND in Node-Skripten, `@types/node` gehört aber nicht
 * in den Browser-Teil (tsconfig.app.json führt nur `vite/client` — sonst wären
 * versehentliche Node-Aufrufe im App-Code typkorrekt).
 */
declare const process: { versions?: { node?: string } } | undefined;

import type {
    ContemporaryLink,
    EdgeStroke,
    EngineRunRecord,
    EngineViolation,
    GroupGeometry,
    GroupPhaseBand,
    HarrisLayout,
    PeriodBand,
    PlacedNode,
    RoutedEdge,
} from './types';

/** Rand um die Zeichnung (px). */
const MARGIN = 24;
/** Mindestabstand einer verbreiterten Box zu Nachbarn/Kanten/Rahmen (px). */
const WIDEN_GAP = 4;
/** Obergrenze der Verbreiterung (Vielfaches der Engine-Breite). */
const WIDEN_MAX = 4;
/** Überstand des Zeitgleich-Halos (zg 'cell') über die Mitglieds-Boxen (px). */
const HALO_PAD = 4;

interface Pt { x: number; y: number }
interface Box { x: number; y: number; w: number; h: number }

interface EngineSeg {
    x1: number; y1: number; x2: number; y2: number;
    own: EngineSet<number>;
    dead?: boolean;
    /** Segment-Index der Engine (in `RT.segs` und in den `hSeg`-Kopien der Kreuzungen). */
    si?: number;
}

/**
 * Schlüssel eines Segments. Aus dem JSON des Servers (seit 2026-10-16) ist
 * `crossPts[].hSeg` eine KOPIE des Segments, nicht dasselbe Objekt wie in
 * `RT.segs` — eine Map über die Objekt-Identität fand darum keine Kreuzung
 * mehr, und die Bögchen fehlten (Testdatensatz GenT1_600, 2026-10-17).
 * Darum über `si`, ersatzweise über die Geometrie.
 */
function segKey(s: EngineSeg): string {
    return s.si !== undefined ? `#${s.si}` : `${s.x1}|${s.y1}|${s.x2}|${s.y2}`;
}

/** Elemente eines Engine-Sets — echtes `Set` (JS-Version) oder `{ $set: [...] }` (JSON der Rust-Engine). */
function setValues<T>(s: EngineSet<T>): Iterable<T> {
    return s instanceof Set ? s : s.$set;
}

/** Engine-Parameter aus den Layout-Optionen (alle Etappen, s. README). */
export function toPipelineParams(o: LayoutOptions): PipelineParams {
    return {
        // 'off' gibt es nur bei uns (keine Paare übergeben) → Library-Default.
        zg: o.zg === 'off' ? 'contract' : o.zg,
        lay: o.lay, layW: o.layW, layH: o.layH, layCap: o.layCap, layK: o.layK, layRepair: o.layRepair,
        // Ghosts im Rahmen: fest an, nicht einstellbar (2026-10-18).
        ghostInGroup: true, cellPack: o.cellPack,
        // Komponenten (4.5.0): `compOrder` setzt runLayoutEngine (SU-Namen → Knotennamen der Engine).
        comps: o.comps, compOrder: [],
        method: o.method, methodG: o.methodG === 'auto' ? null : o.methodG, chainMoves: o.chainMoves,
        ordBundle: o.ordBundle,
        sweeps: o.sweeps, saSteps: o.saSteps, saT0: o.saT0, post: o.post, wSibOrd: o.wSibOrd,
        fine: o.fine, fineBB: o.fineBB, fineCC: o.fineCC, fineMir: o.fineMir, fineSat: o.fineSat,
        fineIter: o.fineIter, wSib: o.wSib,
        // Nur Brandes–Köpf (2026-10-29): xsweeps/xSnap/xSnapT/xSwap bleiben Library-Default (bei 'bk' wirkungslos).
        xmeth: o.xmeth, chainPass: o.chainPass, dummyRoute: o.dummyRoute,
        grpLbl: o.grpLbl, periodLbl: o.periodLbl, phaseLbl: o.phaseLbl, grpPhaseLbl: o.grpPhaseLbl,
        // Ports spreizen + Ghost-Knoten entfernen: fest aus, nicht einstellbar (2026-10-20).
        // Nur M1 (2026-10-29): `simplify` (poly/spline) bleibt Library-Default.
        ports: false, route: o.route, bandLbl: o.bandLbl, bandGap: o.bandGap,
        m1Up: o.m1Up, srcStem: o.srcStem, tgtStem: o.tgtStem, stemEnd: o.stemEnd, yCompact: o.yCompact, fanMerge: o.fanMerge, earlyTurn: o.earlyTurn, joinAlign: o.joinAlign, srcAlign: o.srcAlign, chainSwap: o.chainSwap, noGhost: false,
        xDefRounds: o.xDefRounds, compact: o.compact, gapClose: o.gapClose, bandClose: o.bandClose, frameClear: o.frameClear, repair: o.repair,
        mark: 'arc',
    };
}

/**
 * `compOrder` (Library 4.5.0): SU-Namen aus dem Panel (komma-/semikolon-
 * getrennt) → Knotennamen der Engine-Eingabe. Gleichgesetzte SUs stehen dort
 * als ein Knoten (Name des Repräsentanten); unbekannte oder nicht übergebene
 * SUs (z. B. unverbunden ausgeblendet) entfallen; Dubletten einmal.
 */
function resolveCompOrder(text: string, sus: readonly SU[], prepared: PreparedProject): string[] {
    const wanted = text.split(/[,;]/).map(s => s.trim()).filter(Boolean);
    if (wanted.length === 0) return [];
    const repOf = new Map<ID, ID>();
    for (const c of prepared.preprocessing.sameAs) for (const m of c.members) repOf.set(m, c.rep);
    const nodeName = new Map<ID, string>(prepared.project.sus.map(s => [s.id, String(s.name)]));
    const idsByName = new Map<string, ID[]>();
    for (const s of sus) (idsByName.get(s.name) ?? idsByName.set(s.name, []).get(s.name)!).push(s.id);
    const out: string[] = [];
    for (const w of wanted) {
        for (const id of idsByName.get(w) ?? []) {
            const n = nodeName.get(repOf.get(id) ?? id);
            if (n !== undefined && !out.includes(n)) { out.push(n); break; }
        }
    }
    return out;
}

/** Datierungsschranken einer SU im Eingabeformat der Engine (≥ 2.11.0). */
interface SuDatingBounds {
    youngerThanPeriodId?: string;
    youngerOrEqualPeriodId?: string;
    olderThanPeriodId?: string;
    olderOrEqualPeriodId?: string;
}

/**
 * Engste Schranke je Seite über alle Mitglieder einer Gleichsetzungs-Klasse
 * (die Engine bekommt EINEN Knoten). Gemessen auf der Slot-Skala: „jünger
 * als P" erlaubt höchstens Slot lo(P)−1, „jünger/gleich P" höchstens hi(P);
 * „älter als P" mindestens hi(P)+1, „älter/gleich P" mindestens lo(P).
 * Verweise auf unbekannte / nicht datierende Perioden zählen als verworfen.
 */
function tightestBounds(members: SU[], chrono: PeriodChronology): { bounds?: SuDatingBounds; dropped: number } {
    let dropped = 0;
    let young: { id: string; strict: boolean; max: number } | undefined;
    let old: { id: string; strict: boolean; min: number } | undefined;
    for (const s of members) {
        if (s.youngerOrEqualPeriodId) {
            const strict = !!s.youngerBoundStrict;
            const max = boundSlot(chrono, 'younger', s.youngerOrEqualPeriodId, strict);
            if (max === undefined) dropped++;
            else {
                if (!young || max < young.max) young = { id: s.youngerOrEqualPeriodId, strict, max };
            }
        }
        if (s.olderOrEqualPeriodId) {
            const strict = !!s.olderBoundStrict;
            const min = boundSlot(chrono, 'older', s.olderOrEqualPeriodId, strict);
            if (min === undefined) dropped++;
            else {
                if (!old || min > old.min) old = { id: s.olderOrEqualPeriodId, strict, min };
            }
        }
    }
    if (!young && !old) return { dropped };
    const bounds: SuDatingBounds = {};
    if (young) bounds[young.strict ? 'youngerThanPeriodId' : 'youngerOrEqualPeriodId'] = young.id;
    if (old) bounds[old.strict ? 'olderThanPeriodId' : 'olderOrEqualPeriodId'] = old.id;
    return { bounds, dropped };
}

interface PreparedProject {
    project: HmaProject;
    /** `${fromId}|${toId}` → Edge.id (erste gewinnt). */
    edgeIdOf: Map<string, ID>;
    groupColor: Map<ID, string>;
    periodColor: Map<ID, string>;
    /** Gruppenphase → ihre Gruppe (Rückweg für `G.gpBands`). */
    groupOfPhase: Map<ID, ID>;
    /** Protokoll der App-Vorverarbeitung (Snapshot-Format, `preprocessing`). */
    preprocessing: EngineRunRecord['preprocessing'];
}

/** Domain-Daten in das Eingabeformat der Engine bringen. */
export function prepareProject(input: LayoutInput, consts: EngineConstants): PreparedProject {
    const { options } = input;
    const collapsed = collapseSameAs(input.sus, input.edges, input.groups, input.periods, input.sameAs);
    const rep = collapsed.rep;
    const repOf = (id: ID) => rep.get(id) ?? id;

    // Transitiv redundante Kanten (A→C bei A→B→C) werden nicht gezeichnet.
    const redundant = computeRedundantEdgeIds(collapsed.edges);
    const edges = collapsed.edges.filter(e => !redundant.has(e.id) && e.from !== e.to);
    const other: EngineRunRecord['preprocessing']['other'] = [];
    const selfLoops = collapsed.edges.filter(e => e.from === e.to).length;
    if (collapsed.rep.size > 0) {
        other.push({
            op: 'sameAsCollapse',
            note: i18n.t('layout:prep.sameAsCollapse', { selfLoops }),
        });
    }

    const contemporaryRaw = (options.zg === 'off' ? [] : input.contemporary)
        .map(p => ({ a: repOf(p.a), b: repOf(p.b) }));
    const contemporary = contemporaryRaw.filter(p => p.a !== p.b);
    if (options.zg === 'off' && input.contemporary.length > 0) {
        other.push({ op: 'contemporaryOff', note: i18n.t('layout:prep.contemporaryOff', { count: input.contemporary.length }) });
    }
    if (contemporaryRaw.length > contemporary.length) {
        other.push({ op: 'contemporarySameAs', note: i18n.t('layout:prep.contemporarySameAs', { count: contemporaryRaw.length - contemporary.length }) });
    }

    const connected = new Set<ID>();
    for (const e of edges) { connected.add(e.from); connected.add(e.to); }
    // Zeitgleich-Partner zählen als verbunden — AUCH wenn die Zeitgleich-
    // Klassen nicht gezeichnet werden (zg 'off'; 2026-11-12: auch bei Schalter
    // aus erscheinen zeitgleiche Knoten ohne Relationen).
    for (const p of input.contemporary) {
        const a = repOf(p.a);
        const b = repOf(p.b);
        if (a === b) continue;
        connected.add(a);
        connected.add(b);
    }
    const sus = options.showUnconnectedSus
        ? collapsed.sus
        : collapsed.sus.filter(s => connected.has(s.id));
    const suIds = new Set(sus.map(s => s.id));

    const edgeIdOf = new Map<string, ID>();
    for (const e of edges) {
        const key = `${e.from}|${e.to}`;
        if (!edgeIdOf.has(key)) edgeIdOf.set(key, e.id);
    }

    // Gruppen: nur sichtbare Rahmen-Gruppen; Untergruppen-Verweise auf
    // ausgeschlossene Gruppen entfallen (die Engine meldet sie sonst).
    const groupsIn = collapsed.groups.filter(
        g => g.visible !== false && (g.display ?? 'FRAME') !== 'NODE_BORDER',
    );
    const groupIds = new Set(groupsIn.map(g => g.id));
    const droppedGroups = collapsed.groups.filter(g => !groupIds.has(g.id));
    if (droppedGroups.length > 0) {
        other.push({ op: 'groupsNotFramed', note: i18n.t('layout:prep.groupsNotFramed', { count: droppedGroups.length, ids: droppedGroups.map(g => g.id).join(', ') }) });
    }
    // Gruppenphasen (Library ≥ 2.5.0): nur sichtbare (Schalter im Gruppen-
    // Editor) und nur von Gruppen, die einen Rahmen bekommen — das Band liegt
    // IM Rahmen. Reihenfolge der Liste = Phasenfolge je Gruppe (jung → alt).
    const phasesAll = input.groupPhases ?? [];
    const phasesIn = phasesAll.filter(p => p.visible !== false && groupIds.has(p.groupId));
    if (phasesAll.length > phasesIn.length) {
        other.push({ op: 'groupPhasesNotDrawn', note: i18n.t('layout:prep.groupPhasesNotDrawn', { count: phasesAll.length - phasesIn.length }) });
    }
    const groupOfPhase = new Map<ID, ID>();
    let droppedPhaseMembers = 0;
    const groupPhases: NonNullable<HmaProject['groupPhases']> = phasesIn.map(p => {
        groupOfPhase.set(p.id, p.groupId);
        const seen = new Set<ID>();
        const members: ID[] = [];
        for (const m of p.members) {
            const r = repOf(m);
            if (!suIds.has(r) || seen.has(r)) { if (!suIds.has(r)) droppedPhaseMembers++; continue; }
            seen.add(r);
            members.push(r);
        }
        return { id: p.id, name: p.name, color: p.color ?? null, groupId: p.groupId, members };
    });
    if (droppedPhaseMembers > 0) {
        other.push({ op: 'groupPhaseMembersFiltered', note: i18n.t('layout:prep.groupPhaseMembersFiltered', { count: droppedPhaseMembers }) });
    }
    const groupPhaseContemporary = (input.groupPhaseContemporary ?? [])
        .filter(p => groupOfPhase.has(p.a) && groupOfPhase.has(p.b))
        .map(p => ({ a: p.a, b: p.b }));
    // Der Name einer Gruppenphase steht im Band, das so breit ist wie der
    // Rahmen innen (GPIN je Seite) — der Rahmen muss auch ihn fassen.
    const phaseNameW = new Map<ID, number>();
    for (const p of phasesIn) {
        const w = desiredGroupWidth(p.name) + 2 * consts.GPIN;
        if (w > (phaseNameW.get(p.groupId) ?? 0)) phaseNameW.set(p.groupId, w);
    }

    const groupColor = new Map<ID, string>();
    const groupMinW: Record<string, number> = {};
    let droppedMembers = 0;
    const groups: NonNullable<HmaProject['groups']> = groupsIn.map(g => {
        groupColor.set(g.id, g.color);
        const members = g.members.filter(id => suIds.has(id));
        droppedMembers += g.members.length - members.length;
        // Rahmen mindestens so breit wie der Name (Engine ≥ 1.5 rückt
        // die rechte Wand nach) — sonst müsste der Renderer kürzen.
        const minW = Math.max(desiredGroupWidth(g.name), phaseNameW.get(g.id) ?? 0);
        groupMinW[g.id] = minW;
        return {
            id: g.id,
            name: g.name,
            color: g.color,
            members,
            subgroupIds: (g.subgroupIds ?? []).filter(id => groupIds.has(id)),
            minW,
        };
    });
    if (droppedMembers > 0) {
        other.push({ op: 'groupMembersFiltered', note: i18n.t('layout:prep.groupMembersFiltered', { count: droppedMembers }) });
    }

    const periodColor = new Map<ID, string>();
    // Nicht datierende Perioden (samt Phasen) gehen NICHT an die Engine —
    // kein Band, ihre Mitglieder liegen frei (2026-10-06).
    const datedPeriods = withoutUndatedPeriods(collapsed.periods);
    if (datedPeriods.length < collapsed.periods.length) {
        other.push({ op: 'periodUndated', note: i18n.t('layout:prep.periodUndated', { count: collapsed.periods.length - datedPeriods.length }) });
    }
    const periods: NonNullable<HmaProject['periods']> = options.periodBands
        ? datedPeriods.map(p => {
            periodColor.set(p.id, p.color);
            return {
                id: p.id,
                name: p.name,
                color: p.color,
                members: p.members.filter(id => suIds.has(id)),
                subPeriodIds: p.subPeriodIds ?? [],
            };
        })
        : [];
    if (!options.periodBands && collapsed.periods.length > 0) {
        other.push({ op: 'periodBandsOff', note: i18n.t('layout:prep.periodBandsOff', { count: collapsed.periods.length }) });
    }

    // Klassen-Liste für den Rückweg Engine-Id → Ids der .hma.json.
    const classes = new Map<ID, ID[]>();
    for (const [id, r] of collapsed.rep) {
        const l = classes.get(r);
        if (l) l.push(id); else classes.set(r, [id]);
    }

    // Verknüpfte Subphasen + Datierungsschranken (Library ≥ 2.11.0) — nur,
    // wenn Perioden übergeben werden. Gerechnet auf DERSELBEN Chronologie
    // (datierte Perioden) wie die Engine sie sieht.
    const chrono = options.periodBands && datedPeriods.length > 0
        ? buildPeriodChronology(datedPeriods, datedPeriods.map(p => p.id))
        : undefined;
    const linkedPhases = chrono ? [...chrono.linkNext].map(([a, b]) => ({ a, b })) : [];
    const flagged = options.periodBands ? datedPeriods.filter(p => p.linkedToNext).length : 0;
    if (flagged > linkedPhases.length) {
        other.push({ op: 'periodLinkInvalid', note: i18n.t('layout:prep.periodLinkInvalid', { count: flagged - linkedPhases.length }) });
    }
    // IMPLIZITE DATIERUNG (2026-11-08: Schranken gelten für die ganze
    // Zeitgleich-Klasse; schließen sie genau eine Periode ein, ist die
    // Zuweisung impliziert): nicht datierte SUs bekommen fürs BAND die aus
    // Klasse bzw. Schranken folgende Periode. Klassen mit Widerspruch bleiben
    // undatiert (dort muss der Nutzer entscheiden; Meldung im Relationen-Screen).
    if (chrono && periods.length > 0) {
        const implied = impliedPeriodAssignments({
            sus: input.sus,
            edges: input.edges,
            periods: datedPeriods,
            sameAs: input.sameAs,
            contemporary: options.zg === 'off' ? [] : input.contemporary,
            chrono,
        });
        const byPeriod = new Map(periods.map(p => [p.id, p]));
        const assigned = new Set(periods.flatMap(p => p.members ?? []));
        let count = 0;
        for (const { suId, periodId } of implied) {
            const node = rep.get(suId) ?? suId;
            const p = byPeriod.get(periodId);
            if (!p || !suIds.has(node) || assigned.has(node)) continue;
            (p.members ??= []).push(node);
            assigned.add(node);
            count++;
        }
        if (count > 0) other.push({ op: 'periodImplied', note: i18n.t('layout:prep.periodImplied', { count }) });
    }
    const boundsOf = new Map<ID, SuDatingBounds>();
    if (chrono) {
        const suById = new Map(input.sus.map(s => [s.id, s]));
        let dropped = 0;
        for (const s of sus) {
            const members = (classes.get(s.id) ?? [s.id]).map(id => suById.get(id)).filter((x): x is SU => !!x);
            const res = tightestBounds(members, chrono);
            dropped += res.dropped;
            if (res.bounds) boundsOf.set(s.id, res.bounds);
        }
        if (dropped > 0) {
            other.push({ op: 'periodBoundDropped', note: i18n.t('layout:prep.periodBoundDropped', { count: dropped }) });
        }
    }

    const nameOf = new Map(collapsed.sus.map(s => [s.id, s.name]));

    return {
        project: {
            // Ohne Schranken/Verknüpfungen bleibt die Eingabe wie vor 2.11.0.
            sus: sus.map(s => ({ id: s.id, name: s.name, ...boundsOf.get(s.id) })),
            edges: edges.filter(e => suIds.has(e.from) && suIds.has(e.to)).map(e => ({ from: e.from, to: e.to })),
            periods,
            groups,
            contemporary: contemporary.filter(p => suIds.has(p.a) && suIds.has(p.b)),
            // Ohne Gruppenphasen bleibt die Eingabe wie vor 2.5.0 (Snapshots).
            ...(groupPhases.length > 0 ? { groupPhases } : {}),
            ...(groupPhaseContemporary.length > 0 ? { groupPhaseContemporary } : {}),
            ...(linkedPhases.length > 0 ? { linkedPhases } : {}),
        },
        edgeIdOf,
        groupColor,
        periodColor,
        groupOfPhase,
        preprocessing: {
            removedUnconnected: collapsed.sus.filter(s => !suIds.has(s.id)).map(s => s.id),
            sameAs: [...classes].map(([rep, members]) => ({ rep, members, name: nameOf.get(rep) ?? rep })),
            transitiveReduction: {
                removedEdges: collapsed.edges.filter(e => redundant.has(e.id) && e.from !== e.to).map(e => [e.from, e.to] as [string, string]),
            },
            groupMinW,
            other,
        },
    };
}

function emptyLayout(): HarrisLayout {
    return { nodes: [], edges: [], groups: [], periodBands: [], contemporaryLinks: [], width: 0, height: 0 };
}

/**
 * Kompletter Lauf: Vorbereitung → Engine am GERÄT (WebAssembly-Modul
 * `hma_engine.wasm`, seit 2026-12-13; davor der Layout-Server) → Umwandlung.
 * `onProgress` bekommt die Phasen von uns und die Teilschritte aus den
 * Engine-Meldungen (layoutProgress.ts). Der Lauf selbst ist synchron: im Web
 * Worker bricht ihn das Beenden des Workers ab, `run.signal` wirkt nur
 * davor.
 */
export interface RunLayoutOptions {
    signal?: AbortSignal;
}

/** Lesbare Meldung aus einem `EngineError` (das Modul kennt keine Texte). */
async function engineCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        if (!(err instanceof EngineError)) throw err;
        switch (err.kind) {
            case 'load':
                throw new Error(i18n.t('layout:engine.loadFailed', { message: err.message }), { cause: err });
            case 'rejected': {
                const problems = err.problems ?? [];
                const details = problems.slice(0, 5).map(p => `${p.code}: ${p.message}`).join(' · ') + (problems.length > 5 ? ' · …' : '');
                throw new Error(i18n.t('layout:engine.rejected', { count: problems.length, details }), { cause: err });
            }
            case 'fatal':
            case 'engine':
            default:
                throw new Error(`Layout-Engine: ${err.message}`, { cause: err });
        }
    }
}

export async function runLayoutEngine(
    input: LayoutInput,
    onProgress?: LayoutProgressCallback,
    run: RunLayoutOptions = {},
): Promise<HarrisLayout> {
    onProgress?.({ stage: 'prepare' });
    if (run.signal?.aborted) throw new Error(LAYOUT_ABORTED);
    // Die Engine-Konstanten (Gruppenphasen-Innenabstand für `minW`) kommen aus dem Modul.
    const consts = await engineCall(() => engineConstants());
    const prepared = prepareProject(input, consts);
    if (prepared.project.sus.length === 0) return emptyLayout();

    onProgress?.({ stage: 'layers' });
    const params = toPipelineParams(input.options);
    params.compOrder = resolveCompOrder(input.options.compOrder ?? '', input.sus, prepared);
    // Snapshot-Format: ALLE Schlüssel explizit, nicht serialisierbare = null
    // (`trace`/`log` gab es nur in der JS-Version; das Modul meldet den
    // Fortschritt über einen Callback).
    const paramsUsed: Record<string, unknown> = { ...params, verbose: false, trace: null, log: null };
    const t0 = performance.now();
    const onLog = onProgress
        ? (() => {
            const classify = createEngineLogClassifier();
            return (msg: string) => {
                const p = classify(msg);
                if (p) onProgress(p);
            };
        })()
        : undefined;
    if (run.signal?.aborted) throw new Error(LAYOUT_ABORTED);
    const { R, engineVersion } = await engineCall(() => runLayoutLocal(prepared.project, params, onLog));
    // Befunde der Schwere dropped/note (`warnings` der Antwort) stehen
    // ohnehin in `R.m.notes`/`R.problems` → Engine-Hinweise im Prüfbericht.
    const ms = performance.now() - t0;
    if (!R.G) throw new Error(`Layout-Engine: ${i18n.t('layout:worker.noGeometry')}`);

    onProgress?.({ stage: 'convert' });
    const sink: GeometrySink = {};
    const layout = toHarrisLayout(R, prepared, sink);
    if (input.options.zg === 'off') layout.contemporaryOff = true;
    if (layout.engine) {
        layout.engine.options = { ...input.options };
        if (engineVersion) layout.engine.libraryVersion = engineVersion;
    }

    const byRule: Record<string, number> = {};
    for (const v of R.viol ?? []) byRule[v.rule] = (byRule[v.rule] ?? 0) + 1;
    const G = R.G;
    layout.run = {
        input: prepared.project,
        params: paramsUsed,
        preprocessing: prepared.preprocessing,
        incremental: false,
        ms,
        env: typeof process !== 'undefined' && !!process.versions?.node ? 'node' : 'browser',
        result: {
            stats: R.stats ?? null,
            notes: R.m.notes,
            viol: { total: R.viol?.length ?? 0, byRule },
            // Verstöße mit Text/Knoten/Ort/`ref` (2026-10-23): im Snapshot
            // nachlesbar und für die Library-Sitzung nachrechenbar.
            violations: (layout.engine?.violations ?? []).map(v => ({
                index: v.index,
                rule: v.rule,
                msg: v.msg,
                nodes: (v.suIds ?? []).map(id => layout.nodes.find(n => n.id === id)?.name ?? id),
                at: v.at,
                ref: R.viol?.[v.index]?.ref,
            })),
            ...((layout.engine?.warnings?.length ?? 0) > 0 ? {
                warnings: (layout.engine?.warnings ?? []).map(v => ({
                    index: v.index,
                    rule: v.rule,
                    msg: v.msg,
                    nodes: (v.suIds ?? []).map(id => layout.nodes.find(n => n.id === id)?.name ?? id),
                    at: v.at,
                    ref: R.warnings?.[v.index]?.ref,
                })),
            } : {}),
            repair: R.RT?.rep,
            geometry: {
                coords: 'engine',
                appOffset: sink.offset ?? { dx: 0, dy: 0 },
                nodes: G.box.flatMap((b, i) => b ? [{ id: R.m.nodes[i]?.id ?? `#${i}`, x: b.x, y: b.y, w: b.w, h: b.h }] : []),
                rects: G.rects,
                bands: G.bands,
                ...(G.gpBands?.length ? { gpBands: G.gpBands } : {}),
                edges: sink.edges ?? [],
            },
        },
    };
    return layout;
}

/**
 * Pro Kante (Engine-Id 0…nEdges−1) den Polygonzug aus den gemergten
 * Segmenten des Routings zusammensetzen: Breitensuche über die eigenen
 * Segmente vom Quell- zum Ziel-Anschluss (ein Trunk kann in mehreren
 * Stücken im Eigentum liegen und an Junctions verzweigen — blindes Ablaufen
 * nahm dort den falschen Arm). Geteilte Trunks liegen danach in mehreren
 * Polygonzügen — dieselbe Tinte, derselbe Strich.
 */
function chainSegments(RT: Routing, G: Geometry): Map<number, Pt[]> {
    const segs = RT.segs as unknown as EngineSeg[];
    const byEdge = new Map<number, EngineSeg[]>();
    for (const s of segs) {
        if (s.dead) continue;
        for (const id of setValues(s.own)) {
            const list = byEdge.get(id);
            if (list) list.push(s); else byEdge.set(id, [s]);
        }
    }
    const key = (p: Pt) => `${Math.round(p.x * 100)},${Math.round(p.y * 100)}`;
    const out = new Map<number, Pt[]>();
    for (const [eid, list] of byEdge) {
        const [na, nb] = RT.edgeEnds[eid] ?? [];
        const src = G.box[na], dst = G.box[nb];
        const srcDock = src ? { x: src.x, y: src.y + src.h / 2 } : { x: list[0].x1, y: list[0].y1 };
        const dstDock = dst ? { x: dst.x, y: dst.y - dst.h / 2 } : { x: list[list.length - 1].x2, y: list[list.length - 1].y2 };
        const points = new Map<string, Pt>();
        const adj = new Map<string, string[]>();
        const link = (a: Pt, b: Pt) => {
            const ka = key(a), kb = key(b);
            if (ka === kb) return;
            points.set(ka, a); points.set(kb, b);
            (adj.get(ka) ?? adj.set(ka, []).get(ka)!).push(kb);
            (adj.get(kb) ?? adj.set(kb, []).get(kb)!).push(ka);
        };
        // Die Engine führt Läufe als LANGE Segmente, die an Einmündungen
        // (T-Stellen) und Abzweigen NICHT geteilt sind — ein Stub trifft den
        // Trunk mitten im Segment. Darum jedes Segment an allen Punkten
        // teilen, an denen ein anderes eigenes Segment endet oder es kreuzt.
        const EPS = 0.01;
        const onSeg = (s: EngineSeg, p: Pt) =>
            p.x >= Math.min(s.x1, s.x2) - EPS && p.x <= Math.max(s.x1, s.x2) + EPS &&
            p.y >= Math.min(s.y1, s.y2) - EPS && p.y <= Math.max(s.y1, s.y2) + EPS &&
            Math.abs((s.x2 - s.x1) * (p.y - s.y1) - (s.y2 - s.y1) * (p.x - s.x1)) < 0.5;
        for (const s of list) {
            const cuts: Pt[] = [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }];
            const sH = Math.abs(s.y1 - s.y2) < EPS, sV = Math.abs(s.x1 - s.x2) < EPS;
            for (const o of list) {
                if (o === s) continue;
                for (const p of [{ x: o.x1, y: o.y1 }, { x: o.x2, y: o.y2 }]) if (onSeg(s, p)) cuts.push(p);
                const oH = Math.abs(o.y1 - o.y2) < EPS, oV = Math.abs(o.x1 - o.x2) < EPS;
                if (sH && oV) { const p = { x: o.x1, y: s.y1 }; if (onSeg(s, p) && onSeg(o, p)) cuts.push(p); }
                else if (sV && oH) { const p = { x: s.x1, y: o.y1 }; if (onSeg(s, p) && onSeg(o, p)) cuts.push(p); }
            }
            cuts.sort((a, b) => (a.x - b.x) || (a.y - b.y));
            for (let i = 1; i < cuts.length; i++) link(cuts[i - 1], cuts[i]);
        }
        const nearest = (target: Pt): string => {
            let bestK = '', best = Infinity;
            for (const [k, p] of points) {
                const d = Math.hypot(p.x - target.x, p.y - target.y);
                if (d < best) { best = d; bestK = k; }
            }
            return bestK;
        };
        const startK = nearest(srcDock);
        const endK = nearest(dstDock);
        const parent = new Map<string, string | null>([[startK, null]]);
        const queue = [startK];
        while (queue.length > 0) {
            const k = queue.shift()!;
            if (k === endK) break;
            for (const n of adj.get(k) ?? []) {
                if (parent.has(n)) continue;
                parent.set(n, k);
                queue.push(n);
            }
        }
        if (!parent.has(endK)) continue; // kein Weg → Rückfall (raw / Gerade)
        const pts: Pt[] = [];
        for (let k: string | null = endK; k !== null; k = parent.get(k) ?? null) pts.push(points.get(k)!);
        pts.reverse();
        out.set(eid, pts);
    }
    return out;
}

interface RawEdge {
    id: string;
    fromId: string;
    toId: string;
    pts: Pt[];
    crossings: { x: number; y: number; r?: number }[];
    fallback?: boolean;
}

/**
 * Knoten seitlich verbreitern, soweit der Name es braucht und Platz ist.
 * Hindernisse: Boxen derselben Zeile, alle Kanten-Segmente, die den
 * y-Bereich der Box schneiden (auch waagerechte Läufe), Rahmen fremder
 * Gruppen und der Rand des eigenen Rahmens. Wächst symmetrisch, notfalls
 * einseitig; die Engine-Anschlüsse liegen weiter innerhalb der Box.
 */
function widenNodes(
    nodes: { id: string; name: string; box: Box }[],
    edges: RawEdge[],
    rects: Geometry['rects'],
): void {
    // Segmente einmal einsammeln
    const segs: { x1: number; y1: number; x2: number; y2: number }[] = [];
    for (const e of edges) {
        for (let i = 1; i < e.pts.length; i++) {
            segs.push({ x1: e.pts[i - 1].x, y1: e.pts[i - 1].y, x2: e.pts[i].x, y2: e.pts[i].y });
        }
    }
    const EPS = 0.5;
    for (const n of nodes) {
        const b = n.box;
        const want = Math.min(desiredNodeWidth(n.name, b.w), b.w * WIDEN_MAX);
        if (want <= b.w + 1) continue;
        const top = b.y - b.h / 2, bot = b.y + b.h / 2;
        const left = b.x - b.w / 2, right = b.x + b.w / 2;
        let freeL = Infinity, freeR = Infinity;
        const limit = (xMin: number, xMax: number) => {
            // Hindernis mit x-Ausdehnung [xMin, xMax] auf Zeilenhöhe
            if (xMax <= left + EPS) freeL = Math.min(freeL, left - xMax - WIDEN_GAP);
            else if (xMin >= right - EPS) freeR = Math.min(freeR, xMin - right - WIDEN_GAP);
            else { freeL = 0; freeR = 0; } // liegt schon in der Box (sollte nicht) → nicht wachsen
        };
        for (const o of nodes) {
            if (o === n) continue;
            const ob = o.box;
            if (ob.y + ob.h / 2 <= top + EPS || ob.y - ob.h / 2 >= bot - EPS) continue;
            limit(ob.x - ob.w / 2, ob.x + ob.w / 2);
        }
        for (const s of segs) {
            const sMinY = Math.min(s.y1, s.y2), sMaxY = Math.max(s.y1, s.y2);
            if (sMaxY <= top + EPS || sMinY >= bot - EPS) continue;
            limit(Math.min(s.x1, s.x2), Math.max(s.x1, s.x2));
        }
        for (const r of rects) {
            if (r.y2 <= top + EPS || r.y1 >= bot - EPS) continue;
            const inside = b.x > r.x1 && b.x < r.x2 && b.y > r.y1 && b.y < r.y2;
            if (inside) {
                freeL = Math.min(freeL, left - r.x1 - WIDEN_GAP);
                freeR = Math.min(freeR, r.x2 - right - WIDEN_GAP);
            } else {
                limit(r.x1, r.x2);
            }
        }
        freeL = Math.max(0, freeL);
        freeR = Math.max(0, freeR);
        const extra = Math.min(want - b.w, freeL + freeR);
        if (extra < 2) continue;
        const eR = Math.min(freeR, extra - Math.min(freeL, extra / 2));
        const eL = Math.min(freeL, extra - eR);
        n.box = { x: b.x + (eR - eL) / 2, y: b.y, w: b.w + eL + eR, h: b.h };
    }
}

/** Nebenausgabe von toHarrisLayout für den Snapshot (Engine-Koordinaten). */
interface GeometrySink {
    edges?: EngineRunRecord['result']['geometry']['edges'];
    offset?: { dx: number; dy: number };
}

/** Engine-Ergebnis in unser Render-Modell übersetzen. */
export function toHarrisLayout(R: EngineResult, prepared: PreparedProject, sink?: GeometrySink): HarrisLayout {
    const G = R.G!;
    const m = R.m;
    const RT = R.RT ?? null;
    const nodeId = (i: number) => m.nodes[i]?.id ?? `#${i}`;
    if (!R.constants) throw new Error(`Layout-Engine: ${i18n.t('layout:engine.noConstants')}`);
    const MR = R.constants.MR;

    // ── Knoten (Engine-Koordinaten) ──────────────────────────────────────
    const rawNodes: { id: string; name: string; box: Box }[] = [];
    G.box.forEach((b, i) => {
        if (!b) return;
        rawNodes.push({ id: nodeId(i), name: m.nodes[i]?.name ?? nodeId(i), box: { ...b } });
    });

    // ── Kanten ───────────────────────────────────────────────────────────
    const rawEdges: RawEdge[] = [];
    const edgeId = (na: number, nb: number) =>
        prepared.edgeIdOf.get(`${nodeId(na)}|${nodeId(nb)}`) ?? `${nodeId(na)}->${nodeId(nb)}`;
    let fallbackCount = 0;

    if (RT && !RT.paths) {
        // route 'm1': gemergte Segmente → Polygonzug je Kante
        const chains = chainSegments(RT, G);
        const rawByPair = new Map<string, Pt[]>();
        for (const r of RT.raw) rawByPair.set(`${r.na}|${r.nb}`, r.pts);
        // Kreuzungen: Bogen-Maße der Engine (verschmolzen) an alle Eigentümer
        // des unterbrochenen Laufs; ohne `arcs` je Kreuzungspunkt Radius MR.
        const crossingsByEdge = new Map<number, { x: number; y: number; r?: number }[]>();
        const addCrossing = (h: EngineSeg | undefined, c: { x: number; y: number; r?: number }) => {
            if (!h?.own) return;
            for (const id of setValues(h.own)) {
                const l = crossingsByEdge.get(id);
                if (l) l.push(c); else crossingsByEdge.set(id, [c]);
            }
        };
        if (RT.arcs && RT.arcs.length > 0) {
            for (const a of RT.arcs as { hSeg?: EngineSeg; y: number; xa: number; xb: number }[]) {
                addCrossing(a.hSeg, { x: (a.xa + a.xb) / 2, y: a.y, r: (a.xb - a.xa) / 2 });
            }
        } else {
            for (const cp of RT.crossPts) addCrossing(cp.hSeg as EngineSeg | undefined, { x: cp.x, y: cp.y, r: MR });
        }
        for (let eid = 0; eid < RT.nEdges; eid++) {
            const [na, nb] = RT.edgeEnds[eid];
            let pts = chains.get(eid);
            let fallback = false;
            if (!pts) {
                pts = rawByPair.get(`${na}|${nb}`);
                fallback = true;
            }
            if (!pts || pts.length < 2) {
                const a = G.box[na], b = G.box[nb];
                if (!a || !b) continue;
                pts = [{ x: a.x, y: a.y + a.h / 2 }, { x: b.x, y: b.y - b.h / 2 }];
                fallback = true;
            }
            if (fallback) fallbackCount++;
            rawEdges.push({
                id: edgeId(na, nb), fromId: nodeId(na), toId: nodeId(nb), pts,
                crossings: crossingsByEdge.get(eid) ?? [],
                fallback: fallback || undefined,
            });
        }
    } else {
        // route 'poly' | 'ortho' | 'spline' | 'line': Pfade je Kante
        const paths = RT?.paths ?? G.paths;
        const crossingsByPath = new Map<number, { x: number; y: number; r?: number }[]>();
        const push = (e2: number, c: { x: number; y: number; r?: number }) => {
            const l = crossingsByPath.get(e2);
            if (l) l.push(c); else crossingsByPath.set(e2, [c]);
        };
        if (!RT && G.arcs && G.arcs.length > 0) {
            // simplify: verschmolzene Bögen mit Sehne (ax,ay)–(bx,by) auf Pfad e2
            for (const a of G.arcs) {
                push(a.e2, { x: (a.ax + a.bx) / 2, y: (a.ay + a.by) / 2, r: Math.hypot(a.bx - a.ax, a.by - a.ay) / 2 });
            }
        } else {
            const crossPts = (RT ? RT.crossPts : G.crossPts) as { x: number; y: number; e2?: number }[];
            for (const cp of crossPts) {
                if (typeof cp.e2 === 'number') push(cp.e2, { x: cp.x, y: cp.y, r: MR });
            }
        }
        paths.forEach((p, i) => {
            if (p.pts.length < 2) return;
            rawEdges.push({ id: edgeId(p.na, p.nb), fromId: nodeId(p.na), toId: nodeId(p.nb), pts: p.pts, crossings: crossingsByPath.get(i) ?? [] });
        });
        if (RT) {
            for (const r of RT.raw) {
                if (r.pts.length < 2) continue;
                fallbackCount++;
                rawEdges.push({ id: edgeId(r.na, r.nb), fromId: nodeId(r.na), toId: nodeId(r.nb), pts: r.pts, crossings: [], fallback: true });
            }
        }
    }

    // ── Zeichenstriche: die gemergten Segmente der Engine 1:1 ────────────
    // Bei 'm1'/'line' zeichnet die Library RT.segs — ein Trunk ist EIN
    // Segment, egal wie viele Kanten ihn besitzen. Die Polygonzüge je Kante
    // (oben) überlappen sich auf geteilten Trunks und sind darum KEINE
    // Zeichenquelle (2026-09-10: alles gleich stark zeichnen).
    // Kreuzungen hängen am unterbrochenen Segment (`hSeg`), Bogen-Maße wie
    // bei den Kanten: RT.arcs (verschmolzen; bei 'line' die Sehne), sonst MR.
    let rawStrokes: { x1: number; y1: number; x2: number; y2: number; edgeIds: string[]; crossings: { x: number; y: number; r?: number }[] }[] | null = null;
    if (RT) {
        const bySeg = new Map<string, { x: number; y: number; r?: number }[]>();
        const addSegCrossing = (h: EngineSeg | undefined, c: { x: number; y: number; r?: number }) => {
            if (!h) return;
            const k = segKey(h);
            const l = bySeg.get(k);
            if (l) l.push(c); else bySeg.set(k, [c]);
        };
        if (RT.arcs && RT.arcs.length > 0) {
            for (const a of RT.arcs as { hSeg?: EngineSeg; poly?: boolean; y?: number; xa?: number; xb?: number; ax?: number; ay?: number; bx?: number; by?: number }[]) {
                if (a.poly && a.ax !== undefined && a.ay !== undefined && a.bx !== undefined && a.by !== undefined) {
                    addSegCrossing(a.hSeg, { x: (a.ax + a.bx) / 2, y: (a.ay + a.by) / 2, r: Math.hypot(a.bx - a.ax, a.by - a.ay) / 2 });
                } else if (a.y !== undefined && a.xa !== undefined && a.xb !== undefined) {
                    addSegCrossing(a.hSeg, { x: (a.xa + a.xb) / 2, y: a.y, r: (a.xb - a.xa) / 2 });
                }
            }
        } else {
            for (const cp of RT.crossPts) addSegCrossing(cp.hSeg as EngineSeg | undefined, { x: cp.x, y: cp.y, r: MR });
        }
        rawStrokes = [];
        for (const s of RT.segs as unknown as EngineSeg[]) {
            if (s.dead) continue;
            if (Math.abs(s.x1 - s.x2) < 0.01 && Math.abs(s.y1 - s.y2) < 0.01) continue;
            const edgeIds: string[] = [];
            for (const id of setValues(s.own)) {
                const ends = RT.edgeEnds[id];
                if (ends) edgeIds.push(edgeId(ends[0], ends[1]));
            }
            rawStrokes.push({ x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, edgeIds, crossings: bySeg.get(segKey(s)) ?? [] });
        }
    }

    // ── Knoten verbreitern, wo Name und Platz es hergeben ────────────────
    widenNodes(rawNodes, rawEdges, G.rects);

    // ── Ausdehnung + Verschiebung auf den Ursprung ───────────────────────
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const seeX = (x: number) => { if (x < minX) minX = x; if (x > maxX) maxX = x; };
    const seeY = (y: number) => { if (y < minY) minY = y; if (y > maxY) maxY = y; };
    for (const n of rawNodes) { seeX(n.box.x - n.box.w / 2); seeX(n.box.x + n.box.w / 2); seeY(n.box.y - n.box.h / 2); seeY(n.box.y + n.box.h / 2); }
    for (const e of rawEdges) for (const p of e.pts) { seeX(p.x); seeY(p.y); }
    for (const r of G.rects) { seeX(r.x1); seeX(r.x2); seeY(r.y1); seeY(r.y2); }
    for (const b of G.bands) { seeY(b.y1); seeY(b.y2); }
    if (!Number.isFinite(minX)) { minX = 0; maxX = 0; minY = 0; maxY = 0; }
    const dx = MARGIN - minX;
    const dy = MARGIN - minY;
    if (sink) {
        sink.offset = { dx, dy };
        sink.edges = rawEdges.map(e => ({
            fromId: e.fromId,
            toId: e.toId,
            points: e.pts.map(p => [p.x, p.y] as [number, number]),
            ...(e.fallback ? { fallback: true as const } : {}),
        }));
    }
    const tx = (x: number) => x + dx;
    const ty = (y: number) => y + dy;

    const nodes: PlacedNode[] = rawNodes.map(n => ({
        id: n.id,
        name: n.name,
        x: tx(n.box.x - n.box.w / 2),
        y: ty(n.box.y - n.box.h / 2),
        width: n.box.w,
        height: n.box.h,
    }));

    const edges: RoutedEdge[] = rawEdges.map(e => ({
        id: e.id,
        fromId: e.fromId,
        toId: e.toId,
        points: e.pts.map(p => ({ x: tx(p.x), y: ty(p.y) })),
        crossings: e.crossings.length > 0 ? e.crossings.map(c => ({ x: tx(c.x), y: ty(c.y), r: c.r })) : undefined,
        fallback: e.fallback,
    }));
    const strokes: EdgeStroke[] | undefined = rawStrokes?.map(s => ({
        x1: tx(s.x1), y1: ty(s.y1), x2: tx(s.x2), y2: ty(s.y2),
        edgeIds: s.edgeIds,
        crossings: s.crossings.length > 0 ? s.crossings.map(c => ({ x: tx(c.x), y: ty(c.y), r: c.r })) : undefined,
    }));

    // ── Gruppen-Rahmen ───────────────────────────────────────────────────
    const groupsModel = m.groups as { id: string; name: string; color: string | null }[];
    const groups: GroupGeometry[] = G.rects.map(r => {
        const g = groupsModel[r.gi];
        const id = g?.id ?? `#g${r.gi}`;
        return {
            id,
            name: r.name,
            color: r.color ?? prepared.groupColor.get(id) ?? '#868e96',
            x: tx(r.x1),
            y: ty(r.y1),
            width: r.x2 - r.x1,
            height: r.y2 - r.y1,
            depth: r.depth,
        };
    });

    // ── Gruppenphasen-Bänder (im Rahmen ihrer Gruppe, 1:1) ───────────────
    const groupPhaseBands: GroupPhaseBand[] = (G.gpBands ?? []).map(b => {
        const groupId = prepared.groupOfPhase.get(b.id) ?? groupsModel[b.gi]?.id ?? `#g${b.gi}`;
        return {
            id: b.id,
            groupId,
            name: b.name,
            color: b.color ?? prepared.groupColor.get(groupId) ?? '#868e96',
            x: tx(b.x1),
            y: ty(b.y1),
            width: b.x2 - b.x1,
            height: b.y2 - b.y1,
            ord: b.ord,
        };
    });

    // ── Perioden-/Phasen-Bänder (Eltern vor Kindern) ─────────────────────
    // Seit layer-engine 2.6.0 ist `phases` die flache Liste ALLER Phasen der
    // Periode in Vorordnung; Subphasen (depth ≥ 2) hängen über `parent` an
    // ihrer Mutter-Phase, `fi` zeigt in diese Liste.
    const periodsModel = m.periods;
    const periodBands: PeriodBand[] = G.bands
        .map(b => {
            const p = periodsModel[b.pi];
            const isPhase = b.depth >= 1;
            const phase = isPhase ? p?.phases[b.fi] : undefined;
            const id = isPhase ? (phase?.id ?? `#p${b.pi}.${b.fi}`) : (p?.id ?? `#p${b.pi}`);
            const mother = phase && phase.parent >= 0 ? p?.phases[phase.parent]?.id : p?.id;
            // Verknüpfte Subphasen: seit layer-engine 3.0.0 ein eigenes Band je
            // Phase (`link` nur als Hinweis) — kein gemeinsames Band, darum
            // kein `linkIds` (das trug nur das gemeinsame Band bis 2.13.1).
            return {
                id,
                kind: 'period' as const,
                name: b.name,
                color: b.color ?? prepared.periodColor.get(id) ?? '#868e96',
                y: ty(b.y1),
                height: b.y2 - b.y1,
                depth: b.depth,
                parentId: isPhase ? mother : undefined,
            };
        })
        .sort((a, b) => a.depth - b.depth || a.y - b.y);

    // ── Zeitgleich-Verbinder ─────────────────────────────────────────────
    // In BEIDEN Modi EIN Klassen-Verbinder je Klasse (Stile Halo/Doppel-
    // strich/Perlenschnur, contemporaryDraw.ts). Seine Spanne kommt aus den
    // (ggf. verbreiterten) Boxen der Mitglieder, nicht aus den Engine-
    // Außenkanten — sonst ragte eine verbreiterte Randbox aus dem Halo.
    // zg 'cell'/'cellEach': die Engine liefert ihn (zg:true, members).
    // zg 'contract': die Engine liefert nur kurze Stege zwischen direkt
    // benachbarten Boxen (x1 = rechte Kante von A, x2 = linke Kante von B,
    // ohne Mitglieder); die Stege werden über die Engine-Boxen zu Klassen
    // verkettet (2026-09-16: auch „Kontrahiert" mit den Verbinder-
    // Stilen darstellbar, vorher ein schlichter Strich).
    const boxOf = new Map(rawNodes.map(n => [n.id, n.box]));
    const classLink = (id: string, kind: 'cell' | 'contract', memberIds: string[], y0: number, x1: number, x2: number): ContemporaryLink => {
        let h = 0;
        for (const mid of memberIds) {
            const b = boxOf.get(mid);
            if (!b) continue;
            x1 = Math.min(x1, b.x - b.w / 2);
            x2 = Math.max(x2, b.x + b.w / 2);
            h = Math.max(h, b.h);
        }
        return { id, kind, x1: tx(x1 - HALO_PAD), x2: tx(x2 + HALO_PAD), y: ty(y0), height: h + 2 * HALO_PAD, memberIds };
    };
    const contemporaryLinks: ContemporaryLink[] = [];
    G.connectors.forEach((c, i) => {
        if (!c.zg) return;
        contemporaryLinks.push(classLink(`zg~${i}`, 'cell', (c.members ?? []).map(nodeId), c.y, c.x1, c.x2));
    });
    const bridges = G.connectors.filter(c => !c.zg);
    if (bridges.length > 0) {
        const EPS = 0.5;
        const rowKey = (y: number) => Math.round(y);
        const byRow = new Map<number, number[]>();
        G.box.forEach((b, i) => {
            if (!b) return;
            const k = rowKey(b.y);
            const l = byRow.get(k);
            if (l) l.push(i); else byRow.set(k, [i]);
        });
        const parent = new Map<number, number>();
        const find = (i: number): number => {
            let r = i;
            while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
            parent.set(i, r);
            return r;
        };
        const union = (a: number, b: number) => {
            const ra = find(a), rb = find(b);
            if (ra !== rb) parent.set(ra, rb);
        };
        for (const c of bridges) {
            let left = -1, right = -1;
            for (const dy of [-1, 0, 1]) {
                for (const i of byRow.get(rowKey(c.y) + dy) ?? []) {
                    const b = G.box[i]!;
                    if (Math.abs(b.y - c.y) > EPS) continue;
                    if (Math.abs(b.x + b.w / 2 - c.x1) <= EPS) left = i;
                    if (Math.abs(b.x - b.w / 2 - c.x2) <= EPS) right = i;
                }
            }
            if (left < 0 || right < 0) continue;
            if (!parent.has(left)) parent.set(left, left);
            if (!parent.has(right)) parent.set(right, right);
            union(left, right);
        }
        const classes = new Map<number, number[]>();
        for (const i of parent.keys()) {
            const r = find(i);
            const l = classes.get(r);
            if (l) l.push(i); else classes.set(r, [i]);
        }
        let k = 0;
        for (const members of classes.values()) {
            if (members.length < 2) continue;
            members.sort((a, b) => G.box[a]!.x - G.box[b]!.x);
            contemporaryLinks.push(classLink(`zgc~${k++}`, 'contract', members.map(nodeId), G.box[members[0]]!.y, Infinity, -Infinity));
        }
    }

    // ── Engine-Prüfung + Hinweise ────────────────────────────────────────
    const toEngineViolation = (v: NonNullable<EngineResult['viol']>[number], index: number): EngineViolation => ({
        index,
        rule: v.rule,
        msg: v.msg,
        suIds: v.ref?.ns?.map(nodeId),
        at: v.ref?.ps?.[0] ? { x: tx(v.ref.ps[0].x), y: ty(v.ref.ps[0].y) } : undefined,
    });
    const violations: EngineViolation[] = (R.viol ?? []).map(toEngineViolation);
    // Warnungen (layer-engine ≥ 3.15.0: R12 ist Warnung) — gleiche Form, eigener Index-Raum.
    const warnings: EngineViolation[] = (R.warnings ?? []).map(toEngineViolation);
    const notes: string[] = [
        ...m.notes,
        ...R.problems.map(p => (typeof p === 'string' ? p : JSON.stringify(p))),
    ];
    if (fallbackCount > 0) {
        notes.push(i18n.t('layout:note.fallbackEdges', { count: fallbackCount }));
    }
    const stats: Record<string, number | string | null> = {};
    if (R.stats) {
        for (const [k, v] of Object.entries(R.stats)) {
            if (typeof v === 'number' || typeof v === 'string' || v === null) stats[k] = v;
        }
    }
    // Ergebnis-Statistik von Kompaktierung und Reparatur-Nachpass (nur M1,
    // nur wenn eingeschaltet) — sonst sieht man im Engine-Bericht nicht, ob
    // der Schalter etwas bewirkt hat.
    if (RT?.comp) {
        const c = RT.comp;
        stats['compact.moved'] = c.moved;
        stats['compact.maxShift'] = Math.round(c.maxShift * 10) / 10;
        stats['compact.dropped'] = c.dropped;
    }
    if (RT?.rep) {
        stats['repair.found'] = RT.rep.found;
        stats['repair.moved'] = RT.rep.moved;
        stats['repair.left'] = RT.rep.left;
    }
    // Ketten-Nachlauf (Library ≥ 2.2.0, nur mit `chainPass`): Objekt in
    // `stats.chain`, fällt oben durch den Skalar-Filter.
    if (R.stats?.chain) {
        const c = R.stats.chain;
        stats['chain.chains'] = c.chains;
        stats['chain.moved'] = c.moved;
        stats['chain.rounds'] = c.rounds;
        stats['chain.bundleBefore'] = c.bundleBefore;
        stats['chain.bundleAfter'] = c.bundleAfter;
    }
    // Dummy-Neusetzung (Library ≥ 4.11.0, nur mit `dummyRoute`): Objekt in
    // `stats.dummy`, fällt oben ebenso durch den Skalar-Filter.
    if (R.stats?.dummy) {
        const d = R.stats.dummy;
        stats['dummy.edges'] = d.edges;
        stats['dummy.moved'] = d.moved;
        stats['dummy.rounds'] = d.rounds;
        stats['dummy.costBefore'] = d.costBefore;
        stats['dummy.costAfter'] = d.costAfter;
    }
    // Stamm-Ende (Library ≥ 4.12.0): gebündelte vs. ungebündelte Fassung.
    if (R.stats?.stemEnd) {
        const se = R.stats.stemEnd;
        stats['stemEnd.kept'] = se.kept ? 1 : 0;
        stats['stemEnd.violOn'] = se.violOn;
        stats['stemEnd.violOff'] = se.violOff;
        stats['stemEnd.crossPtsOn'] = se.crossPtsOn;
        stats['stemEnd.crossPtsOff'] = se.crossPtsOff;
        stats['stemEnd.bendsOn'] = se.bendsOn;
        stats['stemEnd.bendsOff'] = se.bendsOff;
    }
    // Lücken-Schluss (Library ≥ 4.13.0).
    if (R.stats?.gapClose) {
        const gc = R.stats.gapClose;
        stats['gapClose.kept'] = gc.kept ? 1 : 0;
        stats['gapClose.wBefore'] = gc.wBefore;
        stats['gapClose.wAfter'] = gc.wAfter;
    }

    return {
        nodes,
        edges,
        strokes,
        groups,
        periodBands,
        ...(groupPhaseBands.length > 0 ? { groupPhaseBands } : {}),
        contemporaryLinks,
        engine: { violations, ...(warnings.length > 0 ? { warnings } : {}), notes, stats },
        width: maxX - minX + 2 * MARGIN,
        height: maxY - minY + 2 * MARGIN,
    };
}
