/**
 * Prüfbericht als CSV (2026-10-22, Anlass: Differenzen zwischen app-interner
 * Prüfung und der der Library): EINE Tabelle
 * mit den Befunden BEIDER Prüfungen (App = layoutAudit, Engine = R.viol der
 * Library), je Befund eine Zeile, damit sie sich nebeneinander filtern und
 * vergleichen lassen. Rein, DOM-frei. Trenner `;`, CRLF, Kopf in der
 * Oberflächensprache (wie der CSV-Export).
 */

import { i18n } from '../../../i18n';
import type { AuditReport } from './layoutAudit';
import { APP_RULE_LIST, TABU_LIST, ruleNoLabel } from './layoutAudit';
import type { EngineReport } from './types';

const SEP = ';';
const EOL = '\r\n';

function cell(v: string | number | undefined | null): string {
    // IMMER in Anführungszeichen (2026-10-22: in Calc verrutschten die
    // Spalten): der Import-Dialog von LibreOffice trennt oft zusätzlich am
    // Komma — Meldungen und Knotenlisten enthalten Kommas.
    const s = v == null ? '' : String(v);
    return `"${s.replace(/"/g, '""')}"`;
}

function row(cells: (string | number | undefined | null)[]): string {
    return cells.map(cell).join(SEP);
}

type CsvKey = 'source' | 'severity' | 'no' | 'ruleId' | 'rule' | 'message' | 'nodes'
    | 'sourceApp' | 'sourceEngine' | 'engineViolation' | 'engineWarning' | 'engineNote';
const ENGINE_RULES = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15'] as const;

const coord = (n: number | undefined) => (n == null ? '' : Math.round(n));

export function auditReportToCsv(
    report: AuditReport | null,
    engine: EngineReport | undefined,
    suNames?: Map<string, string>,
): string {
    const c = (k: CsvKey) => i18n.t(`graphParts:audit.csv.${k}`);
    // Nur die im Graphen sichtbaren Namen, keine Ids (2026-10-22).
    const names = (ids?: string[]) =>
        [...new Set(ids ?? [])].map(id => suNames?.get(id)).filter((n): n is string => !!n).join(', ');
    const lines: string[] = [
        row([c('source'), c('severity'), c('no'), c('ruleId'), c('rule'), c('message'), 'x', 'y', c('nodes')]),
    ];

    for (const r of report?.rules ?? []) {
        const sev: string = i18n.t(`graphParts:audit.severity.${r.severity}`);
        const canon = r.tabuNo != null ? TABU_LIST[r.tabuNo] : r.appNo != null ? APP_RULE_LIST[r.appNo] : undefined;
        const ruleText = r.severity === 'TABU' && canon ? `${canon} — ${r.title}` : r.title;
        const no = ruleNoLabel(r);
        if (!r.checked) {
            lines.push(row([c('sourceApp'), sev, no, r.ruleId, ruleText, i18n.t('graphParts:audit.csv.notChecked', { reason: r.skippedReason ?? '' }), '', '', '']));
            continue;
        }
        for (const f of r.findings) {
            lines.push(row([c('sourceApp'), sev, no, r.ruleId, ruleText, f.message, coord(f.at?.x), coord(f.at?.y), names(f.suIds)]));
        }
    }

    for (const v of engine?.violations ?? []) {
        const rk = ENGINE_RULES.find(k => k === `r${v.rule}`);
        const ruleText = rk ? i18n.t(`graphParts:audit.engineRules.${rk}`) : i18n.t('graphParts:audit.ruleFallback', { no: v.rule });
        lines.push(row([c('sourceEngine'), c('engineViolation'), v.rule, `R${v.rule}`, ruleText, v.msg, coord(v.at?.x), coord(v.at?.y), names(v.suIds)]));
    }
    // Warnungen der Engine (layer-engine ≥ 3.15.0, R12) — eigene Schwere.
    for (const v of engine?.warnings ?? []) {
        const rk = ENGINE_RULES.find(k => k === `r${v.rule}`);
        const ruleText = rk ? i18n.t(`graphParts:audit.engineRules.${rk}`) : i18n.t('graphParts:audit.ruleFallback', { no: v.rule });
        lines.push(row([c('sourceEngine'), c('engineWarning'), v.rule, `R${v.rule}`, ruleText, v.msg, coord(v.at?.x), coord(v.at?.y), names(v.suIds)]));
    }
    for (const note of engine?.notes ?? []) {
        lines.push(row([c('sourceEngine'), c('engineNote'), '', '', '', note, '', '', '']));
    }

    // BOM, damit Excel UTF-8 erkennt.
    return '﻿' + lines.join(EOL) + EOL;
}
