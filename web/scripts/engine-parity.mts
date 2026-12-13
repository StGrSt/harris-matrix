/**
 * VERGLEICHSTEST DER ENGINE: WebAssembly gegen nativ.
 *
 * Die App rechnet Layout und Prüfbericht seit 2026-12-13 im WebAssembly-Modul
 * `src/engine/hma_engine.wasm` (Engine `layer-engine` + Prüfregeln, `engine/`).
 * Bis dahin rechnete derselbe Rust-Code NATIV auf dem Server. Dieses Skript
 * prüft, dass beide Übersetzungen dasselbe liefern: je Datensatz und
 * Parametersatz
 *
 *   1. das ganze Layout über den Weg der App (`computeHarrisLayout`, in Node
 *      auf dem Hauptstrang) — daraus die Engine-Eingabe des Laufs,
 *   2. Operation 2 (Layout) im Modul und im nativen Programm
 *      (`engine/examples/native.rs`), Vergleich des Ergebnis-JSON,
 *   3. Operation 3 (Prüfbericht) genauso.
 *
 * Verglichen wird ALLES (Werte, Schlüssel, Reihenfolge; Zahlen mit
 * `Object.is`), ausgenommen Zeitmessungen. Abnahme: null Abweichungen.
 *
 * Vorher bauen:   engine\build.ps1   (legt Modul und natives Programm an)
 * Aufruf (aus web/):
 *   npx tsx scripts/engine-parity.mts [--max-sus 1200] [--presets a,b] [--data Ordner] [Datei.hma.json …]
 * Datensätze liegen nicht im Repo: Dateien nennen oder einen Ordner über `--data`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENGINE_WASM_PATH } from './lib/engineNode.mts';
import { ENGINE_OP, instantiateEngine } from '../src/engine/engineWasm';
import { toAuditRequest } from '../src/features/graph/layout/auditWire';
import { buildAuditInput } from '../src/features/graph/layout/layoutAudit';
import type { LayoutInput, LayoutOptions } from '../src/features/graph/layout/layoutEngine';
import { computeHarrisLayout, DEFAULT_LAYOUT_OPTIONS } from '../src/features/graph/layout/layoutEngine';
import { BUILT_IN_PRESETS } from '../src/features/graph/layout/layoutPresets';
import type { ProjectSnapshot } from '../src/state/types/domain';
import { validateProjectSnapshot } from '../src/state/utils/importValidation';

const here = dirname(fileURLToPath(import.meta.url));
const nativeExe = resolve(here, '../../engine/target/release/examples', process.platform === 'win32' ? 'native.exe' : 'native');
if (!existsSync(nativeExe)) {
    console.error(`Natives Vergleichsprogramm fehlt: ${nativeExe}\nBauen: engine\\build.ps1`);
    process.exit(2);
}

const argv = process.argv.slice(2);
function flag(name: string): string | undefined {
    const i = argv.indexOf(name);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    argv.splice(i, 2);
    return v;
}
const maxSus = Number(flag('--max-sus') ?? 1200);
const presetArg = flag('--presets');
const dataArg = flag('--data');
const genDir = dataArg === undefined ? undefined : resolve(dataArg);
const files = argv.length > 0
    ? argv.map(f => resolve(f))
    : genDir === undefined ? [] : readdirSync(genDir).filter(f => f.endsWith('.hma.json')).sort().map(f => join(genDir, f));
if (files.length === 0) {
    console.error('Keine Datensätze: Dateien nennen oder --data <Ordner mit *.hma.json>.');
    process.exit(2);
}

/** Parametersätze: Standardwerte + eingebaute Presets (oder die genannten). */
const optionSets: { name: string; options: LayoutOptions }[] = [{ name: 'Standard', options: DEFAULT_LAYOUT_OPTIONS }];
for (const p of BUILT_IN_PRESETS) {
    if (presetArg !== undefined && !presetArg.split(',').some(n => p.name === n || p.name.startsWith(n))) continue;
    optionSets.push({ name: p.name, options: { ...DEFAULT_LAYOUT_OPTIONS, ...p.params } });
}
if (presetArg === '') optionSets.length = 1;

const engine = await instantiateEngine(await WebAssembly.compile(readFileSync(ENGINE_WASM_PATH)));
console.log(`Modul ${engine.version.module} · Engine layer-engine ${engine.version.engine}`);
console.log(`Datensätze: ${files.length} · Parametersätze: ${optionSets.map(o => o.name).join(', ')} · bis ${maxSus} SUs\n`);

const tmp = mkdtempSync(join(tmpdir(), 'hma-engine-parity-'));
function native(op: number, input: string): string {
    const inFile = join(tmp, 'in.json');
    const outFile = join(tmp, 'out.json');
    writeFileSync(inFile, input, 'utf8');
    execFileSync(nativeExe, [String(op), inFile, outFile], { stdio: ['ignore', 'ignore', 'inherit'] });
    return readFileSync(outFile, 'utf8');
}

/** Zeitmessungen, die zwischen zwei Läufen immer verschieden sind (Pfad-Enden). */
const TIMING = /^(ms|t[A-Z_].*|.*Ms|time|times|tMont|t_mont)$/;
const timingSeen = new Set<string>();

