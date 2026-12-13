/**
 * Übersichtskarte unten rechts im Graph (2026-11-17, UX Punkt 5
 * „Orientierung im großen Graphen"). Zeigt das gezeichnete Graph-Bild
 * verkleinert und den sichtbaren Ausschnitt als Rahmen; Klick oder Ziehen
 * verschiebt die Ansicht dorthin. Der Rahmen folgt Zoom/Pan live über
 * `subscribe` (ohne React-Render je Frame).
 */
import { useEffect, useRef, useState } from 'react';
import { ActionIcon, Tooltip } from '@mantine/core';
import { IconMap, IconMapOff } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';

export interface ViewState { scale: number; tx: number; ty: number }

const MAX_W = 200;
const MAX_H = 140;
const STORAGE_KEY = 'hma-graph-minimap';

function readOpen(): boolean {
    try { return localStorage.getItem(STORAGE_KEY) !== '0'; } catch { return true; }
}
function writeOpen(v: boolean) {
    try { localStorage.setItem(STORAGE_KEY, v ? '1' : '0'); } catch { /* egal */ }
}

export function GraphMinimap({
    imageUrl,
    bounds,
    containerRef,
    getView,
    subscribe,
    onPreview,
    onCommit,
}: {
    imageUrl: string | null;
    /** Welt-Rechteck des Bildes (inkl. Band-Beschriftung). */
    bounds: { x: number; y: number; width: number; height: number };
    containerRef: React.RefObject<HTMLDivElement | null>;
    getView: () => ViewState;
    subscribe: (fn: () => void) => () => void;
    onPreview: (v: ViewState) => void;
    onCommit: (v: ViewState) => void;
}) {
    const { t } = useTranslation('graph');
    const [open, setOpen] = useState(readOpen);
    const frameRef = useRef<HTMLDivElement>(null);
    const m = Math.min(MAX_W / Math.max(1, bounds.width), MAX_H / Math.max(1, bounds.height));
    const w = Math.max(40, bounds.width * m);
    const h = Math.max(30, bounds.height * m);

    // Rahmen des sichtbaren Ausschnitts direkt im DOM nachführen.
    useEffect(() => {
        if (!open) return;
        const update = () => {
            const el = frameRef.current;
            const rect = containerRef.current?.getBoundingClientRect();
            if (!el || !rect) return;
            const v = getView();
            const x0 = (-v.tx / v.scale - bounds.x) * m;
            const y0 = (-v.ty / v.scale - bounds.y) * m;
            const x1 = x0 + (rect.width / v.scale) * m;
            const y1 = y0 + (rect.height / v.scale) * m;
            const cx0 = Math.max(0, Math.min(w, x0));
            const cy0 = Math.max(0, Math.min(h, y0));
            const cx1 = Math.max(0, Math.min(w, x1));
            const cy1 = Math.max(0, Math.min(h, y1));
            el.style.left = `${cx0}px`;
            el.style.top = `${cy0}px`;
            el.style.width = `${Math.max(2, cx1 - cx0)}px`;
            el.style.height = `${Math.max(2, cy1 - cy0)}px`;
        };
        update();
        const off = subscribe(update);
        window.addEventListener('resize', update);
        return () => { off(); window.removeEventListener('resize', update); };
    }, [open, bounds.x, bounds.y, m, w, h, containerRef, getView, subscribe]);

    const centerAt = (clientX: number, clientY: number, box: DOMRect, commit: boolean) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const wx = bounds.x + (clientX - box.left) / m;
        const wy = bounds.y + (clientY - box.top) / m;
        const v = getView();
        const next = { scale: v.scale, tx: rect.width / 2 - v.scale * wx, ty: rect.height / 2 - v.scale * wy };
        if (commit) onCommit(next);
        else onPreview(next);
    };

    const onMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const box = e.currentTarget.getBoundingClientRect();
        centerAt(e.clientX, e.clientY, box, false);
        const move = (ev: MouseEvent) => centerAt(ev.clientX, ev.clientY, box, false);
        const up = (ev: MouseEvent) => {
            document.removeEventListener('mousemove', move);
            document.removeEventListener('mouseup', up);
            centerAt(ev.clientX, ev.clientY, box, true);
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
    };

    const toggle = (v: boolean) => { writeOpen(v); setOpen(v); };

    return (
        <div
            style={{ position: 'absolute', right: 10, bottom: 10, zIndex: 5, display: 'flex', alignItems: 'flex-end', gap: 6 }}
            onMouseDown={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
            onContextMenu={e => e.stopPropagation()}
        >
            <Tooltip label={open ? t('direct.minimapHide') : t('direct.minimapShow')} openDelay={400}>
                <ActionIcon size="sm" variant="default" aria-label={t('direct.minimap')} onClick={() => toggle(!open)}>
                    {open ? <IconMapOff size={14} /> : <IconMap size={14} />}
                </ActionIcon>
            </Tooltip>
            {open && (
                <div
                    role="presentation"
                    aria-label={t('direct.minimap')}
                    onMouseDown={onMouseDown}
                    style={{
                        position: 'relative',
                        width: w,
                        height: h,
                        background: '#fff',
                        border: '1px solid var(--mantine-color-default-border)',
                        borderRadius: 'var(--mantine-radius-default)',
                        boxShadow: 'var(--mantine-shadow-sm)',
                        overflow: 'hidden',
                        cursor: 'crosshair',
                        opacity: 0.95,
                    }}
                >
                    {imageUrl && (
                        <img
                            src={imageUrl}
                            alt=""
                            draggable={false}
                            style={{ position: 'absolute', left: 0, top: 0, width: w, height: h, maxWidth: 'none', pointerEvents: 'none' }}
                        />
                    )}
                    <div
                        ref={frameRef}
                        style={{
                            position: 'absolute',
                            border: '2px solid var(--mantine-color-blue-6)',
                            background: 'rgba(34, 139, 230, 0.12)',
                            borderRadius: 2,
                            pointerEvents: 'none',
                        }}
                    />
                </div>
            )}
        </div>
    );
}
