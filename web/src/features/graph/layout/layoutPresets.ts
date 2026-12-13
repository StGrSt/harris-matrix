/**
 * PARAMETER-PRESETS des Graph-Screens (2026-09-14: Presets
 * auswählen und speichern).
 *
 * Ein Preset ist ein vollständiger Satz ENGINE-Parameter (Etappen 1–5 der
 * Library). Die Daten-Schalter `periodBands`/`showUnconnectedSus` gehören
 * bewusst NICHT dazu — sie beschreiben, was gerechnet wird, nicht wie.
 *
 * Eingebaute Presets: „fast", „medium (Standard)" (= DEFAULT_LAYOUT_OPTIONS),
 * „precise" (2026-09-18, s. u.), „schlank
 * und schnell" (Parameter der Library-Demo
 * vom 2026-09-14, Gross2000, 338 s) und „testAufwärts"
 * (2026-09-18). Eigene Presets
 * liegen app-weit in localStorage (`hma-layout-presets`, wie `hma-theme`)
 * — kein Projekt-Datum. Beim Lesen wird gegen die bekannten Schlüssel und
 * Typen bereinigt (unbekannte Schlüssel fallen weg, falsche Typen nehmen
 * den Default).
 *
 * Aus der Demo-Datei nicht übernommen: `mark`/`zgStyle`/`showDum`/`mdots`
 * (reine Demo-Darstellung; das Halo-Design ist unseres).
 */
import { DEFAULT_LAYOUT_OPTIONS, type LayoutOptions } from './layoutEngine';
import { i18n } from '../../../i18n';

export const PRESET_STORAGE_KEY = 'hma-layout-presets';
export const PRESET_NAME_MAX_LEN = 40;

const DATA_KEYS = ['periodBands', 'showUnconnectedSus'] as const;
type DataKey = (typeof DATA_KEYS)[number];

/** Engine-Parameter eines Presets (alle LayoutOptions außer den Daten-Schaltern). */
export type PresetParams = Omit<LayoutOptions, DataKey>;

export interface LayoutPreset {
    /** Kennung (eingebaut: fest, unabhängig von der UI-Sprache). */
    name: string;
    /** Anzeigename in der UI-Sprache (nur eingebaute Presets; sonst `name`). */
    readonly label?: string;
    params: PresetParams;
    /** Eingebaut: nicht überschreibbar, nicht löschbar. */
    builtIn?: boolean;
}

const PARAM_KEYS = (Object.keys(DEFAULT_LAYOUT_OPTIONS) as (keyof LayoutOptions)[])
    .filter((k): k is keyof PresetParams => !(DATA_KEYS as readonly string[]).includes(k));

/** Erlaubte Werte der Auswahl-Parameter (Strings aus localStorage sind untrusted). */
const ENUM_VALUES: Partial<Record<keyof PresetParams, readonly string[]>> = {
    // 'contract' seit 2026-10-26 nicht mehr wählbar — gespeicherte Werte fallen auf den Default.
    // 'off' seit 2026-10-29 kein Panel-Wert mehr: „Zeitgleich im Graph" ist ein
    // Schalter im Zeitgleich-Editor (Store), GraphView setzt 'off' erst in den
    // WIRKSAMEN Optionen (`withGraphFlags`).
    // 'auto' seit 2026-11-09 (Library 4.2.0): Block-Klassen ohne Zeile, gemischte Klassen je eigene Zeile.
    zg: ['cell', 'cellEach', 'auto'],
    lay: ['lp', 'cg', 'ns', 'ilp', 'giv'],
    method: ['none', 'bary', 'med', 'gs', 'gi', 'ex', 'sa', 'cons'],
    methodG: ['auto', 'matrix', 'none', 'bary', 'med', 'gs', 'gi', 'ex', 'sa', 'cons'],
    chainMoves: ['each', 'last'],
    ordBundle: ['off', 'sib', 'par'],
    fine: ['off', 'greedy', 'wide'],
    // Seit 2026-10-29 nur noch Brandes–Köpf bzw. M1 — andere gespeicherte Werte fallen auf den Default.
    xmeth: ['bk'],
    route: ['m1'],
};

/** Engine-Parameter aus den Panel-Optionen herausziehen. */
export function presetParamsOf(o: LayoutOptions): PresetParams {
    const out: Partial<PresetParams> = {};
    for (const k of PARAM_KEYS) (out as Record<string, unknown>)[k] = o[k];
    return out as PresetParams;
}

