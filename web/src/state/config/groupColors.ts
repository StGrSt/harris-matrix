/** Farbpalette für Gruppen und Perioden */
export const GROUP_COLORS = [
    '#e74c3c', // Rot
    '#3498db', // Blau
    '#2ecc71', // Grün
    '#f39c12', // Orange
    '#9b59b6', // Lila
    '#1abc9c', // Türkis
    '#e67e22', // Dunkelorange
    '#795548', // Braun
];

/** Gibt eine Farbe aus der Palette zurück (zyklisch nach Index) */
export function pickColor(index: number): string {
    return GROUP_COLORS[index % GROUP_COLORS.length];
}

/**
 * Gültige Hex-Farbe (#abc oder #aabbcc)? Freie RGB-Eingaben (ColorInput)
 * laufen hier durch, bevor sie in den Store gehen — colorWithOpacity und
 * SVG-Füllungen erwarten Hex.
 */
export function isHexColor(value: string): boolean {
    return /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(value);
}

/** Hex-Farbe + Transparenz für SVG-Hintergrundfüllungen */
export function colorWithOpacity(hex: string, opacity: number): string {
    // Expand shorthand (#abc → #aabbcc)
    let h = hex;
    if (/^#[0-9a-fA-F]{3}$/.test(h)) {
        h = `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`;
    }
    const alpha = Math.round(opacity * 255).toString(16).padStart(2, '0');
    return `${h}${alpha}`;
}

// ── Knoten-Füllung und Schriftfarbe (2026-10-02: die Zahl im
// Knoten muss gut lesbar sein — von Weiß und Schwarz die Farbe mit dem
// höheren Kontrast) ────────────────────────────────────────────────────────

/** Anteil der Typfarbe in der Knoten-Füllung (Rest Weiß). */
export const NODE_TINT = 0.4;
/** Dunkle bzw. helle Schrift im Knoten. */
export const NODE_TEXT_DARK = '#212529';
export const NODE_TEXT_LIGHT = '#ffffff';

function hexToRgb(hex: string): [number, number, number] | null {
    if (!isHexColor(hex)) return null;
    const h = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

/**
 * DECKENDE Füllung eines Knotens mit Typfarbe: die Farbe mit `NODE_TINT` über
 * Weiß gemischt. Bis 2026-10-02 war die Füllung halbtransparent — was hinter
 * dem Knoten lag (Perioden-Band, Gruppenrahmen, dunkler Seitengrund),
 * mischte sich hinein und konnte die Schrift unlesbar machen. Deckend hängt
 * die Füllung nur noch von der Typfarbe ab, und die Schriftfarbe lässt sich
 * verlässlich wählen. Kein Hex-Wert → null (Aufrufer nimmt seine Grundfüllung).
 */
export function nodeFillHex(typeColor: string | undefined): string | null {
    const rgb = typeColor ? hexToRgb(typeColor) : null;
    if (!rgb) return null;
    return '#' + rgb
        .map(c => Math.round(c * NODE_TINT + 255 * (1 - NODE_TINT)).toString(16).padStart(2, '0'))
        .join('');
}

/** Relative Leuchtdichte nach WCAG 2 (0 = Schwarz, 1 = Weiß). */
function luminance([r, g, b]: [number, number, number]): number {
    const lin = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * Strich-/Schriftfarbe auf WEISSEM Grund (2026-10-13: eine Periode
 * in Weiß war im Export unsichtbar, ihre Beschriftung unlesbar): zu helle
 * Farben werden schrittweise mit Schwarz gemischt, bis der WCAG-Kontrast
 * gegen Weiß mindestens `minContrast` erreicht. Dunkle Farben bleiben, wie
 * sie sind; kein Hex-Wert → unverändert.
 */
export function inkOnWhite(color: string, minContrast = 3): string {
    const rgb = hexToRgb(color);
    if (!rgb) return color;
    const contrast = (c: [number, number, number]) => 1.05 / (luminance(c) + 0.05);
    if (contrast(rgb) >= minContrast) return color;
    let mix = rgb;
    for (let k = 0.1; k <= 1.0001 && contrast(mix) < minContrast; k += 0.1) {
        mix = rgb.map(c => Math.round(c * (1 - k))) as [number, number, number];
    }
    return '#' + mix.map(c => c.toString(16).padStart(2, '0')).join('');
}

/** true, wenn die Farbe auf Weiß kaum sichtbar ist (Kontrast unter 1,5). */
export function isFaintOnWhite(color: string): boolean {
    const rgb = hexToRgb(color);
    return !!rgb && 1.05 / (luminance(rgb) + 0.05) < 1.5;
}

/**
 * Schriftfarbe für einen (deckenden) Hintergrund: Dunkel oder Weiß — was den
 * höheren WCAG-Kontrast ergibt. Kein Hex-Wert → dunkel.
 */
export function readableTextColor(background: string): string {
    const rgb = hexToRgb(background);
    if (!rgb) return NODE_TEXT_DARK;
    const l = luminance(rgb);
    const dark = luminance(hexToRgb(NODE_TEXT_DARK)!);
    const contrastDark = (l + 0.05) / (dark + 0.05);
    const contrastLight = 1.05 / (l + 0.05);
    return contrastLight > contrastDark ? NODE_TEXT_LIGHT : NODE_TEXT_DARK;
}
