/**
 * Darstellungs-Optionen des Graph-Screens.
 *
 * Alles hier wirkt NUR im SVG-Renderer — kein Wert geht in die Layout-Engine,
 * ein Umschalten kostet kein Re-Layout. Die layout-relevanten Eingaben
 * stehen getrennt in `LayoutOptions` (layoutEngine.ts).
 */

export interface RenderConfig {
    /** Pfeilspitzen an den Ziel-Enden zeichnen. */
    showArrowheads: boolean;
    /** Kleiner Punkt am Schnittpunkt Kante/Knotenrand (Anschluss-Ports). */
    showPortDots: boolean;
    /**
     * Darstellung von Kanten-Kreuzungen (Position, hüpfende Kante und
     * Bogen-Breite liefert die Layout-Engine; das Bogen-Design ist unseres):
     *   'ARCS' → Hop-Bogen der kreuzenden Kante (Default)
     *   'GAPS' → kleine Unterbrechung der kreuzenden Kante
     *   'NONE' → Kreuzungen unmarkiert
     */
    crossingStyle: 'ARCS' | 'GAPS' | 'NONE';
    /**
     * Perioden-/Phasen-Bänder: 'FILL' (flächig eingefärbt) | 'OUTLINE'
     * (nur Rahmen in der Perioden-Farbe, Phasen gestrichelt).
     */
    periodBandStyle: 'FILL' | 'OUTLINE';
    /**
     * Zeitgleich-Klassen in EXKLUSIVER/EIGENER ZEILE (Engine zg 'cell'/'cellEach', ein
     * Verbinder je Klasse; Geometrie in `layout/contemporaryDraw.ts`,
     * Vorbilder = die drei Stile der Library-Demo):
     *   'HALO'   → gefüllte Kapsel mit Strichlinie um die ganze Zeile
     *   'DOUBLE' → Doppelstrich „=" durch die Zeile mit Endkappen
     *   'BEADS'  → Perlenschnur: Punktkette mit Perlen an den Box-Rändern
     * Die kurzen Stege bei zg 'contract' sind davon unabhängig.
     */
    contemporaryStyle: 'HALO' | 'DOUBLE' | 'BEADS';
    /**
     * Grauwert der Kanten (Strich + Pfeilspitze), 0–100 (2026-09-18):
     * 50 = bisherige Farbe (Mantine „dimmed"), darunter heller Richtung
     * Hintergrund, darüber dunkler Richtung Textfarbe. Nur Graph-Screen.
     */
    edgeTone: number;
    /** Virtuelle Gruppen als sehr blassen Rahmen zeichnen (2026-11-06); aus = nur Anordnung. */
    showVirtualFrames: boolean;
}

/** CSS-Farbe der Kanten zum Grauwert `edgeTone` (s. RenderConfig). */
export function edgeStrokeColor(tone: number): string {
    const t = Math.max(0, Math.min(100, tone));
    if (t === 50) return 'var(--mantine-color-dimmed)';
    return t < 50
        ? `color-mix(in srgb, var(--mantine-color-dimmed) ${t * 2}%, var(--mantine-color-body))`
        : `color-mix(in srgb, var(--mantine-color-text) ${(t - 50) * 2}%, var(--mantine-color-dimmed))`;
}

/**
 * Wie `edgeStrokeColor`, aber als feste Hex-Farbe für hellen Grund —
 * für SVGs ohne Mantine-Variablen (Graph-Bild in GraphView, 2026-09-19).
 */
export function edgeStrokeHex(tone: number): string {
    const t = Math.max(0, Math.min(100, tone));
    const mix = (a: string, b: string, wa: number) => {
        const ca = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16));
        const cb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
        return '#' + ca.map((v, i) => Math.round(v * wa + cb[i] * (1 - wa)).toString(16).padStart(2, '0')).join('');
    };
    const DIMMED = '#868e96', BODY = '#ffffff', TEXT = '#212529';
    return t <= 50 ? mix(DIMMED, BODY, t / 50) : mix(TEXT, DIMMED, (t - 50) / 50);
}

/**
 * Deckung der flächigen Perioden-/Phasen-Bänder je Schachtelungstiefe
 * (GraphView + svgWriter). Im HELLEN Schema brauchen die Pastellfarben
 * deutlich mehr Deckung als im dunklen: mit 0,06 war das Perioden-Band auf
 * Weiß praktisch unsichtbar, nur die Phasen (0,11) lasen sich als Fläche
 * (2026-09-15). Jede Stufe färbt etwas kräftiger.
 */
export function bandFillOpacity(depth: number, scheme: 'light' | 'dark'): number {
    const d = Math.min(depth, 3);
    return scheme === 'dark' ? 0.06 + 0.05 * d : 0.14 + 0.06 * d;
}

// Die AKTUELLE Darstellung des Graph-Screens als Modul-Singleton: überlebt
// den Unmount (Tab-Wechsel) und ist für den Minigraph lesbar, ohne dass
// NeighborhoodModal aus GraphView importieren müsste (Zyklus).
let current: RenderConfig | null = null;
export function getCurrentRenderConfig(): RenderConfig {
    return current ?? DEFAULT_RENDER_CONFIG;
}
export function setCurrentRenderConfig(c: RenderConfig): void {
    current = c;
}

export const DEFAULT_RENDER_CONFIG: RenderConfig = {
    showArrowheads: true,
    showPortDots: false,
    crossingStyle: 'ARCS',
    periodBandStyle: 'FILL',
    contemporaryStyle: 'HALO',
    edgeTone: 50,
    showVirtualFrames: true,
};
