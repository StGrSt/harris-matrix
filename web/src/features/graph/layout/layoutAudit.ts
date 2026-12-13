/**
 * LAYOUT-PRÜFBERICHT (2026-07-30): exaktes Analysewerkzeug, das alles
 * erkennt, was im Graph schiefläuft, und darüber berichtet — die
 * Standard-Tabus und Regelverletzungen. Der Katalog wächst laufend.
 *
 * DIE PRÜFREGELN LIEGEN IM ENGINE-MODUL (`engine/src/audit.rs`, seit
 * 2026-12-13 als WebAssembly am Gerät) — samt Lesemodell der
 * Fehllesungen (früher `monotoneReading.ts`) und Kreuzungs-Klassifikation.
 * Dieses Modul hält, was am Gerät bleibt:
 *
 *   - die Typen von Eingabe (`AuditInput`) und Bericht (`AuditReport`),
 *   - die Regel-Nummern für die Anzeige (`TABU_LIST`, `APP_RULE_LIST`),
 *   - `buildAuditInput`: Domain-Daten → Eingabe im LAYOUT-ID-RAUM
 *     (same-as-Repräsentanten!) samt Datierungs-Vorrechnung (zwingende und
 *     erlaubte Perioden je SU). Sie baut auf den Validierungs-Helfern in
 *     `state/utils` auf, die wegen der Offline-App am Gerät bleiben,
 *   - `formatAuditReport`: Textfassung für den Snapshot.
 *
 * Der Weg zum Modul und zurück: `auditWire.ts` (`requestAudit`).
 *
 * ERWEITERN: neue Regel in `engine/src/audit.rs` (Liste `RULES`: Id,
 * Schwere, Nummer, Funktion), Titel und Befund-Texte in
 * `i18n/locales/{de,en}/layout.ts`, Zuordnung Code → Text in `auditWire.ts`.
 * Der Bericht sortiert nach Schwere (TABU → REGEL → HINWEIS); das UI kennt
 * keine Einzel-Regeln. Die TABU-Nummern entsprechen der TABULISTE unten.
 *
 * SCHWEREGRADE:
 *   TABU    — Ausschlusskriterium der TABULISTE, muss 0 sein.
 *   REGEL   — harte Zusatzregel (Band fehlt, Boxen überlappen, …), muss 0 sein.
 *   HINWEIS — gemessen und berichtet, aber bewusster Preis einer
 *             dokumentierten Abwägung oder weiche Metrik.
 */

import type { HarrisLayout } from './types';
import type { ContemporaryPair, Edge, Group, Period, SameAsPair, SU } from '../../../state/types/domain';
import { buildSameAsRep } from '../../../state/utils/sameAs';
import { buildContemporaryRep, contemporaryClassMembers } from '../../../state/utils/contemporary';
import { buildPeriodChronology, withoutUndatedPeriods } from '../../../state/utils/periodTree';
import { computePeriodBounds, intrinsicPeriodBounds } from '../../../state/utils/periodValidation';
import { i18n } from '../../../i18n';

// ── Eingabe ──────────────────────────────────────────────────────────────

export interface AuditPeriod {
    id: string;
    name: string;
    /** Direkt zugewiesene SUs — auf Layout-Ids (same-as-Repräsentanten) abgebildet. */
    members: string[];
    subPeriodIds?: string[];
}

export interface AuditGroup {
    id: string;
    name: string;
    /** Direkte Mitglieder — auf Layout-Ids abgebildet. */
    members: string[];
    subgroupIds?: string[];
}

