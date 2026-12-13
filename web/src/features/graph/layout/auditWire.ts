/**
 * PRÜFBERICHT ÜBER DAS ENGINE-MODUL (seit 2026-12-13 am Gerät): die Prüfregeln
 * liegen in Rust (`engine/src/audit.rs`) und laufen im WebAssembly-Modul
 * `src/engine/hma_engine.wasm`. Dieses Modul ist die Übersetzung an der Grenze:
 *
 *   `toAuditRequest`    AuditInput → Anfrage (nur was die Regeln lesen: Knoten,
 *                       Polygonzüge, Marken, Rahmen, Perioden-Bänder, Zuordnungen —
 *                       ohne Zeichen-Striche, Farben, Lauf-Datensatz).
 *   `fromAuditResponse` Antwort → `AuditReport`. Das Modul liefert je Befund
 *                       einen CODE + Parameter; die Texte kommen hier aus der i18n.
 *
 *   `requestAudit`      der ganze Weg: Eingabe am Gerät bauen (`buildAuditInput`),
 *                       Modul fragen, Bericht zusammensetzen.
 *
 * Reihenfolgen sind Teil des Vertrags: Listen und die Einträge der Maps gehen
 * in genau der Reihenfolge hinüber, in der sie hier stehen (Maps als Paar-Listen).
 */

import { buildAuditInput, type AuditFinding, type AuditInput, type AuditReport, type AuditRuleResult, type AuditSeverity } from './layoutAudit';
import { EngineError, runAuditLocal } from '../../../engine/localEngine';
import { i18n } from '../../../i18n';

/** Eingaben von `buildAuditInput`: das Layout und die Daten, aus denen es gerechnet wurde. */
export type AuditArgs = Parameters<typeof buildAuditInput>[0];

/** Meldung des zurückgewiesenen Promise nach einem Abbruch. */
export const AUDIT_ABORTED = 'Prüfung abgebrochen';

// ── Anfrage ──────────────────────────────────────────────────────────────

export interface AuditRequest {
    direction?: string;
    nodes: { id: string; name: string; x: number; y: number; width: number; height: number }[];
    edges: {
        fromId: string;
        toId: string;
        /** Polygonzug flach: [x0, y0, x1, y1, …] */
        p: number[];
        /** Kreuzungs-Marken [x, y, r | null] */
        c?: [number, number, number | null][];
        fallback?: true;
    }[];
    frames: {
        id: string; name: string; x: number; y: number; width: number; height: number;
        outlineRects?: { x: number; y: number; width: number; height: number }[];
    }[];
    /** Nur Perioden-Bänder (`kind === 'period'`). */
    bands: { id: string; name: string; y: number; height: number; depth: number; linkIds?: string[] }[];
    contemporaryOff?: true;
    /** Engine-Verstöße der Regel 15 mit Quelle und Ziel. */
    engineR15?: { index: number; s: string; t: string }[];
    relations: [string, string][];
    periods: { id: string; name: string; members: string[]; subPeriodIds?: string[] }[];
    groups: { id: string; name: string; members: string[]; subgroupIds?: string[] }[];
    contemporaryClasses?: string[][];
    forcedPeriodOfSu?: [string, string][];
    hintPeriodOfSu?: [string, string][];
    allowedPeriodsOfSu?: [string, string[]][];
}

