/**
 * FEHLER-ZEILEN des Prüfberichts (2026-10-24: die Fehler stehen nicht
 * mehr nach Kategorie, sondern nach Position; erkennen App und Engine
 * denselben Fehler, steht er nur einmal in der Liste).
 *
 * Rein, DOM-frei: aus dem App-Bericht (TABU-Regeln) und den Engine-Verstößen
 * entsteht EINE Liste von Zeilen, sortiert nach Position im Graphen (oben →
 * unten, dann links → rechts). Position einer Zeile = ihr Zeig-Punkt `at`,
 * sonst die Mitte des ersten betroffenen Knotens (dafür `nodePos`), sonst
 * keine — solche Zeilen stehen am Ende, nach Regel-Nummer.
 *
 * ZUSAMMENLEGUNG App + Engine: gleiche Regel-Nummer UND dieselben betroffenen
 * Knoten (nicht-leere Mengen gleich) ODER beide Zeig-Punkte näher als
 * `SAME_POS_PX`. Die zusammengelegte Zeile trägt die App-Meldung (in der
 * Oberflächensprache) als Haupttext, die Engine-Meldung daneben, und behält
 * den Engine-Index für „Reparieren". Je Engine-Verstoß höchstens EINE
 * App-Zeile, je App-Zeile höchstens EIN Engine-Verstoß.
 *
 * Die Zählung je Regel-Nummer (`ruleCounts`) zählt jede Zeile einmal — die
 * Kopf-Badges des Berichts (App n · Engine m) zählen weiterhin je Quelle.
 */

import type { AuditReport, AuditRuleResult } from './layoutAudit';
import { ruleNoLabel, ruleNoOrder } from './layoutAudit';
import type { EngineReport } from './types';

export type Point = { x: number; y: number };

export interface AuditRow {
    key: string;
    /** Anzeige-Nummer („4", „15", „A1"). */
    no: string;
    order: number;
    /** Haupttext: App-Meldung, sonst Engine-Meldung. */
    message: string;
    /** Engine-Meldung, wenn sie neben einer App-Meldung steht (sonst ist sie `message`). */
    engineMsg?: string;
    fromApp: boolean;
    fromEngine: boolean;
    /** Zeig-Punkt (Welt-Koordinaten), falls punktuell. */
    at?: Point;
    /** Sortier-Position (`at` oder Knoten-Mitte). */
    pos?: Point;
    /** Betroffene Knoten (Layout-Ids, dedupliziert). */
    suIds: string[];
    /** Index in `viol[]` der Engine — Schlüssel für die Reparatur dieser Stelle. */
    engineIndex?: number;
    /** Numerische Engine-Regel (nur bei Engine-Beteiligung bzw. tabuNo). */
    rule?: number;
    /** Fehllesung (Regel 15): Linienzug zum Rot-Einfärben beim Sprung in den Graphen. */
    path?: Point[];
    /** WARNUNG der Engine (layer-engine ≥ 3.15.0, R12): orange, nicht reparierbar, kein Fehler. */
    warning?: boolean;
}

export interface UncheckedRule {
    no: string;
    reason?: string;
}

export interface AuditRowsResult {
    rows: AuditRow[];
    /** Zeilen je Anzeige-Nummer (zusammengelegte Zeilen einmal), OHNE Warnungen. */
    ruleCounts: Map<string, number>;
    /** Engine-Warnungen je Anzeige-Nummer (layer-engine ≥ 3.15.0, R12). */
    warningCounts: Map<string, number>;
    /** App-Regeln, die nicht geprüft werden konnten. */
    unchecked: UncheckedRule[];
}

/** Zwei Zeig-Punkte derselben Regel gelten als dieselbe Stelle bis zu diesem Abstand. */
export const SAME_POS_PX = 6;

const sameSet = (a: string[], b: string[]): boolean => {
    if (a.length === 0 || a.length !== b.length) return false;
    const s = new Set(a);
    return b.every(id => s.has(id));
};

