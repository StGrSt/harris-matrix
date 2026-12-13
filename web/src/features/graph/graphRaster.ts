/**
 * GRAPH-BILD NACH DEM KARTENPRINZIP (2026-11-30: das Scrollen ruckelte, vor
 * allem bei großen Graphen und weit rausgezoomt; dazu kam eine schlechte
 * Auflösung).
 *
 * VORHER lag das SVG des Graphen als EIN <img> in der Welt-Ebene
 * (`will-change: transform`). Der Browser rastert so eine Ebene in Kacheln mit
 * dem Maßstab, in dem sie angelegt wurde. Beim RAUSZOOMEN wird mehr Fläche
 * sichtbar — die rastert er im alten, zu hohen Maßstab nach. GEMESSEN (Chrome
 * ohne Fenster, H5000 207 503 × 58 595 px, 14,6 MB SVG, Fenster 1600 × 900;
 * Messseiten nicht im Repo): rauszoomen 0,3 → ganzer Graph = 11,7 s Raster-
 * Arbeit, 380 verlorene Bilder, ein Stillstand von 10,3 s.
 *
 * JETZT zwei Schichten aus Leinwänden, die der Browser nur noch als fertige
 * Texturen verschiebt und skaliert (keine Kacheln, kein Nach-Rastern):
 *  1. ÜBERSICHT — füllt, was der Ausschnitt nicht deckt: der ganze Graph,
 *     einmal je Bild in mehreren Auflösungen aus dem SVG gezeichnet (längste
 *     Seite höchstens 8192 px, jede weitere halb so groß). Gezeigt wird die
 *     kleinste Stufe, die noch mindestens ein Bild-Pixel je Bildschirm-Pixel hat.
 *  2. AUSSCHNITT — das eigentliche Bild: der sichtbare Bereich (mit Rand)
 *     direkt aus dem SVG im exakten Maßstab, Pixel auf Pixel — dieselbe
 *     Zeichnung wie vorher. Er liegt DECKEND in Welt-Koordinaten über der
 *     Übersicht und wandert mit.
 *     · BILLIG (geschätzt ≤ 25 ms): bei JEDER Maßstabs-Änderung sofort neu —
 *       es gibt dann keinen vergrößerten/verkleinerten Zwischenzustand.
 *     · TEUER (sehr große Graphen, weit rausgezoomt): er bleibt in der
 *       Bewegung skaliert stehen und wird erst in Ruhe neu gezeichnet (150 ms,
 *       bei > 40 ms Aufwand 250 ms); mittendrin nur, wenn die Übersicht zu
 *       wenig Pixel hat und er sichtbar nicht mehr passt.
 *     Gemessen an H5000 je Ausschnitt 2400 × 1350: ab Maßstab 0,08 7–26 ms,
 *     bei 0,04 30–110 ms, ganzer Graph ≈ 200 ms.
 *
 * Die Übersicht allein reicht NICHT: ganz rausgezoomt war sie im Vergleichs-
 * bild sichtbar weicher als die Vektor-Zeichnung — darum der Ausschnitt auch dort.
 *
 * KORREKTUREN 2026-11-30 nach Sichtprüfung:
 *  (a) Pixeliger leuchtender Schatten um Knoten und Kanten, Abdunkeln beim
 *      Zoomen: der Ausschnitt war DURCHSICHTIG, wo das SVG es ist — die weiche
 *      Übersicht schien als Hof durch, halbdurchsichtige Flächen lagen doppelt.
 *      Er wird mit der Hintergrundfarbe der Ansicht gefüllt.
 *  (b) Knoten sprangen: hatte die Übersicht genug Pixel, wich ihr der
 *      Ausschnitt bei jeder Bewegung und kam danach zurück. Er bleibt stehen.
 *  (c) Beim Zoomen blitzten Graph-Fragmente zusätzlich zum Bild auf, Knoten
 *      ruckelten (im Nachbau ohne Fenster NICHT nachstellbar — vorsorglich
 *      jede Stelle geschlossen, an der zwei Zeichnungen kurz nacheinander
 *      sichtbar werden können): billige Ausschnitte bei jedem Zoom-Schritt
 *      sofort exakt (kein Wechsel weich ↔ scharf je Schritt); ZWEI Leinwände
 *      im Wechsel — die neue wird über die alte gelegt, die alte erst zwei
 *      Bilder später ausgeblendet (keine Lücke, durch die die Übersicht
 *      scheint); feste Leinwand-Größe (kein Neu-Anlegen je Zeichnung); die
 *      Bild-Ebene liegt in GraphView getrennt von der Ebene, deren
 *      `will-change` nach jedem Zoom umgeschaltet wird.
 *
 * Die Bildquelle (SVG aus `svgWriter › layoutToSvg`) bleibt dieselbe wie für
 * Export und Snapshot. Reines DOM, kein React — `GraphRasterLayer.tsx` hängt
 * die Klasse in die Bild-Ebene.
 */

