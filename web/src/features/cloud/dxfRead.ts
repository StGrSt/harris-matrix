import type { ImportedGeometry, ImportedLayer } from './cloudStore';
import { LAYER_PALETTE } from './cloudStore';

/**
 * DXF-LESER (2026-11-08) — DXF (R12 bis 2018) in Layer + Geometrien des
 * 3D-Viewers. Reine Funktionen, in Node testbar.
 *
 * Gelesen: TABLES › LAYER (Name, Farbe), ENTITIES › POINT, LINE, LWPOLYLINE
 * (2D + Höhe 38), POLYLINE/VERTEX/SEQEND (2D und 3D). Alles andere (TEXT,
 * CIRCLE, ARC, INSERT, HATCH, 3DFACE …) wird gezählt und übersprungen;
 * BLOCKS werden nicht aufgelöst.
 *
 * EINGABEFORMATE (2026-11-10, manche DXF ließen sich nicht laden
 * — kein ASCII-DXF): `readDxfBytes` nimmt die Datei als Bytes und erkennt
 *  - ASCII-DXF in UTF-8/Windows-1252 UND UTF-16 (BOM) — Zeilenenden CRLF, LF
 *    oder CR (alte Mac-Exporte);
 *  - BINÄR-DXF („AutoCAD Binary DXF" + 0x1A 0x00): R12 mit 1-Byte-Gruppencodes
 *    (255 = 2-Byte-Code folgt) und R13+ mit 2-Byte-Codes; Werte je Code-
 *    Bereich (String 0-terminiert, double, int16/32/64, bool, Binärblock).
 * Beide Wege liefern dieselben Code/Wert-Paare an EINEN Parser (`parsePairs`).
 * `readDxf(text)` bleibt für Text (Smoke-Test) und lehnt den Binär-Sentinel ab.
 */

export interface DxfImport {
    layers: ImportedLayer[];
    geometries: ImportedGeometry[];
    /** Übersprungene Entitäten je Typ. */
    skipped: Record<string, number>;
    notes: string[];
}

export class DxfReadError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'DxfReadError';
    }
}

/** AutoCAD Color Index → Hex (Grundfarben; sonst Palette). */
export function aciToHex(aci: number): string | null {
    if (!Number.isFinite(aci) || aci <= 0) return null;
    const base: Record<number, string> = { 1: '#e03131', 2: '#f08c00', 3: '#2f9e44', 4: '#15aabf', 5: '#1971c2', 6: '#c2255c', 7: '#868e96' };
    return base[aci] ?? LAYER_PALETTE[aci % LAYER_PALETTE.length];
}

interface Pair { code: number; value: string }

const BINARY_SENTINEL = 'AutoCAD Binary DXF';

// ─── Text ──────────────────────────────────────────────────────────────────

function tokenize(text: string): Pair[] {
    const lines = text.split(/\r\n|\r|\n/);
    // Abschließende Leerzeile(n) ignorieren, sonst zählt die Paarung falsch
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
    const pairs: Pair[] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
        const code = Number(lines[i].trim());
        if (!Number.isFinite(code)) throw new DxfReadError(`Gruppencode in Zeile ${i + 1} ist keine Zahl („${lines[i].trim().slice(0, 20)}").`);
        pairs.push({ code, value: lines[i + 1].trim() });
    }
    return pairs;
}

export function looksLikeDxf(text: string): boolean {
    if (text.startsWith(BINARY_SENTINEL)) return true;
    return /(^|[\r\n])[ \t]*0[ \t]*(\r\n|\r|\n)[ \t]*SECTION\b/.test(text.slice(0, 65536));
}

/** Bytes → Text: BOM-bewusst (UTF-8, UTF-16 LE/BE), sonst UTF-8, bei ungültigem UTF-8 Windows-1252. */
export function decodeDxfText(bytes: Uint8Array): string {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    // UTF-16 ohne BOM: jedes zweite Byte 0 in den ersten Zeichen („0\0\r\0\n\0S\0…")
    if (bytes.length >= 8 && bytes[1] === 0 && bytes[3] === 0 && bytes[5] === 0 && bytes[7] === 0) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes.length >= 8 && bytes[0] === 0 && bytes[2] === 0 && bytes[4] === 0 && bytes[6] === 0) return new TextDecoder('utf-16be').decode(bytes);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

// ─── Binär ─────────────────────────────────────────────────────────────────

function isBinaryDxf(bytes: Uint8Array): boolean {
    if (bytes.length < BINARY_SENTINEL.length) return false;
    for (let i = 0; i < BINARY_SENTINEL.length; i++) if (bytes[i] !== BINARY_SENTINEL.charCodeAt(i)) return false;
    return true;
}

type ValueKind = 'string' | 'double' | 'int16' | 'int32' | 'int64' | 'bool' | 'chunk';

