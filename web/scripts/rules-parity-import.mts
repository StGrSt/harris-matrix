/**
 * VERGLEICHSTEST REGELMODUL — IMPORT-VALIDIERUNG (Stufe 4, 2026-12-10)
 *
 *   npx tsx scripts/rules-parity-import.mts [--fuzz 4000] [--mut 60] [--seed 1] [--big <projekt.hma.json>]
 *
 * `validateProjectSnapshot` im Regelmodul (WebAssembly aus
 * `src/rules/hma_rules.wasm`) gegen die TypeScript-Fassung
 * `validateProjectSnapshotTs`: Befunde (Schwere, Code, Text, Einzelheiten,
 * Analyse) und bereinigter Snapshot, vollständig verglichen (Werte, Schlüssel,
 * Reihenfolge, auch Schlüssel mit Wert `undefined`). Abnahme: null
 * Abweichungen. Endet sonst mit Code 1.
 *
 *   A  Datensätze aus `--data <Ordner>` (`*.hma.json`), unverändert (de und en)
 *   B  dieselben mit gezielten Fehlern (`--mut` Fassungen je Datensatz):
 *      Kreise, Duplikate, fehlende Verweise, mehrfach zugewiesene SUs,
 *      Gleichsetzungen/Zeitgleichheiten mit Widerspruch, Gruppenphasen,
 *      Schranken, Library-Format, Müll in beliebigen Feldern
 *   C  erzeugte kleine Snapshots (`--fuzz`), jeder zusätzlich mit Müll-Werten
 *   D  Eingaben AUSSERHALB des Vertrags über die öffentliche Funktion
 *      (undefined, NaN, Date, Map, Lücken …): Ergebnis wie TypeScript oder
 *      beide werfen
 *   E  Zeiten auf einem großen Projekt (`--big`)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { i18n } from '../src/i18n/index.ts';
import { createWasmBackend } from '../src/rules/wasmBackend.ts';
import * as importValidation from '../src/state/utils/importValidation.ts';
import { getRulesEngineInfo, registerRulesBackend } from '../src/state/utils/rulesEngine.ts';
import { rulesCanon, rulesRng } from '../src/state/utils/rulesSelfTest.ts';

type Validate = (raw: unknown) => unknown;
const validatePublic = importValidation.validateProjectSnapshot as Validate;
const validateTs = (importValidation as unknown as { validateProjectSnapshotTs?: Validate }).validateProjectSnapshotTs;
if (!validateTs) {
    console.log('validateProjectSnapshotTs fehlt');
    process.exit(1);
}
/** Vom Modul beantwortete Aufrufe bisher; -1 = Modul hat sich abgemeldet. */
const moduleCalls = (): number => getRulesEngineInfo()?.calls ?? -1;

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string): string | undefined => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
};
const FUZZ = Number(arg('fuzz') ?? 4000);
const MUT = Number(arg('mut') ?? 60);
const SEED = Number(arg('seed') ?? 1);
const BIG = arg('big');

const wasmPath = resolve(here, '../src/rules/hma_rules.wasm');
const instance = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasmPath)), {});
registerRulesBackend(createWasmBackend(instance), { loadMs: 0 });
const info = getRulesEngineInfo()!;
console.log(`Modul: ${info.kind} ${info.version} (Stufe ${info.stage}) · ${statSync(wasmPath).size} Bytes`);

const rnd = rulesRng(SEED);
const int = (n: number): number => Math.floor(rnd() * n);
const pickOf = <T,>(list: readonly T[]): T => list[int(list.length)];
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const total = { cases: 0, deviations: 0, declined: 0, nullClean: 0, tsMs: 0, nativeMs: 0, tsCalledModule: 0, inputChanged: 0 };
const codes: Record<string, number> = {};
let shown = 0;

/** Erste Stelle, an der sich zwei Werte unterscheiden (für die Ausgabe). */
function firstDiff(a: unknown, b: unknown, path = '$'): string {
    if (rulesCanon(a) === rulesCanon(b)) return '';
    if (Array.isArray(a) && Array.isArray(b)) {
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
            const d = firstDiff(a[i], b[i], `${path}[${i}]`);
            if (d) return d;
        }
    } else if (isObj(a) && isObj(b)) {
        const ka = Object.keys(a), kb = Object.keys(b);
        if (ka.join('\u0001') !== kb.join('\u0001')) return `${path}: Schlüssel TS [${ka.join(',')}] ≠ Modul [${kb.join(',')}]`;
        for (const k of ka) {
            const d = firstDiff(a[k], b[k], `${path}.${k}`);
            if (d) return d;
        }
    }
    return `${path}: TS ${String(rulesCanon(a)).slice(0, 400)} ≠ Modul ${String(rulesCanon(b)).slice(0, 400)}`;
}