export interface AuditInput {
    layout: HarrisLayout;
    /** ElkConfig.direction; alles außer UP liest als DOWN. LEFT/RIGHT werden übersprungen. */
    direction?: string;
    /**
     * ALLE Relationen inkl. redundanter, auf Layout-Ids abgebildet
     * (Selbst-Kanten nach dem Collapse vorher entfernen). Grundlage für
     * Kreuzungs-Legitimität und Fehl-Lesungen.
     */
    relations: { from: string; to: string }[];
    periods: AuditPeriod[];
    groups: AuditGroup[];
    /** Zeitgleich-Klassen (je ≥2 Layout-Ids). */
    contemporaryClasses?: string[][];
    /**
     * SU → Periode/Phase, in die sie chronologisch ZWINGEND gehört
     * (Schranken-Intervall aus computePeriodBounds — DIESELBE Quelle wie das
     * Layout — passt vollständig in deren Spanne; 2026-07-30). Für solche
     * SUs ist das Stehen im entsprechenden Band KEIN Tabu-Bruch, sondern
     * eine gemeldete DATENLÜCKE (Zuweisung fehlt bzw. ist unpräzise).
     * `buildAuditInput` befüllt das; ohne den Eintrag fällt die Prüfung auf
     * die Nachbar-BFS zurück.
     */
    forcedPeriodOfSu?: Map<string, string>;
    /**
     * Wie `forcedPeriodOfSu`, aber für den HINWEIS „Zuweisung präzisieren /
     * nachtragen" (2026-10-07): bei gleicher Slot-Spanne (Periode mit nur
     * EINER Phase) gilt die tiefere Ebene nur, wenn die SU wirklich auf einem
     * Pfad zwischen zwei Mitgliedern dieser Ebene liegt — sonst die flachste
     * Ebene derselben Spanne. Ohne den Eintrag nimmt die Regel
     * `forcedPeriodOfSu` bzw. die Nachbar-BFS.
     */
    hintPeriodOfSu?: Map<string, string>;
    /**
     * SU → ALLE Perioden/Phasen, deren Spanne ihr Datierungs-Intervall
     * SCHNEIDET (2026-10-26, PeriodenTest300:
     * 1195.X3 mit Schranken „älter/gleich C2, jünger/gleich D1" stand ohne
     * Zuweisung im Band „Periode D" — das Intervall [C2..D1] passt in KEINE
     * einzelne Spanne, also gab es keine zwingende Periode und jedes Band
     * galt als fremd). Fremd ist ein Band nur, wenn die Daten (Zuweisung,
     * Schranken, Relationen, Zeitgleich-Klasse) es AUSSCHLIESSEN; offene
     * Enden gelten wie bei `forcedPeriodOfSu` als Skalen-Rand. Ohne den
     * Eintrag prüft Regel 4 nur Zuweisung + zwingende Periode wie vorher.
     */
    allowedPeriodsOfSu?: Map<string, string[]>;
}

// ── Ergebnis ─────────────────────────────────────────────────────────────

export type AuditSeverity = 'TABU' | 'REGEL' | 'HINWEIS';

/**
 * Kanonische TABULISTE (hier geführt, damit das
 * UI sie anzeigen kann). MEHRERE Regeln dürfen dasselbe Tabu prüfen —
 * Tabu 4 deckt Gruppen-Rahmen UND Perioden-Bänder ab; der Bericht
 * gruppiert darüber, statt zwei scheinbar gleiche Nummern nebeneinander zu
 * zeigen.
 *
 * NUMMERN = REGELN DER ENGINE (2026-10-22; die Nummerierung der
 * App entspricht der der Engine): 1–15 wie `viol[].rule` der
 * Library (R1–R15). Bis dahin trug
 * die App Fehl-Lesungen als 11 (Engine: 15) und die Rahmen-Überlappung unter
 * 4 (Engine: 11); 12–14 prüft nur die Engine (Kreuzungs-Invariante, Merging,
 * Gruppenphasen-Folge), sie stehen hier nur der Vollständigkeit halber.
 * Regeln OHNE Gegenstück in der Engine tragen `appNo` und heißen „A1" …
 * (`APP_RULE_LIST`).
 */
