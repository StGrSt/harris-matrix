/**
 * Browser: das Engine-Modul liegt als Datei neben dem Bundle (`engine/build.ps1`
 * legt `hma_engine.wasm` hierher). Die EINZIGE Stelle der Engine-Anbindung mit
 * einem Vite-Import (`?url`) — Node-Skripte melden ihre Quelle selbst an
 * (`scripts/lib/engineNode.mts`). Nur wegen der Nebenwirkung importieren.
 */
import { registerEngineSource } from './localEngine';
import wasmUrl from './hma_engine.wasm?url';

registerEngineSource(async () => {
    const res = await fetch(wasmUrl);
    if (!res.ok) throw new Error(`hma_engine.wasm: HTTP ${res.status}`);
    // compileStreaming verlangt den Typ application/wasm; fehlt er, geht es über den Puffer.
    return (res.headers.get('content-type') ?? '').includes('application/wasm')
        ? WebAssembly.compileStreaming(res)
        : WebAssembly.compile(await res.arrayBuffer());
});
