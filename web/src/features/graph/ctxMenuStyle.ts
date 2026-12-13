import type { CSSProperties } from 'react';

/** Position/Maße eines Kontextmenüs an (x,y): horizontal geklemmt, in der unteren Bildhälfte nach oben, Höhe gedeckelt. */
export function ctxMenuStyle(x: number, y: number): CSSProperties {
    const lower = y > window.innerHeight / 2;
    return {
        position: 'fixed',
        left: Math.min(x, window.innerWidth - 328),
        ...(lower ? { bottom: window.innerHeight - y } : { top: y }),
        zIndex: 1000,
        minWidth: 240,
        maxWidth: 320,
        maxHeight: lower ? y - 16 : window.innerHeight - y - 16,
        overflowY: 'auto',
    };
}
