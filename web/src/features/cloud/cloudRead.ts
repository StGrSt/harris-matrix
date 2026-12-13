/**
 * PUNKTWOLKEN-LESER (2026-11-08: sehr vereinfachte Fassung — kleine
 * Wolken, nur Punkte zeichnen, die exportiert werden können). Reine
 * Funktionen ohne DOM, in Node testbar (`scripts/smoke-cloud.mts`).
 *
 * Formate: PLY (ascii, binary_little_endian, binary_big_endian), LAS 1.0–1.4
 * unkomprimiert (Punktformate 0–10), Text XYZ/PTS/TXT/CSV (x y z [i] [r g b],
 * Trenner Leerzeichen/Tab/Komma/Semikolon). LAZ/E57 werden NICHT gelesen —
 * der Browser hat dafür keinen brauchbaren Dekoder; der Nutzer konvertiert
 * vorher (CloudCompare, PDAL, las2las).
 *
 * Koordinaten: Grabungsdaten liegen oft in Landeskoordinaten (7-stellig).
 * Float32 trägt dort nur ~0,5 m Auflösung, darum werden die Punkte RELATIV
 * zu `origin` (double) abgelegt: Welt = origin + positions. Beim DXF-Export
 * rechnet die Seite zurück. LAS liefert `origin` aus dem Header-Minimum,
 * PLY/Text nehmen den ersten Punkt.
 *
 * Große Dateien werden per Schrittweite ausgedünnt (`CLOUD_LIMITS.points`),
 * damit der Viewer flüssig bleibt — Hinweis in `notes`.
 */

export const CLOUD_LIMITS = {
    /** Maximale Dateigröße (ArrayBuffer im Speicher). */
    fileBytes: 1024 * 1024 * 1024,
    /** Mehr Punkte werden per Schrittweite ausgedünnt. */
    points: 4_000_000,
};

export type CloudFormat = 'ply' | 'las' | 'xyz';

export interface PointCloud {
    name: string;
    format: CloudFormat;
    /** Punkte in der Datei (vor Ausdünnung). */
    total: number;
    /** Punkte in `positions`. */
    count: number;
    /** xyz interleaved, relativ zu `origin`. */
    positions: Float32Array;
    /** rgb interleaved 0..255 oder null. */
    colors: Uint8Array | null;
    /** Weltkoordinaten (double); Welt = origin + positions. */
    origin: [number, number, number];
    /** Hüllquader in Weltkoordinaten. */
    bbox: { min: [number, number, number]; max: [number, number, number] };
    notes: string[];
}

export class CloudReadError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CloudReadError';
    }
}

/** Format an Magic-Bytes bzw. Endung erkennen. */
export function detectFormat(bytes: Uint8Array, fileName: string): CloudFormat {
    const head = ascii(bytes, 0, 4);
    if (head === 'LASF') return 'las';
    if (head.startsWith('ply')) return 'ply';
    const ext = fileName.toLowerCase().replace(/^.*\./, '');
    if (ext === 'las' || ext === 'laz') return 'las';
    if (ext === 'ply') return 'ply';
    return 'xyz';
}

export function readPointCloud(bytes: Uint8Array, fileName: string): PointCloud {
    const format = detectFormat(bytes, fileName);
    switch (format) {
        case 'las': return readLas(bytes, fileName);
        case 'ply': return readPly(bytes, fileName);
        case 'xyz': return readXyz(bytes, fileName);
    }
}

// ─── Hilfen ──────────────────────────────────────────────────────────────────

function ascii(bytes: Uint8Array, start: number, length: number): string {
    let s = '';
    for (let i = start; i < Math.min(bytes.length, start + length); i++) s += String.fromCharCode(bytes[i]);
    return s;
}

/** Schrittweite, damit höchstens CLOUD_LIMITS.points übrig bleiben. */
function strideFor(total: number): number {
    return total > CLOUD_LIMITS.points ? Math.ceil(total / CLOUD_LIMITS.points) : 1;
}

class Builder {
    readonly positions: Float32Array;
    colors: Uint8Array | null;
    count = 0;
    origin: [number, number, number] | null;
    readonly min: [number, number, number] = [Infinity, Infinity, Infinity];
    readonly max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

    constructor(capacity: number, withColors: boolean, origin: [number, number, number] | null) {
        this.positions = new Float32Array(capacity * 3);
        this.colors = withColors ? new Uint8Array(capacity * 3) : null;
        this.origin = origin;
    }