export function toAuditRequest(input: AuditInput): AuditRequest {
    const layout = input.layout;
    const engineR15: NonNullable<AuditRequest['engineR15']> = [];
    for (const v of layout.engine?.violations ?? []) {
        if (v.rule !== 15 || !v.suIds || v.suIds.length < 2) continue;
        engineR15.push({ index: v.index, s: v.suIds[0], t: v.suIds[1] });
    }
    return {
        direction: input.direction,
        nodes: layout.nodes.map(n => ({ id: n.id, name: n.name, x: n.x, y: n.y, width: n.width, height: n.height })),
        edges: layout.edges.map(e => {
            const p = new Array<number>(e.points.length * 2);
            for (let i = 0; i < e.points.length; i++) {
                p[2 * i] = e.points[i].x;
                p[2 * i + 1] = e.points[i].y;
            }
            return {
                fromId: e.fromId,
                toId: e.toId,
                p,
                c: e.crossings && e.crossings.length > 0
                    ? e.crossings.map((c): [number, number, number | null] => [c.x, c.y, c.r ?? null])
                    : undefined,
                fallback: e.fallback ? true : undefined,
            };
        }),
        frames: layout.groups.map(g => ({
            id: g.id, name: g.name, x: g.x, y: g.y, width: g.width, height: g.height,
            outlineRects: g.outlineRects && g.outlineRects.length > 0
                ? g.outlineRects.map(r => ({ x: r.x, y: r.y, width: r.width, height: r.height }))
                : undefined,
        })),
        bands: layout.periodBands
            .filter(b => b.kind === 'period')
            .map(b => ({ id: b.id, name: b.name, y: b.y, height: b.height, depth: b.depth, linkIds: b.linkIds })),
        contemporaryOff: layout.contemporaryOff ? true : undefined,
        engineR15: engineR15.length > 0 ? engineR15 : undefined,
        relations: input.relations.map((r): [string, string] => [r.from, r.to]),
        periods: input.periods.map(p => ({ id: p.id, name: p.name, members: p.members, subPeriodIds: p.subPeriodIds })),
        groups: input.groups.map(g => ({ id: g.id, name: g.name, members: g.members, subgroupIds: g.subgroupIds })),
        contemporaryClasses: input.contemporaryClasses,
        forcedPeriodOfSu: input.forcedPeriodOfSu ? [...input.forcedPeriodOfSu] : undefined,
        hintPeriodOfSu: input.hintPeriodOfSu ? [...input.hintPeriodOfSu] : undefined,
        allowedPeriodsOfSu: input.allowedPeriodsOfSu ? [...input.allowedPeriodsOfSu] : undefined,
    };
}

// ── Antwort ──────────────────────────────────────────────────────────────

/** Text als Code + Parameter; ein Parameter kann selbst so ein Text sein. */
export interface AuditMsg {
    code: string;
    params: Record<string, string | number | AuditMsg>;
}

type Pt = { x: number; y: number };
/** Zeig-Punkt eines Befunds; `r` trägt nur „gestapelte Bögchen" (Radius der Marke). */
type At = Pt & { r?: number };

export interface AuditResponse {
    ms: number;
    counts: { tabu: number; regel: number; hinweis: number };
    crossings: { total: number; wanted: number; unwantedMarked: number; unwantedUnmarked: number };
    rules: {
        ruleId: string;
        severity: AuditSeverity;
        tabuNo?: number;
        appNo?: number;
        checked: boolean;
        skipped?: AuditMsg;
        findings: (AuditMsg & { suIds?: string[]; at?: At; path?: Pt[] })[];
    }[];
    enginePaths: Record<number, Pt[]>;
}

/** Befund-Codes des Moduls → Text-Schlüssel. Ein neuer Code in `engine/src/audit.rs` braucht hier einen Eintrag. */
const FINDING_KEY = {
    verticalOnly: 'layout:finding.verticalOnly',
    upward: 'layout:finding.upward',
    throughNode: 'layout:finding.throughNode',
    unmarkedCrossing: 'layout:finding.unmarkedCrossing',
    foreignInGroup: 'layout:finding.foreignInGroup',
    groupOverlap: 'layout:finding.groupOverlap',
    foreignInBandAssigned: 'layout:finding.foreignInBandAssigned',
    foreignInBandUnassigned: 'layout:finding.foreignInBandUnassigned',
    outsideBand: 'layout:finding.outsideBand',
    bandMissing: 'layout:finding.bandMissing',
    boxOverlap: 'layout:finding.boxOverlap',
    ghostStart: 'layout:finding.ghostStart',
    ghostEnd: 'layout:finding.ghostEnd',
    contemporarySplit: 'layout:finding.contemporarySplit',
    contemporaryContradiction: 'layout:finding.contemporaryContradiction',
    stackedArcs: 'layout:finding.stackedArcs',
    falseReading: 'layout:finding.falseReading',
    falseReadingVia: 'layout:finding.falseReadingVia',
    fallbackEdge: 'layout:finding.fallbackEdge',
    trappedRefine: 'layout:finding.trappedRefine',
    trappedMissing: 'layout:finding.trappedMissing',
    outsideGroup: 'layout:finding.outsideGroup',
    ruleFailed: 'layout:finding.ruleFailed',
} as const;

