/**
 * Anbindung der Layout-Engine (`layer-engine`, als WebAssembly-Modul
 * `hma_engine.wasm` am Gerät — seit 2026-12-13; vom 2026-10-16 bis dahin
 * rechnete ein Layout-Server).
 *
 * EINZIGER Übergang zwischen den Domain-Daten (SUs, Relationen, Gruppen,
 * Perioden, Gleichsetzungen, Zeitgleichheiten) und der Render-Geometrie
 * (`HarrisLayout`). Der Graph-Screen, der Minigraph und die Import-Vorschau
 * rufen nichts anderes als `computeHarrisLayout`.
 *
 * Die eigentliche Umsetzung steht in layoutCore.ts (Vorbereitung, Aufruf
 * der Engine, Umwandlung); hier wird nur entschieden, ob sie im Web Worker
 * (Browser) oder direkt (Node, Worker nicht startbar) läuft.
 */

import type { LayoutProgressInfo } from './layoutProgress';
import type { HarrisLayout } from './types';
import { getLanguage, i18n } from '../../../i18n';
import { hasEngineSource } from '../../../engine/localEngine';

export { LAYOUT_ABORTED } from './layoutErrors';
import { LAYOUT_ABORTED } from './layoutErrors';

// LayoutOptions, DEFAULT_LAYOUT_OPTIONS und LayoutInput stehen seit 2026-11-01
// in layoutOptions.ts (ohne import.meta — die Android-App lädt sie direkt).
export { DEFAULT_LAYOUT_OPTIONS } from './layoutOptions';
export type { LayoutInput, LayoutOptions } from './layoutOptions';
import type { LayoutInput } from './layoutOptions';

// Phasen + Fortschritts-Info: layoutProgress.ts (DOM-frei, auch im Worker).
export { LAYOUT_STAGE_LABEL, LAYOUT_STAGES, type LayoutProgressInfo, type LayoutStage } from './layoutProgress';

/** Meldet Phase + Teilschritt des laufenden Layouts (Fortschritts-Anzeige). */
export type LayoutProgressCallback = (p: LayoutProgressInfo) => void;

type WorkerCtor = () => Worker;
let workerCtorPromise: Promise<WorkerCtor | null> | null = null;

/**
 * Worker-Konstruktor lazy laden. Vite löst `new URL('./layoutWorker.ts',
 * import.meta.url)` im Build zu einem eigenen Chunk auf. Scheitert das
 * Starten (kein Worker-Global, Import-Fehler), läuft die Engine auf dem
 * Main Thread — gleiches Ergebnis, nur blockierend.
 */
function getWorkerCtor(): Promise<WorkerCtor | null> {
    workerCtorPromise ??= (async () => {
        if (typeof Worker === 'undefined') return null;
        try {
            // GENAU diese Schreibweise (2026-11-18, UX Punkt 7 „nichts friert
            // ein“): nur `new Worker(new URL(…), { type: 'module' })` in EINEM
            // Ausdruck erkennt Vite im Produktions-Build als
            // Worker-Chunk. Die frühere Klasse mit URL in einer Variablen wurde
            // als rohe .ts-Datei inliniert — der Worker lud nicht, die Umrechnung
            // lief auf dem Main Thread (Befund 2026-09-16).
            return () => new Worker(new URL('./layoutWorker.ts', import.meta.url), { type: 'module' });
        } catch {
            return null;
        }
    })();
    return workerCtorPromise;
}

async function runOnMainThread(input: LayoutInput, onProgress?: LayoutProgressCallback, signal?: AbortSignal): Promise<HarrisLayout> {
    // Im Worker meldet `layoutWorker.ts` die Quelle des Engine-Moduls an; hier
    // (Rückfall im Browser) fehlt sie noch. Node-Skripte melden sie selbst an.
    if (!hasEngineSource()) await import('../../../engine/engineSourceVite');
    const { runLayoutEngine } = await import('./layoutCore');
    return runLayoutEngine(input, onProgress, { signal });
}

function runInWorker(
    Ctor: WorkerCtor,
    input: LayoutInput,
    onProgress?: LayoutProgressCallback,
    signal?: AbortSignal,
): Promise<HarrisLayout> {
    return new Promise<HarrisLayout>((resolve, reject) => {
        if (signal?.aborted) { reject(new Error(LAYOUT_ABORTED)); return; }
        const worker = Ctor();
        const id = 1;
        let settled = false;
        const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            worker.terminate();
            fn();
        };
        // Abbruch (neuerer Lauf, 2026-09-05): Worker sofort beenden —
        // die Engine rechnet in ihm, mit dem Worker endet der Lauf.
        const onAbort = () => finish(() => reject(new Error(LAYOUT_ABORTED)));
        signal?.addEventListener('abort', onAbort);
        worker.onerror = ev => finish(() => reject(new Error(`Layout-Worker: ${ev.message || i18n.t('layout:worker.loadFailed')}`)));
        worker.onmessage = (ev: MessageEvent<{ id: number; progress?: LayoutProgressInfo; layout?: HarrisLayout; error?: string }>) => {
            const d = ev.data;
            if (d.id !== id) return;
            if (d.progress) { onProgress?.(d.progress); return; }
            if (d.error !== undefined) { finish(() => reject(new Error(d.error))); return; }
            if (d.layout) finish(() => resolve(d.layout!));
        };
        worker.postMessage({ id, input, lang: getLanguage() });
    });
}

/**
 * Berechnet das komplette Layout. Asynchron (Worker); `onProgress` meldet
 * Phase + Teilschritt (je Engine-Meldung, ungedrosselt — der Empfänger
 * bündelt). `signal` bricht ab (Worker wird beendet, Promise weist mit
 * `LAYOUT_ABORTED` zurück); der Main-Thread-Rückfall rechnet synchron und ist
 * NICHT abbrechbar. Die Library-Version, mit der gerechnet wurde, trägt das
 * Engine-Modul ein (`engine.libraryVersion`).
 */
export async function computeHarrisLayout(
    input: LayoutInput,
    onProgress?: LayoutProgressCallback,
    signal?: AbortSignal,
): Promise<HarrisLayout> {
    return computeLayoutRaw(input, onProgress, signal);
}

async function computeLayoutRaw(
    input: LayoutInput,
    onProgress?: LayoutProgressCallback,
    signal?: AbortSignal,
): Promise<HarrisLayout> {
    const Ctor = await getWorkerCtor();
    if (signal?.aborted) throw new Error(LAYOUT_ABORTED);
    if (!Ctor) return runOnMainThread(input, onProgress, signal);
    try {
        return await runInWorker(Ctor, input, onProgress, signal);
    } catch (err) {
        // Worker-Infrastruktur kaputt (nicht: Engine-Fehler) → Main Thread.
        if (err instanceof Error && err.message.startsWith('Layout-Worker:')) {
            return runOnMainThread(input, onProgress, signal);
        }
        throw err;
    }
}
