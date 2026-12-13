import { i18n } from '../../../i18n';
import type { ProjectSnapshot } from '../../../state/types/domain';
import type { ImportFinding } from '../../../state/utils/importValidation';

/**
 * MANUELLE KORREKTUREN IM WIZARD (2026-10-06: per Klick die
 * betreffende Relation oder Zuordnung löschen): der Nutzer streicht aus der
 * Validierungs-Ansicht heraus einzelne Relationen oder Perioden-Zuweisungen;
 * die Pipeline läuft danach mit demselben Profil neu, die Korrekturen werden
 * auf den Kandidaten-Snapshot angewendet, BEVOR die Validierung läuft.
 *
 * Verweise laufen über SU-NAMEN, nicht ids — jeder Lauf vergibt frische ids.
 * Die Quelldaten bleiben unverändert; was gestrichen wurde, steht als Finding
 * `manual-fix` im Bericht.
 */
export type ImportFix =
    | { kind: 'drop-edge'; from: string; to: string }
    | { kind: 'drop-period'; su: string; period: string }
    /** Zeitgleichheit entfernen (2026-10-22, Maßnahme bei widersprüchlicher Datierung). */
    | { kind: 'drop-contemporary'; a: string; b: string };

export function describeFix(f: ImportFix): string {
    return f.kind === 'drop-edge'
        ? i18n.t('importPipeline:fix.dropEdge', { from: f.from, to: f.to })
        : f.kind === 'drop-period'
            ? i18n.t('importPipeline:fix.dropPeriod', { su: f.su, period: f.period })
            : i18n.t('importPipeline:fix.dropContemporary', { a: f.a, b: f.b });
}

const samePair = (a: { a: string; b: string }, b: { a: string; b: string }) =>
    (a.a === b.a && a.b === b.b) || (a.a === b.b && a.b === b.a);

export function sameFix(a: ImportFix, b: ImportFix): boolean {
    if (a.kind === 'drop-edge' && b.kind === 'drop-edge') return a.from === b.from && a.to === b.to;
    if (a.kind === 'drop-period' && b.kind === 'drop-period') return a.su === b.su;
    if (a.kind === 'drop-contemporary' && b.kind === 'drop-contemporary') return samePair(a, b);
    return false;
}

/**
 * Korrekturen anwenden. `stale` = Korrekturen, die im aktuellen Lauf nichts
 * (mehr) treffen — z. B. nach geändertem Mapping.
 */
export function applyImportFixes(
    snapshot: ProjectSnapshot,
    fixes: readonly ImportFix[],
): { snapshot: ProjectSnapshot; applied: ImportFix[]; stale: ImportFix[]; finding: ImportFinding | null } {
    if (fixes.length === 0) return { snapshot, applied: [], stale: [], finding: null };
    const idsByName = new Map<string, string[]>();
    for (const su of snapshot.sus) {
        const list = idsByName.get(su.name);
        if (list) list.push(su.id); else idsByName.set(su.name, [su.id]);
    }
    const ids = (name: string): string[] => idsByName.get(name) ?? [];
    const applied: ImportFix[] = [];
    const stale: ImportFix[] = [];

    let edges = snapshot.edges;
    let periods = snapshot.periods;
    let contemporary = snapshot.contemporary ?? [];
    for (const f of fixes) {
        if (f.kind === 'drop-edge') {
            const from = new Set(ids(f.from)), to = new Set(ids(f.to));
            const before = edges.length;
            edges = edges.filter(e => !(from.has(e.from) && to.has(e.to)));
            (edges.length < before ? applied : stale).push(f);
        } else if (f.kind === 'drop-contemporary') {
            const sa = new Set(ids(f.a)), sb = new Set(ids(f.b));
            const before = contemporary.length;
            contemporary = contemporary.filter(p => !((sa.has(p.a) && sb.has(p.b)) || (sa.has(p.b) && sb.has(p.a))));
            (contemporary.length < before ? applied : stale).push(f);
        } else {
            const su = new Set(ids(f.su));
            let hit = false;
            periods = periods.map(p => {
                const members = p.members.filter(m => !su.has(m));
                if (members.length < p.members.length) hit = true;
                return members.length < p.members.length ? { ...p, members } : p;
            });
            (hit ? applied : stale).push(f);
        }
    }
    const finding: ImportFinding | null = applied.length > 0
        ? {
            severity: 'info', code: 'manual-fix', resolution: 'dropped',
            message: i18n.t('importPipeline:fix.applied', { count: applied.length }),
            details: applied.map(describeFix),
        }
        : null;
    return { snapshot: { ...snapshot, edges, periods, contemporary }, applied, stale, finding };
}
