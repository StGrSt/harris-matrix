import 'ol/ol.css';

import { useComputedColorScheme } from '@mantine/core';
import { buffer as bufferExtent, containsExtent, createEmpty, extend, getCenter, isEmpty } from 'ol/extent';
import Feature from 'ol/Feature';
import WKB from 'ol/format/WKB';
import type Geometry from 'ol/geom/Geometry';
import LineString from 'ol/geom/LineString';
import Polygon from 'ol/geom/Polygon';
import DragBox from 'ol/interaction/DragBox';
import DragPan from 'ol/interaction/DragPan';
import VectorLayer from 'ol/layer/Vector';
import Map from 'ol/Map';
import Projection from 'ol/proj/Projection';
import VectorSource from 'ol/source/Vector';
import { Fill, Stroke, Style, Text } from 'ol/style';
import CircleStyle from 'ol/style/Circle';
import View from 'ol/View';
import { useEffect, useMemo, useRef } from 'react';

import { featureKey, type FeatureRef } from './featureRef';
import type { GeoLayer, LayerJoin } from './geoStore';

/**
 * OpenLayers-Teil des Karten-Viewers (2026-11-03). Wird von MapPage LAZY
 * geladen, damit `ol` nicht im Start-Bundle liegt (der Feature-Glob lädt
 * alle *Page.tsx eager).
 *
 * Entscheidungen:
 *  - KEINE Grundkarte, KEINE Umprojektion: die Geometrien werden in den
 *    Koordinaten ihres GeoPackages gezeichnet (planare Projektion
 *    `HMA:LOCAL`; Einheit Grad, wenn die erste Ebene geografisch ist, sonst
 *    Meter). Grabungspläne liegen meist in Landeskoordinaten, eine OSM-
 *    Grundkarte wäre dort ohnehin nutzlos; Ebenen verschiedener Systeme
 *    passen nicht aufeinander (MapPage warnt).
 *  - Stil: verknüpft = blau, unverknüpft = grau, gewählt = orange, Ziel im
 *    Relation-Modus = violett; Beschriftung = SU-Name, sonst Schlüsselwert;
 *    declutter gegen Label-Haufen.
 *  - Auswahl wie im 3D-Viewer (2026-11-08: in 2D ähnlich
 *    wie in 3D): MEHRFACHAUSWAHL (Strg/Shift
 *    = additiv) als Menge von Feature-Schlüsseln, Rechtsklick meldet
 *    Treffer + Bildschirmposition fürs Kontextmenü der Seite.
 */

export type { FeatureRef } from './featureRef';

/** Inhalt der Hover-Blase (Ketten-/Relation-Modus): SU-Name + Ebenenname. */
export interface HoverInfo {
    title: string;
    subtitle?: string;
}

export interface FitRequest {
    /** Laufende Nummer — jede Änderung löst ein Fit aus. */
    seq: number;
    /** null = alle sichtbaren Ebenen. */
    target: FeatureRef[] | null;
}

interface Props {
    layers: GeoLayer[];
    joins: ReadonlyMap<string, LayerJoin>;
    suNames: ReadonlyMap<string, string>;
    /** Gewählte Flächen (featureKey). */
    selected: ReadonlySet<string>;
    /** Ziele im Relation-Modus (featureKey), violett. */
    targets: ReadonlySet<string>;
    /** Ketten-Glieder (featureKey → Position 1…n), teal, Beschriftung mit Nummer. */
    chain: ReadonlyMap<string, number>;
    /**
     * Hover (Ketten-/Relation-Modus, 2026-11-10: schon beim Überfahren
     * hervorheben, SU-Nummer und Ebenenname in einer Blase): Inhalt der Blase für
     * eine Fläche oder null (kein Hervorheben — Fläche ohne SU); null = Hover aus.
     */
    hoverInfo: ((ref: FeatureRef) => HoverInfo | null) | null;
    /** Linksklick: Treffer oder null (Leerklick); additive = Strg/Meta/Shift. */
    onSelect: (ref: FeatureRef | null, additive: boolean) => void;
    /** Rechteck-Auswahl: alle Flächen, die den Rahmen schneiden (kommen dazu). */
    onBoxSelect: (refs: FeatureRef[]) => void;
    /** Rechteck-Modus: Linksziehen zieht den Rahmen statt zu verschieben (sonst Shift+Ziehen). */
    boxMode: boolean;
    /** Rechtsklick: Bildschirmposition + Treffer. */
    onContextMenu: (x: number, y: number, hit: FeatureRef | null) => void;
    fit: FitRequest;
}

