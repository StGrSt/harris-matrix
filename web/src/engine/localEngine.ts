/**
 * Die Layout-Engine am Gerät (seit 2026-12-13; vorher rechnete der Layout-
 * Server, `backendClient.ts`). Layout und Prüfbericht laufen im WebAssembly-
 * Modul `hma_engine.wasm` (`engine/`: Engine `layer-engine` + Prüfregeln) — die
 * App braucht dafür kein Netz.
 *
 * DOM-frei und ohne `import.meta`: WOHER das Modul kommt, meldet die Umgebung
 * über `registerEngineSource` an — der Browser in `engineSourceVite.ts`
 * (Datei neben dem Bundle), Node-Skripte aus dem Dateisystem
 * (`scripts/lib/engineNode.mts`).
 *
 * Fehler kommen als `EngineError` mit `kind`; die lesbaren Meldungen baut der
 * Aufrufer (layoutCore.ts, auditWire.ts — i18n).
 */

import type { EngineConstants, EngineProblem, EngineResult, HmaProject, PipelineParams } from '../features/graph/layout/engine/layerEngineTypes';
import { ENGINE_OP, EngineCrashError, EngineInputError, instantiateEngine, type EngineInstance } from './engineWasm';

export type EngineErrorKind =
    /** Das Modul ließ sich nicht laden (Datei fehlt, WebAssembly nicht verfügbar). */
    | 'load'
    /** `validate_project` meldet fatale Befunde (`problems`). */
    | 'rejected'
    /** Engine: Zyklus (`{fatal}`). */
    | 'fatal'
    /** Engine: `{error}`, abgelehnte Eingabe oder Absturz des Moduls. */
    | 'engine';

export class EngineError extends Error {
    readonly kind: EngineErrorKind;
    readonly problems?: EngineProblem[];

    constructor(kind: EngineErrorKind, message: string, problems?: EngineProblem[]) {
        super(message);
        this.name = 'EngineError';
        this.kind = kind;
        this.problems = problems;
    }
}

type EngineSource = () => Promise<WebAssembly.Module>;

let source: EngineSource | null = null;
let instance: Promise<EngineInstance> | null = null;

/** Meldet an, woher das übersetzte Modul kommt. Ein späterer Aufruf ersetzt den früheren. */
export function registerEngineSource(load: EngineSource): void {
    source = load;
    instance = null;
}

export function hasEngineSource(): boolean {
    return source !== null;
}

/** Die Instanz dieses Threads (Worker bzw. Main Thread); nach einem Absturz entsteht eine neue. */
function getEngine(): Promise<EngineInstance> {
    if (!source) return Promise.reject(new EngineError('load', 'no engine source registered'));
    const load = source;
    instance ??= (async () => {
        try {
            return await instantiateEngine(await load());
        } catch (err) {
            instance = null;
            throw new EngineError('load', err instanceof Error ? err.message : String(err));
        }
    })();
    return instance;
}

async function callEngine(op: number, input: string, onProgress?: (msg: string) => void): Promise<string> {
    const engine = await getEngine();
    try {
        return engine.call(op, input, onProgress);
    } catch (err) {
        if (err instanceof EngineCrashError) instance = null;
        if (err instanceof EngineCrashError || err instanceof EngineInputError) throw new EngineError('engine', err.message);
        throw err;
    }
}

/** Versionen des Moduls und der eingebundenen Engine. */
export async function engineVersion(): Promise<{ module: string; engine: string }> {
    return (await getEngine()).version;
}

/** Geometrie-Konstanten der eingebundenen Engine. */
export async function engineConstants(): Promise<EngineConstants> {
    return JSON.parse(await callEngine(ENGINE_OP.constants, '')) as EngineConstants;
}

export interface LocalRunResult {
    R: EngineResult;
    engineVersion: string | null;
    /** Befunde der Schwere dropped/note — die Engine hat ohne diese Elemente gerechnet. */
    warnings: EngineProblem[];
}

interface LayoutAnswer {
    engine?: string;
    warnings?: EngineProblem[];
    result?: EngineResult & { error?: string };
    rejected?: { problems?: EngineProblem[]; warnings?: EngineProblem[] };
}

/**
 * Ein kompletter Layout-Lauf. Synchron im aufrufenden Thread — darum läuft er
 * im Web Worker; abgebrochen wird, indem der Worker beendet wird. `onLog`
 * bekommt jede Fortschrittsmeldung der Engine. Wirft `EngineError`.
 */
export async function runLayoutLocal(project: HmaProject, params: PipelineParams, onLog?: (msg: string) => void): Promise<LocalRunResult> {
    const answer = JSON.parse(await callEngine(ENGINE_OP.layout, JSON.stringify({ project, params }), onLog)) as LayoutAnswer;
    if (answer.rejected) throw new EngineError('rejected', 'project rejected', answer.rejected.problems ?? []);
    const R = answer.result;
    if (!R) throw new EngineError('engine', 'no result');
    if (R.fatal) throw new EngineError('fatal', R.fatal);
    if (R.error) throw new EngineError('engine', R.error);
    return { R, engineVersion: answer.engine ?? null, warnings: answer.warnings ?? [] };
}

/** Prüfbericht eines Layouts (Regeln: `engine/src/audit.rs`). Anfrage und Antwort übersetzt `layout/auditWire.ts`. */
export async function runAuditLocal<T>(request: unknown): Promise<T> {
    return JSON.parse(await callEngine(ENGINE_OP.audit, JSON.stringify(request))) as T;
}
