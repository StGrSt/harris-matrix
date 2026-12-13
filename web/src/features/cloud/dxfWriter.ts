/**
 * DXF-SCHREIBER (2026-11-08) für die Geometrien des 3D-Viewers. Reine
 * Funktion, in Node testbar (`scripts/smoke-cloud.mts`).
 *
 * Format: DXF R12 (AC1009) — der kleinste Dialekt, den AutoCAD, QGIS,
 * CloudCompare und LibreCAD gleichermaßen lesen. Je Layer ein LAYER-Eintrag
 * (Farbe als ACI). Punkt → POINT + TEXT mit Namen; Polylinie → POLYLINE
 * (3D, Flag 8; geschlossen 9) mit VERTEX-Folge und SEQEND + TEXT am ersten
 * Stützpunkt. Koordinaten in Weltkoordinaten (double), keine Umprojektion.
 * Zeilenende CRLF, wie AutoCAD es schreibt.
 */

export interface DxfLayerOut {
    name: string;
    /** AutoCAD Color Index 1–255. */
    aci: number;
}

export interface DxfGeometryOut {
    layer: string;
    kind: 'point' | 'polyline';
    name: string;
    closed: boolean;
    /** xyz interleaved. */
    vertices: readonly number[];
}

export interface DxfOptions {
    /** Nachkommastellen (Standard 4). */
    precision?: number;
    /** Texthöhe in Zeicheneinheiten (Standard 0.25). */
    textHeight?: number;
}

const EOL = '\r\n';

function pair(code: number, value: string | number): string {
    return `${code}${EOL}${value}${EOL}`;
}

/** DXF-Text: Zeilenumbrüche raus; Sonderzeichen bleiben (Reader sind tolerant). */
function cleanText(s: string): string {
    return s.replace(/[\r\n]+/g, ' ').trim() || '?';
}

/** Layer-Name ohne die in DXF verbotenen Zeichen, max. 255 Zeichen. */
export function dxfLayerName(name: string): string {
    const clean = name.replace(/[<>/\\":;?*|=`,]/g, '_').trim().slice(0, 255);
    return clean || '0';
}

/** Hex-Farbe → ACI nach Farbton (grau = 7, sonst Rot 1, Orange 30, Gelb 2, Grün 3, Cyan 4, Blau 5, Violett 200, Magenta 6). */
export function hexToAci(hex: string): number {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return 7;
    const v = parseInt(m[1], 16);
    const r = ((v >> 16) & 255) / 255, g = ((v >> 8) & 255) / 255, b = (v & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const d = max - min;
    if (d < 0.15) return 7;
    let h: number;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    if (h < 15 || h >= 345) return 1;
    if (h < 45) return 30;
    if (h < 75) return 2;
    if (h < 165) return 3;
    if (h < 200) return 4;
    if (h < 260) return 5;
    if (h < 300) return 200;
    return 6;
}

export function writeDxf(layers: readonly DxfLayerOut[], geometries: readonly DxfGeometryOut[], options: DxfOptions = {}): string {
    const precision = options.precision ?? 4;
    const textHeight = options.textHeight ?? 0.25;
    const num = (v: number) => v.toFixed(precision);

    // Layer-Tabelle: alle genannten plus die in Geometrien verwendeten
    const table = new Map<string, number>();
    for (const l of layers) table.set(dxfLayerName(l.name), l.aci);
    for (const g of geometries) if (!table.has(dxfLayerName(g.layer))) table.set(dxfLayerName(g.layer), 7);
    table.delete('0');

    let out = '';
    out += pair(0, 'SECTION') + pair(2, 'HEADER');
    out += pair(9, '$ACADVER') + pair(1, 'AC1009');
    const all = geometries.flatMap(g => Array.from(g.vertices));
    if (all.length >= 3) {
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < all.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], all[i + k]); max[k] = Math.max(max[k], all[i + k]); }
        out += pair(9, '$EXTMIN') + pair(10, num(min[0])) + pair(20, num(min[1])) + pair(30, num(min[2]));
        out += pair(9, '$EXTMAX') + pair(10, num(max[0])) + pair(20, num(max[1])) + pair(30, num(max[2]));
    }
    out += pair(0, 'ENDSEC');

    out += pair(0, 'SECTION') + pair(2, 'TABLES');
    out += pair(0, 'TABLE') + pair(2, 'LTYPE') + pair(70, 1);
    out += pair(0, 'LTYPE') + pair(2, 'CONTINUOUS') + pair(70, 0) + pair(3, 'Solid line') + pair(72, 65) + pair(73, 0) + pair(40, 0);
    out += pair(0, 'ENDTAB');
    out += pair(0, 'TABLE') + pair(2, 'LAYER') + pair(70, table.size + 1);
    out += pair(0, 'LAYER') + pair(2, '0') + pair(70, 0) + pair(62, 7) + pair(6, 'CONTINUOUS');
    for (const [name, aci] of table) out += pair(0, 'LAYER') + pair(2, name) + pair(70, 0) + pair(62, aci) + pair(6, 'CONTINUOUS');
    out += pair(0, 'ENDTAB');
    out += pair(0, 'ENDSEC');

    out += pair(0, 'SECTION') + pair(2, 'ENTITIES');
    for (const g of geometries) {
        const layer = dxfLayerName(g.layer);
        const v = g.vertices;
        if (v.length < 3) continue;
        if (g.kind === 'point') {
            out += pair(0, 'POINT') + pair(8, layer) + pair(10, num(v[0])) + pair(20, num(v[1])) + pair(30, num(v[2]));
        } else {
            out += pair(0, 'POLYLINE') + pair(8, layer) + pair(66, 1) + pair(70, g.closed ? 9 : 8) + pair(10, 0) + pair(20, 0) + pair(30, 0);
            for (let i = 0; i + 2 < v.length; i += 3) {
                out += pair(0, 'VERTEX') + pair(8, layer) + pair(10, num(v[i])) + pair(20, num(v[i + 1])) + pair(30, num(v[i + 2])) + pair(70, 32);
            }
            out += pair(0, 'SEQEND') + pair(8, layer);
        }
        out += pair(0, 'TEXT') + pair(8, layer)
            + pair(10, num(v[0] + textHeight * 0.5)) + pair(20, num(v[1] + textHeight * 0.5)) + pair(30, num(v[2]))
            + pair(40, num(textHeight)) + pair(1, cleanText(g.name));
    }
    out += pair(0, 'ENDSEC');
    out += pair(0, 'EOF');
    return out;
}
