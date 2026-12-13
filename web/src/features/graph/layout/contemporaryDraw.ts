/**
 * Zeichen-Primitive für Zeitgleich-Klassen (2026-09-14; seit 2026-09-16 in
 * BEIDEN Engine-Modi — 'cell'/'cellEach' und 'contract' — derselbe
 * Klassen-Verbinder, über die Zeitgleich-Optionen
 * darstellbar).
 *
 * EINE Geometrie-Quelle für GraphView (JSX), den SVG-Export und den
 * Minigraph — die Renderer setzen die Primitive nur noch in ihre Ausgabe
 * um. Alles wird HINTER Kanten und Knoten gezeichnet (Library-Leitfaden)
 * und muss sich deutlich von einer Kante unterscheiden. Die drei Stile
 * entsprechen der Library-Demo: Halo · Doppelstrich · Perlenschnur.
 * Alte Snapshots mit nackten Stegen (ohne `height`/`memberIds`) bekommen
 * einen schlichten Strich. DOM-frei.
 */
import type { ContemporaryLink, PlacedNode } from './types';
import type { RenderConfig } from './renderConfig';

export type ContemporaryPrimitive =
    | { kind: 'capsule'; x: number; y: number; w: number; h: number }
    | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; dotted?: boolean }
    | { kind: 'dot'; cx: number; cy: number; r: number };

/** Abstand der beiden Striche beim Doppelstrich (px, Welt). */
const DOUBLE_GAP = 3;
/** Höhe der Endkappen des Doppelstrichs (px). */
const CAP_H = 8;
/** Perlen-Radius der Perlenschnur (px). */
const BEAD_R = 2.5;

/**
 * `growOf` (2026-11-06): um wie viele px ein Knoten durch seine
 * Attribut-Umrandungen nach außen wächst (Ringe × Abstand). Halo und
 * Doppelstrich dehnen sich um das Maximum der Klasse, die Perlen sitzen je
 * Knoten am äußersten Ring — so bleibt der Verbinder außerhalb der Ringe.
 */
export function contemporaryPrimitives(
    link: ContemporaryLink,
    style: RenderConfig['contemporaryStyle'],
    nodeOf: (id: string) => PlacedNode | undefined,
    growOf: (id: string) => number = () => 0,
): ContemporaryPrimitive[] {
    if (link.height === undefined || !link.memberIds) {
        return [{ kind: 'line', x1: link.x1, y1: link.y, x2: link.x2, y2: link.y }];
    }
    const grow = Math.max(0, ...link.memberIds.map(growOf));
    const x1 = link.x1 - grow;
    const x2 = link.x2 + grow;
    const h = link.height + 2 * grow;
    switch (style) {
        case 'HALO':
            return [{ kind: 'capsule', x: x1, y: link.y - h / 2, w: x2 - x1, h }];
        case 'DOUBLE':
            return [
                { kind: 'line', x1, y1: link.y - DOUBLE_GAP / 2, x2, y2: link.y - DOUBLE_GAP / 2 },
                { kind: 'line', x1, y1: link.y + DOUBLE_GAP / 2, x2, y2: link.y + DOUBLE_GAP / 2 },
                { kind: 'line', x1, y1: link.y - CAP_H / 2, x2: x1, y2: link.y + CAP_H / 2 },
                { kind: 'line', x1: x2, y1: link.y - CAP_H / 2, x2, y2: link.y + CAP_H / 2 },
            ];
        case 'BEADS': {
            const out: ContemporaryPrimitive[] = [
                { kind: 'line', x1, y1: link.y, x2, y2: link.y, dotted: true },
            ];
            for (const id of link.memberIds ?? []) {
                const n = nodeOf(id);
                if (!n) continue;
                const g = growOf(id);
                out.push({ kind: 'dot', cx: n.x - g, cy: link.y, r: BEAD_R });
                out.push({ kind: 'dot', cx: n.x + n.width + g, cy: link.y, r: BEAD_R });
            }
            return out;
        }
    }
}