/** Werttyp je Gruppencode (DXF-Referenz, „Binary DXF files"). */
function valueKind(code: number): ValueKind {
    if (code >= 0 && code <= 9) return 'string';
    if (code >= 10 && code <= 59) return 'double';
    if (code >= 60 && code <= 79) return 'int16';
    if (code >= 90 && code <= 99) return 'int32';
    if (code >= 100 && code <= 105) return 'string';
    if (code >= 110 && code <= 149) return 'double';
    if (code >= 160 && code <= 169) return 'int64';
    if (code >= 170 && code <= 179) return 'int16';
    if (code >= 210 && code <= 239) return 'double';
    if (code >= 270 && code <= 289) return 'int16';
    if (code >= 290 && code <= 299) return 'bool';
    if (code >= 300 && code <= 309) return 'string';
    if (code >= 310 && code <= 319) return 'chunk';
    if (code >= 320 && code <= 369) return 'string';
    if (code >= 370 && code <= 389) return 'int16';
    if (code >= 390 && code <= 399) return 'string';
    if (code >= 400 && code <= 409) return 'int16';
    if (code >= 410 && code <= 419) return 'string';
    if (code >= 420 && code <= 429) return 'int32';
    if (code >= 430 && code <= 439) return 'string';
    if (code >= 440 && code <= 459) return 'int32';
    if (code >= 460 && code <= 469) return 'double';
    if (code >= 470 && code <= 481) return 'string';
    if (code === 999) return 'string';
    if (code >= 1000 && code <= 1009) return 'string';
    if (code >= 1010 && code <= 1059) return 'double';
    if (code >= 1060 && code <= 1070) return 'int16';
    if (code === 1071) return 'int32';
    if (code === 1004) return 'chunk';
    return 'string';
}

