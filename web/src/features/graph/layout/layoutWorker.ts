/**
 * Web Worker für das Layout: nimmt einen `LayoutInput` entgegen, bereitet
 * die Engine-Eingabe vor, lässt die Engine rechnen (`layer-engine` als
 * WebAssembly-Modul `hma_engine.wasm`, HIER im Worker — seit 2026-12-13, davor
 * der Layout-Server) und wandelt das Ergebnis in das `HarrisLayout` um.
 * Rechnung und Umwandlung bleiben damit vom Main Thread fern.
 *
 * Abbruch: der Main Thread beendet den Worker (`terminate`) — damit endet
 * auch die Rechnung.
 */

import '../../../engine/engineSourceVite';

import { runLayoutEngine } from './layoutCore';
import type { LayoutInput, LayoutProgressInfo } from './layoutEngine';
import type { HarrisLayout } from './types';
import { i18n, type Language } from '../../../i18n';

export interface WorkerRequest {
    id: number;
    input: LayoutInput;
    /** UI-Sprache des Haupt-Threads (Hinweise/Fortschritt) — eigene i18n-Instanz im Worker. */
    lang?: Language;
}

export type WorkerResponse =
    | { id: number; progress: LayoutProgressInfo }
    | { id: number; layout: HarrisLayout }
    | { id: number; error: string };

const ctx = self as unknown as {
    postMessage(msg: WorkerResponse): void;
    onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
};

ctx.onmessage = async ev => {
    const { id, input, lang } = ev.data;
    try {
        if (lang && i18n.language !== lang) await i18n.changeLanguage(lang);
        const layout = await runLayoutEngine(input, progress => ctx.postMessage({ id, progress }));
        ctx.postMessage({ id, layout });
    } catch (err) {
        ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
    }
};
