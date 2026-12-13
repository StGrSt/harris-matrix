/**
 * Rauchtest Zeit-Klassen ↔ Datierung (2026-11-08): `sameAsPeriods` mit
 * ZEITGLEICHHEITEN — Schranken gelten für die ganze Klasse, implizite
 * Zuweisungen, Widersprüche (Beispiel: 2=38 ~ 152).
 *
 * Aufruf aus `web/`:  npx tsx scripts/smoke-time-classes.mts
 */

import type { Period, SU } from '../src/state/types/domain';
import { buildPeriodChronology } from '../src/state/utils/periodTree';
import { findSameAsPeriodConflicts, impliedPeriodAssignments } from '../src/state/utils/sameAsPeriods';

let failed = 0;
function check(label: string, actual: unknown, expected: unknown): void {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) console.log(`  ok   ${label}`);
    else { failed++; console.log(`  FAIL ${label}\n       erwartet ${e}\n       war      ${a}`); }
}

const su = (id: string): SU => ({ id, name: id }) as SU;
const period = (id: string, members: string[]): Period => ({ id, name: id, color: '#000', members }) as Period;
// A (jung) · B · C (alt)
const mk = (assign: Record<string, string[]>) => {
    const periods = [period('A', assign.A ?? []), period('B', assign.B ?? []), period('C', assign.C ?? [])];
    return { periods, chrono: buildPeriodChronology(periods, periods.map(p => p.id)) };
};

console.log('1) Schranken über die Klasse: Parent in B über x, Child in B unter y → Klasse = B');
{
    const sus = ['pB', 'x', 'y', 'cB'].map(su);
    const { periods, chrono } = mk({ B: ['pB', 'cB'] });
    const edges = [{ from: 'pB', to: 'x' }, { from: 'y', to: 'cB' }];
    const input = { sus, edges, periods, sameAs: [], contemporary: [{ a: 'x', b: 'y' }], chrono };
    check('keine Konflikte', findSameAsPeriodConflicts(input).length, 0);
    const implied = impliedPeriodAssignments(input).sort((a, b) => a.suId.localeCompare(b.suId));
    check('x und y implizit B (über Schranken)', implied, [{ suId: 'x', periodId: 'B', via: 'bounds' }, { suId: 'y', periodId: 'B', via: 'bounds' }]);
    check('ohne Zeitgleichheit: keine implizite Zuweisung (je SU nur eine Schranke)', impliedPeriodAssignments({ ...input, contemporary: [] }).length, 0);
}

console.log('2) Klasse datiert → Mitglieder implizit');
{
    const sus = ['x', 'y', 'z'].map(su);
    const { periods, chrono } = mk({ B: ['x'] });
    const input = { sus, edges: [], periods, sameAs: [], contemporary: [{ a: 'x', b: 'y' }, { a: 'y', b: 'z' }], chrono };
    check('y, z implizit B (über Klasse)', impliedPeriodAssignments(input).map(i => `${i.suId}:${i.periodId}:${i.via}`).sort(), ['y:B:class', 'z:B:class']);
}

console.log('3) Widerspruch: x datiert A, zeitgleich y, y liegt unter einer C-SU');
{
    const sus = ['x', 'y', 'cC'].map(su);
    const { periods, chrono } = mk({ A: ['x'], C: ['cC'] });
    const edges = [{ from: 'cC', to: 'y' }]; // cC jünger als y → y mindestens so alt wie C
    const input = { sus, edges, periods, sameAs: [], contemporary: [{ a: 'x', b: 'y' }], chrono };
    const c = findSameAsPeriodConflicts(input);
    check('ein Konflikt', c.length, 1);
    check('Art relation, Schuldiger x', [c[0]?.kind, c[0]?.culprits], ['relation', ['x']]);
    check('Zeuge cC über der Klasse', c[0]?.witnesses.map(w => `${w.label}:${w.relation}`), ['cC:über']);
    check('Label mit ~', c[0]?.message.includes('x ~ y'), true);
    check('ohne Zeitgleichheit kein Konflikt', findSameAsPeriodConflicts({ ...input, contemporary: [] }).length, 0);
    check('keine implizite Zuweisung aus widersprüchlicher Klasse', impliedPeriodAssignments(input).length, 0);
}

console.log('4) Leerer Zeitraum ohne eigene Datierung: über x liegt C, unter y liegt A');
{
    const sus = ['cC', 'x', 'y', 'aA'].map(su);
    const { periods, chrono } = mk({ A: ['aA'], C: ['cC'] });
    const edges = [{ from: 'cC', to: 'x' }, { from: 'y', to: 'aA' }];
    const input = { sus, edges, periods, sameAs: [], contemporary: [{ a: 'x', b: 'y' }], chrono };
    const c = findSameAsPeriodConflicts(input);
    check('ein Konflikt', c.length, 1);
    check('Zeugen oben C, unten A', c[0]?.witnesses.map(w => `${w.periodId}:${w.relation}`).sort(), ['A:unter', 'C:über']);
    check('Meldung nennt beide', c[0]?.message.includes('cC') && c[0]?.message.includes('aA'), true);
}

console.log('5) Gleichsetzung wie bisher (ohne Zeitgleichheiten)');
{
    const sus = ['x', 'y', 'cC'].map(su);
    const { periods, chrono } = mk({ A: ['x'], C: ['cC'] });
    const input = { sus, edges: [{ from: 'cC', to: 'y' }], periods, sameAs: [{ a: 'x', b: 'y' }], chrono };
    const c = findSameAsPeriodConflicts(input);
    check('Konflikt, Label x=y', [c.length, c[0]?.message.startsWith('x=y')], [1, true]);
}

console.log(failed === 0 ? '\nAlles ok.' : `\n${failed} Fehler.`);
process.exit(failed === 0 ? 0 : 1);
