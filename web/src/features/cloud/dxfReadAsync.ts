import { DxfReadError, readDxfBytes, type DxfImport } from './dxfRead';

/**
 * DXF im Worker lesen (2026-11-12); ohne Worker-Unterstützung auf dem Main
 * Thread. Die Bytes werden an den Worker ÜBERTRAGEN (danach im Aufrufer leer).
 * Worker-Ausdruck in EINER Zeile, sonst erkennt Vite ihn im Build nicht.
 */
export function readDxfBytesAsync(bytes: Uint8Array): Promise<DxfImport> {
    if (typeof Worker === 'undefined') return Promise.resolve().then(() => readDxfBytes(bytes));
    return new Promise((resolve, reject) => {
        let worker: Worker;
        try {
            worker = new Worker(new URL('./dxfWorker.ts', import.meta.url), { type: 'module' });
        } catch {
            resolve(readDxfBytes(bytes));
            return;
        }
        worker.onmessage = (e: MessageEvent<{ ok: true; result: DxfImport } | { ok: false; message: string }>) => {
            worker.terminate();
            if (e.data.ok) resolve(e.data.result); else reject(new DxfReadError(e.data.message));
        };
        worker.onerror = e => {
            worker.terminate();
            reject(new Error(e.message || 'DXF-Worker fehlgeschlagen'));
        };
        const buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
        worker.postMessage(buf, [buf as ArrayBuffer]);
    });
}