    add(x: number, y: number, z: number, r = 0, g = 0, b = 0): void {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
        if (this.count * 3 >= this.positions.length) return;
        this.origin ??= [x, y, z];
        const o = this.origin;
        const i = this.count * 3;
        this.positions[i] = x - o[0];
        this.positions[i + 1] = y - o[1];
        this.positions[i + 2] = z - o[2];
        if (this.colors) {
            this.colors[i] = r;
            this.colors[i + 1] = g;
            this.colors[i + 2] = b;
        }
        if (x < this.min[0]) this.min[0] = x;
        if (y < this.min[1]) this.min[1] = y;
        if (z < this.min[2]) this.min[2] = z;
        if (x > this.max[0]) this.max[0] = x;
        if (y > this.max[1]) this.max[1] = y;
        if (z > this.max[2]) this.max[2] = z;
        this.count++;
    }

    finish(name: string, format: CloudFormat, total: number, notes: string[]): PointCloud {
        if (this.count === 0) throw new CloudReadError('Keine Punkte gefunden.');
        const stride = strideFor(total);
        if (stride > 1) notes.push(`Ausgedünnt: jeder ${stride}. Punkt (${this.count.toLocaleString()} von ${total.toLocaleString()}).`);
        return {
            name,
            format,
            total,
            count: this.count,
            positions: this.positions.subarray(0, this.count * 3),
            colors: this.colors ? this.colors.subarray(0, this.count * 3) : null,
            origin: this.origin!,
            bbox: { min: [...this.min], max: [...this.max] },
            notes,
        };
    }
}

// ─── LAS ─────────────────────────────────────────────────────────────────────

/** Byte-Versatz der RGB-Felder je Punktformat; undefined = keine Farben. */
const LAS_RGB_OFFSET: Record<number, number | undefined> = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };

export function readLas(bytes: Uint8Array, fileName: string): PointCloud {
    if (bytes.length < 227 || ascii(bytes, 0, 4) !== 'LASF') throw new CloudReadError('Kein LAS (Signatur „LASF" fehlt).');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const major = dv.getUint8(24);
    const minor = dv.getUint8(25);
    const headerSize = dv.getUint16(94, true);
    const pointOffset = dv.getUint32(96, true);
    const rawFormat = dv.getUint8(104);
    const recordLength = dv.getUint16(105, true);
    const legacyCount = dv.getUint32(107, true);
    if (rawFormat & 0x80) throw new CloudReadError('LAZ (komprimiert) wird nicht gelesen — vorher nach LAS konvertieren.');
    const format = rawFormat & 0x3f;
    if (format > 10) throw new CloudReadError(`Unbekanntes LAS-Punktformat ${format}.`);
    const scale = [dv.getFloat64(131, true), dv.getFloat64(139, true), dv.getFloat64(147, true)];
    const offset = [dv.getFloat64(155, true), dv.getFloat64(163, true), dv.getFloat64(171, true)];
    const minX = dv.getFloat64(187, true);
    const minY = dv.getFloat64(203, true);
    const minZ = dv.getFloat64(219, true);
    let total = legacyCount;
    if (major === 1 && minor >= 4 && headerSize >= 375) {
        const n = dv.getBigUint64(247, true);
        if (total === 0 || BigInt(total) !== n) total = Number(n);
    }
    const available = Math.floor((bytes.length - pointOffset) / recordLength);
    const notes: string[] = [];
    if (total > available) {
        notes.push(`Header nennt ${total.toLocaleString()} Punkte, Datei enthält ${available.toLocaleString()}.`);
        total = available;
    }
    const rgbOffset = LAS_RGB_OFFSET[format];
    const stride = strideFor(total);
    const origin: [number, number, number] = Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(minZ) ? [minX, minY, minZ] : [0, 0, 0];
    const b = new Builder(Math.ceil(total / stride), rgbOffset !== undefined, origin);
    let sixteenBit = false;
    if (rgbOffset !== undefined) {
        // 8- oder 16-Bit-Farben: LAS schreibt 16 Bit vor, viele Dateien liefern 8.
        for (let i = 0; i < Math.min(total, 5000); i++) {
            const p = pointOffset + i * recordLength + rgbOffset;
            if (dv.getUint16(p, true) > 255 || dv.getUint16(p + 2, true) > 255 || dv.getUint16(p + 4, true) > 255) { sixteenBit = true; break; }
        }
    }
    for (let i = 0; i < total; i += stride) {
        const p = pointOffset + i * recordLength;
        const x = dv.getInt32(p, true) * scale[0] + offset[0];
        const y = dv.getInt32(p + 4, true) * scale[1] + offset[1];
        const z = dv.getInt32(p + 8, true) * scale[2] + offset[2];
        if (rgbOffset !== undefined) {
            const shift = sixteenBit ? 8 : 0;
            b.add(x, y, z, dv.getUint16(p + rgbOffset, true) >> shift, dv.getUint16(p + rgbOffset + 2, true) >> shift, dv.getUint16(p + rgbOffset + 4, true) >> shift);
        } else {
            b.add(x, y, z);
        }
    }
    return b.finish(fileName, 'las', total, notes);
}

