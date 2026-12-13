/**
 * Fortschritt eines Layout-Laufs (2026-09-15: Statusmeldungen der
 * Library im Lade-Dialog, ohne zu viel über die Pipeline zu verraten).
 *
 * Die Engine meldet über `PipelineParams.log` ihre stufen-internen Schritte
 * (Sortier-Sweeps, Fein-Iterationen, BK-Läufe, Routing-Schritte). Die
 * Etappen-Banner der Pipeline selbst („Ordnung …", „Regelprüfung …") gehen
 * NUR mit `verbose` auf die Konsole und ersetzen dann `log` — darum wird die
 * Phase hier aus den Schritt-Meldungen ABGELEITET (`classifyEngineLog`).
 * Etappen ohne Meldungen (Modell/Hülle/Raster, Regelprüfung, Routing
 * poly/ortho/spline, x-Koordinaten außer 'bk') bleiben in der zuletzt
 * erkannten Phase; die Anzeige hakt sie ab, sobald eine spätere beginnt.
 *
 * DOM-frei: läuft im Worker und in Node.
 */

import { i18n } from '../../../i18n';

/** Phasen in Laufreihenfolge. */
export type LayoutStage = 'prepare' | 'layers' | 'order' | 'fine' | 'xcoords' | 'route' | 'convert';

export const LAYOUT_STAGES: readonly LayoutStage[] = ['prepare', 'layers', 'order', 'fine', 'xcoords', 'route', 'convert'];

// Getter: Text in der AKTUELLEN Sprache (i18n), nicht der Startsprache.
export const LAYOUT_STAGE_LABEL: Record<LayoutStage, string> = {
    get prepare() { return i18n.t('layout:stage.prepare'); },
    get layers() { return i18n.t('layout:stage.layers'); },
    get order() { return i18n.t('layout:stage.order'); },
    get fine() { return i18n.t('layout:stage.fine'); },
    get xcoords() { return i18n.t('layout:stage.xcoords'); },
    get route() { return i18n.t('layout:stage.route'); },
    get convert() { return i18n.t('layout:stage.convert'); },
};

export interface LayoutProgressInfo {
    stage: LayoutStage;
    /** Teilschritt in Worten (aus der Engine-Meldung abgeleitet). */
    detail?: string;
    /** Zähler „i von n", wenn die Engine einen nennt. */
    step?: { i: number; n: number };
    /**
     * Äußerer Zähler der MONTAGE (2026-10-26; „1/4, dann 1/2, dann 2/4"
     * war nicht lesbar): die Engine meldet „Montage-Runde i/4"
     * und darin „Präzedenz-Sweep i/n" — beides landete im selben Zähler.
     * Jetzt `round` = Runde, `step` = Sweep innerhalb der Runde.
     */
    round?: { i: number; n: number };
}

type Detail =
    | 'assembly' | 'acrossFrames' | 'withinFrames' | 'pass' | 'balanceWidth' | 'corridors'
    | 'junctions' | 'bundleFlows' | 'markCrossings' | 'finish' | 'compaction' | 'repair';

/** `detail` = Schlüssel in `layout:progressDetail` (übersetzt beim Klassifizieren). */
interface Rule { re: RegExp; stage: LayoutStage; detail?: Detail }

/** Reihenfolge zählt — die erste passende Regel gewinnt. */
const RULES: readonly Rule[] = [
    // Etappe 2 — Ordnung (src/ordering.js)
    { re: /Phase global fertig/, stage: 'order', detail: 'assembly' },
    { re: /Phase lokal fertig/, stage: 'order', detail: 'acrossFrames' },
    { re: /Phase lokal/, stage: 'order', detail: 'withinFrames' },
    { re: /Montage-Runde|Präzedenz-Sweep/, stage: 'order', detail: 'assembly' },
    { re: /Sortier-Sweep .*\(loc\)/, stage: 'order', detail: 'withinFrames' },
    { re: /Sortier-Sweep|Matrix-Sweep/, stage: 'order', detail: 'acrossFrames' },
    // Etappe 3 — Feinordnung (src/refine.js)
    { re: /Fein-Iteration/, stage: 'fine', detail: 'pass' },
    // Etappe 4 — x-Koordinaten (src/xcoordsBK.js)
    { re: /BK-Lauf/, stage: 'xcoords', detail: 'pass' },
    { re: /Splitting|haltlose Rand-Blöcke/, stage: 'xcoords', detail: 'balanceWidth' },
    // Etappe 5 — Routing (src/routingOrtho.js, routingCompact.js, routingRepair.js)
    { re: /Korridor-Glättung/, stage: 'route', detail: 'corridors' },
    { re: /Segmente: .*M1-Einmündungen/, stage: 'route', detail: 'junctions' },
    { re: /M1-Einmündungen: .*Fluss-Bildung|Früh-Abbiegen/, stage: 'route', detail: 'bundleFlows' },
    { re: /Fluss-Bildung: .*Kreuzungen/, stage: 'route', detail: 'markCrossings' },
    { re: /Routing-Lauf fertig/, stage: 'route', detail: 'finish' },
    { re: /Kompaktierung/, stage: 'route', detail: 'compaction' },
    { re: /Reparatur/, stage: 'route', detail: 'repair' },
];

