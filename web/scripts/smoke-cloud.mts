/**
 * Rauchtest der reinen Teile des 3D-Viewers (2026-11-08): Punktwolken-Leser
 * (PLY ascii/binär, LAS 1.2 Format 2, Text XYZ/PTS), DXF-Schreiber, DXF-Leser
 * (Rundreise) und Namensvergabe. Der three.js-Teil braucht WebGL und bleibt
 * Sichtprüfung im Browser.
 *
 * Aufruf aus `web/`:  npx tsx scripts/smoke-cloud.mts
 */

import { detectFormat, readPointCloud, CLOUD_LIMITS } from '../src/features/cloud/cloudRead';
import { nextName } from '../src/features/cloud/cloudStore';
import { aciToHex, looksLikeDxfBytes, readDxf, readDxfBytes } from '../src/features/cloud/dxfRead';
import { dxfLayerName, hexToAci, writeDxf } from '../src/features/cloud/dxfWriter';
import { applyPattern, autoMap, extractKey, findSuByKey, patternFromExample, patternFromGuess, patternFromSpan } from '../src/features/cloud/layerPattern';
import { normalizeName, suggestSu } from '../src/features/cloud/suMatch';

let failed = 0;
function check(label: string, actual: unknown, expected: unknown): void {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) console.log(`  ok   ${label}`);
    else { failed++; console.log(`  FAIL ${label}\n       erwartet ${e}\n       war      ${a}`); }
}
function near(label: string, actual: number, expected: number, eps = 1e-6): void {
    if (Math.abs(actual - expected) <= eps) console.log(`  ok   ${label}`);
    else { failed++; console.log(`  FAIL ${label}\n       erwartet ${expected}\n       war      ${actual}`); }
}
const enc = (s: string) => new TextEncoder().encode(s);

// Landeskoordinaten (MGI/GK M34, 7-stellig) — Float32 allein wäre hier zu grob.
const PTS: [number, number, number, number, number, number][] = [
    [-12345.678, 5340123.456, 412.345, 255, 0, 0],
    [-12344.678, 5340124.456, 413.345, 0, 255, 0],
    [-12343.678, 5340125.456, 414.345, 0, 0, 255],
];

console.log('XYZ-Text');
{
    const txt = '# x y z r g b\n' + PTS.map(p => p.join(' ')).join('\n') + '\n';
    const pc = readPointCloud(enc(txt), 'test.xyz');
    check('Format', pc.format, 'xyz');
    check('Anzahl', pc.count, 3);
    check('Ursprung = erster Punkt', pc.origin, [PTS[0][0], PTS[0][1], PTS[0][2]]);
    near('Welt-X Punkt 3 (origin + rel)', pc.origin[0] + pc.positions[6], PTS[2][0], 1e-3);
    near('Welt-Y Punkt 3', pc.origin[1] + pc.positions[7], PTS[2][1], 1e-3);
    check('Farben', pc.colors ? Array.from(pc.colors.subarray(0, 3)) : null, [255, 0, 0]);
    check('bbox.min', pc.bbox.min, [PTS[0][0], PTS[0][1], PTS[0][2]]);
    const pts = readPointCloud(enc('3\n' + PTS.map(p => `${p[0]},${p[1]},${p[2]},100,${p[3]},${p[4]},${p[5]}`).join('\n')), 'test.pts');
    check('PTS mit Intensität: Farben aus Spalten 5–7', pts.colors ? Array.from(pts.colors.subarray(3, 6)) : null, [0, 255, 0]);
    check('PTS Anzahl', pts.count, 3);
    const noColor = readPointCloud(enc(PTS.map(p => `${p[0]};${p[1]};${p[2]}`).join('\r\n')), 'a.txt');
    check('ohne Farben', noColor.colors, null);
}