/** Preset anwenden — Daten-Schalter bleiben, wie sie sind. */
export function applyPreset(o: LayoutOptions, preset: LayoutPreset): LayoutOptions {
    return { ...o, ...preset.params };
}

/** Name des Presets, dessen Parameter EXAKT den aktuellen entsprechen — sonst null. */
export function matchingPresetName(o: LayoutOptions, presets: readonly LayoutPreset[]): string | null {
    const cur = presetParamsOf(o);
    for (const p of presets) {
        if (PARAM_KEYS.every(k => JSON.stringify(p.params[k] ?? null) === JSON.stringify(cur[k] ?? null))) return p.name;
    }
    return null;
}

/*
 * fast · medium · precise (2026-09-18), alle mit Coffman–Graham,
 * Ebenen-Breite 16. Node-Rauchtest (Adapter, 0 Rückfall-Kanten, 0 Engine-
 * Verstöße bei allen drei), Laufzeit / gezeichnete Kreuzungen:
 *   PhasenTest  fast 3,5 s / 134 · medium 4,6 s / 133 · precise 5,7 s / 129
 *   Tune800     fast 9,1 s / 647 · medium 14,7 s / 662 · precise 12,7 s / 673
 *   Gross1000   fast 25,9 s / 3115 · medium 49,1 s / 3194 · precise 55,2 s / 3111
 * „precise" gewinnt damit NICHT überall (Tune800 +2 % Kreuzungen); verworfen:
 * route 'line' für fast (R5 auf PhasenTest), zusätzlich m1Up + xDefRounds 5
 * für precise (Ergebnis identisch, langsamer), wSib/wSibOrd für precise
 * (R13 auf Gross1000).
 */
const FAST_PARAMS: PresetParams = {
    ...presetParamsOf(DEFAULT_LAYOUT_OPTIONS),
    methodG: 'bary', chainMoves: 'last', sweeps: 4,
    fine: 'off', chainPass: false, compact: true,
};
const PRECISE_PARAMS: PresetParams = {
    ...presetParamsOf(DEFAULT_LAYOUT_OPTIONS),
    methodG: 'matrix', sweeps: 10, post: true,
    fine: 'wide', fineCC: true, fineIter: 60, chainPass: true,
};

