/**
 * Node-RAUCHTEST DES LAYOUT-ADAPTERS (2026-09-26, neu für die Engine
 * `layer-engine`; die alten Mess-Skripte der ELK-Pipeline sind am 2026-09-03
 * mit ihr entfernt worden).
 *
 * SEIT 2026-12-13 OHNE SERVER: die Engine läuft als WebAssembly-Modul
 * (`src/engine/hma_engine.wasm`, gebaut von `engine/build.ps1`), in Node
 * angemeldet über `./lib/engineNode.mts`.
 *
 * Treibt EIN oder mehrere `.hma.json`-Projekte durch `computeHarrisLayout` —
 * also über den Adapter `layout/layoutCore.ts`, denselben Weg wie die App (in
 * Node gibt es kein `Worker`-Global, die Engine läuft deshalb auf dem
 * Hauptstrang; Ergebnis identisch). Gemessen wird, was ohne Sichtprüfung
 * belastbar ist:
 *
 *   - Laufzeit, Knoten, Kanten, Ebenen, Kreuzungen
 *   - ENGINE-VERSTÖSSE (`R.viol`, Regeln R1–R13) nach Regel gezählt
 *   - RÜCKFALL-KANTEN (Wegsuche über die Engine-Segmente fand keinen
 *     durchgehenden Weg) — sollten 0 sein
 *   - Kanten ohne Punkte, Bänder/Rahmen-Zahlen, Zeitgleich-Verbinder
 *
 * Die TABU-Liste prüft das NICHT — das macht der Prüfbericht in der App
 * (`layout/layoutAudit.ts`). Dieses Skript ist der schnelle Regress-Test nach
 * einem Library-Wechsel: „läuft durch, keine Engine-Verstöße, keine
 * Rückfall-Kanten". Die Sichtprüfung ersetzt es nicht.
 *
 * ⚠ **NUR AUF AUSDRÜCKLICHE BITTE AUSFÜHREN** (2026-09-26). Nicht
 * von sich aus nach einem Library-Wechsel, nicht „zur Sicherheit", nicht als
 * Teil einer Änderung. Typecheck, Lint und Build laufen weiter ungefragt.
 *
 * Aufruf aus `web/`:
 *   npx tsx scripts/smoke-layout.mts <Datei.hma.json> [weitere …]
 * Datensätze liegen nicht im Repo — mindestens eine Datei nennen.
 * `PRESET=fast|medium|precise|…` wählt ein eingebautes Preset.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

import './lib/engineNode.mts';
import type { LayoutInput, LayoutOptions } from '../src/features/graph/layout/layoutEngine';
import { computeHarrisLayout, DEFAULT_LAYOUT_OPTIONS } from '../src/features/graph/layout/layoutEngine';
import { BUILT_IN_PRESETS } from '../src/features/graph/layout/layoutPresets';
import type { ProjectSnapshot } from '../src/state/types/domain';
import { validateProjectSnapshot } from '../src/state/utils/importValidation';

function loadProject(path: string): ProjectSnapshot {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    const wrapper = raw as { project?: unknown };
    const candidate = (wrapper.project ?? raw) as ProjectSnapshot;
    const { cleaned, findings } = validateProjectSnapshot(candidate);
    if (!cleaned) throw new Error(`${path}: unbrauchbar — ${findings[0]?.message ?? 'unbekannt'}`);
    const errors = findings.filter(f => f.severity === 'error').length;
    if (errors > 0) console.log(`  (Hinweis: ${errors} Fehler-Befunde beim Validieren, bereinigt)`);
    return cleaned;
}

function optionsFor(): LayoutOptions {
    const name = process.env.PRESET;
    if (!name) return DEFAULT_LAYOUT_OPTIONS;
    const preset = BUILT_IN_PRESETS.find(p => p.name === name || p.name.startsWith(name));
    if (!preset) {
        throw new Error(`Preset „${name}" gibt es nicht. Vorhanden: ${BUILT_IN_PRESETS.map(p => p.name).join(', ')}`);
    }
    return { ...DEFAULT_LAYOUT_OPTIONS, ...preset.params };
}

const files = process.argv.slice(2);
if (files.length === 0) {
    console.error('Keine Datei genannt: npx tsx scripts/smoke-layout.mts <Datei.hma.json> [weitere …]');
    process.exit(2);
}
const targets = files;
const options = optionsFor();
console.log(`Layout-Rauchtest · Parameter: ${process.env.PRESET ?? 'Standardwerte'}`);

let failed = 0;
for (const path of targets) {
    let project: ProjectSnapshot;
    try {
        project = loadProject(path);
    } catch (err) {
        failed++;
        console.log(`\n── ${basename(path)}: NICHT LESBAR — ${err instanceof Error ? err.message : err}`);
        continue;
    }

    const input: LayoutInput = {
        sus: project.sus,
        edges: project.edges,
        groups: project.groups,
        periods: project.periods,
        sameAs: project.sameAs ?? [],
        contemporary: project.contemporary ?? [],
        groupPhases: project.groupPhases ?? [],
        groupPhaseContemporary: project.groupPhaseContemporary ?? [],
        options,
    };

    const t0 = performance.now();
    let layout;
    try {
        layout = await computeHarrisLayout(input);
    } catch (err) {
        failed++;
        console.log(`\n── ${basename(path)}: LAYOUT FEHLGESCHLAGEN — ${err instanceof Error ? err.message : err}`);
        continue;
    }
    const seconds = (performance.now() - t0) / 1000;

    const viol = layout.engine?.violations ?? [];
    const byRule = new Map<number, number>();
    for (const v of viol) byRule.set(v.rule, (byRule.get(v.rule) ?? 0) + 1);
    const fallbacks = layout.edges.filter(e => e.fallback).length;
    const emptyEdges = layout.edges.filter(e => e.points.length < 2).length;
    const stats = layout.engine?.stats ?? {};

    console.log(`\n── ${basename(path)} ──────────────────────────────`);
    console.log(`Dauer:       ${seconds.toFixed(1)} s`);
    console.log(`Knoten:      ${layout.nodes.length}  ·  Kanten ${layout.edges.length}  ·  Striche ${layout.strokes?.length ?? 0}`);
    console.log(`Bänder:      ${layout.periodBands.length}  ·  Rahmen ${layout.groups.length}  ·  Zeitgleich-Verbinder ${layout.contemporaryLinks?.length ?? 0}`);
    console.log(`Engine:      Ebenen ${stats.L ?? '?'}  ·  Kreuzungen ${stats.cross ?? '?'}  ·  Kreuzungspunkte ${stats.crossPts ?? '?'}  ·  Dummies ${stats.dummies ?? '?'}`);
    console.log(`Verstöße:    ${viol.length}${viol.length ? ' — ' + [...byRule].sort((a, b) => a[0] - b[0]).map(([r, n]) => `R${r}×${n}`).join(', ') : ''}`);
    console.log(`Rückfall:    ${fallbacks} Kante(n)  ·  ohne Punkte: ${emptyEdges}`);
    if (layout.engine?.notes?.length) {
        console.log(`Hinweise:    ${layout.engine.notes.length} (erste: ${layout.engine.notes[0]})`);
    }

    if (viol.length > 0 || fallbacks > 0 || emptyEdges > 0) failed++;
}

console.log(failed === 0
    ? '\nAlles in Ordnung: keine Engine-Verstöße, keine Rückfall-Kanten.'
    : `\n${failed} Datensatz/Datensätze mit Befunden.`);
process.exit(failed === 0 ? 0 : 1);
