/**
 * Node: meldet das Engine-Modul (`src/engine/hma_engine.wasm`, gebaut von
 * `engine/build.ps1`) aus dem Dateisystem an. Jedes Skript, das ein Layout oder
 * einen Prüfbericht rechnet, importiert diese Datei EINMAL wegen der
 * Nebenwirkung — im Browser macht das `src/engine/engineSourceVite.ts`.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { registerEngineSource } from '../../src/engine/localEngine';

export const ENGINE_WASM_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/engine/hma_engine.wasm');

registerEngineSource(async () => WebAssembly.compile(readFileSync(ENGINE_WASM_PATH)));
