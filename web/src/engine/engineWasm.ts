/**
 * Gegenstück zu `engine/src/wasm.rs`: macht aus dem übersetzten WebAssembly-
 * Modul (`hma_engine.wasm` — Layout-Engine `layer-engine` + Prüfregeln) eine
 * aufrufbare Engine. Ohne DOM, ohne `import.meta` — läuft im Web Worker, auf
 * dem Main Thread (Rückfall) und in Node (Skripte).
 *
 * Das Modul ist für `wasm32-wasip1` gebaut, weil die Engine eine Uhr braucht
 * (`std::time::Instant`). Die sechs WASI-Funktionen, die es importiert, stehen
 * hier — es gibt keine weitere Laufzeit-Bibliothek und keinen Netzzugriff.
 */

export const ENGINE_OP = { version: 0, constants: 1, layout: 2, audit: 3 } as const;

/** Das Modul hat die Eingabe abgelehnt (Fehlertext des Moduls). */
export class EngineInputError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EngineInputError';
    }
}

/** Das Modul ist abgestürzt (Rust-Panik, Speicher voll) — die Instanz ist danach unbrauchbar. */
export class EngineCrashError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EngineCrashError';
    }
}

export interface EngineInstance {
    /** Versionen: dieses Moduls und der eingebundenen Engine `layer-engine`. */
    version: { module: string; engine: string };
    /**
     * Eine Operation ausführen (synchron). `onProgress` bekommt jede
     * Fortschrittsmeldung der Engine, während der Aufruf läuft.
     */
    call(op: number, input: string, onProgress?: (msg: string) => void): string;
}

interface EngineExports {
    memory: WebAssembly.Memory;
    hma_alloc(len: number): number;
    hma_free(ptr: number, len: number): void;
    hma_call(op: number, ptr: number, len: number): number;
    hma_out_ptr(): number;
    hma_out_len(): number;
    hma_out_clear(): void;
}

const WASI_OK = 0;

/** Eine Instanz des Moduls anlegen. Jede Instanz hat ihren eigenen Speicher. */
export async function instantiateEngine(module: WebAssembly.Module): Promise<EngineInstance> {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8');
    let ex: EngineExports | null = null;
    let onProgress: ((msg: string) => void) | undefined;
    /** Was das Modul auf stderr schreibt (Panik-Meldung) — landet in der Fehlermeldung. */
    let stderr = '';
    let dead = false;

    const bytes = (ptr: number, len: number) => new Uint8Array(ex!.memory.buffer, ptr, len);
    const view = () => new DataView(ex!.memory.buffer);
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

    const imports: WebAssembly.Imports = {
        env: {
            hma_progress(ptr: number, len: number) {
                if (onProgress) onProgress(decoder.decode(bytes(ptr, len)));
            },
        },
        wasi_snapshot_preview1: {
            /** Uhr: 0 = Wanduhr, sonst monoton; Ergebnis in Nanosekunden. */
            clock_time_get(id: number, _precision: bigint, timePtr: number): number {
                const ms = id === 0 ? Date.now() : now();
                view().setBigUint64(timePtr, BigInt(Math.round(ms * 1e6)), true);
                return WASI_OK;
            },
            /** Zufall für die Hash-Tabellen der Rust-Standardbibliothek (kein Einfluss auf Ergebnisse). */
            random_get(ptr: number, len: number): number {
                const target = bytes(ptr, len);
                const c = (globalThis as { crypto?: { getRandomValues?<T extends ArrayBufferView>(a: T): T } }).crypto;
                for (let off = 0; off < len; off += 65536) {
                    const chunk = new Uint8Array(Math.min(65536, len - off));
                    if (c?.getRandomValues) c.getRandomValues(chunk);
                    else for (let i = 0; i < chunk.length; i++) chunk[i] = Math.floor(Math.random() * 256);
                    target.set(chunk, off);
                }
                return WASI_OK;
            },
            /** Keine Umgebungsvariablen. */
            environ_sizes_get(countPtr: number, sizePtr: number): number {
                const v = view();
                v.setUint32(countPtr, 0, true);
                v.setUint32(sizePtr, 0, true);
                return WASI_OK;
            },
            environ_get(): number {
                return WASI_OK;
            },
            /** Ausgaben des Moduls (stdout/stderr) nur mitschreiben. */
            fd_write(_fd: number, iovsPtr: number, iovsLen: number, writtenPtr: number): number {
                const v = view();
                let total = 0;
                for (let i = 0; i < iovsLen; i++) {
                    const ptr = v.getUint32(iovsPtr + i * 8, true);
                    const len = v.getUint32(iovsPtr + i * 8 + 4, true);
                    if (stderr.length < 4000) stderr += decoder.decode(bytes(ptr, len));
                    total += len;
                }
                view().setUint32(writtenPtr, total, true);
                return WASI_OK;
            },
            proc_exit(code: number): never {
                throw new EngineCrashError(`Modul beendet (Code ${code})`);
            },
        },
    };

    const instance = await WebAssembly.instantiate(module, imports);
    ex = instance.exports as unknown as EngineExports;

    const call = (op: number, input: string, progress?: (msg: string) => void): string => {
        if (dead || !ex) throw new EngineCrashError('Modul nach einem Absturz nicht mehr verwendbar');
        // UTF-8 braucht höchstens 3 Bytes je UTF-16-Einheit.
        const cap = input.length * 3;
        let status: number;
        let out: string;
        stderr = '';
        onProgress = progress;
        try {
            const ptr = ex.hma_alloc(cap);
            // Die Sicht erst NACH hma_alloc anlegen — wächst der Speicher, ist der alte Puffer ungültig.
            const { written } = encoder.encodeInto(input, bytes(ptr, cap));
            try {
                status = ex.hma_call(op, ptr, written);
            } finally {
                ex.hma_free(ptr, cap);
            }
            out = decoder.decode(bytes(ex.hma_out_ptr(), ex.hma_out_len()));
            ex.hma_out_clear();
        } catch (err) {
            dead = true;
            if (err instanceof EngineCrashError) throw err;
            const detail = stderr.trim() || (err instanceof Error ? err.message : String(err));
            throw new EngineCrashError(detail);
        } finally {
            onProgress = undefined;
        }
        if (status !== 0) throw new EngineInputError(out);
        return out;
    };

    const version = JSON.parse(call(ENGINE_OP.version, '')) as { module: string; engine: string };
    return { version, call };
}
