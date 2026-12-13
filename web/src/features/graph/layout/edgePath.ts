/**
 * Render-Helfer: SVG-`d`-String einer gerouteten Kante.
 *
 * Reine Zeichenlogik — die Kreuzungspunkte (`RoutedEdge.crossings`) liefert
 * die Layout-Engine, hier wird nur entschieden, wie sie im Pfad erscheinen.
 */

import type { EdgeStroke, HarrisLayout, PlacedNode, RoutedEdge } from './types';

/** Radius eines Hop-Bogens (px). */
export const HOP_R = 5;
/** Halbe Lückenbreite im GAP-Modus — „leichte Unterbrechung", kein Loch. */
export const GAP_R = 3;
/**
 * Liegen zwei Hop-Bögen auf demselben Segment näher als diese Lücke
 * beieinander, werden sie zu EINEM breiteren Bogen zusammengefasst
 * (Schaltplan-Konvention: ein Sprung über mehrere Leitungen).
 */
const HOP_MERGE_GAP = 6;

/** Darstellung der an der Kante hängenden Kreuzungspunkte im `d`-String. */
export type CrossingRender = 'arc' | 'gap' | 'none';

/**
 * Bis zu diesem Abstand (px, senkrecht zum Segment) zählt ein Knoten bei
 * der Seitenwahl des Bogens mit; weiter weg ist die Richtung egal.
 */
const HOP_SIDE_REACH = 32;
/** Toleranz längs des Segments: Knoten, die den Bogenbereich seitlich knapp verfehlen, zählen noch. */
const HOP_SIDE_SLACK = 2;
const HOP_GRID = 64;

/**
 * Entscheidet je Kreuzung, zu welcher Seite der Bogen ausweicht: WEG vom
 * nächstgelegenen Knoten (2026-09-15, Testdatensatz ZgGross: der
 * Bogen zeigte nach unten und berührte die Pfeilspitze am 11 px tiefer
 * liegenden Knoten 1048 — die Richtung hing nur von der Orientierung des
 * Engine-Strichs ab). Liefert das SVG-Sweep-Flag: 0 = Bogen zur +Normalen
 * (-uy, ux; bei links→rechts nach unten), 1 = zur -Normalen. Ohne Knoten
 * in Reichweite bleibt es beim bisherigen 0.
 */
export interface HopSideResolver {
    sweep(cx: number, cy: number, ux: number, uy: number, r: number): 0 | 1;
}

/** Zellen-Index über die Knoten-Boxen für die Seitenwahl. */
export function buildHopSideResolver(nodes: readonly PlacedNode[]): HopSideResolver {
    const cells = new Map<string, PlacedNode[]>();
    const key = (cx: number, cy: number) => `${cx},${cy}`;
    for (const n of nodes) {
        const x0 = Math.floor(n.x / HOP_GRID), x1 = Math.floor((n.x + n.width) / HOP_GRID);
        const y0 = Math.floor(n.y / HOP_GRID), y1 = Math.floor((n.y + n.height) / HOP_GRID);
        for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
            const k = key(cx, cy);
            const list = cells.get(k);
            if (list) list.push(n); else cells.set(k, [n]);
        }
    }
    return {
        sweep(cx, cy, ux, uy, r) {
            if (cells.size === 0) return 0;
            const nx = -uy, ny = ux;
            const reach = r + HOP_SIDE_SLACK + HOP_SIDE_REACH;
            const gx0 = Math.floor((cx - reach) / HOP_GRID), gx1 = Math.floor((cx + reach) / HOP_GRID);
            const gy0 = Math.floor((cy - reach) / HOP_GRID), gy1 = Math.floor((cy + reach) / HOP_GRID);
            let plus = Infinity, minus = Infinity;
            const seen = new Set<PlacedNode>();
            for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
                const list = cells.get(key(gx, gy));
                if (!list) continue;
                for (const n of list) {
                    if (seen.has(n)) continue;
                    seen.add(n);
                    // Box-Ecken auf Segment-Richtung (u) und Normale (n) projizieren
                    let uMin = Infinity, uMax = -Infinity, nMin = Infinity, nMax = -Infinity;
                    for (const [px, py] of [[n.x, n.y], [n.x + n.width, n.y], [n.x, n.y + n.height], [n.x + n.width, n.y + n.height]]) {
                        const dx = px - cx, dy = py - cy;
                        const pu = dx * ux + dy * uy, pn = dx * nx + dy * ny;
                        if (pu < uMin) uMin = pu; if (pu > uMax) uMax = pu;
                        if (pn < nMin) nMin = pn; if (pn > nMax) nMax = pn;
                    }
                    // Nur Knoten, die längs des Segments den Bogenbereich überdecken
                    if (uMax < -r - HOP_SIDE_SLACK || uMin > r + HOP_SIDE_SLACK) continue;
                    if (nMin > 0) { if (nMin < plus) plus = nMin; }
                    else if (nMax < 0) { if (-nMax < minus) minus = -nMax; }
                }
            }
            if (plus > HOP_SIDE_REACH && minus > HOP_SIDE_REACH) return 0;
            return plus < minus ? 1 : 0;
        },
    };
}