export interface RasterView { scale: number; tx: number; ty: number }
export interface RasterBox { x: number; y: number; width: number; height: number }

/** Längste Seite der größten Übersichts-Stufe. */
const LEVEL_MAX_SIDE = 8192;
/** Pixel der größten Stufe (Speicher: 4 Byte je Pixel, alle Stufen zusammen ≈ ⅓ mehr). */
const LEVEL_MAX_PIXELS = 16e6;
/** Kleinere Stufen lohnen nicht mehr. */
const LEVEL_MIN_SIDE = 1024;
const LEVEL_MAX_COUNT = 5;
/** Rand des Ausschnitts je Seite, in Anteilen des Fensters. */
const PATCH_MARGIN = 0.5;
/** Pixel EINER Ausschnitt-Leinwand (es gibt zwei). */
const PATCH_MAX_PIXELS = 8e6;
/** Ruhe nach der letzten Bewegung, dann exakt neu zeichnen. */
const IDLE_MS = 150;
/** … bei teuren Ausschnitten länger warten: sie halten die nächste Bewegung auf. */
const IDLE_SLOW_MS = 250;
const SLOW_COST_MS = 40;
/** Bis zu diesem geschätzten Aufwand wird bei JEDER Maßstabs-Änderung sofort neu gezeichnet. */
const CHEAP_COST_MS = 25;
/** Mindestabstand zweier TEURER Ausschnitte während einer Bewegung. */
const GESTURE_MIN_INTERVAL_MS = 48;

/**
 * DIAGNOSE (2026-11-30): `localStorage.setItem('hma-graph-raster-debug', '1')` und
 * neu laden — die Übersicht bekommt einen ROTEN Schleier, die beiden
 * Ausschnitt-Leinwände einen GRÜNEN bzw. BLAUEN Rand. Damit lässt sich am
 * Bildschirm sagen, WELCHE Schicht bei einem Bildfehler zu sehen ist.
 * Entfernen: `localStorage.removeItem('hma-graph-raster-debug')`.
 */
const DEBUG_KEY = 'hma-graph-raster-debug';
function debugOn(): boolean {
    try {
        return window.localStorage.getItem(DEBUG_KEY) === '1';
    } catch {
        return false;
    }
}

interface Level { canvas: HTMLCanvasElement; s: number }

const CANVAS_CSS = 'position:absolute;display:none;pointer-events:none;max-width:none';

function place(el: HTMLElement, x: number, y: number, w: number, h: number) {
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
}

const pause = (ms: number) => new Promise<void>(resolve => { window.setTimeout(resolve, ms); });

export class GraphRaster {
    /** Größte Auflösung zuerst. */
    private levels: Level[] = [];
    private shown: Level | null = null;
    /** Zwei Leinwände im Wechsel: gezeichnet wird in die hintere, dann liegt sie vorn. */
    private readonly patches: [HTMLCanvasElement, HTMLCanvasElement];
    private front = 0;
    /** Wofür der vordere Ausschnitt gezeichnet wurde: Maßstab und Welt-Rechteck. */
    private patchInfo: { scale: number; x0: number; y0: number; x1: number; y1: number } | null = null;
    private img: HTMLImageElement | null = null;
    private box: RasterBox = { x: 0, y: 0, width: 0, height: 0 };
    private viewport: { w: number; h: number } | null = null;
    private raf = 0;
    private hideRaf = 0;
    private idle = 0;
    private lastRender = 0;
    /** Gemessene Dauer, den GANZEN Graphen einmal zu zeichnen (aus der ersten Stufe). */
    private fullCost = 0;
    private generation = 0;
    private disposed = false;
    private readonly debug = debugOn();

    private readonly host: HTMLElement;
    private readonly viewOf: () => RasterView;
    private readonly backgroundOf: () => string;