/** Ein Fall: TypeScript gegen Modul; `false` = Abweichung. */
function check(label: string, raw: unknown): boolean {
    const c0 = moduleCalls();
    const inputBefore = JSON.stringify(raw);
    const t0 = performance.now();
    const ts = validateTs!(raw) as { findings: { code: string }[]; cleaned: unknown };
    const t1 = performance.now();
    const c1 = moduleCalls();
    // Verändert die Vorlage ihre Eingabe, sähe das Modul danach etwas anderes.
    if (JSON.stringify(raw) !== inputBefore) total.inputChanged++;
    // Die Vorlage darf das Modul nie rufen — sonst vergliche der Test das Modul mit sich selbst.
    if (c1 !== c0) total.tsCalledModule++;
    const native = validatePublic(raw);
    const t2 = performance.now();
    const c2 = moduleCalls();
    if (c2 < 0) { console.log(`  ✗ ${label}: das Modul hat sich abgemeldet`); process.exit(1); }
    const answered = c2 > c1;
    if (JSON.stringify(raw) !== inputBefore) total.inputChanged++;
    total.cases++;
    total.tsMs += t1 - t0;
    total.nativeMs += t2 - t1;
    for (const f of ts.findings) codes[f.code] = (codes[f.code] ?? 0) + 1;
    if (ts.cleaned === null) total.nullClean++;
    // nicht vom Modul beantwortet (Vertrag oder Ablehnung): die öffentliche Funktion rechnet dann TypeScript
    if (!answered) total.declined++;
    if (rulesCanon(ts) !== rulesCanon(native)) {
        total.deviations++;
        if (shown++ < 12) console.log(`  ✗ ${label}${answered ? '' : ' (nicht vom Modul beantwortet)'}: ${firstDiff(ts, native)}`);
        return false;
    }
    return true;
}

// ─── Müll-Werte ─────────────────────────────────────────────────────────────
const LONG = 'a'.repeat(260);
const JUNK: (() => unknown)[] = [
    () => null, () => true, () => false, () => 0, () => 1, () => -1, () => 3.5, () => 1e21, () => 2 ** 63,
    () => '', () => ' ', () => 'x', () => LONG, () => `${'b'.repeat(199)}😀${'c'.repeat(20)}`, () => `${'b'.repeat(198)}😀😀`,
    () => '\u0000a\u0007b\n\tc\u007f ', () => '  x﻿  ', () => '\u0001', () => 'Ä ö ß', () => '😀', () => 'a→b', () => 'a\u0001b',
    () => '__proto__', () => 'constructor', () => 'prototype', () => 'toString',
    () => '#fff', () => '#12345', () => 'rgb(1, 2, 3)', () => 'RGBA(1,2,3,0.5)', () => 'hsl(10 20% 30% / 0.4)', () => 'url(x)', () => 'red', () => 'ab', () => 'rgb(1;2)',
    () => [], () => ({}), () => [1, 'a', null], () => ({ id: 'x', name: 'y' }), () => [[]], () => ({ a: { b: [] } }),
    () => 'period', () => 'group', () => 'NODE_BORDER', () => 'FRAME', () => 'text', () => 'number', () => 'enum',
];
const junk = (): unknown => pickOf(JUNK)();

interface Slot { parent: Obj | unknown[]; key: string | number }
/** Alle Stellen (Eigenschaft bzw. Listenplatz) eines Werts. */
function slots(v: unknown, out: Slot[] = [], depth = 0): Slot[] {
    if (depth > 6) return out;
    if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) { out.push({ parent: v, key: i }); slots(v[i], out, depth + 1); }
    } else if (isObj(v)) {
        for (const k of Object.keys(v)) { out.push({ parent: v, key: k }); slots(v[k], out, depth + 1); }
    }
    return out;
}

/** n zufällige Stellen mit Müll überschreiben, löschen oder verdoppeln. */
function scramble(snapshot: Obj, n: number): void {
    for (let i = 0; i < n; i++) {
        const all = slots(snapshot);
        if (all.length === 0) return;
        const s = pickOf(all);
        const r = rnd();
        if (Array.isArray(s.parent)) {
            const k = s.key as number;
            if (r < 0.3) s.parent[k] = junk();
            else if (r < 0.5) s.parent.splice(k, 1);
            else if (r < 0.8) s.parent.splice(int(s.parent.length + 1), 0, clone(s.parent[k]));
            else s.parent.push(junk());
        } else {
            const k = s.key as string;
            if (r < 0.6) s.parent[k] = junk();
            else if (r < 0.8) delete s.parent[k];
            else s.parent[pickOf(['id', 'name', 'members', 'color', 'a', 'b', 'from', 'to', 'x', '__proto__x', 'subgroupIds', 'subPeriodIds', 'groupId'])] = junk();
        }
    }
}