// Getter: Text in der AKTUELLEN Sprache (i18n), nicht der Startsprache.
export const TABU_LIST: Record<number, string> = {
    get 1() { return i18n.t('layout:tabu.t1'); },
    get 2() { return i18n.t('layout:tabu.t2'); },
    get 3() { return i18n.t('layout:tabu.t3'); },
    get 4() { return i18n.t('layout:tabu.t4'); },
    get 5() { return i18n.t('layout:tabu.t5'); },
    get 6() { return i18n.t('layout:tabu.t6'); },
    get 7() { return i18n.t('layout:tabu.t7'); },
    get 8() { return i18n.t('layout:tabu.t8'); },
    get 9() { return i18n.t('layout:tabu.t9'); },
    get 10() { return i18n.t('layout:tabu.t10'); },
    get 11() { return i18n.t('layout:tabu.t11'); },
    get 12() { return i18n.t('layout:tabu.t12'); },
    get 13() { return i18n.t('layout:tabu.t13'); },
    get 14() { return i18n.t('layout:tabu.t14'); },
    get 15() { return i18n.t('layout:tabu.t15'); },
    // 16: nur die App prüft sie (die Engine bildet Rahmen aus den Mitgliedern);
    // als Nummer in derselben Reihe geführt (2026-10-23: keine
    // unterschiedlichen Fehler-Nummern in Engine und App; bis dahin „A1").
    get 16() { return i18n.t('layout:tabu.a1'); },
};

/** App-eigene FEHLER-Regeln ohne Engine-Gegenstück („A1" …). */
export const APP_RULE_LIST: Record<number, string> = {
    get 1() { return i18n.t('layout:tabu.a1'); },
};

/** Anzeige-Nummer einer FEHLER-Regel: Engine-Nummer („4") oder App-Nummer („A1"). */
export function ruleNoLabel(r: { tabuNo?: number; appNo?: number }): string {
    return r.tabuNo != null ? String(r.tabuNo) : r.appNo != null ? `A${r.appNo}` : '';
}

/** Sortierschlüssel: Engine-Nummern zuerst, dann App-Regeln, dann der Rest. */
export function ruleNoOrder(r: { tabuNo?: number; appNo?: number }): number {
    return r.tabuNo ?? (r.appNo != null ? 100 + r.appNo : 999);
}

export interface AuditFinding {
    /** Klartext mit Knoten-NAMEN — direkt anzeigbar. */
    message: string;
    /** Betroffene Knoten (Layout-Ids) — fürs Hinspringen/Markieren. */
    suIds?: string[];
    /** Ort in Welt-Koordinaten, falls punktuell. */
    at?: { x: number; y: number };
    /**
     * Linienzug der FEHLLESUNG (Regel 15) in Welt-Koordinaten — vom Quell-
     * Port über die Junctions bis zum Ziel-Einlauf; GraphView färbt ihn beim
     * Sprung aus dem Prüfbericht rot (2026-10-24).
     */
    path?: { x: number; y: number }[];
}

export interface AuditRuleResult {
    ruleId: string;
    title: string;
    severity: AuditSeverity;
    /** Nummer in der TABULISTE = Regel-Nummer der Engine (nur bei TABU-Regeln mit Engine-Gegenstück). */
    tabuNo?: number;
    /** Nummer einer App-eigenen TABU-Regel ohne Engine-Gegenstück („A1"). */
    appNo?: number;
    /** false → Regel konnte nicht geprüft werden; Grund in skippedReason. */
    checked: boolean;
    skippedReason?: string;
    findings: AuditFinding[];
}

export interface AuditReport {
    builtAt: string;
    /** Laufzeit der Prüfung in ms. */
    ms: number;
    counts: { tabu: number; regel: number; hinweis: number };
    /**
     * Kreuzungs-Statistik (2026-08-02; genaue Zahl der gewollten
     * und ungewollten Kreuzungen): ALLE echten
     * Schnittpunkte, aufgeteilt in GEWOLLTE Junctions (gemeinsamer Endpunkt
     * oder beide Kreuz-Lesungen sind echte Relationen), ungewollte MIT
     * Markierung (Bögchen/Lücke wird gezeichnet) und ungewollte OHNE
     * Markierung — letztere sind exakt die TABU-3-Befunde.
     */
    crossings: { total: number; wanted: number; unwantedMarked: number; unwantedUnmarked: number };
    rules: AuditRuleResult[];
    /**
     * Fehllesungs-Linienzüge zu ENGINE-R15-Verstößen (Schlüssel = Index in
     * `viol[]`), mit demselben Lesemodell gerechnet wie Regel 15 der App —
     * zum Rot-Einfärben, wenn nur die Engine die Stelle meldet.
     */
    enginePaths?: Record<number, { x: number; y: number }[]>;
}