    /** `backgroundOf` = Hintergrundfarbe der Ansicht (der Ausschnitt deckt damit die Übersicht). */
    constructor(host: HTMLElement, viewOf: () => RasterView, backgroundOf: () => string) {
        this.host = host;
        this.viewOf = viewOf;
        this.backgroundOf = backgroundOf;
        const make = () => {
            const canvas = document.createElement('canvas');
            canvas.style.cssText = CANVAS_CSS;
            host.appendChild(canvas);
            return canvas;
        };
        this.patches = [make(), make()];
    }

    /** Fenstergröße in CSS-Pixeln (vom ResizeObserver der Hülle). */
    setViewport(w: number, h: number) {
        this.viewport = w > 0 && h > 0 ? { w, h } : null;
        this.update();
    }

    /**
     * Neues Bild. Das alte bleibt stehen, bis die erste Stufe des neuen fertig
     * ist — eine Farb-Änderung blitzt nicht. Die kleineren Stufen folgen in
     * eigenen Schritten (jede kostet bei sehr großen Graphen einige 100 ms).
     */
    async load(url: string | null, box: RasterBox): Promise<void> {
        const generation = ++this.generation;
        if (!url || box.width < 1 || box.height < 1) {
            this.clear();
            return;
        }
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
        try {
            await img.decode();
        } catch {
            return; // nicht darstellbar — das alte Bild bleibt
        }
        if (this.disposed || generation !== this.generation) return;

        const longest = Math.max(box.width, box.height);
        let s = Math.min(1, LEVEL_MAX_SIDE / longest, Math.sqrt(LEVEL_MAX_PIXELS / (box.width * box.height)));
        const t0 = performance.now();
        const first = this.buildLevel(img, box, s, true);
        if (!first) return;
        this.fullCost = performance.now() - t0;
        const old = this.levels;
        this.host.insertBefore(first.canvas, this.patches[0]);
        this.levels = [first];
        this.shown = null;
        this.img = img;
        this.box = box;
        this.patchInfo = null;
        this.update();
        this.renderPatch(true);
        for (const l of old) this.drop(l.canvas);

        for (let i = 1; i < LEVEL_MAX_COUNT && longest * s / 2 >= LEVEL_MIN_SIDE; i++) {
            s /= 2;
            await pause(30);
            if (this.disposed || generation !== this.generation) return;
            const level = this.buildLevel(img, box, s);
            if (!level) return;
            this.host.insertBefore(level.canvas, this.patches[0]);
            this.levels.push(level);
            this.update();
        }
    }

    /** Nach JEDER Änderung der Ansicht aufrufen (auch mitten in einer Geste). */
    update() {
        if (this.disposed || !this.img || this.levels.length === 0) return;
        const v = this.viewOf();
        const need = v.scale * (window.devicePixelRatio || 1);

        // Übersicht: die kleinste Stufe, die noch genug Pixel hat; sonst die größte.
        let pick = this.levels[0];
        for (const l of this.levels) if (l.s >= need) pick = l;
        if (pick !== this.shown) {
            for (const l of this.levels) l.canvas.style.display = l === pick ? '' : 'none';
            this.shown = pick;
        }

        const cost = this.estimateCost(v);
        window.clearTimeout(this.idle);
        this.idle = window.setTimeout(() => this.renderPatch(true), cost > SLOW_COST_MS ? IDLE_SLOW_MS : IDLE_MS);

        const p = this.patchInfo;
        const ratio = p ? v.scale / p.scale : 1;
        if (cost <= CHEAP_COST_MS) {
            // BILLIG: jeder Zoom-Schritt sofort exakt; beim Verschieben erst,
            // wenn der Rand aufgebraucht ist.
            if (p && Math.abs(ratio - 1) < 0.002 && this.uncovered(v) <= 0.02) return;
            this.schedule(cost * 3);
            return;
        }
        // TEUER: der Ausschnitt bleibt skaliert stehen, solange er passt.
        const scaledOff = ratio > 1.6 || ratio < 0.5; // stark vergrößert = unscharf, stark verkleinert = flimmert
        if (p && !scaledOff && this.uncovered(v) <= 0.25) return;
        if (need > this.levels[0].s) {
            // Die Übersicht hat zu wenig Pixel — trotz Aufwand nachziehen.
            this.schedule(Math.max(GESTURE_MIN_INTERVAL_MS, cost * 5));
        } else if (p && scaledOff) {
            // Die Übersicht kann es gerade besser: sie zeigt bis zur Ruhe allein.
            this.hidePatch();
        }
    }

    /** Ansicht hat die Farbe gewechselt (hell/dunkel) — Ausschnitt neu zeichnen. */
    redraw() {
        this.patchInfo = null;
        this.renderPatch(true);
    }