/**
 * Baut den SVG-`d`-String einer Kante als gerade Segmente. An jedem
 * Kreuzungspunkt (der ON dem jeweiligen Segment liegt) je nach `crossing`:
 * 'arc' = Halbkreis-Bogen, 'gap' = kleine Stift-Lücke (die gekreuzte Linie
 * läuft sichtbar durch), 'none' = gerade durchzeichnen. `side` wählt die
 * Bogenseite (weg vom nächsten Knoten); ohne `side` immer Sweep 0.
 */
export function edgeToPath(edge: RoutedEdge, crossing: CrossingRender = 'arc', side?: HopSideResolver): string {
    const points = edge.points;
    if (points.length < 2) return '';
    const crossings = crossing === 'none' ? undefined : edge.crossings;
    let d = `M ${points[0].x} ${points[0].y}`;
    for (let i = 1; i < points.length; i++) d += segmentD(points[i - 1], points[i], crossings, crossing, side, false);
    return d;
}

/**
 * Ein gerades Stück p→q als Fortsetzung eines `d`-Strings (beginnt mit
 * „ L"), samt Bögen/Lücken an seinen Kreuzungen. `reversed`: das Stück wird
 * GEGEN seine ursprüngliche Richtung durchlaufen (verkettete Engine-Striche,
 * s. `chainSegments`) — die Bogenseite wird dann in der ursprünglichen
 * Richtung bestimmt und das Sweep-Flag gedreht, damit der Bogen auf
 * derselben Seite bleibt wie beim einzeln gezeichneten Strich.
 */
function segmentD(
    p: { x: number; y: number },
    q: { x: number; y: number },
    crossings: RoutedEdge['crossings'],
    crossing: CrossingRender,
    side: HopSideResolver | undefined,
    reversed: boolean,
): string {
    if (!crossings?.length) return ` L ${q.x} ${q.y}`;
    // Standard-Halbbreite, wenn die Engine keine mitgibt; Lücken schmaler
    // als Bögen — „leichte Unterbrechung".
    const R0 = crossing === 'gap' ? GAP_R : HOP_R;
    const dx = q.x - p.x, dy = q.y - p.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 1) return ` L ${q.x} ${q.y}`;
    const ux = dx / segLen, uy = dy / segLen;

    // Kreuzungen auf diesem Segment finden (Projektion t, Abstand < 2);
    // Halbbreite je Kreuzung aus der Engine (verschmolzene Bögen sind
    // breiter), sonst Standard.
    const hits: { t: number; r: number }[] = [];
    for (const c of crossings) {
        const t = (c.x - p.x) * ux + (c.y - p.y) * uy;
        const dist = Math.abs((c.x - p.x) * -uy + (c.y - p.y) * ux);
        const r = c.r !== undefined ? (crossing === 'gap' ? Math.max(1, c.r - 1) : c.r) : R0;
        if (t > r && t < segLen - r && dist < 2) hits.push({ t, r });
    }
    if (hits.length === 0) return ` L ${q.x} ${q.y}`;
    hits.sort((m, n) => m.t - n.t);

    // Dicht beieinanderliegende Kreuzungen zu Clustern zusammenfassen:
    // überlappende oder fast berührende Bögen/Lücken werden eine gemeinsame.
    const clusters: { start: number; end: number }[] = [];
    for (const { t, r } of hits) {
        const last = clusters[clusters.length - 1];
        if (last && t - r <= last.end + HOP_MERGE_GAP) {
            last.end = Math.max(last.end, t + r);
        } else {
            clusters.push({ start: t - r, end: t + r });
        }
    }

    // Ellipsen-Hauptachse entlang des Segments ausrichten, damit breite
    // Bögen flach über die Kreuzungsgruppe spannen.
    const rot = (Math.atan2(uy, ux) * 180) / Math.PI;
    let d = '';
    for (const c of clusters) {
        const bx = p.x + ux * c.start, by = p.y + uy * c.start;
        const ax = p.x + ux * c.end, ay = p.y + uy * c.end;
        d += ` L ${bx} ${by}`;
        if (crossing === 'gap') {
            // Stift anheben: die Lücke zeigt „hier keine Verbindung".
            d += ` M ${ax} ${ay}`;
        } else {
            const rx = (c.end - c.start) / 2;
            const ry = Math.min(rx, HOP_R + 3); // Einzelbogen bleibt Halbkreis, breite Bögen etwas höher
            const mid = (c.start + c.end) / 2;
            const s0 = side
                ? side.sweep(p.x + ux * mid, p.y + uy * mid, reversed ? -ux : ux, reversed ? -uy : uy, rx)
                : 0;
            const sweep = reversed ? 1 - s0 : s0;
            d += ` A ${rx} ${ry} ${rot} 0 ${sweep} ${ax} ${ay}`;
        }
    }
    return d + ` L ${q.x} ${q.y}`;
}

