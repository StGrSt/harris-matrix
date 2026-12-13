/**
 * Gleit-Übergang zwischen zwei Layouts (2026-11-17, UX Punkt 1
 * „Änderungen sichtbar machen statt springen lassen").
 *
 * Kommt ein neues Layout mit denselben Knoten an anderer Stelle, gleiten
 * schlichte Knoten-Kästchen von der alten an die neue Position; das neue
 * Bild blendet währenddessen ein, die Kästchen blenden zum Schluss aus.
 * Reine Darstellung über der Welt-Ebene, keine Klickflächen.
 * `prefers-reduced-motion` → kein Übergang. Über `MORPH_MAX_NODES` Knoten
 * nur Überblenden (die Kästchen würden den Browser bremsen).
 */
import { MOTION_EASE, MOTION_EASE_OUT } from '../../app/motion';
import { MORPH_MS, type Morph } from './useNodeMorph';

const CSS = `
@keyframes hmaMorphMove { from { transform: translate(var(--x0), var(--y0)); } to { transform: translate(var(--x1), var(--y1)); } }
@keyframes hmaMorphOut { 0%, 75% { opacity: 1; } 100% { opacity: 0; } }
@keyframes hmaMorphIn { 0%, 35% { opacity: 0; } 100% { opacity: 1; } }
.hmaMorphImg { animation: hmaMorphIn ${MORPH_MS}ms ${MOTION_EASE_OUT} both; }
`;

/** Stil-Regeln für Bild-Einblendung + Kästchen; einmal in die Welt-Ebene. */
export function MorphStyles() {
    return <style>{CSS}</style>;
}

export function NodeMorphLayer({ morph, width, height }: { morph: Morph; width: number; height: number }) {
    return (
        <svg
            key={morph.key}
            width={Math.max(1, width)}
            height={Math.max(1, height)}
            style={{
                position: 'absolute',
                left: 0,
                top: 0,
                overflow: 'visible',
                pointerEvents: 'none',
                animation: `hmaMorphOut ${MORPH_MS}ms linear both`,
            }}
        >
            {morph.items.map(it => (
                <g
                    key={it.id}
                    style={{
                        ['--x0' as string]: `${it.x0}px`,
                        ['--y0' as string]: `${it.y0}px`,
                        ['--x1' as string]: `${it.x1}px`,
                        ['--y1' as string]: `${it.y1}px`,
                        transform: `translate(${it.x1}px, ${it.y1}px)`,
                        animation: `hmaMorphMove ${MORPH_MS}ms ${MOTION_EASE} both`,
                    }}
                >
                    <rect
                        width={it.w}
                        height={it.h}
                        rx={3}
                        fill="var(--mantine-color-body)"
                        stroke="var(--mantine-color-blue-6)"
                        strokeWidth={1.2}
                    />
                    <text
                        x={it.w / 2}
                        y={it.h / 2}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={10}
                        fill="var(--mantine-color-text)"
                    >
                        {it.name.length > 10 ? it.name.slice(0, 9) + '…' : it.name}
                    </text>
                </g>
            ))}
        </svg>
    );
}
