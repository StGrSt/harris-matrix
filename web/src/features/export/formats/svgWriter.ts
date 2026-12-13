/**
 * DOM-freier SVG-Writer (2026-09-05): zeichnet ein `HarrisLayout` als
 * eigenständige SVG-Zeichenkette — ohne Mantine-CSS-Variablen, ohne
 * getComputedStyle, also auch für Graphen, die nie auf dem Bildschirm
 * waren (Export-Bereich: jeder Bild-Export ist ein eigener Engine-Lauf,
 * 2026-09-05).
 *
 * Zeichenreihenfolge wie GraphView: Bänder → Gruppen → Gruppenphasen → Kanten →
 * Zeitgleich-Linien → Knoten → Gruppen-Namen. Maße und Konventionen
 * (Band-Einrückung, Beschriftungs-Kästchen links, 15-px-Schriftband der
 * Gruppen, Hop-Bögen aus edgePath.ts, Typ-Formen aus suTypeShapes) sind
 * dieselben; die Farben sind für hellen Hintergrund fest verdrahtet.
 *
 * Die Schalter `showGroups`/`showPeriods` sind reine RENDER-Schalter
 * („mitrechnen, aber nicht zeichnen" — Anordnung bleibt). Ob Gruppen/
 * Perioden überhaupt in den Engine-Lauf gehen, entscheidet der Aufrufer
 * VOR dem Layout.
 */

import { shapePathD, shapePolygonPoints } from '../../../state/config/suTypeShapes';
import { inkOnWhite, isFaintOnWhite, nodeFillHex, readableTextColor } from '../../../state/config/groupColors';
import type { SuTypeShape } from '../../../state/types/domain';
import { contemporaryPrimitives } from '../../graph/layout/contemporaryDraw';
import { edgeDrawItems, type CrossingRender } from '../../graph/layout/edgePath';
import { bandFillOpacity, type RenderConfig } from '../../graph/layout/renderConfig';
import { GROUP_LABEL_BAND, GROUP_LABEL_FONT, GROUP_LABEL_PAD, bandLabelBox, fitLabel, fittedFontSize } from '../../graph/layout/nodeLabel';
import type { HarrisLayout } from '../../graph/layout/types';

export interface SvgWriterOptions {
    /** Gruppen-Rahmen und -Namen zeichnen. */
    showGroups: boolean;
    /** Perioden-/Phasen-Bänder samt Beschriftung zeichnen. */
    showPeriods: boolean;
    crossingStyle: 'ARCS' | 'GAPS' | 'NONE';
    showArrowheads: boolean;
    periodBandStyle: 'FILL' | 'OUTLINE';
    /** Zeitgleich-Klassen in exklusiver Zeile (fehlt = 'HALO'). */
    contemporaryStyle?: RenderConfig['contemporaryStyle'];
    /** Zeichenform je Layout-Knoten-Id (fehlt = Rechteck). */
    shapeOf?: (nodeId: string) => SuTypeShape | undefined;
    /** Typ-Farbe je Layout-Knoten-Id (fehlt = weiß). */
    fillOf?: (nodeId: string) => string | undefined;
    /** Rand in Gruppenfarbe (Gruppen mit display 'NODE_BORDER'; fehlt = grau, 1 px). */
    borderOf?: (nodeId: string) => string | undefined;
    /**
     * Umrandungs-Farben je Layout-Knoten-Id (freie Attribute, 2026-10-31):
     * je Farbe ein Ring in der Knotenform, 3 px außerhalb der Box bzw. des
     * vorigen Rings. Fehlt/leer = keine Ringe.
     */
    ringsOf?: (nodeId: string) => string[] | undefined;
    /** Kantenfarbe (fehlt = Grau wie `dimmed`); s. renderConfig › edgeStrokeHex. */
    edgeColor?: string;
    /** Virtuelle Gruppen (Basis-Ids, 2026-11-06): nur blasser Rahmen, und nur mit `showVirtualFrames` (fehlt = an). */
    virtualGroupIds?: ReadonlySet<string>;
    showVirtualFrames?: boolean;
    /** Hintergrund; null = transparent. */
    background?: string | null;
    /** Rand um die Zeichnung (px). */
    padding?: number;
}

export interface SvgResult {
    svg: string;
    width: number;
    height: number;
    /** Linke obere Ecke der Zeichnung in Layout-Koordinaten (viewBox-Ursprung). */
    x: number;
    y: number;
}