/** `d`-String eines Engine-Zeichenstrichs (ein Segment, ggf. mit Hop-Bögen). */
export function strokeToPath(s: EdgeStroke, crossing: CrossingRender = 'arc', side?: HopSideResolver): string {
    return edgeToPath(
        { id: '', fromId: '', toId: '', points: [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }], crossings: s.crossings },
        crossing,
        side,
    );
}

/** Ein gezeichnetes Stück: Engine-Strich oder dessen beschnittener Teil. */
interface DrawSeg {
    x1: number; y1: number; x2: number; y2: number;
    crossings?: EdgeStroke['crossings'];
}

/** Ein Linienzug aus verketteten Stücken, mit seinem Umriss. */
interface DrawChain {
    d: string;
    minX: number; minY: number; maxX: number; maxY: number;
}

const endKey = (x: number, y: number) => `${Math.round(x * 100)},${Math.round(y * 100)}`;

/**
 * Stücke zu durchgehenden Linienzügen VERKETTEN (2026-10-05: stockende
 * Navigation, „Verdickungen" in regelmäßigen Abständen). Die Engine liefert
 * kurze Segmente, die an jeder Ebene enden; jedes als eigener Teilpfad trägt
 * an beiden Enden eine eckige Kappe, die sich mit der des Nachbarn überlappt
 * — herausgezoomt sichtbar als Punkt an jeder Naht. Im Linienzug gibt es
 * keine Kappen an den Nähten mehr, nur noch Ecken (miter = dieselbe Fläche
 * wie zwei überlappende eckige Kappen im rechten Winkel).
 *
 * Verkettet wird an einem gemeinsamen Endpunkt, wenn dort genau zwei Enden
 * liegen; bei mehr (Einmündung) nur geradeaus. Gezeichnet wird exakt
 * dieselbe Menge an Stücken — auch die Zwischenpunkte bleiben, damit Bögen
 * und Lücken je Stück so entstehen wie einzeln gezeichnet.
 */