// ─── Gezielte Fehler auf einem Projekt ──────────────────────────────────────
const list = (p: Obj, key: string): Obj[] => {
    if (!Array.isArray(p[key])) p[key] = [];
    return p[key] as Obj[];
};
const idsOf = (p: Obj, key: string): string[] => list(p, key).filter(isObj).map(x => x.id).filter((x): x is string => typeof x === 'string');
const orX = (ids: string[], fallback = 'fremd'): string => (ids.length === 0 || rnd() < 0.05 ? fallback : pickOf(ids));

const MUTATORS: [string, (p: Obj) => void][] = [
    ['Kreis', p => { const e = pickOf(list(p, 'edges')); if (isObj(e)) list(p, 'edges').push({ id: `m-c${int(1e6)}`, from: e.to, to: e.from }); }],
    ['Selbst-Relation', p => { const s = orX(idsOf(p, 'sus')); list(p, 'edges').push({ id: `m-s${int(1e6)}`, from: s, to: s }); }],
    ['doppelte Relation', p => { const e = pickOf(list(p, 'edges')); if (isObj(e)) list(p, 'edges').push({ ...e, id: `m-d${int(1e6)}` }); }],
    ['doppelte Id', p => { const key = pickOf(['sus', 'edges', 'groups', 'periods', 'sameAs', 'contemporary', 'groupPhases']); const x = pickOf(list(p, key)); if (isObj(x)) list(p, key).splice(int(list(p, key).length + 1), 0, { ...x, name: `${String(x.name)} 2` }); }],
    ['zufällige Relationen', p => { const s = idsOf(p, 'sus'); for (let i = 0; i < 1 + int(6); i++) list(p, 'edges').push({ id: `m-r${int(1e6)}`, from: orX(s), to: orX(s), ...(rnd() < 0.3 ? { label: pickOf(['L', ' ', LONG]) } : {}) }); }],
    ['SU entfernt', p => { const l = list(p, 'sus'); if (l.length > 0) l.splice(int(l.length), 1); }],
    ['Periode entfernt', p => { const l = list(p, 'periods'); if (l.length > 0) l.splice(int(l.length), 1); }],
    ['Gruppe entfernt', p => { const l = list(p, 'groups'); if (l.length > 0) l.splice(int(l.length), 1); }],
    ['SU in zwei Gruppen', p => { const g = pickOf(list(p, 'groups')); if (isObj(g) && Array.isArray(g.members)) g.members.push(orX(idsOf(p, 'sus')), orX(idsOf(p, 'sus'))); }],
    ['SU in zwei Perioden', p => { const g = pickOf(list(p, 'periods')); if (isObj(g) && Array.isArray(g.members)) for (let i = 0; i < 1 + int(5); i++) g.members.splice(int(g.members.length + 1), 0, orX(idsOf(p, 'sus'))); }],
    ['Untergruppen', p => { const ids = idsOf(p, 'groups'); const g = pickOf(list(p, 'groups')); if (isObj(g)) g.subgroupIds = [orX(ids), orX(ids), ...(rnd() < 0.3 ? [g.id] : [])]; }],
    ['Phasen umgehängt', p => { const ids = idsOf(p, 'periods'); const g = pickOf(list(p, 'periods')); if (isObj(g)) g.subPeriodIds = [orX(ids), orX(ids), ...(rnd() < 0.3 ? [g.id] : [])]; }],
    ['Perioden-Reihenfolge', p => { const l = list(p, 'periods'); if (l.length > 1) { const i = int(l.length), j = int(l.length); [l[i], l[j]] = [l[j], l[i]]; } }],
    ['Perioden-Schalter', p => { const g = pickOf(list(p, 'periods')); if (isObj(g)) { if (rnd() < 0.5) g.undated = pickOf([true, false, 1, 'ja']); else g.linkedToNext = pickOf([true, false, 1]); } }],
    ['Gleichsetzungen', p => { const s = idsOf(p, 'sus'); for (let i = 0; i < 1 + int(4); i++) list(p, 'sameAs').push({ id: `m-e${int(1e6)}`, a: orX(s), b: orX(s) }); }],
    ['Gleichsetzung entlang Relation', p => { const e = pickOf(list(p, 'edges')); if (isObj(e)) list(p, 'sameAs').push({ id: `m-ee${int(1e6)}`, a: e.from, b: e.to }); }],
    ['Zeitgleichheiten', p => { const s = idsOf(p, 'sus'); for (let i = 0; i < 1 + int(4); i++) list(p, 'contemporary').push({ id: `m-z${int(1e6)}`, a: orX(s), b: orX(s) }); }],
    ['Zeitgleich entlang Relation', p => { const e = pickOf(list(p, 'edges')); if (isObj(e)) list(p, 'contemporary').push({ id: `m-ze${int(1e6)}`, a: e.to, b: e.from }); }],
    ['Zeitgleich in einer Periode', p => { const g = pickOf(list(p, 'periods')); if (isObj(g) && Array.isArray(g.members) && g.members.length > 1) list(p, 'contemporary').push({ id: `m-zp${int(1e6)}`, a: pickOf(g.members), b: pickOf(g.members) }); }],
    ['Gruppenphasen', p => {
        const g = pickOf(list(p, 'groups'));
        if (!isObj(g) || !Array.isArray(g.members)) return;
        const m = [...(g.members as string[])];
        if (rnd() < 0.4) m.reverse();
        const k = 1 + int(3);
        for (let i = 0; i < k; i++) {
            const part = m.slice(Math.floor((i * m.length) / k), Math.floor(((i + 1) * m.length) / k));
            if (rnd() < 0.15) part.push(orX(idsOf(p, 'sus')));
            list(p, 'groupPhases').push({
                id: `m-gp-${String(g.id)}-${i}${rnd() < 0.05 ? '' : `-${int(1e6)}`}`, name: pickOf(['Phase 1', 'Bau', 'Umbau 2', LONG, ' x ']), groupId: rnd() < 0.05 ? 'fremd' : g.id, members: part,
                ...(rnd() < 0.2 ? { color: pickOf(['#abc', 'url(x)', 'red']) } : {}), ...(rnd() < 0.2 ? { visible: pickOf([false, true, 0]) } : {}),
                ...(rnd() < 0.1 ? { fullName: 'Voller Name der Phase' } : {}), ...(rnd() < 0.1 ? { description: 'Text' } : {}),
            });
        }
    }],
    ['Gruppenphasen-Paare', p => { const ids = idsOf(p, 'groupPhases'); for (let i = 0; i < 1 + int(3); i++) list(p, 'groupPhaseContemporary').push({ id: `m-q${int(1e6)}`, a: orX(ids), b: orX(ids) }); }],
    ['Schranken', p => {
        const per = idsOf(p, 'periods');
        for (let i = 0; i < 1 + int(5); i++) {
            const s = pickOf(list(p, 'sus'));
            if (!isObj(s)) continue;
            const r = rnd();
            if (r < 0.3) { s.youngerOrEqualPeriodId = orX(per); if (rnd() < 0.4) s.youngerBoundStrict = pickOf([true, false, 1]); }
            else if (r < 0.6) { s.olderOrEqualPeriodId = orX(per); if (rnd() < 0.4) s.olderBoundStrict = true; }
            else if (r < 0.8) { s.youngerThanPeriodId = orX(per); if (rnd() < 0.5) s.youngerOrEqualPeriodId = orX(per); }
            else { s.olderThanPeriodId = orX(per); if (rnd() < 0.5) s.olderOrEqualPeriodId = orX(per); }
        }
    }],
    ['Library-Format verknüpfte Phasen', p => { const per = idsOf(p, 'periods'); const l = list(p, 'linkedPhases'); for (let i = 0; i < 1 + int(3); i++) l.push(rnd() < 0.1 ? junk() as Obj : { a: orX(per), b: orX(per) }); for (let i = 0; i + 1 < per.length && rnd() < 0.7; i += 1 + int(3)) l.push({ a: per[i], b: per[i + 1] }); }],
    ['SU-Felder', p => {
        const s = pickOf(list(p, 'sus'));
        if (!isObj(s)) return;
        const r = rnd();
        if (r < 0.2) s.meta = { Fläche: '12', ' leer ': '', __proto__x: 'y', constructor: 'z', zahl: 3, [LONG]: LONG, '5': 'fünf', '1': 'eins', b: 'B' };
        else if (r < 0.35) s.type = pickOf(['Schicht', ' ', LONG, 3]);
        else if (r < 0.5) { if (rnd() < 0.5) s.subtype = pickOf(['Planierung', '']); else s.depositKind = 'Alt'; }
        else if (r < 0.6) s.externalId = pickOf(['EX-1', LONG, 7]);
        else if (r < 0.7) s.sameAsLabel = pickOf([true, false, 'ja']);
        else if (r < 0.85) s.name = pickOf(['', ' ', '\u0000', LONG, ' Name mit Rand ', '10', 'ä']);
        else s.description = pickOf(['Text', LONG.repeat(25), '\n', 5]);
    }],
    ['Gruppen-Felder', p => {
        const g = pickOf(list(p, 'groups'));
        if (!isObj(g)) return;
        const r = rnd();
        if (r < 0.2) g.name = pickOf(['Ein sehr langer Gruppenname', 'Kurz', '', 'Genau zwölf!', 'Dreizehn Zei.', '😀😀😀😀😀😀😀']);
        else if (r < 0.3) g.fullName = pickOf(['Voller Name', g.name, '', 5]);
        else if (r < 0.4) g.color = pickOf(['#fff', '#ABCDEF12', 'rgb(1,2,3)', 'url(x)', 'red;', 5, ' blue ']);
        else if (r < 0.5) g.category = pickOf(['period', 'group', 'x', 1]);
        else if (r < 0.6) g.visible = pickOf([false, true, 0, 'nein']);
        else if (r < 0.7) g.display = pickOf(['NODE_BORDER', 'FRAME', 'x']);
        else if (r < 0.8) g.virtual = pickOf([true, false, 1]);
        else { g.zeitlos = pickOf([true, true, 1]); const per = idsOf(p, 'periods'); g.zeitlosBounds = pickOf([{ olderOrEqualPeriodId: orX(per), olderBoundStrict: pickOf([true, false, 1]), youngerOrEqualPeriodId: orX(per) }, { youngerOrEqualPeriodId: orX(per), youngerBoundStrict: true }, {}, 5, { olderBoundStrict: true }, { olderOrEqualPeriodId: '' }]); }
    }],
    ['Kopf', p => {
        const r = rnd();
        if (r < 0.15) p.periodsInGraph = pickOf([false, true, 0, null]);
        else if (r < 0.3) p.contemporaryInGraph = pickOf([false, true, 'nein']);
        else if (r < 0.4) p.name = pickOf([' Projekt ', LONG, '', 5]);
        else if (r < 0.5) p.id = pickOf(['id', '', LONG, null]);
        else if (r < 0.6) p[pickOf(['sus', 'edges', 'groups', 'periods', 'sameAs', 'contemporary', 'groupPhases', 'groupPhaseContemporary', 'linkedPhases'])] = junk();
        else if (r < 0.7) p.importLog = [{ at: '2026-10-21T10:00:00Z', kind: 'import', source: 'datei.csv', items: [{ severity: 'warning', code: 'x', resolution: 'dropped', message: 'm', details: ['a', 5] }] }, { at: 'kein Datum', kind: 'import', items: [] }, 5];
        else if (r < 0.8) p.suTypes = [{ id: 't1', name: 'Schicht', shape: 'RECT', color: '#abc', subtypes: [{ id: 'u1', name: 'Planierung' }] }, { id: 't2', name: 'schicht' }, { id: 't3', name: 'ÄHRE', shape: 'x' }, 5];
        else {
            p.attributes = [{ id: 'a1', name: 'Länge', type: 'number', group: 'Maße' }, { id: 'a2', name: 'länge', type: 'text' }, { id: 'a3', name: 'Art', type: 'enum', options: ['x', 'y', 'x', ''], graph: { show: true, color: 'red', optionColors: { x: '#fff', z: '#000', y: 'url(a)' } } }, { id: 'a4', name: 'Fertig', type: 'boolean', graph: { color: 'blue' } }, 7];
            const s = idsOf(p, 'sus');
            p.suAttributes = { [orX(s)]: { a1: pickOf([3, '3', 'drei', 1.5, null]), a3: pickOf(['x', 'q']), a4: pickOf([true, 'ja']), a9: 1 }, [orX(s)]: 5, fremd: { a1: 1 } };
        }
    }],
];