// ─── PLY ─────────────────────────────────────────────────────────────────────

const PLY_SIZES: Record<string, number> = {
    char: 1, int8: 1, uchar: 1, uint8: 1,
    short: 2, int16: 2, ushort: 2, uint16: 2,
    int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4,
    double: 8, float64: 8,
};

interface PlyProperty { name: string; type: string; listCount?: string }
interface PlyElement { name: string; count: number; props: PlyProperty[] }

function plyRead(dv: DataView, pos: number, type: string, little: boolean): number {
    switch (type) {
        case 'char': case 'int8': return dv.getInt8(pos);
        case 'uchar': case 'uint8': return dv.getUint8(pos);
        case 'short': case 'int16': return dv.getInt16(pos, little);
        case 'ushort': case 'uint16': return dv.getUint16(pos, little);
        case 'int': case 'int32': return dv.getInt32(pos, little);
        case 'uint': case 'uint32': return dv.getUint32(pos, little);
        case 'float': case 'float32': return dv.getFloat32(pos, little);
        case 'double': case 'float64': return dv.getFloat64(pos, little);
        default: throw new CloudReadError(`Unbekannter PLY-Typ „${type}".`);
    }
}

const PLY_COLOR_NAMES: [string[], string[], string[]] = [
    ['red', 'r', 'diffuse_red'],
    ['green', 'g', 'diffuse_green'],
    ['blue', 'b', 'diffuse_blue'],
];

export function readPly(bytes: Uint8Array, fileName: string): PointCloud {
    // Header bis „end_header" + Zeilenende
    const headerLimit = Math.min(bytes.length, 64 * 1024);
    const headText = ascii(bytes, 0, headerLimit);
    const endIdx = headText.indexOf('end_header');
    if (!headText.startsWith('ply') || endIdx < 0) throw new CloudReadError('Kein PLY (Header unvollständig).');
    let dataStart = headText.indexOf('\n', endIdx) + 1;
    if (dataStart <= 0) throw new CloudReadError('PLY-Header ohne Zeilenende.');
    const lines = headText.slice(0, endIdx).split(/\r?\n/);
    let format: 'ascii' | 'le' | 'be' | null = null;
    const elements: PlyElement[] = [];
    for (const line of lines) {
        const tok = line.trim().split(/\s+/);
        if (tok[0] === 'format') {
            format = tok[1] === 'ascii' ? 'ascii' : tok[1] === 'binary_little_endian' ? 'le' : tok[1] === 'binary_big_endian' ? 'be' : null;
        } else if (tok[0] === 'element') {
            elements.push({ name: tok[1], count: Number(tok[2]), props: [] });
        } else if (tok[0] === 'property') {
            const el = elements[elements.length - 1];
            if (!el) continue;
            if (tok[1] === 'list') el.props.push({ name: tok[4], type: tok[3], listCount: tok[2] });
            else el.props.push({ name: tok[2], type: tok[1] });
        }
    }
    if (!format) throw new CloudReadError('PLY-Format unbekannt (weder ascii noch binary).');
    const vIdx = elements.findIndex(e => e.name === 'vertex');
    if (vIdx < 0) throw new CloudReadError('PLY ohne Element „vertex".');
    const vertex = elements[vIdx];
    const ix = vertex.props.findIndex(p => p.name === 'x');
    const iy = vertex.props.findIndex(p => p.name === 'y');
    const iz = vertex.props.findIndex(p => p.name === 'z');
    if (ix < 0 || iy < 0 || iz < 0) throw new CloudReadError('PLY-Vertex ohne x/y/z.');
    const ic = PLY_COLOR_NAMES.map(names => vertex.props.findIndex(p => names.includes(p.name)));
    const withColors = ic.every(i => i >= 0);
    const total = vertex.count;
    const stride = strideFor(total);
    const b = new Builder(Math.ceil(total / stride), withColors, null);
    const notes: string[] = [];
    const colorScale = (p: PlyProperty) => (p.type === 'float' || p.type === 'float32' || p.type === 'double' || p.type === 'float64' ? 255 : 1);

    if (format === 'ascii') {
        const text = new TextDecoder().decode(bytes.subarray(dataStart));
        const rows = text.split('\n');
        let row = 0;
        // Elemente vor vertex überspringen (je Zeile ein Element-Eintrag)
        for (let e = 0; e < vIdx; e++) row += elements[e].count;
        for (let i = 0; i < total; i++, row++) {
            if (i % stride !== 0) continue;
            const tok = (rows[row] ?? '').trim().split(/\s+/);
            if (tok.length < vertex.props.length) break;
            const x = Number(tok[ix]), y = Number(tok[iy]), z = Number(tok[iz]);
            if (withColors) {
                b.add(x, y, z,
                    Number(tok[ic[0]]) * colorScale(vertex.props[ic[0]]),
                    Number(tok[ic[1]]) * colorScale(vertex.props[ic[1]]),
                    Number(tok[ic[2]]) * colorScale(vertex.props[ic[2]]));
            } else b.add(x, y, z);
        }
    } else {
        const little = format === 'le';
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        // Elemente vor vertex: feste Größe nötig (Listen davor sind unüblich)
        for (let e = 0; e < vIdx; e++) {
            const el = elements[e];
            if (el.props.some(p => p.listCount)) throw new CloudReadError(`PLY: Element „${el.name}" mit Listen vor „vertex" wird nicht unterstützt.`);
            dataStart += el.count * el.props.reduce((s, p) => s + PLY_SIZES[p.type], 0);
        }
        if (vertex.props.some(p => p.listCount)) throw new CloudReadError('PLY: Listen-Eigenschaften am Vertex werden nicht unterstützt.');
        const offsets: number[] = [];
        let rec = 0;
        for (const p of vertex.props) { offsets.push(rec); rec += PLY_SIZES[p.type]; }
        const available = Math.floor((bytes.length - dataStart) / rec);
        let n = total;
        if (available < total) { notes.push(`Header nennt ${total.toLocaleString()} Punkte, Datei enthält ${available.toLocaleString()}.`); n = available; }
        for (let i = 0; i < n; i += stride) {
            const p = dataStart + i * rec;
            const x = plyRead(dv, p + offsets[ix], vertex.props[ix].type, little);
            const y = plyRead(dv, p + offsets[iy], vertex.props[iy].type, little);
            const z = plyRead(dv, p + offsets[iz], vertex.props[iz].type, little);
            if (withColors) {
                b.add(x, y, z,
                    plyRead(dv, p + offsets[ic[0]], vertex.props[ic[0]].type, little) * colorScale(vertex.props[ic[0]]),
                    plyRead(dv, p + offsets[ic[1]], vertex.props[ic[1]].type, little) * colorScale(vertex.props[ic[1]]),
                    plyRead(dv, p + offsets[ic[2]], vertex.props[ic[2]].type, little) * colorScale(vertex.props[ic[2]]));
            } else b.add(x, y, z);
        }
    }
    return b.finish(fileName, 'ply', total, notes);
}