const near = (a: Point | undefined, b: Point | undefined): boolean =>
    !!a && !!b && Math.abs(a.x - b.x) <= SAME_POS_PX && Math.abs(a.y - b.y) <= SAME_POS_PX;

export function buildAuditRows(
    report: AuditReport | null | undefined,
    engine: EngineReport | null | undefined,
    nodePos?: Map<string, Point>,
): AuditRowsResult {
    const rows: AuditRow[] = [];
    const unchecked: UncheckedRule[] = [];
    const posOf = (at: Point | undefined, suIds: string[]): Point | undefined => {
        if (at) return at;
        for (const id of suIds) {
            const p = nodePos?.get(id);
            if (p) return p;
        }
        return undefined;
    };

    const appRules: AuditRuleResult[] = (report?.rules ?? []).filter(r => r.severity === 'TABU');
    for (const r of appRules) {
        if (!r.checked) {
            unchecked.push({ no: ruleNoLabel(r), reason: r.skippedReason });
            continue;
        }
        r.findings.forEach((f, i) => {
            const suIds = [...new Set(f.suIds ?? [])];
            rows.push({
                key: `app-${r.ruleId}-${i}`,
                no: ruleNoLabel(r),
                order: ruleNoOrder(r),
                message: f.message,
                fromApp: true,
                fromEngine: false,
                at: f.at,
                pos: posOf(f.at, suIds),
                suIds,
                rule: r.tabuNo,
                path: f.path,
            });
        });
    }

    for (const v of engine?.violations ?? []) {
        const suIds = [...new Set(v.suIds ?? [])];
        const no = String(v.rule);
        const match = rows.find(r =>
            r.fromApp && !r.fromEngine && r.no === no
            && (sameSet(r.suIds, suIds) || near(r.at, v.at)));
        if (match) {
            match.fromEngine = true;
            match.engineMsg = v.msg;
            match.engineIndex = v.index;
            match.rule = v.rule;
            if (!match.at) {
                match.at = v.at;
                match.pos = posOf(v.at, match.suIds);
            }
            if (!match.path) match.path = report?.enginePaths?.[v.index];
            for (const id of suIds) if (!match.suIds.includes(id)) match.suIds.push(id);
            continue;
        }
        rows.push({
            key: `eng-${v.index}`,
            no,
            order: v.rule,
            message: v.msg,
            fromApp: false,
            fromEngine: true,
            at: v.at,
            pos: posOf(v.at, suIds),
            suIds,
            engineIndex: v.index,
            rule: v.rule,
            path: report?.enginePaths?.[v.index],
        });
    }

    // Warnungen der Engine (3.15.0: R12) — eigene Zeilen, keine Zusammenlegung
    // mit App-Befunden (die App prüft R12 nicht), kein Reparatur-Index.
    for (const w of engine?.warnings ?? []) {
        const suIds = [...new Set(w.suIds ?? [])];
        rows.push({
            key: `engw-${w.index}`,
            no: String(w.rule),
            order: w.rule,
            message: w.msg,
            fromApp: false,
            fromEngine: true,
            at: w.at,
            pos: posOf(w.at, suIds),
            suIds,
            rule: w.rule,
            warning: true,
        });
    }

    rows.sort((a, b) => {
        if (a.pos && b.pos) return (a.pos.y - b.pos.y) || (a.pos.x - b.pos.x) || (a.order - b.order);
        if (a.pos) return -1;
        if (b.pos) return 1;
        return a.order - b.order;
    });

    const ruleCounts = new Map<string, number>();
    const warningCounts = new Map<string, number>();
    for (const r of rows) {
        const m = r.warning ? warningCounts : ruleCounts;
        m.set(r.no, (m.get(r.no) ?? 0) + 1);
    }
    return { rows, ruleCounts, warningCounts, unchecked };
}