// Konventionen aus GraphView (dort nicht exportiert — Renderer-intern).
const BAND_INSET = 10;
const BAND_LABEL_W = 36;
const BAND_LABEL_GAP = 6;
/** Kantenlänge (Welt-px) der räumlichen Fächer, auf die die Kanten-Striche verteilt werden. */
const EDGE_CELL = 2048;

export const SVG_FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const C_DIMMED = '#868e96';
const C_BORDER = '#ced4da';
const C_BODY = '#ffffff';
/** Rahmen virtueller Gruppen: sehr blass, hell. */
const C_VIRTUAL = '#adb5bd';
/** Abstand der Attribut-Umrandungen (px) zur Box bzw. zum vorigen Ring. */
const RING_STEP = 3;

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const n = (v: number) => (Math.round(v * 100) / 100).toString();

/** Ecken der Kontur-Loops runden (auch GraphView). */
export function roundedLoop(loop: { x: number; y: number }[]): string {
    const len = loop.length;
    if (len < 3) return '';
    const parts: string[] = [];
    for (let i = 0; i < len; i++) {
        const prev = loop[(i + len - 1) % len], cur = loop[i], next = loop[(i + 1) % len];
        const lenIn = Math.hypot(cur.x - prev.x, cur.y - prev.y);
        const lenOut = Math.hypot(next.x - cur.x, next.y - cur.y);
        const r = Math.min(12, lenIn / 2, lenOut / 2);
        const inX = cur.x - ((cur.x - prev.x) / (lenIn || 1)) * r;
        const inY = cur.y - ((cur.y - prev.y) / (lenIn || 1)) * r;
        const outX = cur.x + ((next.x - cur.x) / (lenOut || 1)) * r;
        const outY = cur.y + ((next.y - cur.y) / (lenOut || 1)) * r;
        parts.push(`${i === 0 ? `M${n(inX)},${n(inY)}` : `L${n(inX)},${n(inY)}`} Q${n(cur.x)},${n(cur.y)} ${n(outX)},${n(outY)}`);
    }
    return parts.join(' ') + ' Z';
}