function tokenizeBinary(bytes: Uint8Array): Pair[] {
    // Sentinel „AutoCAD Binary DXF\r\n\x1a\0" (22 Bytes)
    let pos = BINARY_SENTINEL.length;
    while (pos < bytes.length && bytes[pos] !== 0) pos++;
    pos++; // das 0-Byte
    // R12: 1-Byte-Codes (255 → 2-Byte-Code folgt); R13+: immer 2-Byte-Codes.
    // Erste Gruppe ist 0/„SECTION": R13+ beginnt mit 00 00 'S', R12 mit 00 'S'.
    const twoByteCodes = bytes[pos] === 0 && bytes[pos + 1] === 0 && bytes[pos + 2] === 0x53;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const latin = new TextDecoder('windows-1252');
    const pairs: Pair[] = [];
    while (pos < bytes.length) {
        let code: number;
        if (twoByteCodes) { code = view.getUint16(pos, true); pos += 2; }
        else { code = bytes[pos++]; if (code === 255) { code = view.getUint16(pos, true); pos += 2; } }
        let value: string;
        switch (valueKind(code)) {
            case 'string': {
                let end = pos;
                while (end < bytes.length && bytes[end] !== 0) end++;
                const raw = bytes.subarray(pos, end);
                try { value = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { value = latin.decode(raw); }
                pos = end + 1;
                break;
            }
            case 'double': value = String(view.getFloat64(pos, true)); pos += 8; break;
            case 'int16': value = String(view.getInt16(pos, true)); pos += 2; break;
            case 'int32': value = String(view.getInt32(pos, true)); pos += 4; break;
            case 'int64': value = String(view.getBigInt64(pos, true)); pos += 8; break;
            case 'bool': value = String(bytes[pos]); pos += 1; break;
            case 'chunk': { const len = bytes[pos]; pos += 1 + len; value = ''; break; }
        }
        pairs.push({ code, value: value.trim() });
        if (code === 0 && value === 'EOF') break;
    }
    return pairs;
}

// ─── Einstiege ─────────────────────────────────────────────────────────────

export function looksLikeDxfBytes(bytes: Uint8Array): boolean {
    return isBinaryDxf(bytes) || looksLikeDxf(decodeDxfText(bytes.subarray(0, 65536 * 2)));
}

/** DXF aus Bytes (ASCII in UTF-8/-16/Windows-1252 oder Binär-DXF). */
export function readDxfBytes(bytes: Uint8Array): DxfImport {
    if (isBinaryDxf(bytes)) return parsePairs(tokenizeBinary(bytes));
    return readDxf(decodeDxfText(bytes));
}

/** DXF aus Text (ASCII). Den Binär-Sentinel als Text lehnt dieser Weg ab — dafür `readDxfBytes`. */
export function readDxf(text: string): DxfImport {
    if (text.startsWith(BINARY_SENTINEL)) throw new DxfReadError('Binär-DXF als Text übergeben — bitte die Datei als Bytes lesen (readDxfBytes).');
    return parsePairs(tokenize(text));
}

function parsePairs(pairs: Pair[]): DxfImport {
    if (pairs.length === 0 || !pairs.some(p => p.code === 0 && p.value === 'SECTION')) throw new DxfReadError('Kein DXF (keine SECTION gefunden).');

    const layers = new Map<string, ImportedLayer>();
    const geometries: ImportedGeometry[] = [];
    const skipped: Record<string, number> = {};
    const notes: string[] = [];
    const ensureLayer = (name: string) => { if (!layers.has(name)) layers.set(name, { name, color: null }); };

    let i = 0;
    let section = '';
    while (i < pairs.length) {
        const p = pairs[i];
        if (p.code === 0 && p.value === 'SECTION') {
            section = pairs[i + 1]?.code === 2 ? pairs[i + 1].value : '';
            i += 2;
            continue;
        }
        if (p.code === 0 && p.value === 'ENDSEC') { section = ''; i++; continue; }
        if (p.code === 0 && p.value === 'EOF') break;

        if (section === 'TABLES' && p.code === 0 && p.value === 'LAYER') {
            // Layer-Eintrag: bis zum nächsten Code 0
            let name = '';
            let color: number | null = null;
            let j = i + 1;
            for (; j < pairs.length && pairs[j].code !== 0; j++) {
                if (pairs[j].code === 2) name = pairs[j].value;
                else if (pairs[j].code === 62) color = Number(pairs[j].value);
            }
            if (name) layers.set(name, { name, color: color !== null ? aciToHex(Math.abs(color)) : null });
            i = j;
            continue;
        }

        if (section === 'ENTITIES' && p.code === 0) {
            const type = p.value;
            // Attribute der Entität sammeln (bis zum nächsten Code 0)
            const attrs: Pair[] = [];
            let j = i + 1;
            for (; j < pairs.length && pairs[j].code !== 0; j++) attrs.push(pairs[j]);
            const layer = attrs.find(a => a.code === 8)?.value || '0';
            const num = (code: number, fallback = 0) => { const a = attrs.find(x => x.code === code); const v = a ? Number(a.value) : NaN; return Number.isFinite(v) ? v : fallback; };

            if (type === 'POINT') {
                ensureLayer(layer);
                geometries.push({ layer, kind: 'point', closed: false, vertices: [num(10), num(20), num(30)], name: null });
            } else if (type === 'LINE') {
                ensureLayer(layer);
                geometries.push({ layer, kind: 'polyline', closed: false, vertices: [num(10), num(20), num(30), num(11), num(21), num(31)], name: null });
            } else if (type === 'LWPOLYLINE') {
                const z = num(38);
                const closed = (num(70) & 1) === 1;
                const verts: number[] = [];
                let x: number | null = null;
                for (const a of attrs) {
                    if (a.code === 10) x = Number(a.value);
                    else if (a.code === 20 && x !== null) { verts.push(x, Number(a.value), z); x = null; }
                }
                if (verts.length >= 6) { ensureLayer(layer); geometries.push({ layer, kind: 'polyline', closed, vertices: verts, name: null }); }
            } else if (type === 'POLYLINE') {
                const flags = num(70);
                const closed = (flags & 1) === 1;
                const elevation = num(30);
                const verts: number[] = [];
                // VERTEX-Entitäten bis SEQEND
                let k = j;
                while (k < pairs.length && pairs[k].code === 0 && pairs[k].value === 'VERTEX') {
                    const va: Pair[] = [];
                    let m = k + 1;
                    for (; m < pairs.length && pairs[m].code !== 0; m++) va.push(pairs[m]);
                    const vflags = Number(va.find(a => a.code === 70)?.value ?? 0);
                    // Kontroll-/Spline-Rahmenpunkte (16) überspringen
                    if ((vflags & 16) === 0) {
                        const vx = Number(va.find(a => a.code === 10)?.value ?? NaN);
                        const vy = Number(va.find(a => a.code === 20)?.value ?? NaN);
                        // 2D-Polylinie (Flag 8 fehlt): Höhe steht am POLYLINE (Code 30), VERTEX-30 ist meist 0
                        const vzRaw = va.find(a => a.code === 30);
                        const vzNum = vzRaw ? Number(vzRaw.value) : NaN;
                        const vz = Number.isFinite(vzNum) && ((flags & 8) !== 0 || vzNum !== 0) ? vzNum : elevation;
                        if (Number.isFinite(vx) && Number.isFinite(vy)) verts.push(vx, vy, Number.isFinite(vz) ? vz : elevation);
                    }
                    k = m;
                }
                if (k < pairs.length && pairs[k].code === 0 && pairs[k].value === 'SEQEND') {
                    let m = k + 1;
                    for (; m < pairs.length && pairs[m].code !== 0; m++) { /* SEQEND-Attribute */ }
                    k = m;
                }
                j = k;
                if (verts.length >= 6) { ensureLayer(layer); geometries.push({ layer, kind: 'polyline', closed, vertices: verts, name: null }); }
            } else {
                skipped[type] = (skipped[type] ?? 0) + 1;
            }
            i = j;
            continue;
        }
        i++;
    }

    const skippedTotal = Object.values(skipped).reduce((s, n) => s + n, 0);
    if (skippedTotal > 0) notes.push(`${skippedTotal} Entitäten übersprungen (${Object.entries(skipped).map(([t, n]) => `${t} ${n}`).join(', ')}).`);
    if (geometries.length === 0) notes.push('Keine Punkte, Linien oder Polylinien gefunden.');
    return { layers: [...layers.values()], geometries, skipped, notes };
}