    dispose() {
        this.disposed = true;
        this.generation++;
        window.clearTimeout(this.idle);
        cancelAnimationFrame(this.raf);
        this.clear();
        for (const c of this.patches) this.drop(c);
    }

    /** Ausschnitt im nächsten Bild neu zeichnen, frühestens `minInterval` ms nach dem letzten. */
    private schedule(minInterval: number) {
        if (this.raf !== 0) return;
        if (this.lastRender + minInterval > performance.now()) return; // die Ruhe-Zeichnung holt es nach
        this.raf = requestAnimationFrame(() => {
            this.raf = 0;
            this.renderPatch(false);
        });
    }

    /** Eine Stufe der Übersicht direkt aus dem SVG (Vektor-Zeichnung in dieser Auflösung). */
    private buildLevel(img: HTMLImageElement, box: RasterBox, s: number, measure = false): Level | null {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(box.width * s));
        canvas.height = Math.max(1, Math.round(box.height * s));
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        // Zeichnen erzwingen, sonst misst die Zeit nur das Aufzeichnen des Befehls.
        if (measure) ctx.getImageData(0, 0, 1, 1);
        if (this.debug) {
            ctx.fillStyle = 'rgba(255, 0, 0, 0.12)';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        canvas.style.cssText = CANVAS_CSS;
        place(canvas, box.x, box.y, box.width, box.height);
        return { canvas, s };
    }

    private clear() {
        for (const l of this.levels) this.drop(l.canvas);
        this.levels = [];
        this.shown = null;
        this.img = null;
        this.hidePatch();
    }

    /** Leinwand entfernen und ihren Speicher sofort freigeben. */
    private drop(canvas: HTMLCanvasElement) {
        canvas.remove();
        canvas.width = 0;
        canvas.height = 0;
    }

    private hidePatch() {
        cancelAnimationFrame(this.hideRaf);
        this.hideRaf = 0;
        for (const c of this.patches) c.style.display = 'none';
        this.patchInfo = null;
    }

    /** Sichtbarer Teil des Bilds in Welt-Koordinaten (null = nichts sichtbar). */
    private visibleWorld(v: RasterView) {
        const vp = this.viewport;
        if (!vp) return null;
        const x0 = Math.max(this.box.x, -v.tx / v.scale);
        const y0 = Math.max(this.box.y, -v.ty / v.scale);
        const x1 = Math.min(this.box.x + this.box.width, (vp.w - v.tx) / v.scale);
        const y1 = Math.min(this.box.y + this.box.height, (vp.h - v.ty) / v.scale);
        return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
    }

    /** Anteil des sichtbaren Bilds, den der Ausschnitt NICHT deckt (0 … 1). */
    private uncovered(v: RasterView): number {
        const vis = this.visibleWorld(v);
        const p = this.patchInfo;
        if (!vis) return 0;
        if (!p) return 1;
        const w = Math.max(0, Math.min(vis.x1, p.x1) - Math.max(vis.x0, p.x0));
        const h = Math.max(0, Math.min(vis.y1, p.y1) - Math.max(vis.y0, p.y0));
        return 1 - (w * h) / ((vis.x1 - vis.x0) * (vis.y1 - vis.y0));
    }

    /** Rand des Ausschnitts je Seite und seine Auflösung nach dem Pixel-Budget. */
    private patchShape(vp: { w: number; h: number }, dpr: number) {
        const budget = PATCH_MAX_PIXELS / (vp.w * vp.h * dpr * dpr);
        return {
            margin: Math.max(0, Math.min(PATCH_MARGIN, (Math.sqrt(budget) - 1) / 2)),
            res: budget < 1 ? dpr * Math.sqrt(budget) : dpr,
        };
    }

    /**
     * Geschätzte Dauer eines Ausschnitts in ms: der Aufwand hängt an der Menge
     * der Zeichnung darin, also am Anteil der Graph-Fläche (H5000: 4 % ≈ 19 ms,
     * 16 % ≈ 60 ms, alles ≈ 200–380 ms). Die Dauer des Zeichen-Befehls selbst
     * taugt nicht — der Browser zeichnet Leinwände oft erst später.
     */
    private estimateCost(v: RasterView): number {
        const vp = this.viewport;
        if (!vp) return 0;
        const { margin } = this.patchShape(vp, window.devicePixelRatio || 1);
        const area = (vp.w * (1 + 2 * margin) / v.scale) * (vp.h * (1 + 2 * margin) / v.scale);
        return 3 + this.fullCost * Math.min(1, area / (this.box.width * this.box.height));
    }

