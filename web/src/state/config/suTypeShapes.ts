/**
 * Zeichenformen der SU-Typen (Typen-Menü): Labels für die Auswahl und die
 * Geometrie für alles, was kein natives SVG-Element ist. RECT und ELLIPSE
 * zeichnen GraphView & Co. weiterhin als <rect>/<ellipse>; kantige Formen
 * liefert shapePolygonPoints als Eckpunkte, die MODERNEN Formen (2026-07-31,
 * im Stil eines zeitgemäßen Design-Systems) liefert shapePathD als
 * SVG-Pfad mit Kurven — beide eingepasst in die Knoten-Box w×h.
 *
 * Render-Reihenfolge an allen Zeichenstellen (GraphView, Minigraph,
 * Typen-Vorschau): ELLIPSE → shapePathD → shapePolygonPoints → <rect>.
 */
import type { SuTypeShape } from '../types/domain';
import { i18n, LANGUAGES } from '../../i18n';

/** Reihenfolge der Auswahl. */
const SHAPE_ORDER: SuTypeShape[] = ['RECT', 'ELLIPSE', 'DIAMOND', 'HEXAGON', 'PARALLELOGRAM', 'OCTAGON', 'PILL', 'SQUIRCLE', 'LEAF', 'NOTCH', 'CHAMFER', 'TRAPEZOID', 'ROUNDHEX', 'SHIELD', 'DOGEAR', 'LENS'];

/**
 * Auswahl-Optionen; `label` ist ein Getter und liefert die Bezeichnung in
 * der AKTUELLEN Sprache (nie auf Modul-Ebene übersetzen).
 */
export const SU_TYPE_SHAPE_OPTIONS: Array<{ value: SuTypeShape; readonly label: string }> = SHAPE_ORDER.map(value => ({
    value,
    get label() {
        return i18n.t(`state:shape.${value}`);
    },
}));

/** Bezeichnungen einer Form in ALLEN Sprachen (für Abgleiche beim Import). */
export function shapeLabelsAllLanguages(shape: SuTypeShape): string[] {
    return LANGUAGES.map(l => i18n.t(`state:shape.${shape}`, { lng: l.id }));
}

export function shapeLabel(shape: SuTypeShape): string {
    return SU_TYPE_SHAPE_OPTIONS.find(o => o.value === shape)?.label ?? shape;
}

/**
 * Eckpunkte einer Polygon-Form in der Box (0,0)–(w,h) als SVG-points-String;
 * null für native Elemente (RECT/ELLIPSE) und Pfad-Formen (shapePathD).
 */
export function shapePolygonPoints(shape: SuTypeShape, w: number, h: number): string | null {
    switch (shape) {
        case 'DIAMOND':
            return `${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`;
        case 'HEXAGON': {
            const c = Math.min(w / 4, h / 2);
            return `${c},0 ${w - c},0 ${w},${h / 2} ${w - c},${h} ${c},${h} 0,${h / 2}`;
        }
        case 'PARALLELOGRAM': {
            const s = Math.min(w * 0.22, h * 0.6);
            return `${s},0 ${w},0 ${w - s},${h} 0,${h}`;
        }
        case 'OCTAGON': {
            const c = Math.min(w, h) * 0.3;
            return `${c},0 ${w - c},0 ${w},${c} ${w},${h - c} ${w - c},${h} ${c},${h} 0,${h - c} 0,${c}`;
        }
        case 'CHAMFER': {
            // Fase nur an ZWEI diagonalen Ecken (oben rechts, unten links) —
            // unterscheidet sich dadurch klar vom symmetrischen Achteck.
            const c = Math.min(w, h) * 0.45;
            return `0,0 ${w - c},0 ${w},${c} ${w},${h} ${c},${h} 0,${h - c}`;
        }
        case 'TRAPEZOID': {
            const s = Math.min(w * 0.16, h * 0.6);
            return `${s},0 ${w - s},0 ${w},${h} 0,${h}`;
        }
        case 'DOGEAR': {
            // Datei-Symbol: eine „geknickte" Ecke oben rechts.
            const c = Math.min(w, h) * 0.4;
            return `0,0 ${w - c},0 ${w},${c} ${w},${h} 0,${h}`;
        }
        default:
            return null;
    }
}

/**
 * SVG-Pfad (`d`) der Kurven-Formen in der Box (0,0)–(w,h); null für alle
 * übrigen. Nur relative Größen — die Formen skalieren mit der Knoten-Box
 * (Beschriftungs-Fit kann Knoten bis 3×NODE_W verbreitern).
 */