export function layoutToSvg(layout: HarrisLayout, opts: SvgWriterOptions): SvgResult {
    const pad = opts.padding ?? 24;
    const bands = opts.showPeriods ? layout.periodBands : [];
    let maxDepth = -1;
    for (const b of bands) if (b.kind === 'period') maxDepth = Math.max(maxDepth, b.depth);
    const gutter = maxDepth < 0 ? 0 : maxDepth * BAND_INSET + BAND_LABEL_GAP + BAND_LABEL_W;
    const x0 = -gutter - pad;
    const y0 = -pad;
    const width = layout.width + gutter + 2 * pad;
    const height = layout.height + 2 * pad;
    const crossing: CrossingRender = opts.crossingStyle === 'ARCS' ? 'arc' : opts.crossingStyle === 'GAPS' ? 'gap' : 'none';

    const out: string[] = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="${n(x0)} ${n(y0)} ${n(width)} ${n(height)}" font-family="${SVG_FONT}">`);
    out.push('<defs>');
    out.push('<marker id="hma-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto-start-reverse">');
    const edgeColor = opts.edgeColor ?? C_DIMMED;
    out.push(`<path d="M 0 0 L 10 5 L 0 10 z" fill="${edgeColor}"/>`);
    out.push('</marker>');
    out.push('</defs>');
    if (opts.background !== null) {
        out.push(`<rect x="${n(x0)}" y="${n(y0)}" width="${n(width)}" height="${n(height)}" fill="${opts.background ?? C_BODY}"/>`);
    }

    // EBENEN (2026-11-18: Kanten verlaufen unterhalb von Gruppenrahmen und
    // Beschriftungen): Flächen von Bändern, Rahmen und Gruppenphasen
    // liegen UNTER den Kanten, ihre Linien und Beschriftungen DARÜBER.
    const overEdges: string[] = [];

    // ── Bänder ───────────────────────────────────────────────────────────
    if (bands.length > 0) {
        out.push('<g id="bands">');
        const outlineOnly = opts.periodBandStyle === 'OUTLINE';
        bands.forEach((band, i) => {
            const isGhost = band.kind === 'ghost';
            // Zu helle Bandfarben (Weiß …): Linien/Schrift abgedunkelt, die
            // Fläche bekommt einen Rand (2026-10-13).
            const ink = inkOnWhite(band.color);
            const faint = isFaintOnWhite(band.color);
            const grow = (Math.max(maxDepth, 0) - band.depth) * BAND_INSET;
            const bandX = -grow;
            const bandW = layout.width + 2 * grow;
            const attrs: string[] = [
                `x="${n(bandX)}" y="${n(band.y)}" width="${n(bandW)}" height="${n(band.height)}"`,
                `fill="${isGhost || outlineOnly ? 'none' : band.color}"`,
            ];
            if (!isGhost && !outlineOnly) attrs.push(`fill-opacity="${n(bandFillOpacity(band.depth, 'light'))}"`);
            if (!isGhost && !outlineOnly && faint) attrs.push(`stroke="${ink}" stroke-opacity="0.5" stroke-width="1"`);
            if (outlineOnly && !isGhost) {
                attrs.push(`stroke="${ink}" stroke-opacity="${band.depth > 0 ? 0.55 : 0.8}" stroke-width="${band.depth > 0 ? 1 : 1.5}" rx="4"`);
                if (band.depth > 0) attrs.push('stroke-dasharray="5 4"');
            }
            out.push(`<rect ${attrs.join(' ')}/>`);
            if (i > 0 && !outlineOnly) {
                out.push(`<line x1="${n(bandX)}" y1="${n(band.y)}" x2="${n(bandX + bandW)}" y2="${n(band.y)}" stroke="${isGhost ? C_DIMMED : ink}" stroke-opacity="${band.depth > 0 ? 0.35 : 0.5}" stroke-width="1" stroke-dasharray="${band.depth > 0 ? '3 4' : '6 4'}"/>`);
            }
            // Beschriftung IM Band (Demo-Konvention der Engine: 10 px halbfett,
            // oben links); Perioden zusätzlich das vertikale Kästchen links.
            if (band.kind === 'period') {
                overEdges.push(`<text x="${n(bandX + 6)}" y="${n(band.y + 12)}" font-size="10" font-weight="600" fill="${ink}" fill-opacity="0.8">${esc(band.name)}</text>`);
            }
            if (band.kind === 'period' && band.depth === 0) {
                const { fontSize: fs, length: boxH } = bandLabelBox(band.name, band.height);
                const boxW = BAND_LABEL_W;
                const boxX = bandX - BAND_LABEL_GAP - boxW;
                const boxY = band.y + (band.height - boxH) / 2;
                const cx = boxX + boxW / 2, cy = boxY + boxH / 2;
                overEdges.push(`<rect x="${n(boxX)}" y="${n(boxY)}" width="${n(boxW)}" height="${n(boxH)}" rx="5" fill="${C_BODY}" stroke="${ink}" stroke-width="1.5" stroke-opacity="0.9"/>`);
                overEdges.push(`<text x="${n(cx)}" y="${n(cy)}" transform="rotate(-90, ${n(cx)}, ${n(cy)})" text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="700" fill="${ink}">${esc(band.name)}</text>`);
            }
        });
        out.push('</g>');
    }

    // ── Gruppen-Rahmen ───────────────────────────────────────────────────
    if (opts.showGroups && layout.groups.length > 0) {
        out.push('<g id="groups">');
        for (const g of layout.groups) {
            const virtual = opts.virtualGroupIds?.has(g.id.split('@@')[0]) ?? false;
            if (virtual && opts.showVirtualFrames === false) continue;
            const fillAttr = virtual ? 'fill="none"' : `fill="${g.color}" fill-opacity="${g.hull ? 0.03 : 0.08}"`;
            const strokeAttr = virtual
                ? `stroke="${C_VIRTUAL}" stroke-width="1" stroke-opacity="0.45" stroke-dasharray="2 4"`
                : `stroke="${g.color}" stroke-width="1.5" stroke-opacity="0.7"${g.hull ? ' stroke-dasharray="6 4"' : g.part ? ' stroke-dasharray="4 3"' : ''}`;
            const shape = g.outline?.length
                ? `<path d="${g.outline.map(roundedLoop).join(' ')}" fill-rule="evenodd"`
                : `<rect x="${n(g.x)}" y="${n(g.y)}" width="${n(g.width)}" height="${n(g.height)}" rx="8"`;
            if (!virtual) out.push(`${shape} ${fillAttr}/>`);
            overEdges.push(`${shape} fill="none" ${strokeAttr}/>`);
        }
        out.push('</g>');
    }

    // ── Gruppenphasen-Bänder (Library ≥ 2.5.0) ───────────────────────────
    // NACH den Rahmen, anders als sie: gestrichelt, kaum gefüllt (Demo der
    // Library). Der Name steht oben links in der Schriftzone, die die Engine
    // über der ersten Reihe freihält. Zeitgleich gesetzte Gruppenphasen
    // haben keine Geometrie — gezeichnet wird dafür nichts.
    const gpBands = opts.showGroups ? (layout.groupPhaseBands ?? []) : [];
    if (gpBands.length > 0) {
        out.push('<g id="group-phases">');
        for (const b of gpBands) {
            out.push(`<rect x="${n(b.x)}" y="${n(b.y)}" width="${n(b.width)}" height="${n(b.height)}" rx="5" fill="${b.color}" fill-opacity="0.07"/>`);
            overEdges.push(`<rect x="${n(b.x)}" y="${n(b.y)}" width="${n(b.width)}" height="${n(b.height)}" rx="5" fill="none" stroke="${b.color}" stroke-width="1" stroke-opacity="0.75" stroke-dasharray="5 3"/>`);
            overEdges.push(`<text x="${n(b.x + GROUP_LABEL_PAD)}" y="${n(b.y + 11)}" font-size="10" font-weight="600" font-style="italic" fill="${b.color}" fill-opacity="0.9">${esc(b.name)}</text>`);
        }
        out.push('</g>');
    }

    // ── Zeitgleich-Klassen (beide Engine-Modi): hinter Kanten und Knoten;
    //    Geometrie aus contemporaryDraw.ts wie in GraphView ──
    const cells = layout.contemporaryLinks ?? [];
    if (cells.length > 0) {
        const nodeById = new Map(layout.nodes.map(nd => [nd.id, nd]));
        out.push(`<g id="contemporary-cells" stroke="${C_DIMMED}" fill="${C_DIMMED}">`);
        for (const l of cells) {
            // Ringe der Attribute vergrößern den Knoten — der Verbinder weicht aus.
            const growOf = (id: string) => (opts.ringsOf?.(id)?.length ?? 0) * RING_STEP;
            for (const p of contemporaryPrimitives(l, opts.contemporaryStyle ?? 'HALO', id => nodeById.get(id), growOf)) {
                if (p.kind === 'capsule') {
                    out.push(`<rect x="${n(p.x)}" y="${n(p.y)}" width="${n(p.w)}" height="${n(p.h)}" rx="${n(p.h / 2)}" fill-opacity="0.1" stroke-width="1" stroke-dasharray="4 3"/>`);
                } else if (p.kind === 'line') {
                    out.push(`<line x1="${n(p.x1)}" y1="${n(p.y1)}" x2="${n(p.x2)}" y2="${n(p.y2)}" stroke-width="1.5"${p.dotted ? ' stroke-dasharray="1 4" stroke-linecap="round"' : ''}/>`);
                } else {
                    out.push(`<circle cx="${n(p.cx)}" cy="${n(p.cy)}" r="${n(p.r)}" stroke="none"/>`);
                }
            }
        }
        out.push('</g>');
    }

    // ── Kanten ───────────────────────────────────────────────────────────
    // stroke-linecap square: Engine-Striche sind einzelne Pfade — ohne Kappen
    // bleibt an jeder Außenecke eine Kerbe (wie GraphView, 2026-09-15).
    out.push(`<g id="edges" fill="none" stroke="${edgeColor}" stroke-width="1.5" stroke-linecap="square">`);
    // Striche als verkettete Linienzüge, auf räumliche Fächer verteilt
    // (EDGE_CELL): der Browser rastert je Kachel nur die Fächer in Reichweite.
    for (const item of edgeDrawItems(layout, () => true, crossing, opts.showArrowheads, EDGE_CELL)) {
        out.push(`<path d="${item.d}"${item.arrow ? ' marker-end="url(#hma-arrow)"' : ''}/>`);
    }
    out.push('</g>');
    if (overEdges.length > 0) out.push('<g id="frames-labels">', ...overEdges, '</g>');

    // ── Knoten ───────────────────────────────────────────────────────────
    out.push('<g id="nodes">');
    for (const node of layout.nodes) {
        const shape = opts.shapeOf?.(node.id) ?? 'RECT';
        // Füllung DECKEND (Typfarbe über Weiß gemischt) — Band oder Rahmen
        // hinter dem Knoten färben ihn nicht mit; Schrift in Dunkel oder
        // Weiß, je nachdem, was gegen die Füllung den höheren Kontrast hat.
        const typeColor = opts.fillOf?.(node.id);
        const fillHex = nodeFillHex(typeColor) ?? C_BODY;
        const fill = `fill="${fillHex}"`;
        const textColor = readableTextColor(fillHex);
        const border = opts.borderOf?.(node.id);
        const stroke = border ? `stroke="${border}" stroke-width="2.5"` : `stroke="${C_BORDER}" stroke-width="1"`;
        const w = node.width, h = node.height;
        const label = fitLabel(node.name, w, shape);
        const fs = fittedFontSize(node.name, w, shape);
        out.push(`<g transform="translate(${n(node.x)}, ${n(node.y)})">`);
        if (shape === 'ELLIPSE') {
            out.push(`<ellipse cx="${n(w / 2)}" cy="${n(h / 2)}" rx="${n(w / 2)}" ry="${n(h / 2)}" ${fill} ${stroke}/>`);
        } else {
            const pathD = shapePathD(shape, w, h);
            const poly = pathD ? null : shapePolygonPoints(shape, w, h);
            if (pathD) out.push(`<path d="${pathD}" ${fill} ${stroke} stroke-linejoin="round"/>`);
            else if (poly) out.push(`<polygon points="${poly}" ${fill} ${stroke} stroke-linejoin="round"/>`);
            else out.push(`<rect width="${n(w)}" height="${n(h)}" rx="4" ${fill} ${stroke}/>`);
        }
        // Umrandungen freier Attribute (2026-10-31): dieselbe Form, je Ring
        // um RING_STEP px nach außen gewachsen, ohne Füllung.
        const rings = opts.ringsOf?.(node.id);
        if (rings && rings.length > 0) {
            rings.forEach((color, i) => {
                const d = RING_STEP * (i + 1);
                const rw = w + 2 * d, rh = h + 2 * d;
                const ringStroke = `fill="none" stroke="${color}" stroke-width="1.5"`;
                if (shape === 'ELLIPSE') {
                    out.push(`<ellipse cx="${n(w / 2)}" cy="${n(h / 2)}" rx="${n(rw / 2)}" ry="${n(rh / 2)}" ${ringStroke}/>`);
                } else {
                    const rd = shapePathD(shape, rw, rh);
                    const rp = rd ? null : shapePolygonPoints(shape, rw, rh);
                    const open = `<g transform="translate(${n(-d)}, ${n(-d)})">`;
                    if (rd) out.push(`${open}<path d="${rd}" ${ringStroke} stroke-linejoin="round"/></g>`);
                    else if (rp) out.push(`${open}<polygon points="${rp}" ${ringStroke} stroke-linejoin="round"/></g>`);
                    else out.push(`<rect x="${n(-d)}" y="${n(-d)}" width="${n(rw)}" height="${n(rh)}" rx="${n(4 + d)}" ${ringStroke}/>`);
                }
            });
        }
        out.push(`<text x="${n(w / 2)}" y="${n(h / 2)}" text-anchor="middle" dominant-baseline="central" font-size="${n(fs)}" fill="${textColor}">${esc(label)}</text>`);
        if (label !== node.name) out.push(`<title>${esc(node.name)}</title>`);
        out.push('</g>');
    }
    out.push('</g>');

    // ── Gruppen-Namen (oben auf den Kanten, wie GraphView) ───────────────
    if (opts.showGroups && layout.groups.length > 0) {
        out.push(`<g id="group-labels" font-size="${GROUP_LABEL_FONT}" font-weight="700">`);
        for (const g of layout.groups) {
            const virtual = opts.virtualGroupIds?.has(g.id.split('@@')[0]) ?? false;
            if (virtual && opts.showVirtualFrames === false) continue;
            const anchor = g.outlineRects?.length
                ? g.outlineRects.reduce((top, r) => (r.y < top.y || (r.y === top.y && r.x < top.x) ? r : top))
                : g;
            const style = virtual ? ` fill="${C_VIRTUAL}" fill-opacity="0.8" font-weight="500"` : ` fill="${g.color}"`;
            out.push(`<text x="${n(anchor.x + GROUP_LABEL_PAD)}" y="${n(anchor.y + GROUP_LABEL_BAND - 4)}"${style}>${esc(g.name)}</text>`);
        }
        out.push('</g>');
    }

    out.push('</svg>');
    return { svg: '<?xml version="1.0" encoding="UTF-8"?>\n' + out.join('\n'), width, height, x: x0, y: y0 };
}
