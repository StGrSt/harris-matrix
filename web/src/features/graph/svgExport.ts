import { i18n } from '../../i18n';

/**
 * SVG-Export-Helfer (2026-07-29).
 *
 * Gemeinsame Basis für zwei Verwendungen:
 *   - den Debug-Snapshot (JPEG des sichtbaren Ausschnitts, GraphView)
 *   - den Export des Nachbarschafts-Minigraphen (SVG-/PNG-Datei)
 *
 * Der springende Punkt ist `inlineComputedStyles`: die Canvas rendert
 * Farben über Mantine-CSS-Variablen (`var(--mantine-color-…)`). Eine
 * herausgelöste SVG hat diese Variablen nicht — ohne das Inlinen der
 * berechneten Werte kommt eine schwarz-weiße oder ganz leere Grafik heraus.
 */

/**
 * Schreibt fill/stroke/font-family aus den computed styles des Originals
 * als Attribute auf den Klon. Damit ist die SVG standalone darstellbar,
 * ohne dass --mantine-... CSS-Vars verfügbar sind.
 *
 * Setzt voraus, dass `clone` eine unveränderte Kopie von `source` ist —
 * beide Bäume werden parallel durchlaufen.
 */
export function inlineComputedStyles(source: SVGSVGElement, clone: SVGSVGElement): void {
    const srcWalker = document.createTreeWalker(source, NodeFilter.SHOW_ELEMENT);
    const dstWalker = document.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT);
    let src = srcWalker.currentNode as Element | null;
    let dst = dstWalker.currentNode as Element | null;
    while (src && dst) {
        const cs = getComputedStyle(src);
        const fill = cs.getPropertyValue('fill');
        if (fill) dst.setAttribute('fill', fill);
        const stroke = cs.getPropertyValue('stroke');
        if (stroke && stroke !== 'none') dst.setAttribute('stroke', stroke);
        if (dst.tagName === 'text') {
            const fontFamily = cs.getPropertyValue('font-family');
            if (fontFamily) dst.setAttribute('font-family', fontFamily);
        }
        src = srcWalker.nextNode() as Element | null;
        dst = dstWalker.nextNode() as Element | null;
    }
}

const SCHEME_ATTR = 'data-mantine-color-scheme';

/**
 * Führt `fn` aus, während das Dokument auf das HELLE Farbschema geschaltet
 * ist (2026-11-06: im Dunkelmodus exportierte SVG/PNG hatten dunkle
 * Knoten). Mantine löst seine CSS-Variablen über dieses Attribut an <html>
 * auf; getComputedStyle liest synchron, der Wechsel liegt also innerhalb
 * EINES Tasks und wird nie gezeichnet. Exporte sind damit immer hell —
 * wie der DOM-freie Writer der Export-Seite.
 */
function withLightScheme<T>(fn: () => T): T {
    const root = document.documentElement;
    const prev = root.getAttribute(SCHEME_ATTR);
    if (prev === 'light') return fn();
    root.setAttribute(SCHEME_ATTR, 'light');
    try {
        return fn();
    } finally {
        if (prev === null) root.removeAttribute(SCHEME_ATTR);
        else root.setAttribute(SCHEME_ATTR, prev);
    }
}

/**
 * Live gerendertes SVG-Element → eigenständiges SVG-Dokument (String).
 * `background` malt ein Rechteck unter den Inhalt — ohne das ist die Datei
 * transparent und im dunklen Theme praktisch unlesbar, sobald sie in einem
 * hellen Betrachter landet.
 */
export function serializeStandaloneSvg(
    svgEl: SVGSVGElement,
    opts: { width: number; height: number; background?: string } ,
): string {
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(opts.width));
    clone.setAttribute('height', String(opts.height));
    withLightScheme(() => inlineComputedStyles(svgEl, clone));
    if (opts.background) {
        const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        bg.setAttribute('x', '0');
        bg.setAttribute('y', '0');
        bg.setAttribute('width', '100%');
        bg.setAttribute('height', '100%');
        bg.setAttribute('fill', opts.background);
        clone.insertBefore(bg, clone.firstChild);
    }
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
}

/** SVG-String → PNG-Data-URL (Rasterung über ein Offscreen-Canvas). */
export async function svgStringToPngDataUrl(
    svg: string,
    width: number,
    height: number,
    /** Auflösungs-Faktor (2 = doppelte Pixelzahl, für Druck/Zoom). */
    scale = 2,
    background = '#ffffff',
): Promise<string> {
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error(i18n.t('graphParts:svgExport.imageLoadFailed')));
            img.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(width * scale));
        canvas.height = Math.max(1, Math.ceil(height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error(i18n.t('graphParts:svgExport.noCanvas'));
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** Datei-Download anstoßen (Data-URL oder Blob-URL). */
export function downloadUrl(url: string, filename: string): void {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
}

/** Binär-Inhalt als Datei herunterladen (GeoPackage). */
export function downloadBytes(bytes: Uint8Array, filename: string, mime: string): void {
    const blob = new Blob([bytes as BlobPart], { type: mime });
    const url = URL.createObjectURL(blob);
    try {
        downloadUrl(url, filename);
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
}

/** Text-Inhalt als Datei herunterladen (SVG). */
export function downloadText(text: string, filename: string, mime: string): void {
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    try {
        downloadUrl(url, filename);
    } finally {
        // Erst nach dem Klick freigeben — sonst ist der Blob beim Download weg.
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
}

/** Dateinamens-taugliche Fassung eines Projekt-/SU-Namens. */
export function sanitizeForFile(name: string, fallback = 'graph'): string {
    const cleaned = name
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
    return cleaned || fallback;
}