const wkbFormat = new WKB();
const SELECTED = '#f76707';
const TARGET = '#7950f2';
const CHAIN = '#0ca678';
const HOVER = '#f59f00';

function isGeographic(layer: GeoLayer | undefined): boolean {
    const srs = layer?.srs;
    if (!srs) return false;
    if (srs.organization.toUpperCase() === 'EPSG' && srs.organizationCoordsysId === 4326) return true;
    return /^\s*GEOG(CR)?S\b/i.test(srs.definition);
}

/** WKB → ol-Features, je Ebene einmal (memoisiert über die Feature-Liste). */
function decodeLayer(layer: GeoLayer): Feature<Geometry>[] {
    const out: Feature<Geometry>[] = [];
    for (const row of layer.features) {
        if (!row.wkb) continue;
        try {
            const geometry = wkbFormat.readGeometry(row.wkb);
            const f = new Feature<Geometry>({ geometry });
            f.setId(featureKey({ layerId: layer.id, fid: row.fid }));
            f.set('layerId', layer.id, true);
            f.set('fid', row.fid, true);
            f.set('props', row.props, true);
            out.push(f);
        } catch {
            // defekte Geometrie: Zeile bleibt ohne Fläche
        }
    }
    return out;
}

export default function MapView({ layers, joins, suNames, selected, targets, chain, hoverInfo, onSelect, onBoxSelect, boxMode, onContextMenu, fit }: Props) {
    const colorScheme = useComputedColorScheme('light');
    const hostRef = useRef<HTMLDivElement>(null);
    const mapRef = useRef<Map | null>(null);
    const sourcesRef = useRef(new globalThis.Map<string, VectorSource>());
    /** Kettenlinie (2026-11-10): eigene Ebene über allen anderen. */
    const chainSourceRef = useRef<VectorSource | null>(null);
    /** Hervorhebungs-Ebene (gewählt/Ziel/Kette/Hover) — Kopien weniger Flächen, Grundebenen bleiben unberührt. */
    const emphSourceRef = useRef<VectorSource | null>(null);
    const rebuildEmphRef = useRef<() => void>(() => {});
    const decodedRef = useRef(new WeakMap<GeoLayer['features'], Feature<Geometry>[]>());
    const stateRef = useRef({ joins, suNames, selected, targets, chain, layers, colorScheme, boxMode });
    const handlersRef = useRef({ onSelect, onContextMenu, onBoxSelect, hoverInfo });
    /** Fläche unter der Maus (featureKey) — außerhalb von React, nur Stil + Blase. */
    const hoverRef = useRef<string | null>(null);
    const clearHoverRef = useRef<() => void>(() => {});
    const fittedRef = useRef(false);
    // Zuerst deklariert → läuft vor den anderen Effekten desselben Renders.
    useEffect(() => {
        stateRef.current = { joins, suNames, selected, targets, chain, layers, colorScheme, boxMode };
        handlersRef.current = { onSelect, onContextMenu, onBoxSelect, hoverInfo };
    });

    const units = useMemo(() => (isGeographic(layers[0]) ? 'degrees' : 'm'), [layers]);

    // Karte einmal anlegen
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const projection = new Projection({ code: 'HMA:LOCAL', units });
        const map = new Map({
            target: host,
            layers: [],
            view: new View({ projection, center: [0, 0], zoom: 2, multiWorld: true }),
            controls: [],
        });
        const hitAt = (pixel: number[]): FeatureRef | null => {
            let hit: FeatureRef | null = null;
            map.forEachFeatureAtPixel(pixel, f => {
                hit = { layerId: String(f.get('layerId')), fid: Number(f.get('fid')) };
                return true;
            });
            return hit;
        };
        map.on('singleclick', evt => {
            const e = evt.originalEvent as MouseEvent;
            handlersRef.current.onSelect(hitAt(evt.pixel), !!(e.ctrlKey || e.metaKey || e.shiftKey));
        });
        // HOVER (2026-11-10: Ketten-Modus): nur mit `hoverInfo`; Fläche unter
        // der Maus wird gelb gezeichnet (Stil liest hoverRef), Blase am Host neben
        // dem Cursor — alles ohne React-Render.
        const tip = document.createElement('div');
        Object.assign(tip.style, { position: 'absolute', display: 'none', pointerEvents: 'none', zIndex: '3', font: '12px Inter, system-ui, sans-serif', lineHeight: '1.3', padding: '3px 8px', borderRadius: '4px', whiteSpace: 'nowrap', boxShadow: '0 1px 4px rgba(0,0,0,0.25)' });
        host.appendChild(tip);
        const setHovered = (key: string | null) => {
            if (hoverRef.current === key) return;
            hoverRef.current = key;
            rebuildEmphRef.current();
        };
        const clearHover = () => {
            setHovered(null);
            tip.style.display = 'none';
            host.style.cursor = stateRef.current.boxMode ? 'crosshair' : '';
        };
        clearHoverRef.current = clearHover;
        map.on('pointermove', evt => {
            const { hoverInfo: info } = handlersRef.current;
            if (evt.dragging) { if (info && hoverRef.current) clearHover(); return; }
            if (!info) {
                host.style.cursor = stateRef.current.boxMode ? 'crosshair' : map.hasFeatureAtPixel(evt.pixel) ? 'pointer' : '';
                return;
            }
            const hit = hitAt(evt.pixel);
            const content = hit ? info(hit) : null;
            if (!hit || !content) { clearHover(); return; }
            setHovered(featureKey(hit));
            const dark = stateRef.current.colorScheme === 'dark';
            tip.replaceChildren();
            const a = document.createElement('div');
            a.textContent = content.title;
            a.style.fontWeight = '600';
            tip.appendChild(a);
            if (content.subtitle) {
                const b = document.createElement('div');
                b.textContent = content.subtitle;
                b.style.opacity = '0.75';
                tip.appendChild(b);
            }
            Object.assign(tip.style, {
                display: 'block', left: `${evt.pixel[0] + 14}px`, top: `${evt.pixel[1] + 14}px`,
                background: dark ? 'rgba(20,21,23,0.92)' : 'rgba(255,255,255,0.95)',
                color: dark ? '#dee2e6' : '#212529', border: `1px solid ${HOVER}`,
            });
            host.style.cursor = 'pointer';
        });
        host.addEventListener('pointerleave', clearHover);
        // RECHTECK-AUSWAHL (2026-11-09): Shift+Ziehen immer; im Rechteck-Modus
        // auch ohne Taste (DragPan dann aus, siehe Effekt unten). Strg dazu =
        // BERÜHRTE Flächen, sonst nur ganz UMSCHLOSSENE.
        let touch = false;
        const dragBox = new DragBox({ condition: e => stateRef.current.boxMode || !!(e.originalEvent as MouseEvent).shiftKey });
        dragBox.on('boxstart', evt => { const oe = evt.mapBrowserEvent.originalEvent as MouseEvent; touch = !!(oe.ctrlKey || oe.metaKey); });
        dragBox.on('boxend', () => {
            const extent = dragBox.getGeometry().getExtent();
            const refs: FeatureRef[] = [];
            for (const source of sourcesRef.current.values()) {
                source.forEachFeatureIntersectingExtent(extent, f => {
                    const g = f.getGeometry();
                    if (!touch && !(g && containsExtent(extent, g.getExtent()))) return;
                    refs.push({ layerId: String(f.get('layerId')), fid: Number(f.get('fid')) });
                });
            }
            if (refs.length) handlersRef.current.onBoxSelect(refs);
        });
        map.addInteraction(dragBox);
        const chainSource = new VectorSource();
        chainSourceRef.current = chainSource;
        map.addLayer(new VectorLayer({
            source: chainSource,
            zIndex: 100,
            style: new Style({ stroke: new Stroke({ color: CHAIN, width: 3, lineDash: [8, 6] }) }),
        }));
        // HERVORHEBUNGS-EBENE (2026-11-11: Markieren/Entmarkieren ruckelte):
        // gewählte, Ziel-, Ketten- und Hover-Flächen als Kopien (geteilte Geometrie) in
        // einer eigenen kleinen Ebene. Ein Auswahlwechsel baut nur diese Ebene neu —
        // vorher zeichnete l.changed() ALLE tausend Flächen der Grundebenen neu.
        type EmphKind = 'hover' | 'chain' | 'selected' | 'target';
        const emphSource = new VectorSource();
        emphSourceRef.current = emphSource;
        const emphCache = new globalThis.Map<string, Style>();
        map.addLayer(new VectorLayer({
            source: emphSource,
            zIndex: 90,
            style: feature => {
                const kind = feature.get('emph') as EmphKind;
                const label = (feature.get('label') as string | undefined) ?? '';
                const dark = stateRef.current.colorScheme === 'dark';
                const color = kind === 'hover' ? HOVER : kind === 'chain' ? CHAIN : kind === 'selected' ? SELECTED : TARGET;
                const fill = kind === 'hover' ? 'rgba(245,159,0,0.35)' : kind === 'chain' ? 'rgba(12,166,120,0.35)' : kind === 'selected' ? 'rgba(247,103,7,0.35)' : 'rgba(121,80,242,0.35)';
                const k = `${kind}|${dark ? 1 : 0}|${label ? 1 : 0}`;
                let st = emphCache.get(k);
                if (!st) {
                    st = new Style({
                        fill: new Fill({ color: fill }),
                        stroke: new Stroke({ color, width: 3 }),
                        image: new CircleStyle({ radius: 7, fill: new Fill({ color }), stroke: new Stroke({ color: dark ? '#1a1b1e' : '#fff', width: 1 }) }),
                        text: label
                            ? new Text({
                                font: '12px Inter, sans-serif',
                                fill: new Fill({ color: dark ? '#f1f3f5' : '#212529' }),
                                stroke: new Stroke({ color: dark ? 'rgba(26,27,30,0.9)' : 'rgba(255,255,255,0.9)', width: 3 }),
                                overflow: true,
                            })
                            : undefined,
                    });
                    emphCache.set(k, st);
                }
                if (label) st.getText()?.setText(label);
                return st;
            },
        }));
        const rebuildEmph = () => {
            const { joins: j, suNames: names, selected: sel, targets: tg, chain: ch, layers: ls } = stateRef.current;
            emphSource.clear(true);
            const kinds = new globalThis.Map<string, EmphKind>();
            for (const key of tg) kinds.set(key, 'target');
            for (const key of sel) kinds.set(key, 'selected');
            for (const key of ch.keys()) kinds.set(key, 'chain');
            if (hoverRef.current) kinds.set(hoverRef.current, 'hover');
            const feats: Feature<Geometry>[] = [];
            for (const [key, kind] of kinds) {
                const layerId = key.slice(0, key.lastIndexOf(':'));
                const base = sourcesRef.current.get(layerId)?.getFeatureById(key);
                const geom = base?.getGeometry();
                if (!base || !geom) continue;
                const fid = Number(base.get('fid'));
                const suId = j.get(layerId)?.suOfFeature.get(fid);
                const layer = ls.find(l => l.id === layerId);
                const props = base.get('props') as Record<string, string> | undefined;
                const keyValue = layer?.joinColumn && props ? props[layer.joinColumn] ?? '' : '';
                const baseLabel = suId ? names.get(suId) ?? keyValue : keyValue;
                const pos = ch.get(key);
                const f = new Feature<Geometry>({ geometry: geom });
                f.set('layerId', layerId, true);
                f.set('fid', fid, true);
                f.set('emph', kind, true);
                f.set('label', pos !== undefined && baseLabel ? `${pos}. ${baseLabel}` : baseLabel, true);
                feats.push(f);
            }
            if (feats.length > 0) emphSource.addFeatures(feats);
        };
        rebuildEmphRef.current = rebuildEmph;
        const onCtx = (e: MouseEvent) => {
            e.preventDefault();
            handlersRef.current.onContextMenu(e.clientX, e.clientY, hitAt(map.getEventPixel(e)));
        };
        host.addEventListener('contextmenu', onCtx);
        // GRÖSSE (2026-11-11: das Bild verrückte beim Klick auf eine Geometrie
        // und bei Esc): die rechte Spalte wächst/schrumpft mit der Auswahl-Karte,
        // der Kartenhost ändert damit seine Höhe — OpenLayers erfährt das nur über
        // updateSize(), sonst zeichnet es versetzt.
        const ro = new ResizeObserver(() => map.updateSize());
        ro.observe(host);
        mapRef.current = map;
        fittedRef.current = false;
        const sources = sourcesRef.current;
        return () => {
            ro.disconnect();
            host.removeEventListener('contextmenu', onCtx);
            host.removeEventListener('pointerleave', clearHover);
            tip.remove();
            hoverRef.current = null;
            clearHoverRef.current = () => {};
            map.setTarget(undefined);
            mapRef.current = null;
            chainSourceRef.current = null;
            emphSourceRef.current = null;
            rebuildEmphRef.current = () => {};
            sources.clear();
        };
    }, [units]);

    // Ebenen synchronisieren
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;
        const styleCache = new globalThis.Map<string, Style>();
        const styleFor = (layerId: string) => (feature: import('ol/Feature').FeatureLike) => {
            // Grundstil OHNE Auswahlzustand — der liegt in der Hervorhebungs-Ebene (s. o.).
            const { joins: j, suNames: names, colorScheme: scheme } = stateRef.current;
            const fid = Number(feature.get('fid'));
            const suId = j.get(layerId)?.suOfFeature.get(fid);
            const layer = stateRef.current.layers.find(l => l.id === layerId);
            // O(1) statt layer.features.find (2026-11-11: das Markieren ruckelte —
            // bei tausenden Features war das je Neuzeichnen quadratisch).
            const props = feature.get('props') as Record<string, string> | undefined;
            const keyValue = layer?.joinColumn && props ? props[layer.joinColumn] ?? '' : '';
            const label = suId ? names.get(suId) ?? keyValue : keyValue;
            const dark = scheme === 'dark';
            const color = suId ? '#228be6' : dark ? '#868e96' : '#adb5bd';
            const fill = suId ? 'rgba(34,139,230,0.25)' : 'rgba(134,142,150,0.18)';
            const strong = false;
            // Stil je Variante EINMAL bauen und wiederverwenden; nur der Text wechselt je
            // Feature (OL zeichnet synchron je Feature, das Teilen ist das übliche Muster).
            const cacheKey = `${color}|${fill}|${strong ? 1 : 0}|${dark ? 1 : 0}|${label ? 1 : 0}`;
            let style = styleCache.get(cacheKey);
            if (!style) {
                style = new Style({
                    fill: new Fill({ color: fill }),
                    stroke: new Stroke({ color, width: strong ? 3 : 1.5 }),
                    image: new CircleStyle({ radius: strong ? 7 : 5, fill: new Fill({ color }), stroke: new Stroke({ color: dark ? '#1a1b1e' : '#fff', width: 1 }) }),
                    text: label
                        ? new Text({
                            font: '12px Inter, sans-serif',
                            fill: new Fill({ color: dark ? '#f1f3f5' : '#212529' }),
                            stroke: new Stroke({ color: dark ? 'rgba(26,27,30,0.9)' : 'rgba(255,255,255,0.9)', width: 3 }),
                            overflow: true,
                        })
                        : undefined,
                });
                styleCache.set(cacheKey, style);
            }
            if (label) style.getText()?.setText(label);
            return style;
        };
        const keep = new Set<string>();
        for (const layer of layers) {
            keep.add(layer.id);
            let decoded = decodedRef.current.get(layer.features);
            if (!decoded) {
                decoded = decodeLayer(layer);
                decodedRef.current.set(layer.features, decoded);
            }
            let source = sourcesRef.current.get(layer.id);
            if (!source) {
                // Neue Quelle (erste Anzeige, nach Ausblenden/Einblenden oder nach
                // Neuaufbau der Karte bei Einheiten-Wechsel): Features IMMER
                // einfüllen — vorher blieb sie leer, wenn der Decode-Cache schon
                // stand (2026-11-04: die Kartenansicht zeigte oft nichts).
                source = new VectorSource({ features: decoded });
                sourcesRef.current.set(layer.id, source);
                const vl = new VectorLayer({ source, declutter: true, style: styleFor(layer.id) });
                vl.set('layerId', layer.id);
                map.addLayer(vl);
            } else if (source.getFeatures().length !== decoded.length) {
                source.clear(true);
                source.addFeatures(decoded);
            }
        }
        for (const vl of [...map.getLayers().getArray()]) {
            if (vl.get('layerId') === undefined) continue; // Kettenlinie
            const id = String(vl.get('layerId'));
            if (!keep.has(id)) {
                map.removeLayer(vl);
                sourcesRef.current.delete(id);
            }
        }
        map.getLayers().forEach(l => l.changed());
        // Erstes Erscheinen von Geometrien: alles zeigen (ein späteres Fit auf
        // ein Ziel aus demselben Render gewinnt — es läuft danach).
        if (!fittedRef.current) {
            const extent = createEmpty();
            for (const source of sourcesRef.current.values()) if (!source.isEmpty()) extend(extent, source.getExtent());
            if (!isEmpty(extent)) {
                fittedRef.current = true;
                map.getView().fit(extent, { padding: [40, 40, 40, 40] });
            }
        }
    }, [layers]);

    // Rechteck-Modus: Verschieben per Linksziehen aus, Fadenkreuz
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;
        map.getInteractions().forEach(i => { if (i instanceof DragPan) i.setActive(!boxMode); });
        if (hostRef.current) hostRef.current.style.cursor = boxMode ? 'crosshair' : '';
    }, [boxMode, units]);

    // Grundstil neu zeichnen nur bei Verknüpfung/Namen/Theme (nicht bei Auswahl)
    useEffect(() => {
        mapRef.current?.getLayers().forEach(l => l.changed());
    }, [joins, suNames, colorScheme]);

    // Hervorhebung (gewählt/Ziel/Kette/Hover) neu bauen — kleine Ebene, kein Neuzeichnen der Grundebenen
    useEffect(() => {
        rebuildEmphRef.current();
    }, [selected, targets, chain, joins, suNames, layers]);

    // Kettenlinie (2026-11-10: die gerade gezeichnete Kette wird dargestellt):
    // gestrichelt durch die Anker der Glieder in Klick-Reihenfolge (je Glied die
    // erste Fläche der SU; Anker = innerer Punkt bei Polygonen, sonst Mitte).
    useEffect(() => {
        const source = chainSourceRef.current;
        if (!source) return;
        source.clear(true);
        const anchorOfPos = new globalThis.Map<number, number[]>();
        for (const [key, pos] of chain) {
            if (anchorOfPos.has(pos)) continue;
            const layerId = key.slice(0, key.lastIndexOf(':'));
            const g = sourcesRef.current.get(layerId)?.getFeatureById(key)?.getGeometry();
            if (!g) continue;
            anchorOfPos.set(pos, g instanceof Polygon ? g.getInteriorPoint().getCoordinates().slice(0, 2) : getCenter(g.getExtent()));
        }
        if (anchorOfPos.size >= 2) {
            const coords = [...anchorOfPos.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
            source.addFeature(new Feature({ geometry: new LineString(coords) }));
        }
    }, [chain, layers]);

    // Hover aus (Modus verlassen) → Hervorhebung/Blase weg
    useEffect(() => {
        if (!hoverInfo) clearHoverRef.current();
    }, [hoverInfo]);

    // Fit
    useEffect(() => {
        const map = mapRef.current;
        if (!map || fit.seq === 0) return;
        const extent = createEmpty();
        if (fit.target) {
            for (const ref of fit.target) {
                const f = sourcesRef.current.get(ref.layerId)?.getFeatureById(featureKey(ref));
                const g = f?.getGeometry();
                if (g) extend(extent, g.getExtent());
            }
        } else {
            for (const source of sourcesRef.current.values()) {
                if (!source.isEmpty()) extend(extent, source.getExtent());
            }
        }
        if (isEmpty(extent)) return;
        const padded = extent[2] - extent[0] < 1e-9 && extent[3] - extent[1] < 1e-9 ? bufferExtent(extent, units === 'degrees' ? 0.0001 : 2) : extent;
        map.getView().fit(padded, { padding: [40, 40, 40, 40], duration: 300 });
    }, [fit, units]);

    return (
        <div
            ref={hostRef}
            style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                background: colorScheme === 'dark' ? 'var(--mantine-color-dark-8)' : 'var(--mantine-color-gray-0)',
                borderRadius: 'var(--mantine-radius-md)',
                overflow: 'hidden',
            }}
        />
    );
}