function mutate(base: Obj, label: string): [string, Obj] {
    const p = clone(base);
    const n = 1 + int(4);
    const names: string[] = [];
    for (let i = 0; i < n; i++) {
        const [name, f] = pickOf(MUTATORS);
        f(p);
        names.push(name);
    }
    if (rnd() < 0.25) { scramble(p, 1 + int(3)); names.push('Müll'); }
    return [`${label} [${names.join(' + ')}]`, p];
}

// ─── Erzeugte kleine Snapshots ──────────────────────────────────────────────
const NAMES = ['10', '9', '9a', 'Ä', 'a', 'Mauer 1', 'Mauer 10', 'Mauer 2', ' x ', 'α', '😀', 'a→b', '"q"'];
function synth(i: number): Obj {
    const nSu = rnd() < 0.08 ? 0 : 1 + int(rnd() < 0.85 ? 14 : 50);
    const oddIds = rnd() < 0.12;
    const ODD_ID = ['a', 'b', 'a→b', 'b→c', 'c', 'a\u0001b', '\u0000gp-head:g0p0', '__proto__', 'ä', '10', '9', ' s '];
    const sid: string[] = [];
    for (let k = 0; k < nSu; k++) sid.push(oddIds && rnd() < 0.5 ? pickOf(ODD_ID) : `s${k}`);
    const su = (): string => (nSu === 0 || rnd() < 0.03 ? 'fremd' : pickOf(sid));
    const sus: Obj[] = sid.map((id, k) => ({ id, name: rnd() < 0.2 ? pickOf(NAMES) : `SU ${k}`, ...(rnd() < 0.1 ? { description: 'Beschreibung' } : {}), ...(rnd() < 0.15 ? { type: pickOf(['Schicht', 'Mauer']) } : {}) }));
    const acyclic = rnd() < 0.8;
    const edges: Obj[] = [];
    const nE = int(Math.max(1, Math.round(nSu * (0.4 + rnd() * 1.6))));
    for (let k = 0; k < nE && nSu > 0; k++) {
        let a = int(nSu), b = int(nSu);
        if (acyclic && a > b) [a, b] = [b, a];
        if (acyclic && a === b) continue;
        edges.push({ id: rnd() < 0.03 ? `e${int(k + 1)}` : `e${k}`, from: sid[a], to: rnd() < 0.02 ? 'fremd' : sid[b] });
    }
    // Perioden-Baum, Zuweisung in der Reihenfolge der SUs (stimmig) oder zufällig
    const periods: Obj[] = [];
    const nTop = rnd() < 0.15 ? 0 : 1 + int(4);
    for (let t = 0; t < nTop; t++) {
        const top: Obj = { id: `p${t}`, name: rnd() < 0.2 ? pickOf(NAMES) : `Periode ${t}`, color: pickOf(['#888', '#1a2b3c', 'red', 'rgb(1,2,3)']), members: [] };
        periods.push(top);
        const nPh = rnd() < 0.5 ? 0 : 1 + int(3);
        for (let k = 0; k < nPh; k++) {
            const ph: Obj = { id: `p${t}.${k}`, name: `Phase ${t}.${k}`, color: '#777', members: [] };
            (top.subPeriodIds ??= [] as string[]);
            (top.subPeriodIds as string[]).push(ph.id as string);
            periods.push(ph);
            if (rnd() < 0.2) {
                ph.subPeriodIds = [`p${t}.${k}.0`, `p${t}.${k}.1`];
                periods.push({ id: `p${t}.${k}.0`, name: `Sub ${t}.${k}.0`, color: '#666', members: [] }, { id: `p${t}.${k}.1`, name: `Sub ${t}.${k}.1`, color: '#666', members: [] });
            }
            if (rnd() < 0.3) ph.linkedToNext = true;
        }
        if (rnd() < 0.08) top.undated = true;
    }
    const leaves = periods.filter(p => !Array.isArray(p.subPeriodIds));
    const coherent = rnd() < 0.7;
    sid.forEach((id, k) => {
        if (periods.length === 0 || rnd() < 0.35) return;
        const target = coherent && leaves.length > 0 ? leaves[Math.min(leaves.length - 1, Math.floor((k * leaves.length) / nSu))] : pickOf(periods);
        (target.members as string[]).push(id);
        if (rnd() < 0.03) (pickOf(periods).members as string[]).push(id);
    });
    // Gruppen: Abschnitte der SU-Folge, ab und zu geschachtelt
    const groups: Obj[] = [];
    const nG = rnd() < 0.2 ? 0 : 1 + int(4);
    for (let g = 0; g < nG; g++) {
        const size = nSu === 0 ? 0 : 1 + int(Math.min(nSu, 8));
        const start = nSu === 0 ? 0 : int(nSu - size + 1);
        const members = rnd() < 0.8 ? sid.slice(start, start + size) : [su(), su()];
        groups.push({
            id: `g${g}`, name: rnd() < 0.2 ? pickOf(['Gebäude 1', 'Ein sehr langer Gruppenname', 'Ä']) : `Gruppe ${g}`, color: pickOf(['#e67e22', 'blue', 'x y']), category: 'group', members,
            ...(g > 0 && rnd() < 0.3 ? { subgroupIds: [`g${int(g)}`] } : {}),
            ...(rnd() < 0.1 ? { zeitlos: true, zeitlosBounds: { olderOrEqualPeriodId: periods.length > 0 ? pickOf(periods).id : 'x' } } : {}),
        });
    }
    const pairs = (prefix: string, n: number): Obj[] => {
        const out: Obj[] = [];
        for (let k = 0; k < n; k++) out.push({ id: `${prefix}${k}`, a: su(), b: su() });
        return out;
    };
    const p: Obj = {
        id: `synth-${i}`, name: `Synth ${i}`, sus, edges, groups, periods,
        sameAs: pairs('e', rnd() < 0.5 ? 0 : 1 + int(Math.max(1, Math.round(nSu * 0.3)))),
        contemporary: pairs('z', rnd() < 0.5 ? 0 : 1 + int(Math.max(1, Math.round(nSu * 0.3)))),
    };
    // die gezielten Fehler liefern auch die übrigen Bausteine (Gruppenphasen, Schranken, Kopf …)
    const k = int(5);
    for (let j = 0; j < k; j++) pickOf(MUTATORS)[1](p);
    return p;
}