// ── Eingabe bauen ────────────────────────────────────────────────────────

/**
 * Domain-Daten → AuditInput: bildet alle Ids auf den LAYOUT-ID-RAUM ab
 * (same-as-Repräsentanten), entfernt Selbst-Relationen aus dem Collapse und
 * baut die Zeitgleich-Klassen. Von App UND Node-Skripten benutzt — die
 * Abbildung ist damit an genau EINER Stelle definiert.
 */
export function buildAuditInput(args: {
    layout: HarrisLayout;
    direction?: string;
    sus: SU[];
    edges: Edge[];
    groups: Group[];
    periods: Period[];
    sameAs: SameAsPair[];
    contemporary: ContemporaryPair[];
}): AuditInput {
    const rep = buildSameAsRep(args.sameAs, args.sus.map(s => s.id));
    const mapId = (id: string) => rep.get(id) ?? id;
    const relSeen = new Set<string>();
    const relations: { from: string; to: string }[] = [];
    for (const e of args.edges) {
        const from = mapId(e.from);
        const to = mapId(e.to);
        if (from === to) continue;
        const key = `${from}→${to}`;
        if (relSeen.has(key)) continue;
        relSeen.add(key);
        relations.push({ from, to });
    }
    // Nicht datierende Perioden (2026-10-06) haben kein Band und keine
    // Chronologie — für den Bericht sind sie samt Mitgliedern unsichtbar.
    const periods: AuditPeriod[] = withoutUndatedPeriods(args.periods).map(p => ({
        id: p.id,
        name: p.name,
        members: [...new Set(p.members.map(mapId))],
        subPeriodIds: p.subPeriodIds,
    }));
    const groups: AuditGroup[] = args.groups.map(g => ({
        id: g.id,
        name: g.name,
        members: [...new Set(g.members.map(mapId))],
        subgroupIds: g.subgroupIds,
    }));
    const contempRep = buildContemporaryRep(
        args.contemporary.map(p => ({ ...p, a: mapId(p.a), b: mapId(p.b) })).filter(p => p.a !== p.b),
    );
    const contemporaryClasses = [...contemporaryClassMembers(contempRep).values()].filter(c => c.length >= 2);

    // ZWINGENDE Periode je SU aus den Schranken — DIESELBE Rechnung wie das
    // Layout (computePeriodBounds inkl. intrinsischer jünger/älter-Attribute):
    // die tiefste Periode, deren Slot-Spanne das komplette Intervall
    // [younger..older] enthält. Nur mit BEIDEN Schranken — ein offenes
    // Intervall passt in keine Spanne.
    const forcedPeriodOfSu = new Map<string, string>();
    const hintPeriodOfSu = new Map<string, string>();
    const allowedPeriodsOfSu = new Map<string, string[]>();
    if (periods.length > 0) {
        const chrono = buildPeriodChronology(periods as unknown as Period[], periods.map(p => p.id));
        const suToPeriod = new Map<string, string>();
        for (const p of periods) for (const m of p.members) if (!suToPeriod.has(m)) suToPeriod.set(m, p.id);
        // SKALA: dieselbe Chronologie wie computePeriodBounds unten — die
        // flache Perioden-Liste gäbe jeder Mutter-Periode einen eigenen Slot
        // neben ihren Phasen und verschöbe jede Schranke (2026-08-03).
        const intrinsicRaw = intrinsicPeriodBounds(args.sus, chrono);
        const intrinsic = new Map<string, ReturnType<typeof intrinsicRaw.get> & object>();
        for (const [id, v] of intrinsicRaw) {
            const rep = mapId(id);
            if (!intrinsic.has(rep) && v) intrinsic.set(rep, v);
        }
        const auditEdges = relations.map((r, i) => ({ id: `audit${i}`, from: r.from, to: r.to })) as Edge[];
        const last = chrono.slots.length - 1;
        // ZEITGLEICH = DIESELBE ZEIT (2026-08-03): Die
        // Mitglieder einer Zeitgleich-Klasse sind gleichzeitig entstanden,
        // also gilt für alle DASSELBE Intervall — der SCHNITT ihrer
        // Einzel-Intervalle inkl. der Spannen ihrer Zuweisungen. Ohne diesen
        // Abgleich galt ein Partner, den die Relationen nur period-weit
        // festlegen, im Band der Phase seines Partners als Fremdkörper,
        // obwohl er dort chronologisch zwingend hingehört (PeriodenTest300,
        // CARVE: 16 solcher Fälle allein in Phase C2).
        // FIXPUNKT (2026-10-22, Snapshot H5000_2, Fall 1227):
        // das Klassen-Intervall muss über die Relationen WEITERWIRKEN —
        // 1405+ ≈ 1388 ist über 1388 auf [A..A] festgelegt, damit sind auch
        // die Vorfahren 1301 und 1227 (unter 1192+ aus A) in A eingeschlossen.
        // computePeriodBounds propagiert nur Zuweisungen und intrinsische
        // Schranken; darum gehen die Klassen-Intervalle als intrinsische
        // Schranken in die nächste Runde, bis sich nichts mehr verengt
        // (H5000_2: 2 Runden, 8 von 13 Scheinbefunden „fremd im Band" weg).
        let bounds = computePeriodBounds(chrono, suToPeriod, auditEdges, intrinsic as never);
        const classIv = new Map<string, { lo: number; hi: number }>();
        const extra = new Map<string, { min?: number; max?: number }>(intrinsic as never);
        const ownLo = (id: string) => {
            const b = bounds.get(id);
            const pid = suToPeriod.get(id);
            const span = pid ? chrono.span.get(pid) : undefined;
            return Math.max(b?.younger ?? 0, span?.lo ?? 0);
        };
        const ownHi = (id: string) => {
            const b = bounds.get(id);
            const pid = suToPeriod.get(id);
            const span = pid ? chrono.span.get(pid) : undefined;
            return Math.min(b?.older ?? last, span?.hi ?? last);
        };
        for (let round = 0; round < 20; round++) {
            classIv.clear();
            let tightened = false;
            for (const cls of contemporaryClasses) {
                let lo = 0, hi = last;
                for (const m of cls) { lo = Math.max(lo, ownLo(m)); hi = Math.min(hi, ownHi(m)); }
                if (lo > hi) continue;   // widersprüchliche Datenlage — nichts erzwingen
                for (const m of cls) {
                    classIv.set(m, { lo, hi });
                    const cur = extra.get(m);
                    if (lo > (cur?.min ?? 0) || hi < (cur?.max ?? last)) {
                        extra.set(m, { min: Math.max(cur?.min ?? 0, lo), max: Math.min(cur?.max ?? last, hi) });
                        tightened = true;
                    }
                }
            }
            if (!tightened) break;
            bounds = computePeriodBounds(chrono, suToPeriod, auditEdges, extra as never);
        }
        const flatByDepth = [...chrono.flat].sort((a, b) => b.depth - a.depth);
        for (const n of args.layout.nodes) {
            // DIESELBE VERSCHNEIDUNG WIE DER EINSCHUB (2026-08-03): Schranken
            // aus den Relationen ∩ Spanne der eigenen Zuweisung, offene Enden
            // auf die Skalen-Ränder geschlossen (es gibt nichts jünger als
            // Slot 0 und nichts älter als den letzten). Ohne das galten
            // period-weit Zugewiesene, die carvePeriodBands aus genau dieser
            // Rechnung in einen Phasen-Balken pinnt, in ihrem eigenen Band als
            // Fremdkörper (PeriodenTest300/CARVE: 1181/1182/1216/1220+ mit
            // Zuweisung „Periode C" [Slots 5..6] und Schranken [6..7] → C2),
            // und eine einseitige Schranke am Skalen-Rand wurde ganz verworfen
            // (1003: [–..2] ist in Wahrheit [0..2] = Periode A).
            const cls = classIv.get(n.id);
            const lo = cls ? cls.lo : ownLo(n.id);
            const hi = cls ? cls.hi : ownHi(n.id);
            if (lo == null || hi == null || lo > hi) continue;
            for (const pn of flatByDepth) {
                const span = chrono.span.get(pn.id);
                if (span && span.lo <= lo && span.hi >= hi) {
                    forcedPeriodOfSu.set(n.id, pn.id);
                    break;
                }
            }
            // ERLAUBTE Bänder (2026-10-26): alle Knoten des Baums, deren
            // Spanne das Intervall schneidet — ein Intervall über mehrere
            // Perioden (1195.X3: [C2..D1]) hat keine zwingende, aber vier
            // erlaubte (C2, C, D1, D). Ohne jede Schranke ist das Intervall
            // die ganze Skala, und kein Band ist fremd.
            const allowed: string[] = [];
            for (const pn of flatByDepth) {
                const span = chrono.span.get(pn.id);
                if (span && span.lo <= hi && span.hi >= lo) allowed.push(pn.id);
            }
            if (allowed.length > 0) allowedPeriodsOfSu.set(n.id, allowed);
        }

        // HINWEIS-Zuordnung (2026-10-07): Hat eine Periode nur EINE Phase, belegen
        // beide denselben Slot. Die Suche oben nimmt dann immer die Phase —
        // schon die eigene Zuweisung „Hochmittelalter" ergab „erzwingt Phase
        // HMA_Dark_Earth" (71 Meldungen, 0 davon zwischen Phasen-Mitgliedern).
        // Bei gleicher Spanne gilt die tiefere Ebene nur, wenn die SU auf
        // einem Pfad zwischen zwei Mitgliedern (samt Unter-Phasen) dieser
        // Ebene liegt; sonst die flachste Ebene derselben Spanne.
        const parentOfP = new Map<string, string>();
        for (const p of periods) for (const c of p.subPeriodIds ?? []) parentOfP.set(c, p.id);
        const byIdP = new Map(periods.map(p => [p.id, p]));
        const subtreeMembers = new Map<string, Set<string>>();
        const membersOfSubtree = (pid: string): Set<string> => {
            const hit = subtreeMembers.get(pid);
            if (hit) return hit;
            const out = new Set<string>();
            const stack = [pid];
            const seen = new Set<string>();
            while (stack.length) {
                const cur = stack.pop()!;
                if (seen.has(cur)) continue;
                seen.add(cur);
                const p = byIdP.get(cur);
                if (!p) continue;
                for (const m of p.members) out.add(m);
                for (const c of p.subPeriodIds ?? []) stack.push(c);
            }
            subtreeMembers.set(pid, out);
            return out;
        };
        const succ = new Map<string, string[]>();
        const pred = new Map<string, string[]>();
        for (const r of relations) {
            (succ.get(r.from) ?? succ.set(r.from, []).get(r.from)!).push(r.to);
            (pred.get(r.to) ?? pred.set(r.to, []).get(r.to)!).push(r.from);
        }
        const reaches = (start: string, adj: Map<string, string[]>, target: Set<string>): boolean => {
            const seen = new Set<string>([start]);
            const stack = [start];
            while (stack.length) {
                for (const nx of adj.get(stack.pop()!) ?? []) {
                    if (seen.has(nx)) continue;
                    if (target.has(nx)) return true;
                    seen.add(nx);
                    stack.push(nx);
                }
            }
            return false;
        };
        const sameSpan = (a: string, b: string) => {
            const sa = chrono.span.get(a), sb = chrono.span.get(b);
            return !!sa && !!sb && sa.lo === sb.lo && sa.hi === sb.hi;
        };
        // EINGESCHLOSSEN HEISST BEIDSEITIG (2026-10-19: SUs ohne Parent mit
        // einem Child wurden als eingeschlossen gemeldet): `forcedPeriodOfSu`
        // schließt offene Enden auf die Skalen-Ränder — richtig für die Band-
        // Regel, aber eine UNZUGEWIESENE SU über einem Mitglied der jüngsten
        // Periode ist dadurch nicht eingeschlossen, sondern nur nach oben offen.
        // Für den Hinweis braucht sie (bzw. ihre Zeitgleich-Klasse) eine echte
        // Schranke auf BEIDEN Seiten: aus Relationen, eigenen Schranken oder der
        // Zuweisung eines Klassen-Partners.
        const classOf = new Map<string, string[]>();
        for (const cls of contemporaryClasses) for (const m of cls) classOf.set(m, cls);
        const boundedBothSides = (suId: string): boolean => {
            let younger = false, older = false;
            for (const m of classOf.get(suId) ?? [suId]) {
                const b = bounds.get(m);
                const assigned = suToPeriod.has(m);
                if (assigned || b?.younger != null) younger = true;
                if (assigned || b?.older != null) older = true;
            }
            return younger && older;
        };
        for (const [suId, pid] of forcedPeriodOfSu) {
            const own = suToPeriod.get(suId);
            if (!own && !boundedBothSides(suId)) continue;
            const ownChain = new Set<string>();
            for (let c: string | undefined = own; c && !ownChain.has(c); c = parentOfP.get(c)) ownChain.add(c);
            let cur = pid;
            for (;;) {
                // Eigene Zuweisung (oder deren Vorfahr) erreicht: nichts zu präzisieren.
                if (ownChain.has(cur)) break;
                const up = parentOfP.get(cur);
                if (!up || !sameSpan(cur, up)) break;
                const mem = membersOfSubtree(cur);
                if (reaches(suId, pred, mem) && reaches(suId, succ, mem)) break;
                cur = up;
            }
            hintPeriodOfSu.set(suId, cur);
        }
    }

    return { layout: args.layout, direction: args.direction, relations, periods, groups, contemporaryClasses, forcedPeriodOfSu, hintPeriodOfSu, allowedPeriodsOfSu };
}

