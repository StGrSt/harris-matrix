import { shapePathD, shapePolygonPoints } from '../../state/config/suTypeShapes';
import type { SuTypeShape } from '../../state/types/domain';

/**
 * UMRANDUNGEN FREIER ATTRIBUTE als React-SVG (2026-11-06: auch im
 * Relationen-Screen — SU-Titel und Minigraph). Gleiche Zeichnung wie
 * `svgWriter` (Export/Graph-Bild): dieselbe Form, je Ring `step` px nach
 * außen gewachsen, ohne Füllung. Koordinaten relativ zur Knoten-Box (0,0).
 */
export function ShapeRings({
    shape, width, height, colors, step = 3, strokeWidth = 1.5,
}: {
    shape: SuTypeShape;
    width: number;
    height: number;
    /** Ringfarben von innen nach außen (Definitions-Reihenfolge); leer = nichts. */
    colors: string[] | undefined;
    /** Abstand zur Box bzw. zum vorigen Ring (px). */
    step?: number;
    strokeWidth?: number;
}) {
    if (!colors || colors.length === 0) return null;
    return (
        <>
            {colors.map((color, i) => {
                const d = step * (i + 1);
                const rw = width + 2 * d;
                const rh = height + 2 * d;
                if (shape === 'ELLIPSE') {
                    return <ellipse key={i} cx={width / 2} cy={height / 2} rx={rw / 2} ry={rh / 2} fill="none" stroke={color} strokeWidth={strokeWidth} />;
                }
                const pathD = shapePathD(shape, rw, rh);
                const poly = pathD ? null : shapePolygonPoints(shape, rw, rh);
                if (pathD) {
                    return <path key={i} d={pathD} transform={`translate(${-d}, ${-d})`} fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round" />;
                }
                if (poly) {
                    return <polygon key={i} points={poly} transform={`translate(${-d}, ${-d})`} fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round" />;
                }
                return <rect key={i} x={-d} y={-d} width={rw} height={rh} rx={4 + d} fill="none" stroke={color} strokeWidth={strokeWidth} />;
            })}
        </>
    );
}