function chainSegments(segs: DrawSeg[], crossing: CrossingRender, side: HopSideResolver | undefined): DrawChain[] {
    const n = segs.length;
    const ends = new Map<string, number[]>(); // Endpunkt → kodierte Enden (Index·2 + Ende)
    const keyA = new Array<string>(n);
    const keyB = new Array<string>(n);
    const visited = new Uint8Array(n);
    const chains: DrawChain[] = [];
    const emit = (items: { seg: DrawSeg; reversed: boolean }[]): void => {
        const first = items[0];
        let x = first.reversed ? first.seg.x2 : first.seg.x1;
        let y = first.reversed ? first.seg.y2 : first.seg.y1;
        let d = `M ${x} ${y}`;
        let minX = x, minY = y, maxX = x, maxY = y;
        const cr = crossing === 'none' ? undefined : crossing;
        for (const { seg, reversed } of items) {
            const qx = reversed ? seg.x1 : seg.x2, qy = reversed ? seg.y1 : seg.y2;
            d += segmentD({ x, y }, { x: qx, y: qy }, cr ? seg.crossings : undefined, crossing, side, reversed);
            x = qx; y = qy;
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        chains.push({ d, minX, minY, maxX, maxY });
    };
    for (let i = 0; i < n; i++) {
        const s = segs[i];
        if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < 0.01) {
            // Punkt-Strich: bleibt für sich (keine Richtung zum Verketten).
            visited[i] = 1;
            emit([{ seg: s, reversed: false }]);
            continue;
        }
        keyA[i] = endKey(s.x1, s.y1);
        keyB[i] = endKey(s.x2, s.y2);
        for (const [k, code] of [[keyA[i], i * 2], [keyB[i], i * 2 + 1]] as [string, number][]) {
            const list = ends.get(k);
            if (list) list.push(code); else ends.set(k, [code]);
        }
    }
    /** Nächstes Stück am Endpunkt `key`, wenn man in Richtung (wx, wy) dort ankommt. */
    const next = (key: string, cur: number, wx: number, wy: number): number => {
        const list = ends.get(key)!;
        if (list.length === 2) {
            const code = list[0] >> 1 === cur ? list[1] : list[0];
            return visited[code >> 1] ? -1 : code;
        }
        for (const code of list) {
            const j = code >> 1;
            if (j === cur || visited[j]) continue;
            const t = segs[j];
            // Richtung vom gemeinsamen Punkt weg
            let ox = t.x2 - t.x1, oy = t.y2 - t.y1;
            if (code & 1) { ox = -ox; oy = -oy; }
            const len = Math.hypot(ox, oy);
            if ((ox * wx + oy * wy) / len > 0.9999) return code;
        }
        return -1;
    };
    for (let i = 0; i < n; i++) {
        if (visited[i]) continue;
        visited[i] = 1;
        const items: { seg: DrawSeg; reversed: boolean }[] = [{ seg: segs[i], reversed: false }];
        const s = segs[i];
        const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
        // vorwärts ab dem Ende B
        let cur = i, key = keyB[i], wx = (s.x2 - s.x1) / len, wy = (s.y2 - s.y1) / len;
        for (;;) {
            const code = next(key, cur, wx, wy);
            if (code < 0) break;
            const j = code >> 1, t = segs[j], atB = (code & 1) === 1;
            visited[j] = 1;
            items.push({ seg: t, reversed: atB });
            const l = Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
            wx = (atB ? t.x1 - t.x2 : t.x2 - t.x1) / l;
            wy = (atB ? t.y1 - t.y2 : t.y2 - t.y1) / l;
            key = atB ? keyA[j] : keyB[j];
            cur = j;
        }
        // rückwärts ab dem Anfang A
        cur = i; key = keyA[i]; wx = (s.x1 - s.x2) / len; wy = (s.y1 - s.y2) / len;
        for (;;) {
            const code = next(key, cur, wx, wy);
            if (code < 0) break;
            const j = code >> 1, t = segs[j], atB = (code & 1) === 1;
            visited[j] = 1;
            // Im fertigen Zug läuft das Stück AUF den gemeinsamen Punkt zu.
            items.unshift({ seg: t, reversed: !atB });
            const l = Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
            wx = (atB ? t.x1 - t.x2 : t.x2 - t.x1) / l;
            wy = (atB ? t.y1 - t.y2 : t.y2 - t.y1) / l;
            key = atB ? keyA[j] : keyB[j];
            cur = j;
        }
        emit(items);
    }
    return chains;
}

/**
 * Räumliches Fach eines Linienzugs: die kleinste Zelle eines Quadtrees
 * (Kante `base`·2^Stufe), in die sein Umriss ganz passt; was jede Rasterlinie
 * kreuzt, landet in „root". So hat jedes Fach einen engen Umriss — der
 * Browser überspringt beim Rastern einer Kachel alle Fächer außerhalb.
 */
function cellOf(c: DrawChain, base: number): string {
    let size = base;
    for (let level = 0; level < 12; level++, size *= 2) {
        const cx = Math.floor(c.minX / size), cy = Math.floor(c.minY / size);
        if (cx === Math.floor(c.maxX / size) && cy === Math.floor(c.maxY / size)) return `${level}_${cx}_${cy}`;
    }
    return 'root';
}

/** Ein Zeichen-Element für die Kanten-Ebene eines Renderers. */
export interface EdgeDrawItem {
    key: string;
    d: string;
    /** Pfeilspitze (marker-end) an dieses Element hängen. */
    arrow: boolean;
}