// ─── A  Datensätze unverändert ──────────────────────────────────────────────
// Datensätze liegen nicht im Repo: Ordner über `--data` nennen (sonst bleiben A und B leer).
const genDir = arg('data') === undefined ? undefined : resolve(arg('data')!);
if (genDir === undefined) console.log('Datensätze: kein Ordner genannt (--data <Ordner mit *.hma.json>) — A und B ohne Fälle');
const bases: [string, Obj][] = [];
for (const file of genDir === undefined ? [] : readdirSync(genDir).filter(f => f.endsWith('.hma.json')).sort()) {
    try {
        const raw = JSON.parse(readFileSync(join(genDir!, file), 'utf8')) as Obj;
        bases.push([file.replace('.hma.json', ''), (isObj(raw.project) ? raw.project : raw)]);
    } catch {
        console.log(`  – ${file}: nicht lesbar`);
    }
}
const section = async (title: string, run: () => void | Promise<void>): Promise<void> => {
    const before = { ...total };
    const t0 = performance.now();
    console.log(`\n${title}`);
    await run();
    const n = total.cases - before.cases, dev = total.deviations - before.deviations, dec = total.declined - before.declined;
    console.log(`  ${dev === 0 ? '✓' : '✗'} ${n} Fälle · ${dev} Abweichungen · vom Modul beantwortet ${n - dec}, abgelehnt ${dec} · TS ${(total.tsMs - before.tsMs).toFixed(0)} ms · Modul ${(total.nativeMs - before.nativeMs).toFixed(0)} ms · ${((performance.now() - t0) / 1000).toFixed(1)} s`);
};

