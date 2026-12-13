/**
 * Prüfbericht asynchron holen (Vite-Module-Worker `auditWorker.ts`, Rückfall
 * Main Thread) — Gegenstück zu `computeHarrisLayout` in layoutEngine.ts. Die
 * Prüfregeln rechnet das Engine-Modul im Worker (`hma_engine.wasm`, seit
 * 2026-12-13). `signal` bricht ab (Worker beendet, Promise weist mit
 * `AUDIT_ABORTED` zurück).
 */

import type { AuditReport } from './layoutAudit';
import type { AuditWorkerArgs, AuditWorkerRequest, AuditWorkerResponse } from './auditWorker';
import { AUDIT_ABORTED, requestAudit } from './auditWire';
import { getLanguage } from '../../../i18n';
import { hasEngineSource } from '../../../engine/localEngine';

export type { AuditWorkerArgs };
export { AUDIT_ABORTED };

/** Der Worker selbst ließ sich nicht laden (nicht: die Prüfung schlug fehl). */
class WorkerLoadError extends Error {}

/**
 * Worker starten. GENAU diese Schreibweise — `new Worker(new URL(…,
 * import.meta.url), { type: 'module' })` in EINEM Ausdruck — erkennt Vite
 * statisch und baut den Worker als eigenen Chunk. Wird die URL vorher in
 * eine Variable gelegt oder in einer Klasse gekapselt, inliniert der Build
 * die ROHE .ts-Datei als `data:video/mp2t`-URL (Befund 2026-09-16 am
 * Produktions-Build): der Worker lädt nicht, alles läuft im Rückfall auf
 * dem Main Thread. Im Dev-Server fällt das nicht auf.
 */
function createWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    try {
        return new Worker(new URL('./auditWorker.ts', import.meta.url), { type: 'module' });
    } catch {
        return null;
    }
}

function runInWorker(worker: Worker, args: AuditWorkerArgs, signal?: AbortSignal): Promise<AuditReport> {
    return new Promise<AuditReport>((resolve, reject) => {
        if (signal?.aborted) { worker.terminate(); reject(new Error(AUDIT_ABORTED)); return; }
        const id = 1;
        let settled = false;
        const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            // Die Regeln rechnen im Worker — mit ihm endet auch die Prüfung.
            worker.terminate();
            fn();
        };
        const onAbort = () => finish(() => reject(new Error(AUDIT_ABORTED)));
        signal?.addEventListener('abort', onAbort);
        worker.onerror = ev => finish(() => reject(new WorkerLoadError(ev.message)));
        worker.onmessage = (ev: MessageEvent<AuditWorkerResponse>) => {
            const d = ev.data;
            if (d.id !== id) return;
            if ('error' in d) { finish(() => reject(new Error(d.error))); return; }
            finish(() => resolve(d.report));
        };
        const req: AuditWorkerRequest = { id, args, lang: getLanguage() };
        worker.postMessage(req);
    });
}

/** Prüfbericht zu einem Layout + seinen Daten, asynchron. */
export async function computeAuditReport(args: AuditWorkerArgs, signal?: AbortSignal): Promise<AuditReport> {
    const worker = createWorker();
    if (worker) {
        try {
            return await runInWorker(worker, args, signal);
        } catch (err) {
            // Nur wenn der Worker nicht laden konnte, hier am Main Thread rechnen.
            if (!(err instanceof WorkerLoadError)) throw err;
        }
    }
    // Node-Skripte melden die Quelle des Engine-Moduls selbst an; im Browser fehlt sie hier noch.
    if (!hasEngineSource()) await import('../../../engine/engineSourceVite');
    return requestAudit(args, signal);
}