/** Regel-Ids des Moduls → Titel-Schlüssel. */
const RULE_TITLE_KEY = {
    'aufwaertskante': 'layout:rule.upward',
    'kante-durch-knoten': 'layout:rule.throughNode',
    'unmarkierte-kreuzung': 'layout:rule.unmarkedCrossing',
    'fremd-in-gruppe': 'layout:rule.foreignInGroup',
    'gruppen-ueberlappung': 'layout:rule.groupOverlap',
    'fremd-im-band': 'layout:rule.foreignInBand',
    'mitglied-ausserhalb-band': 'layout:rule.outsideBand',
    'band-fehlt': 'layout:rule.bandMissing',
    'box-ueberlappung': 'layout:rule.boxOverlap',
    'kante-ohne-knoten': 'layout:rule.ghostEdge',
    'zeitgleich-getrennt': 'layout:rule.contemporarySplit',
    'zeitgleich-widerspruch': 'layout:rule.contemporaryContradiction',
    'gestapelte-boegchen': 'layout:rule.stackedArcs',
    'fehl-lesung': 'layout:rule.falseReading',
    'kante-ohne-linienzug': 'layout:rule.fallbackEdge',
    'eingeschlossen-ohne-zuweisung': 'layout:rule.trapped',
    'gruppen-mitglied-ausserhalb': 'layout:rule.outsideGroup',
} as const;

function isMsg(v: unknown): v is AuditMsg {
    return typeof v === 'object' && v !== null && typeof (v as AuditMsg).code === 'string';
}

/** Code + Parameter → Text in der aktuellen Sprache; verschachtelte Texte zuerst. */
function textOf(msg: AuditMsg): string {
    const params: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(msg.params ?? {})) params[k] = isMsg(v) ? textOf(v) : v;
    const key = (FINDING_KEY as Record<string, (typeof FINDING_KEY)[keyof typeof FINDING_KEY] | undefined>)[msg.code];
    // Unbekannter Code (Modul neuer als diese Tabelle): Code und Werte zeigen statt nichts.
    if (!key) return `${msg.code} ${JSON.stringify(params)}`;
    return i18n.t(key, params);
}

function titleOf(ruleId: string): string {
    const key = (RULE_TITLE_KEY as Record<string, (typeof RULE_TITLE_KEY)[keyof typeof RULE_TITLE_KEY] | undefined>)[ruleId];
    return key ? i18n.t(key) : ruleId;
}

export function fromAuditResponse(res: AuditResponse): AuditReport {
    const rules: AuditRuleResult[] = res.rules.map(r => {
        const findings: AuditFinding[] = r.findings.map(f => ({ message: textOf(f), suIds: f.suIds, at: f.at, path: f.path }));
        const base = { ruleId: r.ruleId, title: titleOf(r.ruleId), severity: r.severity, tabuNo: r.tabuNo, appNo: r.appNo };
        return r.checked
            ? { ...base, checked: true, findings }
            : { ...base, checked: false, skippedReason: r.skipped ? textOf(r.skipped) : '', findings: [] };
    });
    return {
        builtAt: new Date().toISOString(),
        ms: res.ms,
        counts: res.counts,
        crossings: res.crossings,
        rules,
        enginePaths: res.enginePaths,
    };
}

// ── Der ganze Weg ────────────────────────────────────────────────────────

/** Lesbare Meldung aus einem `EngineError`. */
function readableError(err: unknown): Error {
    if (!(err instanceof EngineError)) return err instanceof Error ? err : new Error(String(err));
    if (err.kind === 'load') return new Error(i18n.t('layout:engine.loadFailed', { message: err.message }), { cause: err });
    return new Error(i18n.t('layout:engine.auditFailed', { message: err.message }), { cause: err });
}

/**
 * Prüfbericht zu einem Layout + seinen Daten. Die Eingabe (Zuordnungen,
 * Datierungs-Intervalle) entsteht hier, die Regeln rechnet das Engine-Modul
 * (`engine/src/audit.rs`, WebAssembly) — synchron, darum im Web Worker.
 * `signal` wirkt vor und nach der Rechnung; mittendrin bricht nur das
 * Beenden des Workers ab.
 */
export async function requestAudit(args: AuditArgs, signal?: AbortSignal): Promise<AuditReport> {
    if (signal?.aborted) throw new Error(AUDIT_ABORTED);
    const request = toAuditRequest(buildAuditInput(args));
    let res: AuditResponse;
    try {
        res = await runAuditLocal<AuditResponse>(request);
    } catch (err) {
        throw readableError(err);
    }
    if (signal?.aborted) throw new Error(AUDIT_ABORTED);
    return fromAuditResponse(res);
}