console.log('PLY ascii');
{
    const header = ['ply', 'format ascii 1.0', 'comment test', 'element vertex 3', 'property float x', 'property float y', 'property float z', 'property uchar red', 'property uchar green', 'property uchar blue', 'element face 1', 'property list uchar int vertex_indices', 'end_header'].join('\n') + '\n';
    const body = PTS.map(p => p.join(' ')).join('\n') + '\n3 0 1 2\n';
    const pc = readPointCloud(enc(header + body), 'test.ply');
    check('Format', detectFormat(enc(header), 'x.bin'), 'ply');
    check('Anzahl', pc.count, 3);
    near('Welt-Z Punkt 2', pc.origin[2] + pc.positions[5], PTS[1][2], 1e-3);
    check('Farben Punkt 3', pc.colors ? Array.from(pc.colors.subarray(6, 9)) : null, [0, 0, 255]);
}

console.log('PLY binär (little endian, double xyz, uchar rgb)');
{
    const header = enc(['ply', 'format binary_little_endian 1.0', 'element vertex 3', 'property double x', 'property double y', 'property double z', 'property uchar red', 'property uchar green', 'property uchar blue', 'end_header'].join('\n') + '\n');
    const rec = 27;
    const body = new Uint8Array(rec * 3);
    const dv = new DataView(body.buffer);
    PTS.forEach((p, i) => {
        dv.setFloat64(i * rec, p[0], true); dv.setFloat64(i * rec + 8, p[1], true); dv.setFloat64(i * rec + 16, p[2], true);
        body[i * rec + 24] = p[3]; body[i * rec + 25] = p[4]; body[i * rec + 26] = p[5];
    });
    const bytes = new Uint8Array(header.length + body.length);
    bytes.set(header); bytes.set(body, header.length);
    const pc = readPointCloud(bytes, 'bin.ply');
    check('Anzahl', pc.count, 3);
    near('Welt-X Punkt 3', pc.origin[0] + pc.positions[6], PTS[2][0], 1e-3);
    check('Farben Punkt 2', pc.colors ? Array.from(pc.colors.subarray(3, 6)) : null, [0, 255, 0]);
}

console.log('LAS 1.2, Punktformat 2');
{
    const headerSize = 227, recLen = 26;
    const bytes = new Uint8Array(headerSize + recLen * 3);
    const dv = new DataView(bytes.buffer);
    bytes.set(enc('LASF'), 0);
    dv.setUint8(24, 1); dv.setUint8(25, 2);
    dv.setUint16(94, headerSize, true);
    dv.setUint32(96, headerSize, true);
    dv.setUint8(104, 2); dv.setUint16(105, recLen, true);
    dv.setUint32(107, 3, true);
    const scale = 0.001, off = [-12000, 5340000, 400];
    dv.setFloat64(131, scale, true); dv.setFloat64(139, scale, true); dv.setFloat64(147, scale, true);
    dv.setFloat64(155, off[0], true); dv.setFloat64(163, off[1], true); dv.setFloat64(171, off[2], true);
    dv.setFloat64(179, PTS[2][0], true); dv.setFloat64(187, PTS[0][0], true);
    dv.setFloat64(195, PTS[2][1], true); dv.setFloat64(203, PTS[0][1], true);
    dv.setFloat64(211, PTS[2][2], true); dv.setFloat64(219, PTS[0][2], true);
    PTS.forEach((p, i) => {
        const o = headerSize + i * recLen;
        dv.setInt32(o, Math.round((p[0] - off[0]) / scale), true);
        dv.setInt32(o + 4, Math.round((p[1] - off[1]) / scale), true);
        dv.setInt32(o + 8, Math.round((p[2] - off[2]) / scale), true);
        dv.setUint16(o + 20, p[3] * 257, true); dv.setUint16(o + 22, p[4] * 257, true); dv.setUint16(o + 24, p[5] * 257, true);
    });
    const pc = readPointCloud(bytes, 'test.las');
    check('Format', pc.format, 'las');
    check('Anzahl', pc.count, 3);
    check('Ursprung = Header-Minimum', pc.origin, [PTS[0][0], PTS[0][1], PTS[0][2]]);
    near('Welt-X Punkt 2', pc.origin[0] + pc.positions[3], PTS[1][0], 1e-3);
    near('Welt-Z Punkt 3', pc.origin[2] + pc.positions[8], PTS[2][2], 1e-3);
    check('16-Bit-Farben → 8 Bit', pc.colors ? Array.from(pc.colors.subarray(0, 3)) : null, [255, 0, 0]);
    bytes[104] = 2 | 0x80;
    let err = '';
    try { readPointCloud(bytes, 'test.laz'); } catch (e) { err = (e as Error).message; }
    check('LAZ wird abgelehnt', err.startsWith('LAZ'), true);
}