await section('A  Datensätze unverändert (de, en)', async () => {
    for (const lng of ['de', 'en']) {
        await i18n.changeLanguage(lng);
        for (const [name, p] of bases) check(`${name} ${lng}`, p);
    }
    await i18n.changeLanguage('de');
});

// ─── B  Datensätze mit gezielten Fehlern ────────────────────────────────────
await section(`B  Datensätze mit gezielten Fehlern (${MUT} je Datensatz)`, async () => {
    const small = bases.filter(([, p]) => Array.isArray(p.sus) && p.sus.length <= 700);
    for (const [name, p] of small) {
        for (let m = 0; m < MUT; m++) {
            if (m === Math.floor(MUT / 2)) await i18n.changeLanguage('en');
            const [label, mutated] = mutate(p, name);
            check(label, mutated);
        }
        await i18n.changeLanguage('de');
    }
});

// ─── C  Erzeugte Snapshots ──────────────────────────────────────────────────
await section(`C  Erzeugte Snapshots (${FUZZ}, je einmal zusätzlich mit Müll-Werten; Startwert ${SEED})`, async () => {
    for (let i = 0; i < FUZZ; i++) {
        if (i === Math.floor(FUZZ * 0.8)) await i18n.changeLanguage('en');
        const p = synth(i);
        check(`#${i}`, p);
        const q = clone(p);
        scramble(q, 1 + int(6));
        check(`#${i} Müll`, q);
    }
    await i18n.changeLanguage('de');
    for (const v of [null, 5, 'x', [], {}, { id: 'a', name: 'b' }, { id: 'a', name: 'b', sus: [], edges: [], groups: [], periods: [] }, { id: 5, name: 'b', sus: [], edges: [], groups: [], periods: [] }]) check(`Rand ${JSON.stringify(v)}`, v);
    const tooMany: Obj = { id: 'a', name: 'b', sus: [], edges: [], groups: [], periods: new Array(501).fill({ id: 'p', name: 'P' }) };
    check('Rand zu viele Perioden', tooMany);
});