// ─── Text XYZ ────────────────────────────────────────────────────────────────

const SEP = /[\s,;]+/;

/**
 * x y z [i] [r g b]: 3 Spalten = xyz; 6 = xyz rgb; ≥7 = xyz i rgb (PTS).
 * Kopfzeilen (nicht numerisch) werden übersprungen, ebenso die PTS-Zeile
 * mit der Punktzahl (eine einzige Zahl).
 */
export function readXyz(bytes: Uint8Array, fileName: string): PointCloud {
    const text = new TextDecoder().decode(bytes);
    const rows = text.split('\n');
    // Zeilen zählen (grob), um Puffer und Schrittweite zu bestimmen
    let total = 0;
    for (const r of rows) if (r.length > 0 && r.charCodeAt(0) !== 35 /* # */) total++;
    const stride = strideFor(total);
    const notes: string[] = [];
    let colorCols: [number, number, number] | null | undefined;
    const b = new Builder(Math.ceil(total / stride) + 1, true, null);
    let seen = 0;
    let skipped = 0;
    for (const raw of rows) {
        const line = raw.trim();
        if (!line || line[0] === '#') continue;
        const tok = line.split(SEP);
        if (tok.length < 3) { skipped++; continue; }
        const x = Number(tok[0]), y = Number(tok[1]), z = Number(tok[2]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) { skipped++; continue; }
        if (colorCols === undefined) {
            colorCols = tok.length >= 7 ? [4, 5, 6] : tok.length >= 6 ? [3, 4, 5] : null;
            if (colorCols && colorCols.some(c => { const v = Number(tok[c]); return !Number.isFinite(v) || v < 0 || v > 255; })) colorCols = null;
        }
        if (seen++ % stride !== 0) continue;
        if (colorCols) b.add(x, y, z, Number(tok[colorCols[0]]), Number(tok[colorCols[1]]), Number(tok[colorCols[2]]));
        else b.add(x, y, z);
    }
    if (!colorCols) b.colors = null;
    if (skipped > 1) notes.push(`${skipped} Zeilen ohne drei Zahlen übersprungen.`);
    return b.finish(fileName, 'xyz', seen, notes);
}
