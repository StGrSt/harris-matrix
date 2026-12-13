import { RulesInputError, RULES_OP, type RulesBackend } from '../state/utils/rulesEngine';

/**
 * Gegenstück zu `rules/src/wasm.rs`: macht aus der geladenen WebAssembly-
 * Instanz ein `RulesBackend`. Ohne DOM — läuft im Browser und in Node
 * (Vergleichstest).
 */
interface RulesWasmExports {
    memory: WebAssembly.Memory;
    hma_alloc(len: number): number;
    hma_free(ptr: number, len: number): void;
    hma_call(op: number, ptr: number, len: number): number;
    hma_out_ptr(): number;
    hma_out_len(): number;
}

export function createWasmBackend(instance: WebAssembly.Instance): RulesBackend {
    const ex = instance.exports as unknown as RulesWasmExports;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', { fatal: true });

    const call = (op: number, input: string): string => {
        // UTF-8 braucht höchstens 3 Bytes je UTF-16-Einheit.
        const cap = input.length * 3;
        const ptr = ex.hma_alloc(cap);
        let status: number;
        let out: string;
        try {
            // Die Sicht erst NACH hma_alloc anlegen — wächst der Speicher, ist der alte Puffer ungültig.
            const { written } = encoder.encodeInto(input, new Uint8Array(ex.memory.buffer, ptr, cap));
            status = ex.hma_call(op, ptr, written);
            out = decoder.decode(new Uint8Array(ex.memory.buffer, ex.hma_out_ptr(), ex.hma_out_len()));
        } finally {
            ex.hma_free(ptr, cap);
        }
        if (status !== 0) throw new RulesInputError(out);
        return out;
    };

    return { kind: 'wasm', version: JSON.parse(call(RULES_OP.version, '')) as string, call };
}