export const BUILT_IN_PRESETS: readonly LayoutPreset[] = [
    { name: 'fast', builtIn: true, params: FAST_PARAMS },
    { name: 'medium (Standard)', get label() { return i18n.t('layout:preset.medium'); }, builtIn: true, params: presetParamsOf(DEFAULT_LAYOUT_OPTIONS) },
    { name: 'precise', builtIn: true, params: PRECISE_PARAMS },
    {
        name: 'schlank und schnell',
        get label() { return i18n.t('layout:preset.leanFast'); },
        builtIn: true,
        params: {
            zg: 'cell',
            lay: 'ns', layW: 8, layH: 2, layCap: 300000, layK: 4, layRepair: false, cellPack: true, comps: true, compOrder: '',
            method: 'bary', methodG: 'bary', chainMoves: 'each', ordBundle: 'off', sweeps: 6, saSteps: 16000, saT0: 1.2, post: false, wSibOrd: false,
            fine: 'wide', fineBB: false, fineCC: false, fineMir: false, fineSat: true, fineIter: 30, wSib: true,
            xmeth: 'bk', chainPass: false, dummyRoute: true,
            grpLbl: 15, periodLbl: 14, phaseLbl: 8, grpPhaseLbl: 15,
            route: 'm1', bandLbl: 18, bandGap: 6,
            m1Up: true, srcStem: true, tgtStem: true, stemEnd: true, gapClose: true, bandClose: true, frameClear: 6.5, yCompact: false, fanMerge: true, earlyTurn: true, joinAlign: true, srcAlign: true, chainSwap: true, xDefRounds: 3, compact: true, repair: true,
        },
    },
    {
        // 2026-10-21: die empfohlenen Parameter für schnelles Rendering.
        // Satz P3 („Hauptsatz") aus dem Härtetest der Library v3.6.1
        // (befunde/2026-10-20_haertetest/ANALYSE.md, params/P3_cg_last.json),
        // übernommen ohne die bei uns festen Werte (ghostInGroup an, ports/
        // noGhost aus, mark 'arc'). Library-Messung: H3000 105–170 s, H4000
        // 281–316 s, H5000 546–1223 s, RAM ≤ 2,5 GB; Verstöße in 3 von 6
        // Graphen. Rückfall laut Library bei Verstößen: P4 = chainMoves 'each'.
        name: 'große Graphen schnell (P3)',
        get label() { return i18n.t('layout:preset.largeFast'); },
        builtIn: true,
        params: {
            zg: 'cellEach',
            lay: 'cg', layW: 16, layH: 2, layCap: 300000, layK: 10, layRepair: false, cellPack: true, comps: true, compOrder: '',
            method: 'sa', methodG: 'gs', chainMoves: 'last', ordBundle: 'par',
            sweeps: 6, saSteps: 16000, saT0: 1.2, post: true, wSibOrd: false,
            fine: 'greedy', fineBB: true, fineCC: true, fineMir: true, fineSat: true, fineIter: 30, wSib: false,
            xmeth: 'bk', chainPass: true, dummyRoute: true,
            grpLbl: 15, periodLbl: 14, phaseLbl: 8, grpPhaseLbl: 15, bandLbl: 18, bandGap: 6,
            route: 'm1',
            m1Up: true, srcStem: true, tgtStem: true, stemEnd: true, gapClose: true, bandClose: true, frameClear: 6.5, yCompact: true, fanMerge: true, earlyTurn: true, joinAlign: true, srcAlign: true, chainSwap: true,
            xDefRounds: 3, compact: true, repair: true,
        },
    },
    {
        // 2026-09-18 (Parameterliste der Library; `chainPass` fehlte
        // dort → Library-Default aus; `mark` ist bei uns fest 'arc').
        // `repair` seit 2026-10-26 AN (Reparatur-Nachpass standardmäßig
        // immer an, auch in bestehenden Presets; vorher aus). `zg` war
        // 'contract' — seit 2026-10-26 nicht mehr wählbar → 'cellEach'.
        name: 'testAufwärts',
        get label() { return i18n.t('layout:preset.testUpward'); },
        builtIn: true,
        params: {
            zg: 'cellEach',
            lay: 'lp', layW: 8, layH: 2, layCap: 300000, layK: 4, layRepair: false, cellPack: true, comps: true, compOrder: '',
            method: 'bary', methodG: 'matrix', chainMoves: 'each', ordBundle: 'off',
            sweeps: 6, saSteps: 16000, saT0: 1.2, post: false, wSibOrd: false,
            fine: 'greedy', fineBB: true, fineCC: false, fineMir: true, fineSat: true, fineIter: 30, wSib: false,
            xmeth: 'bk', chainPass: false, dummyRoute: true,
            grpLbl: 15, periodLbl: 14, phaseLbl: 8, grpPhaseLbl: 15, bandLbl: 18, bandGap: 6,
            route: 'm1',
            m1Up: true, srcStem: true, tgtStem: true, stemEnd: true, gapClose: true, bandClose: true, frameClear: 6.5, yCompact: false, fanMerge: true, earlyTurn: true, joinAlign: true, srcAlign: true, chainSwap: true,
            xDefRounds: 3, compact: false, repair: true,
        },
    },
    {
        // 2026-11-12: Satz „SNAP" der Library (layer-engine 4.5.0) zum
        // Nachrechnen des Befunds „2× R10 in GenT1_1000" (zg 'cell'). Übernommen
        // 1:1; bei uns fest: ghostInGroup an, ports/noGhost aus, mark 'arc';
        // joinAlign fehlt im Satz → Engine-Default an. ACHTUNG: genau gleich nur
        // mit Engine 4.5.0 und unveränderter Eingabe — der Adapter kollabiert
        // Gleichsetzungen, nimmt transitiv redundante Kanten und ggf. unverbundene
        // SUs heraus.
        name: 'R10Test',
        builtIn: true,
        params: {
            zg: 'auto',
            lay: 'cg', layW: 16, layH: 2, layCap: 300000, layK: 10, layRepair: false, cellPack: true, comps: true, compOrder: '',
            method: 'sa', methodG: 'bary', chainMoves: 'last', ordBundle: 'par',
            sweeps: 6, saSteps: 16000, saT0: 1.2, post: true, wSibOrd: false,
            fine: 'greedy', fineBB: true, fineCC: true, fineMir: true, fineSat: true, fineIter: 30, wSib: true,
            xmeth: 'bk', chainPass: true, dummyRoute: true,
            grpLbl: 15, periodLbl: 14, phaseLbl: 8, grpPhaseLbl: 15, bandLbl: 18, bandGap: 6,
            route: 'm1',
            m1Up: true, srcStem: true, tgtStem: true, stemEnd: true, gapClose: true, bandClose: true, frameClear: 6.5, yCompact: true, fanMerge: true, earlyTurn: true, joinAlign: true, srcAlign: true, chainSwap: true,
            xDefRounds: 3, compact: true, repair: true,
        },
    },
];