export function shapePathD(shape: SuTypeShape, w: number, h: number): string | null {
    switch (shape) {
        case 'PILL': {
            // Stadium: Halbkreis-Kappen mit Radius h/2 (Knoten sind immer
            // breiter als hoch; falls nicht, deckelt r auf w/2).
            const r = Math.min(h / 2, w / 2);
            return (
                `M ${r},0 L ${w - r},0 A ${r} ${r} 0 0 1 ${w - r},${h} ` +
                `L ${r},${h} A ${r} ${r} 0 0 1 ${r},0 Z`
            );
        }
        case 'SQUIRCLE': {
            // Superellipsen-Näherung: Kubische Bögen, Kontrollpunkte nah an
            // den Ecken → die charakteristisch „durchgehend weiche" Kante.
            const kx = w * 0.08;
            const ky = h * 0.08;
            return (
                `M 0,${h / 2} C 0,${ky} ${kx},0 ${w / 2},0 ` +
                `C ${w - kx},0 ${w},${ky} ${w},${h / 2} ` +
                `C ${w},${h - ky} ${w - kx},${h} ${w / 2},${h} ` +
                `C ${kx},${h} 0,${h - ky} 0,${h / 2} Z`
            );
        }
        case 'LEAF': {
            // Blatt: oben links + unten rechts stark gerundet, die beiden
            // anderen Ecken spitz — asymmetrisch-organisch.
            const r = Math.min(h * 0.9, w / 2);
            return (
                `M ${r},0 L ${w},0 L ${w},${h - r} Q ${w},${h} ${w - r},${h} ` +
                `L 0,${h} L 0,${r} Q 0,0 ${r},0 Z`
            );
        }
        case 'NOTCH': {
            // Ticket: leicht gerundete Ecken + konkave Halbkreis-Kerben an
            // den Seitenmitten (Coupon-Optik).
            const r = Math.min(w, h) * 0.14;
            const n = h * 0.24;
            return (
                `M ${r},0 L ${w - r},0 Q ${w},0 ${w},${r} ` +
                `L ${w},${h / 2 - n} A ${n} ${n} 0 0 0 ${w},${h / 2 + n} ` +
                `L ${w},${h - r} Q ${w},${h} ${w - r},${h} ` +
                `L ${r},${h} Q 0,${h} 0,${h - r} ` +
                `L 0,${h / 2 + n} A ${n} ${n} 0 0 0 0,${h / 2 - n} ` +
                `L 0,${r} Q 0,0 ${r},0 Z`
            );
        }
        case 'ROUNDHEX': {
            // Sechseck mit gerundeten Ecken — Quadratik-Bögen an allen
            // sechs Eckpunkten (Chip-/Logo-Optik).
            const c = Math.min(w / 4, h / 2);
            const r = Math.min(c * 0.6, h * 0.25);
            const hy = h / 2;
            return (
                `M ${c + r},0 L ${w - c - r},0 Q ${w - c},0 ${w - c + r * 0.5},${r * 0.5} ` +
                `L ${w - r * 0.5},${hy - r * 0.5} Q ${w},${hy} ${w - r * 0.5},${hy + r * 0.5} ` +
                `L ${w - c + r * 0.5},${h - r * 0.5} Q ${w - c},${h} ${w - c - r},${h} ` +
                `L ${c + r},${h} Q ${c},${h} ${c - r * 0.5},${h - r * 0.5} ` +
                `L ${r * 0.5},${hy + r * 0.5} Q 0,${hy} ${r * 0.5},${hy - r * 0.5} ` +
                `L ${c - r * 0.5},${r * 0.5} Q ${c},0 ${c + r},0 Z`
            );
        }
        case 'SHIELD': {
            // Schild: gerade Oberkante mit kleinen Rundungen, Flanken laufen
            // in eine gerundete Spitze unten-mittig zu.
            const r = Math.min(w, h) * 0.12;
            const k = h * 0.55;
            return (
                `M ${r},0 L ${w - r},0 Q ${w},0 ${w},${r} ` +
                `L ${w},${k} Q ${w},${h * 0.82} ${w * 0.62},${h * 0.94} ` +
                `Q ${w / 2},${h} ${w * 0.38},${h * 0.94} ` +
                `Q 0,${h * 0.82} 0,${k} L 0,${r} Q 0,0 ${r},0 Z`
            );
        }
        case 'LENS': {
            // Linse/Vesica: oben und unten flach gewölbt, seitlich spitz.
            return (
                `M 0,${h / 2} Q ${w * 0.18},0 ${w / 2},0 Q ${w * 0.82},0 ${w},${h / 2} ` +
                `Q ${w * 0.82},${h} ${w / 2},${h} Q ${w * 0.18},${h} 0,${h / 2} Z`
            );
        }
        default:
            return null;
    }
}
