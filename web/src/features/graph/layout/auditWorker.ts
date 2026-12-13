/**
 * Web Worker für den PRÜFBERICHT: baut aus Layout + Daten die Eingabe
 * (`buildAuditInput`), lässt das Engine-Modul die Regeln rechnen
 * (`hma_engine.wasm`, `engine/src/audit.rs` — seit 2026-12-13 hier im Worker,
 * vom 2026-12-09 bis dahin auf dem Server) und setzt aus der Antwort den
 * `AuditReport` in der Oberflächensprache zusammen.
 *
 * Abbruch: der Main Thread beendet den Worker.
 */

import '../../../engine/engineSourceVite';

import type { AuditReport } from './layoutAudit';
import { requestAudit, type AuditArgs } from './auditWire';
import { i18n, type Language } from '../../../i18n';

export type AuditWorkerArgs = AuditArgs;

export type AuditWorkerRequest =
    | {
        id: number;
        args: AuditWorkerArgs;
        /** UI-Sprache des Haupt-Threads — der Worker hat eine eigene i18n-Instanz. */
        lang?: Language;
    }
    | { id: number; abort: true };

export type AuditWorkerResponse =
    | { id: number; report: AuditReport }
    | { id: number; error: string };

const ctx = self as unknown as {
    postMessage(msg: AuditWorkerResponse): void;
    onmessage: ((ev: MessageEvent<AuditWorkerRequest>) => void) | null;
};

const running = new Map<number, AbortController>();

ctx.onmessage = async ev => {
    const msg = ev.data;
    if ('abort' in msg) { running.get(msg.id)?.abort(); return; }
    const { id, args, lang } = msg;
    const ctrl = new AbortController();
    running.set(id, ctrl);
    try {
        if (lang && i18n.language !== lang) await i18n.changeLanguage(lang);
        ctx.postMessage({ id, report: await requestAudit(args, ctrl.signal) });
    } catch (err) {
        ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
    } finally {
        running.delete(id);
    }
};