// ─── D  Außerhalb des Vertrags ──────────────────────────────────────────────
await section('D  Eingaben außerhalb des Vertrags (öffentliche Funktion gegen TypeScript)', () => {
    const outcome = (f: () => unknown): string => {
        try { return rulesCanon(f()) ?? 'undefined'; } catch (err) { return `wirft ${(err as Error).constructor.name}`; }
    };
    // Ohne Datensätze dient EIN erzeugter Snapshot als Grundlage (einmal erzeugt: beide Seiten
    // brauchen dieselbe Eingabe, `synth` liefert bei jedem Aufruf einen anderen).
    const fallback = bases.find(([n]) => n === 'ZgGruppen')?.[1] ?? bases[0]?.[1] ?? synth(0);
    const base = (): Obj => clone(fallback);
    class Box { id = 'k'; name = 'Klasse'; }
    const sparse: unknown[] = [];
    sparse[2] = { id: 'x', name: 'X' };
    const withGetter = base();
    Object.defineProperty(withGetter, 'name', { get: () => 'Getter', enumerable: true });
    const cyclic = base();
    cyclic.self = cyclic;
    const cases: [string, () => unknown][] = [
        ['undefined', () => undefined],
        ['Eigenschaft undefined', () => ({ ...base(), sameAs: undefined })],
        ['SU mit undefined', () => { const p = base(); (p.sus as Obj[])[0].description = undefined; return p; }],
        ['Gruppe mit subgroupIds undefined', () => { const p = base(); (p.groups as Obj[])[0].subgroupIds = undefined; return p; }],
        ['Attribut-Wert undefined', () => { const p = base(); p.attributes = [{ id: 'a1', name: 'A', type: 'text' }]; p.suAttributes = { [(p.sus as Obj[])[0].id as string]: { a1: undefined, a2: undefined } }; return p; }],
        ['NaN als Name', () => { const p = base(); (p.sus as Obj[])[0].name = NaN; return p; }],
        ['Infinity', () => ({ ...base(), periodsInGraph: Infinity })],
        ['−0', () => { const p = base(); (p.sus as Obj[])[0].meta = { a: -0 }; return p; }],
        ['Date', () => ({ ...base(), importLog: new Date(0) })],
        ['Map als Liste', () => ({ ...base(), sameAs: new Map() })],
        ['Set als Mitglieder', () => { const p = base(); (p.groups as Obj[])[0].members = new Set(['a']); return p; }],
        ['Klassen-Instanz als SU', () => { const p = base(); (p.sus as unknown[]).push(new Box()); return p; }],
        ['Liste mit Lücke', () => ({ ...base(), periods: sparse })],
        ['Getter', () => withGetter],
        ['Kreis im Objekt', () => cyclic],
        ['Funktion', () => { const p = base(); (p.sus as Obj[])[0].name = () => 'x'; return p; }],
        ['Symbol', () => { const p = base(); (p.sus as Obj[])[0].type = Symbol('x'); return p; }],
        ['BigInt', () => { const p = base(); (p.sus as Obj[])[0].externalId = 5n; return p; }],
        ['toJSON', () => { const p = base(); (p.sus as Obj[])[0] = { id: 'j', name: 'J', toJSON: () => ({ id: 'anders', name: 'Anders' }) }; return p; }],
        ['String-Objekt', () => { const p = base(); (p.sus as Obj[])[0].name = new String('Objekt'); return p; }],
        ['einzelnes Surrogat', () => { const p = base(); (p.sus as Obj[])[0].name = 'a\ud800'; return p; }],
        ['Surrogat-Paar an der Schnittkante', () => { const p = base(); (p.sus as Obj[])[0].name = `${'b'.repeat(199)}😀`; return p; }],
        ['Objekt ohne Prototyp', () => Object.assign(Object.create(null) as Obj, base())],
        ['Array mit Zusatz-Eigenschaft', () => { const p = base(); (p.sus as unknown as Obj).extra = 1; return p; }],
        ['eingefrorenes Objekt', () => Object.freeze(base())],
    ];
    for (const [name, make] of cases) {
        let a: string, b: string;
        // je Seite eine eigene Eingabe (die Vorlage verändert ihre Eingabe nicht, sicher ist sicher)
        try { const x = make(); a = outcome(() => validatePublic(x)); } catch (err) { a = `Eingabe wirft ${(err as Error).constructor.name}`; }
        try { const y = make(); b = outcome(() => validateTs!(y)); } catch (err) { b = `Eingabe wirft ${(err as Error).constructor.name}`; }
        total.cases++;
        if (a !== b) { total.deviations++; console.log(`  ✗ ${name}: öffentlich ${a.slice(0, 300)} ≠ TS ${b.slice(0, 300)}`); }
    }
    const after = getRulesEngineInfo();
    console.log(`  Modul danach ${after ? 'weiter angemeldet' : 'ABGEMELDET'} · vom Modul abgelehnt: ${after?.failures ?? '–'}`);
    if (!after) total.deviations++;
});