/**
 * Engine-Meldung → Phase + Teilschritt; `null` für unbekannte Meldungen
 * (die Anzeige bleibt dann beim letzten Stand).
 */
export function classifyEngineLog(msg: string): LayoutProgressInfo | null {
    const rule = RULES.find(r => r.re.test(msg));
    if (!rule) return null;
    const info: LayoutProgressInfo = { stage: rule.stage };
    if (rule.detail) info.detail = i18n.t(`layout:progressDetail.${rule.detail}`);
    const m = /(\d+)\/(\d+)/.exec(msg);
    if (m) {
        const counter = { i: Number(m[1]), n: Number(m[2]) };
        if (/Montage-Runde/.test(msg)) info.round = counter;
        else info.step = counter;
    }
    return info;
}

/**
 * Klassifizierer MIT Gedächtnis für einen Lauf: hält die Montage-Runde über
 * die Sweep-Meldungen derselben Runde („Montage-Runde 2/4 … Präzedenz-Sweep
 * 1/2") und setzt sie beim Wechsel von Phase/Teilschritt zurück.
 */
export function createEngineLogClassifier(): (msg: string) => LayoutProgressInfo | null {
    let round: { i: number; n: number } | undefined;
    let roundKey = '';
    return msg => {
        const info = classifyEngineLog(msg);
        if (!info) return null;
        const key = `${info.stage}|${info.detail ?? ''}`;
        if (key !== roundKey) { round = undefined; roundKey = key; }
        if (info.round) round = info.round;
        else if (round) info.round = round;
        return info;
    };
}

/** Anteil 0…1 am Gesamtlauf (Phase + Zähler innerhalb der Phase). */
export function stageFraction(p: LayoutProgressInfo): number {
    const idx = LAYOUT_STAGES.indexOf(p.stage);
    const inStep = p.step && p.step.n > 0 ? Math.min(1, p.step.i / p.step.n) : undefined;
    const within = p.round && p.round.n > 0
        ? Math.min(1, (p.round.i - 1 + (inStep ?? 0.5)) / p.round.n)
        : (inStep ?? 0.3);
    return (idx + within) / LAYOUT_STAGES.length;
}

/** Zähler-Text: „Runde 2/4 · Sweep 1/2", sonst „2/4", sonst leer. */
export function describeCounter(p: LayoutProgressInfo): string {
    if (p.round) {
        let s = i18n.t('layout:progressCounter.round', { i: p.round.i, n: p.round.n });
        if (p.step) s += ` · ${i18n.t('layout:progressCounter.sweep', { i: p.step.i, n: p.step.n })}`;
        return s;
    }
    return p.step ? `${p.step.i}/${p.step.n}` : '';
}

/** „Knoten ordnen — Montage · Runde 2/4 · Sweep 1/2" */
export function describeProgress(p: LayoutProgressInfo): string {
    let s = LAYOUT_STAGE_LABEL[p.stage];
    if (p.detail) s += ` — ${p.detail}`;
    const c = describeCounter(p);
    if (c) s += p.round ? ` · ${c}` : ` ${c}`;
    return s;
}

/** Phasendauern (ms) aus den Startzeitpunkten der erreichten Phasen. */
export function stageDurations(
    stageStart: Partial<Record<LayoutStage, number>>,
    totalMs: number,
): Partial<Record<LayoutStage, number>> {
    const reached = LAYOUT_STAGES.filter(s => stageStart[s] !== undefined);
    const out: Partial<Record<LayoutStage, number>> = {};
    reached.forEach((s, i) => {
        const next = i + 1 < reached.length ? stageStart[reached[i + 1]]! : totalMs;
        out[s] = Math.max(0, next - stageStart[s]!);
    });
    return out;
}

/**
 * Restdauer (ms) aus den Phasendauern eines früheren Laufs: bereits
 * durchlaufene Phasen liefern einen Skalierungsfaktor (dieser Lauf vs.
 * Referenz), damit ein größerer/kleinerer Graph mit denselben Parametern
 * nicht die alten Zeiten nachbetet. `null` ohne Referenz oder ohne Phase.
 */
export function estimateRemainingMs(
    reference: Partial<Record<LayoutStage, number>> | null,
    stageStart: Partial<Record<LayoutStage, number>>,
    current: LayoutStage | null,
    elapsedMs: number,
): number | null {
    if (!reference || !current) return null;
    const idx = LAYOUT_STAGES.indexOf(current);
    const curStart = stageStart[current] ?? elapsedMs;
    let refDone = 0;
    for (let i = 0; i < idx; i++) refDone += reference[LAYOUT_STAGES[i]] ?? 0;
    // Faktor erst, wenn genug Referenzzeit vergangen ist (sonst Rauschen).
    const factor = refDone >= 300 ? curStart / refDone : 1;
    let rest = Math.max(0, (reference[current] ?? 0) * factor - (elapsedMs - curStart));
    for (let i = idx + 1; i < LAYOUT_STAGES.length; i++) rest += (reference[LAYOUT_STAGES[i]] ?? 0) * factor;
    return rest;
}