    private renderPatch(exact: boolean) {
        if (this.disposed || !this.img || this.levels.length === 0) return;
        const vp = this.viewport;
        if (!vp) return;
        const v = this.viewOf();
        const dpr = window.devicePixelRatio || 1;
        const p = this.patchInfo;
        // In Ruhe: nichts tun, wenn der Ausschnitt schon exakt passt.
        if (exact && p && Math.abs(v.scale / p.scale - 1) < 0.002 && this.uncovered(v) < 0.001) return;

        // Rand und Auflösung nach dem Pixel-Budget (große Bildschirme, hohe Pixeldichte).
        const { margin, res } = this.patchShape(vp, dpr);

        // Rechteck in BILDSCHIRM-Pixeln, auf das Bild beschnitten und auf
        // Geräte-Pixel eingerastet — ein Leinwand-Pixel = ein Geräte-Pixel.
        const bx0 = this.box.x * v.scale + v.tx;
        const by0 = this.box.y * v.scale + v.ty;
        const sx0 = Math.floor(Math.max(-vp.w * margin, bx0) * res) / res;
        const sy0 = Math.floor(Math.max(-vp.h * margin, by0) * res) / res;
        const sx1 = Math.min(vp.w * (1 + margin), bx0 + this.box.width * v.scale);
        const sy1 = Math.min(vp.h * (1 + margin), by0 + this.box.height * v.scale);
        if (sx1 - sx0 < 1 || sy1 - sy0 < 1) {
            this.hidePatch();
            return;
        }
        // Leinwand in FESTER Größe (größter Ausschnitt dieses Fensters): ein
        // Neu-Anlegen je Zeichnung könnte ein Bild lang leer erscheinen.
        const fullW = Math.ceil(vp.w * (1 + 2 * margin) * res) + 2;
        const fullH = Math.ceil(vp.h * (1 + 2 * margin) * res) + 2;
        const cw = Math.min(fullW, Math.ceil((sx1 - sx0) * res));
        const ch = Math.min(fullH, Math.ceil((sy1 - sy0) * res));
        const wx0 = (sx0 - v.tx) / v.scale;
        const wy0 = (sy0 - v.ty) / v.scale;
        const ww = cw / (res * v.scale);
        const wh = ch / (res * v.scale);

        const target = this.patches[1 - this.front];
        const previous = this.patches[this.front];
        if (target.width !== fullW || target.height !== fullH) {
            target.width = fullW;
            target.height = fullH;
        }
        const ctx = target.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, fullW, fullH);
        // DECKEND: wo das SVG durchsichtig ist, schiene sonst die weiche Übersicht
        // darunter als Hof um Knoten und Linien durch, Flächen lägen doppelt.
        ctx.fillStyle = this.backgroundOf();
        ctx.fillRect(0, 0, cw, ch);
        // Quell-Rechteck in Pixeln des SVG (dessen Maß = Welt-Maß des Bilds).
        const kx = this.img.naturalWidth / this.box.width;
        const ky = this.img.naturalHeight / this.box.height;
        ctx.drawImage(this.img, (wx0 - this.box.x) * kx, (wy0 - this.box.y) * ky, ww * kx, wh * ky, 0, 0, cw, ch);
        if (this.debug) {
            ctx.strokeStyle = target === this.patches[0] ? '#00b400' : '#0050ff';
            ctx.lineWidth = 6;
            ctx.strokeRect(3, 3, cw - 6, ch - 6);
        }
        place(target, wx0, wy0, fullW / (res * v.scale), fullH / (res * v.scale));

        // Die neue Leinwand ÜBER die alte legen; die alte erst zwei Bilder
        // später ausblenden — so gibt es kein Bild ohne Ausschnitt.
        target.style.zIndex = '2';
        target.style.display = '';
        previous.style.zIndex = '1';
        this.front = 1 - this.front;
        cancelAnimationFrame(this.hideRaf);
        this.hideRaf = requestAnimationFrame(() => {
            this.hideRaf = requestAnimationFrame(() => {
                this.hideRaf = 0;
                previous.style.display = 'none';
            });
        });
        this.patchInfo = { scale: v.scale, x0: wx0, y0: wy0, x1: wx0 + ww, y1: wy0 + wh };
        this.lastRender = performance.now();
    }
}