/** Kompakter Text-Bericht (Node-Skripte, Snapshot-HTML). */
export function formatAuditReport(report: AuditReport, maxPerRule = 25): string {
    const lines: string[] = [];
    lines.push(i18n.t('layout:report.header', {
        builtAt: report.builtAt, tabu: report.counts.tabu, regel: report.counts.regel,
        hinweis: report.counts.hinweis, ms: report.ms,
    }));
    // `crossings` fehlt in Berichten, die vor 2026-08-02 erzeugt wurden
    // (alte Snapshot-JSONs) — defensiv lesen.
    if (report.crossings) {
        lines.push(i18n.t('layout:report.crossings', {
            total: report.crossings.total, wanted: report.crossings.wanted,
            marked: report.crossings.unwantedMarked, unmarked: report.crossings.unwantedUnmarked,
        }));
    }
    for (const r of report.rules) {
        const no = ruleNoLabel(r);
        const head = `[${i18n.t(`layout:report.severity.${r.severity}`)}${no ? ` ${no}` : ''}] ${r.title}`;
        if (!r.checked) {
            lines.push(i18n.t('layout:report.notChecked', { head, reason: r.skippedReason }));
            continue;
        }
        if (r.findings.length === 0) {
            lines.push(`${head}: 0`);
            continue;
        }
        lines.push(`${head}: ${r.findings.length}`);
        for (const f of r.findings.slice(0, maxPerRule)) lines.push(`   • ${f.message}`);
        if (r.findings.length > maxPerRule) lines.push(i18n.t('layout:report.more', { count: r.findings.length - maxPerRule }));
    }
    return lines.join('\n');
}