/** Anzeigename zu einer Preset-Kennung (eingebaute übersetzt, eigene unverändert). */
export function presetLabel(name: string): string {
    return BUILT_IN_PRESETS.find(p => p.name === name)?.label ?? name;
}

export function isBuiltInPresetName(name: string): boolean {
    const n = name.trim().toLowerCase();
    return BUILT_IN_PRESETS.some(p => p.name.toLowerCase() === n);
}

/**
 * Vollständige Layout-Optionen aus untrusted Daten (localStorage) — wie die
 * Presets, aber MIT Daten-Schaltern. Fehlendes/Falsches nimmt den Default.
 */
export function sanitizeLayoutOptions(raw: unknown): LayoutOptions {
    const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const out = { ...DEFAULT_LAYOUT_OPTIONS } as Record<string, unknown>;
    for (const k of Object.keys(DEFAULT_LAYOUT_OPTIONS) as (keyof LayoutOptions)[]) {
        const v = src[k];
        if (typeof v !== typeof DEFAULT_LAYOUT_OPTIONS[k]) continue;
        if (typeof v === 'number' && !Number.isFinite(v)) continue;
        const allowed = ENUM_VALUES[k as keyof PresetParams];
        if (allowed && !allowed.includes(v as string)) continue;
        out[k] = v;
    }
    // Perioden-Bänder sind seit 2026-10-29 kein Panel-Schalter mehr (Perioden-
    // Editor, Store) — gespeicherte Panel-Optionen tragen immer `true`, den
    // wirksamen Wert setzt `withGraphFlags`.
    out.periodBands = true;
    return out as unknown as LayoutOptions;
}

/**
 * Daten-Schalter aus den Editoren (2026-10-29, wie im Gruppeneditor,
 * nicht mehr im Graph-Screen unter „Daten") auf die Panel-Optionen legen →
 * WIRKSAME Optionen für Engine, Cache-Schlüssel und Snapshot. Die
 * Darstellungsmethode (`zg` cell/cellEach, Band-Stile) bleibt Sache des Panels.
 */
export function withGraphFlags(o: LayoutOptions, flags: { periods: boolean; contemporary: boolean }): LayoutOptions {
    return { ...o, periodBands: flags.periods, zg: flags.contemporary ? (o.zg === 'off' ? DEFAULT_LAYOUT_OPTIONS.zg : o.zg) : 'off' };
}

/** Gegenrichtung für ins Panel übernommene Optionen (aus IndexedDB/Cache): ohne Daten-Schalter-Werte. */
export function toPanelOptions(o: LayoutOptions): LayoutOptions {
    return { ...o, periodBands: true, zg: o.zg === 'off' ? DEFAULT_LAYOUT_OPTIONS.zg : o.zg };
}

/**
 * Gespeicherte Presets aus localStorage bereinigen: nur Objekte mit gültigem
 * Namen (nicht leer, ≤ PRESET_NAME_MAX_LEN, nicht eingebaut, je Name einmal),
 * Parameter nur mit bekannten Schlüsseln und passendem Typ — Fehlendes und
 * Falsches nimmt den Default.
 */
export function sanitizeUserPresets(raw: unknown): LayoutPreset[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: LayoutPreset[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, PRESET_NAME_MAX_LEN) : '';
        if (!name || isBuiltInPresetName(name) || seen.has(name.toLowerCase())) continue;
        const src = (rec.params && typeof rec.params === 'object' ? rec.params : {}) as Record<string, unknown>;
        const params = presetParamsOf(DEFAULT_LAYOUT_OPTIONS) as Record<string, unknown>;
        for (const k of PARAM_KEYS) {
            const v = src[k];
            if (typeof v !== typeof DEFAULT_LAYOUT_OPTIONS[k]) continue;
            if (typeof v === 'number' && !Number.isFinite(v)) continue;
            const allowed = ENUM_VALUES[k];
            if (allowed && !allowed.includes(v as string)) continue;
            params[k] = v;
        }
        seen.add(name.toLowerCase());
        out.push({ name, params: params as unknown as PresetParams });
    }
    return out;
}
