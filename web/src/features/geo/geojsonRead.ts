import { i18n } from '../../i18n';
import { CSV_LIMITS, type ImportTable } from '../import/pipeline/csv';
import { GPKG_LIMITS, type GpkgFeatureLayer, type GpkgFeatureRow } from './geopackageRead';

/**
 * GEOJSON LESEN (2026-11-04: der Import erkannte bis dahin keine
 * Geodaten; GeoJSON kam hinzu). Eine FeatureCollection wird — wie
 * eine GeoPackage-Feature-Tabelle — zu BEIDEM: einer Wizard-Tabelle (die
 * Properties als Spalten, Geometrie ausgelassen) und einer Karten-Ebene
 * (`GpkgFeatureLayer`, Geometrie als WKB, damit Viewer und Ablage nur EINE
 * Form kennen). GeoJSON ist per RFC 7946 immer WGS 84 (EPSG:4326).
 */

type Position = number[];
interface Geometry {
    type: string;
    coordinates?: unknown;
    geometries?: Geometry[];
}
interface Feature {
    type: 'Feature';
    id?: string | number;
    properties?: Record<string, unknown> | null;
    geometry?: Geometry | null;
}

const WGS84 = {
    srsId: 4326,
    name: 'WGS 84',
    organization: 'EPSG',
    organizationCoordsysId: 4326,
    definition: 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]',
};

/** Sieht der Text nach GeoJSON aus? (billig, vor dem vollen Parsen) */
export function looksLikeGeoJson(text: string): boolean {
    const head = text.slice(0, 4000);
    return /"type"\s*:\s*"(FeatureCollection|Feature)"/.test(head);
}

function cell(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v.length > CSV_LIMITS.maxCellLen ? v.slice(0, CSV_LIMITS.maxCellLen) : v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v) && v.every(x => x === null || ['string', 'number', 'boolean'].includes(typeof x))) {
        return v.filter(x => x !== null && x !== '').map(String).join('; ');
    }
    const json = JSON.stringify(v) ?? '';
    return json.length > CSV_LIMITS.maxCellLen ? json.slice(0, CSV_LIMITS.maxCellLen) : json;
}

// ─── WKB-Schreiber (little endian, 2D; Z/M werden verworfen) ─────────────────

const WKB_TYPE: Record<string, number> = { Point: 1, LineString: 2, Polygon: 3, MultiPoint: 4, MultiLineString: 5, MultiPolygon: 6, GeometryCollection: 7 };

class Writer {
    private parts: Uint8Array[] = [];
    private size = 0;
    private buf = new ArrayBuffer(8);
    private dv = new DataView(this.buf);
    u8(v: number) { this.push(new Uint8Array([v])); }
    u32(v: number) { this.dv.setUint32(0, v, true); this.push(new Uint8Array(this.buf.slice(0, 4))); }
    f64(v: number) { this.dv.setFloat64(0, v, true); this.push(new Uint8Array(this.buf.slice(0, 8))); }
    private push(p: Uint8Array) { this.parts.push(p); this.size += p.length; }
    bytes(): Uint8Array {
        const out = new Uint8Array(this.size);
        let o = 0;
        for (const p of this.parts) { out.set(p, o); o += p.length; }
        return out;
    }
}

function isPos(p: unknown): p is Position {
    return Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number';
}

