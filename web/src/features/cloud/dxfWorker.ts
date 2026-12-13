import { readDxfBytes } from './dxfRead';

/**
 * DXF lesen im Worker (2026-11-12; das DXF-Laden ruckelte bzw. hing
 * manchmal) — große Dateien blockierten den Main Thread. Gestartet von
 * `dxfReadAsync.ts`.
 */
self.onmessage = (e: MessageEvent<ArrayBuffer>) => {
    try {
        const result = readDxfBytes(new Uint8Array(e.data));
        self.postMessage({ ok: true, result });
    } catch (err) {
        self.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
    }
};
