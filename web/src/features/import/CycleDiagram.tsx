import { Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';

import type { CycleAnalysis } from '../../state/utils/importAnalysis';

const NODE_W = 64;
const NODE_H = 22;
/** Dasselbe Rot wie gefüllte Knöpfe/Plaketten (2026-11-28: ein Rot je Ansicht). */
const RED = 'var(--mantine-color-red-filled)';
const GRAY = 'var(--mantine-color-gray-6)';

interface Pt { x: number; y: number }

/** Punkt am Rand der Knoten-Box (plus Abstand) auf dem Strahl von `center` nach `toward`. */
function clipToBox(center: Pt, toward: Pt, gap = 3): Pt {
    const dx = toward.x - center.x, dy = toward.y - center.y;
    if (dx === 0 && dy === 0) return center;
    const s = Math.min(
        dx !== 0 ? (NODE_W / 2 + gap) / Math.abs(dx) : Infinity,
        dy !== 0 ? (NODE_H / 2 + gap) / Math.abs(dy) : Infinity,
    );
    return { x: center.x + dx * s, y: center.y + dy * s };
}

/**
 * Zyklus als Ring (2026-10-06): Knoten auf einem Kreis, Relationen als
 * Pfeile; die wahrscheinlichste Ursache (erster Vorschlag) rot gestrichelt.
 * Reines SVG, keine Engine — Zyklen kann die Layout-Engine ohnehin nicht
 * zeichnen, und für die Diagnose zählt nur, WER mit WEM im Kreis hängt.
 * Hin- und Rück-Relation zwischen zwei Knoten laufen als zwei Bögen
 * (2026-11-28; vorher lagen sie als eine Linie übereinander).
 */
export function CycleDiagram({
    analysis,
    planned,
    onEdgeClick,
    compact,
}: {
    analysis: CycleAnalysis;
    /** Geplante Relation (Relationen-Screen, 2026-10-31): rot gestrichelt, dicker. */
    planned?: { from: string; to: string };
    /** Klick auf eine bestehende Relation (Schneiden im Relationen-Screen). */
    onEdgeClick?: (from: string, to: string) => void;
    /** In natürlicher Größe zeichnen statt auf die Breite zu strecken (Befund-Liste). */
    compact?: boolean;
}) {
    const { t } = useTranslation('import');
    const { nodes, edges, suggestions } = analysis;
    if (analysis.truncated || nodes.length === 0) {
        return <Text size="xs" c="dimmed">{t('cycle.tooLarge')}</Text>;
    }
    const n = nodes.length;
    const r = Math.max(70, n * 16);
    const cx = r + NODE_W, cy = r + NODE_H;
    const pos = new Map(nodes.map((node, i) => {
        const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
        return [node.id, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }];
    }));
    const edgeKeys = new Set(edges.map(e => `${e.from}→${e.to}`));
    const suspect = suggestions[0];
    const isSuspect = (e: { from: string; to: string }) => !!suspect && suspect.from === e.from && suspect.to === e.to;
    const w = 2 * (r + NODE_W), h = 2 * (r + NODE_H);
    return (
        <svg
            viewBox={`0 0 ${w} ${h}`}
            width={compact ? w : '100%'}
            style={{ maxWidth: compact ? '100%' : 520, display: 'block' }}
            role="img" aria-label={t('cycle.aria')}
        >
            <defs>
                <marker id="cyc-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0,0 L8,4 L0,8 z" fill="context-stroke" />
                </marker>
            </defs>
            {edges.map(e => {
                const a = pos.get(e.from), b = pos.get(e.to);
                if (!a || !b) return null;
                const dx = b.x - a.x, dy = b.y - a.y;
                const len = Math.hypot(dx, dy) || 1;
                // Gibt es die Gegenrichtung, weicht jede Relation zu ihrer Seite aus.
                const bend = edgeKeys.has(`${e.to}→${e.from}`) ? Math.min(40, len * 0.3) : 0;
                const ctrl = { x: (a.x + b.x) / 2 - (dy / len) * bend, y: (a.y + b.y) / 2 + (dx / len) * bend };
                const p1 = clipToBox(a, ctrl), p2 = clipToBox(b, ctrl);
                const d = `M${p1.x},${p1.y} Q${ctrl.x},${ctrl.y} ${p2.x},${p2.y}`;
                const isPlanned = !!planned && planned.from === e.from && planned.to === e.to;
                const bad = isPlanned || isSuspect(e);
                const clickable = !!onEdgeClick && !isPlanned;
                const fromName = nodes.find(n => n.id === e.from)?.name ?? e.from;
                const toName = nodes.find(n => n.id === e.to)?.name ?? e.to;
                return (
                    <g key={`${e.from}→${e.to}`}>
                        <path
                            d={d}
                            fill="none"
                            style={{ stroke: bad ? RED : GRAY }}
                            strokeWidth={isPlanned ? 3 : bad ? 2.5 : 1.5}
                            strokeDasharray={bad ? '6 4' : undefined}
                            markerEnd="url(#cyc-arrow)"
                        />
                        {clickable && (
                            <path
                                d={d}
                                fill="none"
                                stroke="transparent"
                                strokeWidth={12}
                                style={{ cursor: 'pointer' }}
                                onClick={() => onEdgeClick(e.from, e.to)}
                            >
                                <title>{t('cycle.cutEdge', { from: fromName, to: toName })}</title>
                            </path>
                        )}
                    </g>
                );
            })}
            {nodes.map(node => {
                const p = pos.get(node.id)!;
                const involved = !!suspect && (suspect.from === node.id || suspect.to === node.id);
                return (
                    <g key={node.id}>
                        <rect
                            x={p.x - NODE_W / 2} y={p.y - NODE_H / 2} width={NODE_W} height={NODE_H} rx={4}
                            fill="#fff" style={{ stroke: involved ? RED : '#495057' }} strokeWidth={involved ? 2 : 1}
                        />
                        <text x={p.x} y={p.y + 4} textAnchor="middle" fontSize={11} fontFamily="sans-serif" fill="#212529">
                            {node.name.length > 10 ? `${node.name.slice(0, 9)}…` : node.name}
                        </text>
                        {node.period && (
                            <text x={p.x} y={p.y + NODE_H / 2 + 11} textAnchor="middle" fontSize={9} fontFamily="sans-serif" fill="#868e96">
                                {node.period.length > 14 ? `${node.period.slice(0, 13)}…` : node.period}
                            </text>
                        )}
                    </g>
                );
            })}
        </svg>
    );
}