console.log('Ausdünnung');
{
    const n = CLOUD_LIMITS.points + 10;
    const lines: string[] = [];
    for (let i = 0; i < n; i++) lines.push(`${i} 0 0`);
    const pc = readPointCloud(enc(lines.join('\n')), 'big.xyz');
    check('total', pc.total, n);
    check('count ≤ Limit', pc.count <= CLOUD_LIMITS.points, true);
    check('Hinweis', pc.notes.length, 1);
}

console.log('DXF schreiben');
const dxf = writeDxf(
    [{ name: 'Befunde', aci: 1 }, { name: 'SE 12/3', aci: 3 }],
    [
        { layer: 'Befunde', kind: 'point', name: 'P1', closed: false, vertices: [PTS[0][0], PTS[0][1], PTS[0][2]] },
        { layer: 'SE 12/3', kind: 'polyline', name: 'Mauer\nNord', closed: false, vertices: [0, 0, 0, 1, 0, 0.5, 1, 1, 1] },
        { layer: 'SE 12/3', kind: 'polyline', name: 'Grube', closed: true, vertices: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0] },
    ],
);
{
    const lines = dxf.split('\r\n');
    check('Beginn', lines.slice(0, 4), ['0', 'SECTION', '2', 'HEADER']);
    check('Ende', lines.slice(-3), ['0', 'EOF', '']);
    check('AC1009', dxf.includes('\r\n$ACADVER\r\n1\r\nAC1009\r\n'), true);
    check('POINT', dxf.split('\r\n0\r\nPOINT\r\n').length - 1, 1);
    check('POLYLINE', dxf.split('\r\n0\r\nPOLYLINE\r\n').length - 1, 2);
    check('VERTEX', dxf.split('\r\n0\r\nVERTEX\r\n').length - 1, 7);
    check('SEQEND', dxf.split('\r\n0\r\nSEQEND\r\n').length - 1, 2);
    check('TEXT je Geometrie', dxf.split('\r\n0\r\nTEXT\r\n').length - 1, 3);
    check('offen Flag 8', dxf.includes('\r\n70\r\n8\r\n'), true);
    check('geschlossen Flag 9', dxf.includes('\r\n70\r\n9\r\n'), true);
    check('Koordinate 4 Nachkommastellen', dxf.includes('\r\n10\r\n-12345.6780\r\n20\r\n5340123.4560\r\n30\r\n412.3450\r\n'), true);
    check('Text ohne Zeilenumbruch', dxf.includes('\r\n1\r\nMauer Nord\r\n'), true);
    check('Layer-Name bereinigt', dxfLayerName('SE 12/3'), 'SE 12_3');
    check('Layer in Tabelle', dxf.includes('\r\n2\r\nSE 12_3\r\n70\r\n0\r\n62\r\n3\r\n'), true);
    check('hexToAci rot', hexToAci('#e03131'), 1);
    check('hexToAci blau', hexToAci('#1971c2'), 5);
    check('leer', writeDxf([], []).includes('ENTITIES'), true);
}