/** Toleranz (px) für „liegt auf dem Strich" beim Beschneiden. */
const CLIP_EPS = 0.5;

/**
 * Teilstücke eines Strichs (Parameter 0…Länge), die von den Polylinien der
 * gegebenen Kanten tatsächlich BENUTZT werden — Vereinigung der kollinearen
 * Überlappungen. Nötig, weil die Engine an einem Segment auch Kanten als
 * Eigentümer führt, die nur einen Teil davon (oder nach ihrer Polylinie
 * gar nichts) benutzen: PhasenTest 214 von 3220 (Strich, Eigentümer)-Paaren
 * teilweise, 65 davon 0 px. Ein Highlight, das den ganzen Strich zeichnet,
 * endet dann irgendwo an einer Einmündung statt am Knoten (2026-09-15).
 */
function strokeCoverage(s: EdgeStroke, edges: RoutedEdge[]): [number, number][] {
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    if (len < 0.01) return [];
    // Rückfall-Kante ohne Polylinie: der Strich gilt ganz als benutzt — die
    // Eigentümer-Angabe der Engine ist alles, was es gibt.
    if (edges.some(e => e.fallback)) return [[0, len]];
    const ux = (s.x2 - s.x1) / len, uy = (s.y2 - s.y1) / len;
    const iv: [number, number][] = [];
    for (const e of edges) {
        for (let i = 1; i < e.points.length; i++) {
            const p = e.points[i - 1], q = e.points[i];
            const dp = Math.abs((p.x - s.x1) * -uy + (p.y - s.y1) * ux);
            const dq = Math.abs((q.x - s.x1) * -uy + (q.y - s.y1) * ux);
            if (dp > CLIP_EPS || dq > CLIP_EPS) continue;
            const tp = (p.x - s.x1) * ux + (p.y - s.y1) * uy;
            const tq = (q.x - s.x1) * ux + (q.y - s.y1) * uy;
            const a = Math.max(0, Math.min(tp, tq)), b = Math.min(len, Math.max(tp, tq));
            if (b - a > CLIP_EPS) iv.push([a, b]);
        }
    }
    iv.sort((m, n) => m[0] - n[0]);
    const out: [number, number][] = [];
    for (const [a, b] of iv) {
        const last = out[out.length - 1];
        if (last && a <= last[1] + CLIP_EPS) last[1] = Math.max(last[1], b);
        else out.push([a, b]);
    }
    // Ganz abgedeckt → ein Stück in voller Länge (kein Zittern an den Enden)
    if (out.length === 1 && out[0][0] <= CLIP_EPS && out[0][1] >= len - CLIP_EPS) return [[0, len]];
    return out;
}

/**
 * Was ein Renderer für die Kanten zeichnet — EINE Quelle für GraphView,
 * Minigraph, SVG-Export und Import-Vorschau.
 *
 * Mit `strokes` (gemergtes Routing 'm1'/'line'): jeder Engine-Strich, auf
 * dem mindestens eine gewählte Kante läuft, GENAU EINMAL — so zeichnet die
 * Library-Demo, geteilte Trunks werden nicht dunkler (2026-09-10).
 * Sind NICHT alle Eigentümer eines Strichs gewählt (Highlight-Pass), wird
 * der Strich auf die Teilstücke BESCHNITTEN, die die gewählten Kanten laut
 * ihrer Polylinie benutzen (`strokeCoverage`); beim Basis-Pass (alle
 * gewählt) bleibt der Strich, wie die Engine ihn liefert.
 * Rückfall-Kanten (`fallback`, kein durchgehender Weg über die Engine-
 * Segmente) bekommen KEINE eigene Linie (2026-09-16: keine strichlierten
 * Linien mehr) — gezeichnet werden nur die Engine-Striche, die sie
 * besitzen, ggf. mit Lücke; ihre `points` (Roh-Polylinie) sind keine
 * Zeichenquelle. Pfeilspitzen sitzen nicht an den Strichen (die enden an
 * Einmündungen), sondern an einem 1-px-Stummel am Ziel-Anschluss jeder
 * Kante (bei Rückfall-Kanten senkrecht von oben); mehrere Kanten mit
 * demselben Ziel-Anschluss (Fan-Merge) teilen sich EINE Spitze.
 *
 * Ohne `strokes` (Routing 'poly'/'ortho'/'spline', alte Snapshots): die
 * Polygonzüge je Kante, Pfeil am Ende; Rückfall-Kanten entfallen.
 *
 * `cellSize` (Welt-px): die Striche auf mehrere Elemente nach räumlichen
 * Fächern verteilen — nur für das große Grundbild (`layoutToSvg`); Highlight
 * und kleine Graphen bleiben bei einem Element.
 */