/** Tiefer Vergleich mit Schlüssel-Reihenfolge; liefert den Pfad der ersten Abweichung. */
function firstDiff(a: unknown, b: unknown, path: string, allowTiming: boolean): string | null {
    if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b) ? null : `${path}: ${a} ≠ ${b}`;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b ? null : `${path}: ${JSON.stringify(a)?.slice(0, 60)} ≠ ${JSON.stringify(b)?.slice(0, 60)}`;
    if (Array.isArray(a) !== Array.isArray(b)) return `${path}: Liste gegen Objekt`;
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return `${path}: Länge ${a.length} ≠ ${b.length}`;
        for (let i = 0; i < a.length; i++) {
            const d = firstDiff(a[i], b[i], `${path}[${i}]`, allowTiming);
            if (d) return d;
        }
        return null;
    }
    const ka = Object.keys(a), kb = Object.keys(b as object);
    if (ka.length !== kb.length) return `${path}: Schlüssel ${ka.length} ≠ ${kb.length}`;
    for (let i = 0; i < ka.length; i++) {
        if (ka[i] !== kb[i]) return `${path}: Schlüssel-Reihenfolge „${ka[i]}" ≠ „${kb[i]}"`;
        const k = ka[i];
        const va = (a as Record<string, unknown>)[k], vb = (b as Record<string, unknown>)[k];
        const d = firstDiff(va, vb, `${path}.${k}`, allowTiming);
        if (d) {
            // Zeitmessung: nur dort übergehen, wo der Schlüssel wie eine aussieht UND unter `stats` liegt.
            if (allowTiming && TIMING.test(k) && /(^|\.)stats(\.|$)/.test(path + '.')) { timingSeen.add(`${path}.${k}`.replace(/\[\d+\]/g, '[]')); continue; }
            return d;
        }
    }
    return null;
}

function loadProject(path: string): ProjectSnapshot | null {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    const candidate = ((raw as { project?: unknown }).project ?? raw) as ProjectSnapshot;
    return validateProjectSnapshot(candidate).cleaned ?? null;
}

let cases = 0, layoutDiffs = 0, auditDiffs = 0, skipped = 0, failed = 0;
let wasmMs = 0, nativeMs = 0;
for (const file of files) {
    const project = loadProject(file);
    if (!project) { console.log(`${basename(file)}: nicht lesbar — übersprungen`); skipped++; continue; }
    if (project.sus.length > maxSus) { console.log(`${basename(file)}: ${project.sus.length} SUs > ${maxSus} — übersprungen`); skipped++; continue; }
    for (const set of optionSets) {
        const input: LayoutInput = {
            sus: project.sus,
            edges: project.edges,
            groups: project.groups,
            periods: project.periods,
            sameAs: project.sameAs ?? [],
            contemporary: project.contemporary ?? [],
            groupPhases: project.groupPhases ?? [],
            groupPhaseContemporary: project.groupPhaseContemporary ?? [],
            options: set.options,
        };
        const label = `${basename(file, '.hma.json')} · ${set.name}`;
        let layout;
        try {
            layout = await computeHarrisLayout(input);
        } catch (err) {
            failed++;
            console.log(`${label}: LAYOUT FEHLGESCHLAGEN — ${err instanceof Error ? err.message : err}`);
            continue;
        }
        if (!layout.run) { console.log(`${label}: leer — übersprungen`); skipped++; continue; }
        cases++;

        // 2. Layout: dieselbe Eingabe an Modul und natives Programm.
        const layoutIn = JSON.stringify({ project: layout.run.input, params: layout.run.params });
        let t = performance.now();
        const w = JSON.parse(engine.call(ENGINE_OP.layout, layoutIn)) as unknown;
        wasmMs += performance.now() - t;
        t = performance.now();
        const n = JSON.parse(native(ENGINE_OP.layout, layoutIn)) as unknown;
        nativeMs += performance.now() - t;
        const dl = firstDiff(w, n, 'layout', true);
        if (dl) layoutDiffs++;

        // 3. Prüfbericht.
        const auditIn = JSON.stringify(toAuditRequest(buildAuditInput({
            layout,
            sus: project.sus,
            edges: project.edges,
            groups: project.groups,
            periods: project.periods,
            sameAs: project.sameAs ?? [],
            contemporary: set.options.zg === 'off' ? [] : project.contemporary ?? [],
        })));
        const aw = JSON.parse(engine.call(ENGINE_OP.audit, auditIn)) as { ms?: number; rules?: { findings: unknown[] }[] };
        const an = JSON.parse(native(ENGINE_OP.audit, auditIn)) as { ms?: number };
        delete aw.ms;
        delete an.ms;
        const da = firstDiff(aw, an, 'audit', false);
        if (da) auditDiffs++;
        const findings = (aw.rules ?? []).reduce((s, r) => s + r.findings.length, 0);
        console.log(`${label}: ${layout.nodes.length} Knoten, ${layout.edges.length} Kanten, ${(layoutIn.length / 1024).toFixed(0)} KB → ` +
            `Layout ${dl ? 'ABWEICHUNG ' + dl : 'gleich'} · Prüfbericht (${findings} Befunde) ${da ? 'ABWEICHUNG ' + da : 'gleich'}`);
    }
}
rmSync(tmp, { recursive: true, force: true });

console.log(`\nFälle: ${cases} · übersprungen: ${skipped} · Layout fehlgeschlagen: ${failed}`);
console.log(`Abweichungen Layout: ${layoutDiffs} · Prüfbericht: ${auditDiffs}`);
console.log(`Übergangene Zeitmessungen: ${[...timingSeen].sort().join(', ') || 'keine'}`);
console.log(`Rechenzeit Layout: Modul ${(wasmMs / 1000).toFixed(1)} s · nativ ${(nativeMs / 1000).toFixed(1)} s (nativ samt Programmstart und Datei-Lesen)`);
const ok = layoutDiffs === 0 && auditDiffs === 0 && failed === 0 && cases > 0;
console.log(ok ? 'BESTANDEN' : 'NICHT BESTANDEN');
process.exit(ok ? 0 : 1);