// ─── E  Zeiten ──────────────────────────────────────────────────────────────
if (BIG) {
    await section(`E  Zeiten (${BIG})`, () => {
        const raw = JSON.parse(readFileSync(BIG, 'utf8')) as Obj;
        const p = (isObj(raw.project) ? raw.project : isObj(raw.input) ? raw.input : raw);
        check('groß', p);
        const reps = 5;
        const t0 = performance.now();
        for (let i = 0; i < reps; i++) validateTs!(p);
        const t1 = performance.now();
        for (let i = 0; i < reps; i++) validatePublic(p);
        const t2 = performance.now();
        const sus = Array.isArray(p.sus) ? p.sus.length : 0, edges = Array.isArray(p.edges) ? p.edges.length : 0;
        console.log(`  ${sus} SUs, ${edges} Relationen: TS ${((t1 - t0) / reps).toFixed(1)} ms · Modul ${((t2 - t1) / reps).toFixed(1)} ms je Aufruf · JSON ${JSON.stringify(p).length} Zeichen`);
    });
}

// ─── Summe ──────────────────────────────────────────────────────────────────
console.log('\nSumme');
console.log(`  Befund-Codes (TS): ${Object.entries(codes).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
console.log(`  ${total.cases} Fälle · ${total.deviations} Abweichungen · vom Modul abgelehnt ${total.declined} · Snapshot unbrauchbar ${total.nullClean}`);
console.log(`  Vorlage rief das Modul: ${total.tsCalledModule} · Eingabe verändert: ${total.inputChanged}`);
if (total.deviations > 0 || total.tsCalledModule > 0 || total.inputChanged > 0) { console.log('NICHT BESTANDEN'); process.exit(1); }
console.log('BESTANDEN: null Abweichungen');