export function edgeDrawItems(
    layout: Pick<HarrisLayout, 'nodes' | 'edges' | 'strokes'>,
    pick: (edgeId: string) => boolean,
    crossing: CrossingRender,
    arrows: boolean,
    cellSize?: number,
): EdgeDrawItem[] {
    const out: EdgeDrawItem[] = [];
    // Bogenseite je Kreuzung: weg vom nächsten Knoten (nur im ARC-Modus relevant)
    const side = crossing === 'arc' ? buildHopSideResolver(layout.nodes) : undefined;
    if (!layout.strokes) {
        for (const e of layout.edges) {
            if (!pick(e.id) || e.fallback) continue;
            const d = edgeToPath(e, crossing, side);
            if (d) out.push({ key: e.id, d, arrow: arrows });
        }
        return out;
    }
    // Striche einsammeln, zu Linienzügen verketten (`chainSegments`) und als
    // Teilpfade schreiben. Ohne `cellSize` EIN Element (2026-09-19: je Strich
    // ein eigenes <path> machte den Graph-Screen träge — Gross2000: 118 216
    // Striche, Median 33 px); mit `cellSize` ein Element je räumlichem Fach
    // (2026-10-05): der eine Pfad über den ganzen Graphen zwang den Browser,
    // für JEDE Kachel alle Striche durchzurechnen.
    let edgeById: Map<string, RoutedEdge> | null = null;
    const segs: DrawSeg[] = [];
    for (const s of layout.strokes) {
        const picked = s.edgeIds.filter(pick);
        if (picked.length === 0) continue;
        if (picked.length === s.edgeIds.length) {
            segs.push(s);
            continue;
        }
        edgeById ??= new Map(layout.edges.map(e => [e.id, e]));
        const edges = picked.map(id => edgeById!.get(id)).filter((e): e is RoutedEdge => e !== undefined);
        const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
        const ux = (s.x2 - s.x1) / len, uy = (s.y2 - s.y1) / len;
        for (const [a, b] of strokeCoverage(s, edges)) {
            segs.push({
                x1: s.x1 + ux * a, y1: s.y1 + uy * a,
                x2: s.x1 + ux * b, y2: s.y1 + uy * b,
                crossings: s.crossings,
            });
        }
    }
    const chains = chainSegments(segs, crossing, side);
    if (cellSize === undefined) {
        if (chains.length > 0) out.push({ key: 'strokes', d: chains.map(c => c.d).join(' '), arrow: false });
    } else {
        const cells = new Map<string, string[]>();
        for (const c of chains) {
            const k = cellOf(c, cellSize);
            const list = cells.get(k);
            if (list) list.push(c.d); else cells.set(k, [c.d]);
        }
        for (const [k, parts] of cells) out.push({ key: `strokes-${k}`, d: parts.join(' '), arrow: false });
    }
    if (!arrows) return out;
    const seenTips = new Set<string>();
    for (const e of layout.edges) {
        if (!pick(e.id) || e.points.length < 2) continue;
        const q = e.points[e.points.length - 1];
        // Rückfall-Kante: die Roh-Polylinie ist diagonal, der Stummel kommt
        // senkrecht von oben an den Ziel-Anschluss (Richtung oben = jünger).
        const p = e.fallback ? { x: q.x, y: q.y - 1 } : e.points[e.points.length - 2];
        const tipKey = `${Math.round(q.x * 10)},${Math.round(q.y * 10)}`;
        if (seenTips.has(tipKey)) continue;
        seenTips.add(tipKey);
        const len = Math.hypot(q.x - p.x, q.y - p.y);
        if (len < 0.01) continue;
        const t = Math.min(1, len) / len;
        out.push({ key: `a${e.id}`, d: `M ${q.x - (q.x - p.x) * t} ${q.y - (q.y - p.y) * t} L ${q.x} ${q.y}`, arrow: true });
    }
    return out;
}
