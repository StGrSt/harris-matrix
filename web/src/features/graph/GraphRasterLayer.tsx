/**
 * Das gezeichnete Graph-Bild in der Welt-Ebene des Graph-Screens — Hülle um
 * `graphRaster.ts` (Übersicht + scharfer Ausschnitt, 2026-11-30). Ersetzt das
 * eine große <img>; die Ansicht kommt über `subscribe`/`getView` (dieselbe
 * Live-Ansicht wie die Übersichtskarte), nicht über React-State — während
 * einer Geste rendert React nicht.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { GraphRaster, type RasterBox, type RasterView } from './graphRaster';

export function GraphRasterLayer({
    url,
    box,
    subscribe,
    getView,
    containerRef,
    className,
}: {
    /** SVG des Graphen als URL; null = kein Bild. */
    url: string | null;
    /** Lage und Größe des Bilds in Welt-Koordinaten (stabiles Objekt je Bild). */
    box: RasterBox;
    subscribe: (fn: () => void) => () => void;
    getView: () => RasterView;
    /** Das Fenster, in dem die Welt-Ebene liegt (für die Größe des Ausschnitts). */
    containerRef: RefObject<HTMLElement | null>;
    className?: string;
}) {
    const hostRef = useRef<HTMLDivElement>(null);
    const rasterRef = useRef<GraphRaster | null>(null);

    useEffect(() => {
        const host = hostRef.current;
        const container = containerRef.current;
        if (!host || !container) return;
        // Hintergrund der Ansicht — der Ausschnitt wird damit deckend gezeichnet.
        const raster = new GraphRaster(host, getView, () => getComputedStyle(container).backgroundColor);
        rasterRef.current = raster;
        raster.setViewport(container.clientWidth, container.clientHeight);
        const unsubscribe = subscribe(() => raster.update());
        const observer = new ResizeObserver(() => raster.setViewport(container.clientWidth, container.clientHeight));
        observer.observe(container);
        // Hell/Dunkel wechselt die Hintergrundfarbe (Mantine setzt das Attribut am <html>).
        const scheme = new MutationObserver(() => raster.redraw());
        scheme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mantine-color-scheme'] });
        return () => {
            unsubscribe();
            observer.disconnect();
            scheme.disconnect();
            raster.dispose();
            rasterRef.current = null;
        };
    }, [subscribe, getView, containerRef]);

    useEffect(() => {
        void rasterRef.current?.load(url, box);
    }, [url, box]);

    return <div ref={hostRef} className={className} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }} />;
}
