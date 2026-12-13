import { registerRulesBackend } from '../state/utils/rulesEngine';
import { createWasmBackend } from './wasmBackend';
import wasmUrl from './hma_rules.wasm?url';

/**
 * Lädt das Regelmodul (`rules/`, als WebAssembly gebaut — `rules/build.ps1`
 * legt die Datei neben diese) und meldet es an. Bis es da ist und wenn das
 * Laden scheitert, rechnet die TypeScript-Fassung; die App wartet nicht.
 */
export async function loadRulesWasm(): Promise<void> {
    const t0 = performance.now();
    const res = await fetch(wasmUrl);
    if (!res.ok) throw new Error(`Regelmodul: HTTP ${res.status}`);
    // instantiateStreaming verlangt den Typ application/wasm; liefert der
    // Server ihn nicht, geht es über den Puffer.
    const instance = (res.headers.get('content-type') ?? '').includes('application/wasm')
        ? (await WebAssembly.instantiateStreaming(res, {})).instance
        : (await WebAssembly.instantiate(await res.arrayBuffer(), {})).instance;
    registerRulesBackend(createWasmBackend(instance), { loadMs: performance.now() - t0 });
}
