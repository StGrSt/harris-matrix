import { i18n } from '../../../i18n';
import type { ProjectSnapshot } from '../../../state/types/domain';
import type { ImportFinding } from '../../../state/utils/importValidation';
import { describeFix, type ImportFix } from './manualFixes';

/**
 * VALIDIERUNGS-BERICHT ALS DATEI (2026-10-06: die Import-Validierung
 * ist als Datei exportierbar bzw. speicherbar). Zwei Formen aus
 * denselben Daten: Markdown zum Lesen/Weitergeben und JSON zum
 * Weiterverarbeiten (enthält die Findings 1:1 samt Details und Analyse).
 * Rein, DOM-frei; den Download macht der Wizard.
 */

export interface ValidationReportInput {
    projectName: string;
    /** Quell-Tabellen (Name + Rolle) — nur zur Dokumentation. */
    sources: { name: string; role: string }[];
    findings: ImportFinding[];
    cleaned: ProjectSnapshot | null;
    fixes: ImportFix[];
    /** ISO-Zeitstempel; Parameter, damit Tests deterministisch bleiben. */
    createdAt: string;
}

const severityTitle = (sev: ImportFinding['severity']): string => i18n.t(`importPipeline:report.severity.${sev}`);

export function validationReportJson(input: ValidationReportInput): string {
    const { cleaned } = input;
    return JSON.stringify({
        format: 'hma-import-validation',
        version: 1,
        createdAt: input.createdAt,
        projectName: input.projectName,
        sources: input.sources,
        counts: {
            error: input.findings.filter(f => f.severity === 'error').length,
            warning: input.findings.filter(f => f.severity === 'warning').length,
            info: input.findings.filter(f => f.severity === 'info').length,
        },
        result: cleaned
            ? {
                sus: cleaned.sus.length,
                edges: cleaned.edges.length,
                sameAs: cleaned.sameAs?.length ?? 0,
                contemporary: cleaned.contemporary?.length ?? 0,
                groups: cleaned.groups.length,
                groupPhases: cleaned.groupPhases?.length ?? 0,
                periods: cleaned.periods.length,
            }
            : null,
        manualFixes: input.fixes,
        findings: input.findings,
    }, null, 2);
}

export function validationReportMarkdown(input: ValidationReportInput): string {
    const lines: string[] = [];
    lines.push(`# ${i18n.t('importPipeline:report.title', { name: input.projectName || i18n.t('importPipeline:report.untitledProject') })}`);
    lines.push('');
    lines.push(i18n.t('importPipeline:report.created', { date: input.createdAt }));
    if (input.sources.length > 0) {
        lines.push(i18n.t('importPipeline:report.sources', { list: input.sources.map(s => `${s.name} (${s.role})`).join(', ') }));
    }
    lines.push('');
    const c = input.cleaned;
    lines.push(`## ${i18n.t('importPipeline:report.result')}`);
    lines.push('');
    if (c) {
        lines.push(`- ${i18n.t('importPipeline:report.counts1', { sus: c.sus.length, edges: c.edges.length, sameAs: c.sameAs?.length ?? 0, contemporary: c.contemporary?.length ?? 0 })}`);
        lines.push(`- ${i18n.t('importPipeline:report.counts2', { groups: c.groups.length, groupPhases: c.groupPhases?.length ?? 0, periods: c.periods.length })}`);
    } else {
        lines.push(`- ${i18n.t('importPipeline:report.unusable')}`);
    }
    for (const sev of ['error', 'warning', 'info'] as const) {
        const n = input.findings.filter(f => f.severity === sev).length;
        lines.push(`- ${n} ${severityTitle(sev)}`);
    }
    if (input.fixes.length > 0) {
        lines.push('');
        lines.push(`## ${i18n.t('importPipeline:report.manualFixes')}`);
        lines.push('');
        lines.push(i18n.t('importPipeline:report.manualFixesNote'));
        lines.push('');
        for (const f of input.fixes) lines.push(`- ${describeFix(f)}`);
    }
    for (const sev of ['error', 'warning', 'info'] as const) {
        const items = input.findings.filter(f => f.severity === sev);
        if (items.length === 0) continue;
        lines.push('');
        lines.push(`## ${severityTitle(sev)} (${items.length})`);
        for (const f of items) {
            lines.push('');
            lines.push(`### ${f.code}`);
            lines.push('');
            lines.push(f.message);
            if (f.resolution) lines.push(i18n.t('importPipeline:report.resolution', { value: i18n.t(`importPipeline:report.resolutionValue.${f.resolution}`) }));
            const a = f.analysis;
            if (a?.kind === 'cycle') {
                lines.push('');
                lines.push(a.suggestions.length > 0 ? i18n.t('importPipeline:report.suggestionsHead') : i18n.t('importPipeline:report.noIndication'));
                a.suggestions.forEach((s, i) => {
                    lines.push(`${i + 1}. ${i18n.t(s.reversible ? 'importPipeline:report.suggestionRemoveOrReverse' : 'importPipeline:report.suggestionRemove', { from: s.fromName, to: s.toName })}`
                        + (s.reasons.length > 0 ? ` — ${s.reasons.join('; ')}` : ''));
                });
                if (!a.truncated && a.edges.length > 0) {
                    const name = new Map(a.nodes.map(n => [n.id, n.name]));
                    lines.push('');
                    lines.push(i18n.t('importPipeline:report.cycleEdges', { list: a.edges.map(e => `${name.get(e.from) ?? e.from} → ${name.get(e.to) ?? e.to}`).join(', ') }));
                }
            } else if (a?.kind === 'period-conflict') {
                lines.push('');
                for (const it of a.items) {
                    const list = it.conflicts.map(x => i18n.t(x.direct ? 'importPipeline:report.conflictPartnerDirect' : 'importPipeline:report.conflictPartner', {
                        name: x.name,
                        period: x.period,
                        relation: i18n.t(x.relation === 'über' ? 'importPipeline:report.relationAbove' : 'importPipeline:report.relationBelow'),
                    })).join(', ');
                    lines.push(`- ${i18n.t('importPipeline:report.conflictLine', { name: it.name, period: it.period, list })} ${it.suggestion}`);
                }
            }
            if (f.details && f.details.length > 0) {
                lines.push('');
                lines.push(i18n.t('importPipeline:report.entries', { count: f.details.length }));
                for (const d of f.details) lines.push(`- ${d}`);
            }
        }
    }
    lines.push('');
    return lines.join('\n');
}

/** Dateiname ohne Endung: Projektname (bereinigt) + Zeitstempel. */
export function validationReportBaseName(projectName: string, createdAt: string): string {
    const safe = (projectName || 'import').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'import';
    const stamp = createdAt.replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    return `${safe}_${i18n.t('importPipeline:report.fileSuffix')}_${stamp}`;
}
