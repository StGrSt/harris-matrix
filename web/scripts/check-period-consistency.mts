/**
 * KONSISTENZ-CHECK der Perioden-Zuweisungen eines .hma.json (2026-07-30):
 * Für jede zugewiesene SU wird das Schranken-Intervall aus den Relationen
 * (computePeriodBounds — kennt auch period-weite Verwandte) mit der Spanne
 * ihrer zugewiesenen Periode geschnitten. LEERER Schnitt = die Zuweisung
 * ist mit den Relationen unvereinbar — ein DATENFEHLER, kein Layout-Fehler.
 * Aufruf aus web/:
 *   npx tsx scripts/check-period-consistency.mts <projekt.hma.json>
 */
import { readFileSync } from 'node:fs';

import { buildPeriodChronology } from '../src/state/utils/periodTree';
import { computePeriodBounds } from '../src/state/utils/periodValidation';
import { collapseSameAs } from '../src/state/utils/sameAs';

const raw = JSON.parse(readFileSync(process.argv[2], 'utf-8'));
const p0 = raw.magic === 'hma-project' ? raw.project : raw;
// Auf dem same-as-KOLLABIERTEN Graphen rechnen — genau wie das Layout
// (die Roh-Daten können konsistent sein, während der Kollaps über die
// vereinigten Kanten einer Klasse neue Schranken erzeugt).
const p = (() => {
    if (!p0.sameAs || p0.sameAs.length === 0) return p0;
    const c = collapseSameAs(p0.sus, p0.edges, p0.groups ?? [], p0.periods ?? [], p0.sameAs);
    return { ...p0, sus: c.sus, edges: c.edges, periods: c.periods };
})();
const chrono = buildPeriodChronology(p.periods, p.periods.map((x: any) => x.id));
const suToPeriod = new Map<string, string>();
for (const per of p.periods) for (const m of per.members) if (!suToPeriod.has(m)) suToPeriod.set(m, per.id);
const bounds = computePeriodBounds(chrono, suToPeriod, p.edges);
const nameOf = new Map<string, string>(p.sus.map((s: any) => [s.id, s.name]));
const periodName = new Map<string, string>(p.periods.map((x: any) => [x.id, x.name]));

let bad = 0;
for (const [suId, pid] of suToPeriod) {
    const span = chrono.span.get(pid);
    const b = bounds.get(suId);
    if (!span || !b) continue;
    const lo = Math.max(span.lo, b.younger ?? span.lo);
    const hi = Math.min(span.hi, b.older ?? span.hi);
    if (lo > hi) {
        bad++;
        console.log(
            `INKONSISTENT: ${nameOf.get(suId)} zugewiesen „${periodName.get(pid)}" (Slots ${span.lo}..${span.hi}), ` +
            `Relationen erzwingen aber [${b.younger ?? '-'}..${b.older ?? '-'}]`,
        );
    }
}
console.log(`\n${bad} inkonsistente Zuweisung(en) von ${suToPeriod.size}`);
process.exit(bad > 0 ? 1 : 0);
