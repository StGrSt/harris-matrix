/** Zustand des Gleit-Übergangs (s. NodeMorphLayer.tsx). */
import { useLayoutEffect, useRef, useState } from 'react';
import type { HarrisLayout } from './layout/types';
import { MOTION_MS, prefersReducedMotion } from '../../app/motion';

export const MORPH_MS = MOTION_MS.morph;
const MORPH_MAX_NODES = 1500;

export interface MorphItem { id: string; name: string; x0: number; y0: number; x1: number; y1: number; w: number; h: number }
export interface Morph { key: number; items: MorphItem[] }

let morphSeq = 0;


/** Morph-Zustand je Layout-Wechsel; `fadeKey` ≠ null → neues Bild einblenden. */
export function useNodeMorph(layout: HarrisLayout): { morph: Morph | null; fadeKey: number | null } {
    const prevRef = useRef(layout);
    const [state, setState] = useState<{ morph: Morph | null; fadeKey: number | null }>({ morph: null, fadeKey: null });
    useLayoutEffect(() => {
        const prev = prevRef.current;
        prevRef.current = layout;
        if (prev === layout || prefersReducedMotion() || prev.nodes.length === 0) return;
        const old = new Map(prev.nodes.map(n => [n.id, n]));
        const items: MorphItem[] = [];
        let moved = 0;
        for (const n of layout.nodes) {
            const o = old.get(n.id);
            if (!o) continue;
            if (Math.abs(o.x - n.x) > 0.5 || Math.abs(o.y - n.y) > 0.5) moved++;
            items.push({ id: n.id, name: n.name, x0: o.x, y0: o.y, x1: n.x, y1: n.y, w: n.width, h: n.height });
        }
        // Nur Farben/Namen geändert oder anderes Projekt: kein Übergang.
        if (moved === 0) return;
        const key = ++morphSeq;
        setState({ morph: layout.nodes.length <= MORPH_MAX_NODES ? { key, items } : null, fadeKey: key });
        // Bewusst ohne Cleanup (StrictMode-Doppellauf): räumt nur den eigenen Schlüssel ab.
        window.setTimeout(() => {
            setState(s => (s.fadeKey === key ? { morph: null, fadeKey: null } : s));
        }, MORPH_MS + 300);
    }, [layout]);
    return state;
}