function writePoint(w: Writer, p: unknown): void {
    if (!isPos(p)) throw new Error('bad point');
    w.f64(p[0]); w.f64(p[1]);
}
function writeRing(w: Writer, ring: unknown): void {
    if (!Array.isArray(ring)) throw new Error('bad ring');
    w.u32(ring.length);
    for (const p of ring) writePoint(w, p);
}
function writeGeometry(w: Writer, g: Geometry): void {
    const code = WKB_TYPE[g.type];
    if (!code) throw new Error(`unknown geometry ${g.type}`);
    w.u8(1);
    w.u32(code);
    const c = g.coordinates;
    switch (g.type) {
        case 'Point': writePoint(w, c); break;
        case 'LineString': writeRing(w, c); break;
        case 'Polygon': {
            if (!Array.isArray(c)) throw new Error('bad polygon');
            w.u32(c.length);
            for (const ring of c) writeRing(w, ring);
            break;
        }
        case 'MultiPoint': {
            if (!Array.isArray(c)) throw new Error('bad multipoint');
            w.u32(c.length);
            for (const p of c) writeGeometry(w, { type: 'Point', coordinates: p });
            break;
        }
        case 'MultiLineString': {
            if (!Array.isArray(c)) throw new Error('bad multilinestring');
            w.u32(c.length);
            for (const l of c) writeGeometry(w, { type: 'LineString', coordinates: l });
            break;
        }
        case 'MultiPolygon': {
            if (!Array.isArray(c)) throw new Error('bad multipolygon');
            w.u32(c.length);
            for (const p of c) writeGeometry(w, { type: 'Polygon', coordinates: p });
            break;
        }
        case 'GeometryCollection': {
            const gs = g.geometries ?? [];
            w.u32(gs.length);
            for (const sub of gs) writeGeometry(w, sub);
            break;
        }
    }
}

/** GeoJSON-Geometrie → WKB (2D, little endian); undefined bei leerer/defekter Geometrie. */
export function geometryToWkb(g: Geometry | null | undefined): Uint8Array | undefined {
    if (!g || typeof g.type !== 'string') return undefined;
    try {
        const w = new Writer();
        writeGeometry(w, g);
        return w.bytes();
    } catch {
        return undefined;
    }
}

export interface GeoJsonResult {
    table: ImportTable;
    layer: GpkgFeatureLayer;
}

/**
 * FeatureCollection (oder einzelnes Feature) → Wizard-Tabelle + Karten-Ebene.
 * Wirft bei Nicht-GeoJSON. Tabellenname „<datei>:features" wie beim GeoPackage.
 */
export function parseGeoJson(text: string, fileName: string): GeoJsonResult {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object') throw new Error(i18n.t('import:notify.notGeoJson'));
    const obj = raw as { type?: string; features?: unknown; name?: string };
    let features: Feature[];
    if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) features = obj.features as Feature[];
    else if (obj.type === 'Feature') features = [raw as Feature];
    else throw new Error(i18n.t('import:notify.notGeoJson'));

    const notes: string[] = [];
    if (features.length > GPKG_LIMITS.maxFeatures) {
        features = features.slice(0, GPKG_LIMITS.maxFeatures);
        notes.push(i18n.t('geo:load.featuresTruncated', { max: GPKG_LIMITS.maxFeatures }));
    }
    const columns: string[] = [];
    const rows: GpkgFeatureRow[] = [];
    const types = new Set<string>();
    features.forEach((f, i) => {
        if (!f || typeof f !== 'object') return;
        const props: Record<string, string> = {};
        const p = f.properties && typeof f.properties === 'object' ? f.properties : {};
        for (const [k, v] of Object.entries(p)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            if (!columns.includes(k)) {
                if (columns.length >= CSV_LIMITS.maxColumns) continue;
                columns.push(k);
            }
            props[k] = cell(v);
        }
        if (f.id !== undefined && !('id' in p)) {
            if (!columns.includes('id')) columns.unshift('id');
            props.id = cell(f.id);
        }
        const wkb = geometryToWkb(f.geometry);
        if (f.geometry?.type) types.add(f.geometry.type);
        rows.push({ fid: i + 1, props, ...(wkb ? { wkb } : {}) });
    });
    const geometryType = types.size === 1 ? [...types][0].toUpperCase() : 'GEOMETRY';
    const layer: GpkgFeatureLayer = {
        tableName: 'features',
        identifier: obj.name || fileName.replace(/\.[^.]+$/, ''),
        geometryType,
        srs: WGS84,
        columns,
        rows,
        notes,
    };
    const table: ImportTable = {
        name: `${fileName}:features`,
        headers: columns,
        rows: rows.map(r => columns.map(c => r.props[c] ?? '')),
        notes: [i18n.t('import:gpkg.geometrySkipped', { column: 'geometry', type: geometryType }), ...notes],
    };
    return { table, layer };
}