console.log('DXF lesen (Rundreise)');
{
    const r = readDxf(dxf);
    check('Layer', r.layers.map(l => l.name).sort(), ['0', 'Befunde', 'SE 12_3']);
    check('Farbe Befunde', r.layers.find(l => l.name === 'Befunde')?.color, aciToHex(1));
    check('Geometrien (TEXT übersprungen)', r.geometries.length, 3);
    check('TEXT gezählt', r.skipped.TEXT, 3);
    const pt = r.geometries.find(g => g.kind === 'point')!;
    near('Punkt X', pt.vertices[0], PTS[0][0], 1e-4);
    near('Punkt Y', pt.vertices[1], PTS[0][1], 1e-4);
    const open = r.geometries.find(g => g.kind === 'polyline' && !g.closed)!;
    check('offene Polylinie 3 Stützpunkte', open.vertices.length, 9);
    near('offene Polylinie Z', open.vertices[5], 0.5, 1e-4);
    const closed = r.geometries.find(g => g.kind === 'polyline' && g.closed)!;
    check('geschlossen 4 Stützpunkte', closed.vertices.length, 12);
    check('Layer der Polylinie', closed.layer, 'SE 12_3');
}

console.log('DXF lesen (LWPOLYLINE, LINE, Fremddatei)');
{
    const foreign = [
        '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '0', 'ENDSEC',
        '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '0', 'LAYER', '2', 'Plan', '62', '5', '0', 'ENDTAB', '0', 'ENDSEC',
        '0', 'SECTION', '2', 'ENTITIES',
        '0', 'LWPOLYLINE', '8', 'Plan', '90', '3', '70', '1', '38', '412.5', '10', '1.0', '20', '2.0', '10', '3.0', '20', '2.0', '10', '3.0', '20', '4.0',
        '0', 'LINE', '8', 'Plan', '10', '0', '20', '0', '30', '1', '11', '5', '21', '5', '31', '2',
        '0', 'CIRCLE', '8', 'Plan', '10', '0', '20', '0', '40', '1',
        '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const r = readDxf(foreign);
    check('Layer Plan blau', r.layers[0], { name: 'Plan', color: aciToHex(5) });
    const lw = r.geometries[0];
    check('LWPOLYLINE geschlossen, Höhe', [lw.closed, lw.vertices.length, lw.vertices[2]], [true, 9, 412.5]);
    check('LINE → 2 Stützpunkte', r.geometries[1].vertices, [0, 0, 1, 5, 5, 2]);
    check('CIRCLE übersprungen', r.skipped.CIRCLE, 1);
    let err = '';
    try { readDxf('AutoCAD Binary DXF\r\n'); } catch (e) { err = (e as Error).message; }
    check('Binär-DXF als Text abgelehnt', err.startsWith('Binär'), true);
}

console.log('DXF binär / Kodierungen (2026-11-10)');
{
    // R13+-Binär-DXF von Hand: Sentinel, 2-Byte-Codes, Strings 0-terminiert, double LE
    const parts: number[] = [];
    const str = (code: number, s: string) => { parts.push(code & 255, code >> 8); for (const ch of s) parts.push(ch.charCodeAt(0)); parts.push(0); };
    const dbl = (code: number, v: number) => { parts.push(code & 255, code >> 8); const b = new Uint8Array(new Float64Array([v]).buffer); parts.push(...b); };
    const i16 = (code: number, v: number) => { parts.push(code & 255, code >> 8, v & 255, (v >> 8) & 255); };
    for (const ch of 'AutoCAD Binary DXF\r\n') parts.push(ch.charCodeAt(0));
    parts.push(0x1a, 0);
    str(0, 'SECTION'); str(2, 'ENTITIES');
    str(0, 'POINT'); str(8, 'Lb'); dbl(10, 1.5); dbl(20, 2.5); dbl(30, 3.5);
    str(0, 'LWPOLYLINE'); str(8, 'Lb'); i16(70, 1); dbl(38, 7); dbl(10, 0); dbl(20, 0); dbl(10, 1); dbl(20, 0); dbl(10, 1); dbl(20, 1);
    str(0, 'ENDSEC'); str(0, 'EOF');
    const bin = new Uint8Array(parts);
    check('binär erkannt', looksLikeDxfBytes(bin), true);
    const r = readDxfBytes(bin);
    check('binär: 2 Geometrien, Layer Lb', [r.geometries.length, r.layers[0]?.name], [2, 'Lb']);
    check('binär: Punkt', r.geometries[0].vertices, [1.5, 2.5, 3.5]);
    check('binär: LWPOLYLINE geschlossen, Höhe 7', [r.geometries[1].closed, r.geometries[1].vertices[2]], [true, 7]);
    // UTF-16 LE mit BOM + CR-Zeilenenden
    const text = ['0', 'SECTION', '2', 'ENTITIES', '0', 'POINT', '8', 'U', '10', '4', '20', '5', '30', '6', '0', 'ENDSEC', '0', 'EOF'].join('\r') + '\r';
    const u16 = new Uint8Array(2 + text.length * 2);
    u16[0] = 0xff; u16[1] = 0xfe;
    for (let i = 0; i < text.length; i++) { u16[2 + i * 2] = text.charCodeAt(i) & 255; u16[3 + i * 2] = text.charCodeAt(i) >> 8; }
    check('UTF-16/CR erkannt', looksLikeDxfBytes(u16), true);
    check('UTF-16/CR gelesen', readDxfBytes(u16).geometries[0]?.vertices, [4, 5, 6]);
}

console.log('Namen');
{
    check('leer → P1', nextName([], 'P'), 'P1');
    check('P1,P7,abc → P8', nextName(['P1', 'P7', 'abc'], 'P'), 'P8');
    check('Layer 1, Layer 3 → Layer 4', nextName(['Layer 1', 'Layer 3'], 'Layer '), 'Layer 4');
}

console.log('SU-Vorschlag für Layer-Namen');
{
    const sus = [{ id: 'a', name: 'SE 12' }, { id: 'b', name: 'SE 13', externalId: 'Befund_0013' }, { id: 'c', name: '14' }, { id: 'd', name: '14 ' }];
    check('normalize', normalizeName('SE_012-a'), '12a');
    check('SE12 → a', suggestSu('SE12', sus), 'a');
    check('se 12 → a', suggestSu('se 12', sus), 'a');
    check('externe Kennung Befund 13 → b', suggestSu('Befund 13', sus), 'b');
    check('mehrdeutig 14 → null', suggestSu('14', sus), null);
    check('unbekannt → null', suggestSu('Mauer', sus), null);
}

console.log('DXF lesen: 2D-POLYLINE mit Höhe am Entitätskopf');
{
    const lines = [
        '0', 'SECTION', '2', 'ENTITIES',
        '0', 'POLYLINE', '8', 'P', '66', '1', '70', '0', '10', '0', '20', '0', '30', '7.5',
        '0', 'VERTEX', '8', 'P', '10', '1', '20', '2', '30', '0',
        '0', 'VERTEX', '8', 'P', '10', '3', '20', '4', '30', '0',
        '0', 'SEQEND',
        '0', 'POLYLINE', '8', 'P', '66', '1', '70', '8', '10', '0', '20', '0', '30', '0',
        '0', 'VERTEX', '8', 'P', '10', '1', '20', '2', '30', '0', '70', '32',
        '0', 'VERTEX', '8', 'P', '10', '3', '20', '4', '30', '9', '70', '32',
        '0', 'SEQEND',
        '0', 'ENDSEC', '0', 'EOF',
    ];
    const r = readDxf(lines.join('\n') + '\n');
    check('2D: Höhe 7.5 aus POLYLINE', [r.geometries[0].vertices[2], r.geometries[0].vertices[5]], [7.5, 7.5]);
    check('3D: Höhen der VERTEX', [r.geometries[1].vertices[2], r.geometries[1].vertices[5]], [0, 9]);
}

console.log('Muster-Zuordnung (layerPattern)');
{
    const sus = [{ id: 'a', name: 'SE 12' }, { id: 'b', name: 'SE 13' }, { id: 'c', name: '14', externalId: 'Bef_014' }, { id: 'd', name: 'SE 15' }];
    const p = patternFromExample('cadLayer_12345_vf_SE_0012', sus[0]);
    check('Muster aus Beispiel', p && [p.left, p.right, p.label], ['cadLayer_12345_vf_SE_', '', 'cadLayer_#_vf_SE_⟨SU⟩']);
    check('gleiche Serie', p && applyPattern(p, 'cadLayer_12345_vf_SE_0013', sus), 'b');
    check('andere laufende Nummer', p && applyPattern(p, 'cadLayer_99999_vf_SE_0015', sus), 'd');
    check('Schlüssel ohne Nullen', p && extractKey(p, 'cadLayer_1_vf_SE_14'), '14');
    check('externe Kennung über Schlüssel', findSuByKey('Bef 014', sus), 'c');
    check('passt nicht', p && applyPattern(p, 'Mauer_12', sus), null);
    check('unbekannte SU', p && applyPattern(p, 'cadLayer_1_vf_SE_0099', sus), null);
    const q = patternFromExample('SE12_Mauer', sus[0]);
    check('Schlüssel am Anfang (SE12 als ein Teil)', q && [q.left, q.right], ['', '_Mauer']);
    check('… angewandt', q && applyPattern(q, 'SE13_Mauer', sus), 'b');
    const r = patternFromExample('Plan_SE_12_Nord', sus[0]);
    check('kürzeste Spanne (12 statt SE_12)', r && [r.left, r.right], ['Plan_SE_', '_Nord']);
    check('kein Vorkommen → null', patternFromExample('Mauer_Nord', sus[0]), null);
    const sp = patternFromSpan('cadLayer_12345_vf_SE_0012', 21, 25);
    check('Muster aus Markierung', sp && [sp.left, sp.right], ['cadLayer_12345_vf_SE_', '']);
    check('… angewandt', sp && applyPattern(sp, 'cadLayer_12345_vf_SE_0013', sus), 'b');
    check('leere Markierung → null', patternFromSpan('abc', 2, 2), null);
    const g = patternFromGuess('cadLayer_12345_vf_SE_0012', sus);
    check('raten: rechter Ziffern-Teil mit SU-Treffer', g && [g.left, applyPattern(g, 'cadLayer_12345_vf_SE_0013', sus)], ['cadLayer_12345_vf_SE_', 'b']);
    check('raten ohne Ziffer → null', patternFromGuess('Mauer_Nord', sus), null);
    const am = autoMap([
        { id: 'l1', name: 'cadLayer_12345_vf_SE_0012' }, { id: 'l2', name: 'cadLayer_12346_vf_SE_0013' }, { id: 'l3', name: 'cadLayer_12347_vf_SE_0099' },
        { id: 'l4', name: 'Plan_Bef_014' }, { id: 'l5', name: 'Mauer' },
    ], sus);
    check('autoMap: Serie + zweite Familie', [...am.assigned].map(([id, a]) => id + ':' + a.suId), ['l1:a', 'l2:b', 'l4:c']);
    check('autoMap: ohne SU gemeldet', am.unmatched.map(u => u.layerId + ':' + u.key), ['l3:0099']);
    check('autoMap: zwei Muster', am.labels.length, 2);
    const sp2 = patternFromSpan('A.B-12', 4, 6);
    check('Sonderzeichen escaped', sp2 && extractKey(sp2, 'A.B-13'), '13');
    check('… Punkt ist kein Joker', sp2 && extractKey(sp2, 'AxB-13'), null);
}

console.log(failed === 0 ? '\nAlles ok.' : `\n${failed} Fehler.`);
process.exit(failed === 0 ? 0 : 1);
