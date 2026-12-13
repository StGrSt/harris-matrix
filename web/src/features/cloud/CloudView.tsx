import { useComputedColorScheme } from '@mantine/core';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';

import type { PointCloud } from './cloudRead';
import type { GeometryKind } from './cloudStore';

/**
 * three.js-Teil des 3D-Viewers (2026-11-08). Von CloudPage LAZY geladen,
 * damit `three` nicht im Start-Bundle liegt (der Feature-Glob lädt alle
 * *Page.tsx eager) — gleiches Muster wie MapView/`ol`.
 *
 * Entscheidungen:
 *  - Z nach oben (Vermessungsdaten), Orbit um das Zentrum: links drehen,
 *    rechts verschieben, Rad zoomen. Rendern nur auf Anforderung.
 *  - PRÄZISION (2026-11-09, Markierungspunkte lagen nicht an der korrekten
 *    Stelle): Float32 trägt bei 600 000 nur ~6 cm. Der Wolken-Rahmen liegt
 *    oft weit weg vom DXF (Landeskoordinaten vs. Plan bei 0…100). Darum hat
 *    JEDES Objekt einen lokalen Ursprung (Object3D.position, double auf der
 *    CPU) und die Float32-Puffer halten nur kleine Differenzen: die
 *    zusammengeführten Linien/Punkte je RAUMZELLE (CELL = 2 km, Ursprung =
 *    Zellmitte — ein gemeinsames Zentrum reichte nicht, sobald Punkte auf der
 *    Wolke bei 636 000 und ein Plan bei 0…100 zugleich da sind: Mitte 300 km
 *    von beiden entfernt, Float32 wieder ~2 cm grob), hervorgehobene
 *    Geometrien relativ zu ihrem ersten Stützpunkt, Labels als Object3D-Anker. Die Kamera-relative Modelview rechnet three auf der CPU
 *    in double — die GPU sieht nur kleine Zahlen.
 *  - LEISTUNG (2026-11-09, Ruckeln bei vielen Punkten und Linien):
 *    alle Polylinien EIN LineSegments mit Vertexfarben, alle Punkte EIN
 *    Points-Objekt (runde Sprites, Pixelgröße) — zwei Draw-Calls statt
 *    tausender Meshes; Auswahl/Ziele liegen als eigene Overlays obendrauf
 *    (depthTest aus), so baut ein Klick nicht die ganze Szene neu. Labels
 *    nur bis LABEL_LIMIT Geometrien (sonst nur gewählte/Ziele).
 *  - Marker (Stützpunkt-Kugeln, Entwurf) werden je Render auf konstante
 *    Bildschirmgröße skaliert (Kameraabstand), nicht nach Rahmen-Radius.
 *  - Wolken-Picking ohne Raycaster: alle Wolkenpunkte projiziert, Treffer =
 *    der dem Betrachter nächste im Radius PICK_RADIUS px. Geometrie-Auswahl:
 *    Punkte ebenso projiziert (Vorrang), Linien per Raycaster auf dem
 *    LineSegments (Segment-Index → Geometrie-Id), Schwelle nach Kameraabstand.
 *  - Ein Klick ohne Ziehen dreht die Kamera nicht: ein Capture-Listener
 *    schluckt pointermove unter CLICK_SLOP, OrbitControls (am Dokument)
 *    bekommt sie nicht.
 */

export type CloudMode = 'navigate' | 'box' | 'point' | 'polyline' | 'chain';

/** Inhalt der Hover-Blase (Ketten-/Relation-Modus): SU-Name + Layername. */
export interface HoverInfo {
    title: string;
    subtitle?: string;
}

export interface Frame {
    origin: [number, number, number];
    bbox: { min: [number, number, number]; max: [number, number, number] };
}

export interface ViewGeometry {
    id: string;
    kind: GeometryKind;
    closed: boolean;
    /** xyz interleaved, Welt. */
    vertices: readonly number[];
    name: string;
    color: string;
}

interface Props {
    cloud: PointCloud | null;
    frame: Frame;
    /** Sichtbare Geometrien (ohne Auswahlzustand — der kommt getrennt, damit ein Klick nicht alles neu baut). */
    geometries: readonly ViewGeometry[];
    selected: ReadonlySet<string>;
    /** Ziele im Relation-Modus (violett). */
    targets: ReadonlySet<string>;
    /** Ketten-Glieder (Geometrie-Id → Position 1…n, teal, Label mit Nummer). */
    chain: ReadonlyMap<string, number>;
    /**
     * Hover (Ketten-/Relation-Modus, 2026-11-10: beim Hovern schon
     * hervorheben, SU-Nummer und Layername einblenden): liefert den Inhalt der
     * Blase für eine Geometrie oder null (kein Hervorheben — Layer ohne SU);
     * null = Hover aus.
     */
    hoverInfo: ((id: string) => HoverInfo | null) | null;
    /**
     * Eigene Beschriftung (Relationen-Screen, 2026-11-10: nicht alle
     * Labels der Geometrien desselben Layers): Text je Geometrie oder null =
     * kein Label; ersetzt die Vorgabe (Name, Ketten-Nummer, LABEL_LIMIT).
     */
    labelFor?: (g: ViewGeometry) => string | null;
    /** Kurz hervorgehobene Geometrien (gelb, dicke Marker) — z. B. 2 s nach „Im 3D-Viewer zeigen" (2026-11-11). */
    flash?: ReadonlySet<string>;
    /** Polylinie in Arbeit (Welt, xyz interleaved) oder null. */
    draft: readonly number[] | null;
    mode: CloudMode;
    pointSize: number;
    fitSeq: number;
    /** Ausschnitt für das nächste Fit (Welt); null = ganzer Rahmen (Übersicht). */
    fitBox: Frame['bbox'] | null;
    onPick: (world: [number, number, number]) => void;
    onMiss: () => void;
    onSelect: (id: string | null, additive: boolean) => void;
    /** Rechteck-Auswahl: Geometrien mit mindestens einem Stützpunkt im Rahmen (kommen dazu). */
    onBoxSelect: (ids: string[]) => void;
    onDoubleClick: () => void;
    /** Rechtsklick ohne Ziehen: Bildschirmposition + getroffene Geometrie. */
    onContextMenu: (x: number, y: number, hitId: string | null) => void;
}

/** Ab so vielen sichtbaren Geometrien tragen nur gewählte/Ziele ein Label. */
export const LABEL_LIMIT = 200;

const PICK_RADIUS = 8;
const CLICK_SLOP = 4;
const SELECTED = '#fd7e14';
const TARGET = '#7950f2';
const CHAIN = '#12b886';
const HOVER = '#fab005';
const DRAFT = '#fab005';
/** Punkt-Geometrien (Sprite) in px. */
const DOT_PX = 10;
/** Marker-Radius relativ zum Kameraabstand (≈ 5 px bei 800 px Höhe). */
const MARKER_K = 0.0065;
/** Kantenlänge der Raumzellen für die zusammengeführten Puffer (Float32-Fehler ≤ 0,1 mm). */
const CELL = 2000;

interface Three {
    renderer: THREE.WebGLRenderer;
    labels: CSS2DRenderer;
    camera: THREE.PerspectiveCamera;
    scene: THREE.Scene;
    controls: OrbitControls;
    /** Zusammengeführte Linien + Punkte aller Geometrien. */
    baseGroup: THREE.Group;
    /** Overlays gewählter/Ziel-/Ketten-Geometrien (+ Stützpunkt-Marker). */
    emphGroup: THREE.Group;
    /** Overlay der Geometrie unter der Maus (Hover). */
    hoverGroup: THREE.Group;
    /** Kurzes Aufleuchten (flash). */
    flashGroup: THREE.Group;
    /** Hover-Overlay + Blase wegnehmen (nach Geometrie-Wechsel / Hover aus). */
    clearHover: () => void;
    labelGroup: THREE.Group;
    draftGroup: THREE.Group;
    sphere: THREE.SphereGeometry;
    dot: THREE.Texture;
    points: THREE.Points | null;
    material: THREE.PointsMaterial | null;
    /** Linien je Raumzelle (LineSegments); Segment i → Geometrie `userData.segIds[i]`. */
    lines: THREE.LineSegments[];
    /** Punkt-Geometrien relativ zu frame.origin (double) + Ids, für das Bildschirm-Picking. */
    pointPos: Float64Array;
    pointIds: string[];
    radius: number;
    pending: boolean;
}

export default function CloudView({ cloud, frame, geometries, selected, targets, chain, hoverInfo, labelFor, flash, draft, mode, pointSize, fitSeq, fitBox, onPick, onMiss, onSelect, onBoxSelect, onDoubleClick, onContextMenu }: Props) {
    const colorScheme = useComputedColorScheme('light');
    const hostRef = useRef<HTMLDivElement>(null);
    const threeRef = useRef<Three | null>(null);
    const propsRef = useRef({ cloud, frame, geometries, mode, hoverInfo, onPick, onMiss, onSelect, onBoxSelect, onDoubleClick, onContextMenu, colorScheme });
    // 0 statt fitSeq (2026-11-11, ?su markierte, zoomte aber nicht hin): ein Fit-
    // Auftrag, der VOR dem Mount entstand (CloudPage löst ?su auf, sobald das Dokument
    // da ist — im selben Render mountet der Viewer), wird so beim ersten Effekt ausgeführt.
    const lastFitRef = useRef(0);
    /** Zuletzt ausgeführter GEZIELTER Fit (Box), noch nicht von einer nachgeladenen Wolke verbraucht (2026-11-12). */
    const targetRef = useRef<Frame['bbox'] | null>(null);
    useEffect(() => {
        propsRef.current = { cloud, frame, geometries, mode, hoverInfo, onPick, onMiss, onSelect, onBoxSelect, onDoubleClick, onContextMenu, colorScheme };
    });

    // Szene einmal anlegen
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.domElement.style.display = 'block';
        host.appendChild(renderer.domElement);
        const labels = new CSS2DRenderer();
        // zIndex: eigener Stapelkontext — CSS2DRenderer vergibt den Labels hohe
        // z-Indizes, die sonst über Modals (z 200) lagen (2026-11-10).
        Object.assign(labels.domElement.style, { position: 'absolute', top: '0', left: '0', pointerEvents: 'none', zIndex: '1' });
        host.appendChild(labels.domElement);
        // Beschriftungen sind anklickbar (2026-11-09, vorher nicht
        // markierbar): Klick wählt die Geometrie (Strg/Shift additiv), Rechts-
        // klick öffnet ihr Menü — die Label-Elemente tragen `data-id`.
        const labelId = (e: Event): string | null => (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-id]')?.dataset.id ?? null;
        const onLabelClick = (e: MouseEvent) => {
            const id = labelId(e);
            const m = propsRef.current.mode;
            if (!id || (m !== 'navigate' && m !== 'box' && m !== 'chain')) return;
            e.stopPropagation();
            propsRef.current.onSelect(id, true);
        };
        const onLabelCtx = (e: MouseEvent) => {
            const id = labelId(e);
            if (!id) return;
            e.preventDefault();
            e.stopPropagation();
            propsRef.current.onContextMenu(e.clientX, e.clientY, id);
        };
        labels.domElement.addEventListener('click', onLabelClick);
        labels.domElement.addEventListener('contextmenu', onLabelCtx);
        const camera = new THREE.PerspectiveCamera(55, 1, 0.01, 10_000);
        camera.up.set(0, 0, 1);
        camera.position.set(10, -10, 8);
        const scene = new THREE.Scene();
        const baseGroup = new THREE.Group();
        const emphGroup = new THREE.Group();
        const hoverGroup = new THREE.Group();
        const flashGroup = new THREE.Group();
        const labelGroup = new THREE.Group();
        const draftGroup = new THREE.Group();
        scene.add(baseGroup, emphGroup, hoverGroup, flashGroup, labelGroup, draftGroup);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.screenSpacePanning = true;
        const t: Three = {
            renderer, labels, camera, scene, controls, baseGroup, emphGroup, hoverGroup, flashGroup, labelGroup, draftGroup,
            sphere: new THREE.SphereGeometry(1, 12, 8), dot: dotTexture(),
            points: null, material: null, lines: [], pointPos: new Float64Array(0), pointIds: [],
            radius: 1, pending: false, clearHover: () => {},
        };
        threeRef.current = t;

        const request = () => requestRender(t);
        controls.addEventListener('change', request);
        const ro = new ResizeObserver(() => {
            const w = host.clientWidth, h = host.clientHeight;
            if (w === 0 || h === 0) return;
            renderer.setSize(w, h);
            labels.setSize(w, h);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            request();
        });
        ro.observe(host);

        /** Geometrie unter (px,py): Punkte projiziert (Vorrang), dann Overlays und Linien per Raycast; null = keine. */
        const hitGeometry = (px: number, py: number, rect: DOMRect): string | null => {
            const pid = nearestProjected(t, t.pointPos, px, py, rect.width, rect.height);
            if (pid >= 0) return t.pointIds[pid];
            const ray = new THREE.Raycaster();
            ray.params.Line.threshold = camera.position.distanceTo(controls.target) * 0.006;
            ray.setFromCamera(new THREE.Vector2((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1), camera);
            for (const h of ray.intersectObjects(emphGroup.children, true)) {
                let o: THREE.Object3D | null = h.object;
                while (o && typeof o.userData.id !== 'string') o = o.parent;
                if (o) return o.userData.id as string;
            }
            const hit = ray.intersectObjects(t.lines, false)[0];
            if (hit && typeof hit.index === 'number') return (hit.object.userData.segIds as string[])[Math.floor(hit.index / 2)] ?? null;
            return null;
        };
        let down: { button: number; x: number; y: number; dragging: boolean } | null = null;
        const onDown = (e: PointerEvent) => { down = e.button === 0 || e.button === 2 ? { button: e.button, x: e.clientX, y: e.clientY, dragging: false } : null; };
        const onMoveCapture = (e: PointerEvent) => {
            if (!down || down.dragging) return;
            if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP) { down.dragging = true; return; }
            e.stopImmediatePropagation();
        };
        const onUp = (e: PointerEvent) => {
            if (!down || e.button !== down.button) return;
            const wasDrag = down.dragging;
            const button = down.button;
            down = null;
            if (wasDrag) return;
            const rect = renderer.domElement.getBoundingClientRect();
            const px = e.clientX - rect.left, py = e.clientY - rect.top;
            const p = propsRef.current;
            if (button === 2) {
                // Rechtsklick ohne Ziehen → Kontextmenü (OrbitControls unterdrückt das Browser-Menü selbst)
                p.onContextMenu(e.clientX, e.clientY, hitGeometry(px, py, rect));
                return;
            }
            const additive = e.ctrlKey || e.metaKey || e.shiftKey;
            if (p.mode === 'navigate' || p.mode === 'box' || p.mode === 'chain') {
                p.onSelect(hitGeometry(px, py, rect), additive);
                return;
            }
            if (!p.cloud) return;
            const world = pickPoint(t, p.cloud, p.frame, px, py, rect.width, rect.height);
            if (world) p.onPick(world); else p.onMiss();
        };
        const onDbl = () => { if (propsRef.current.mode === 'polyline') propsRef.current.onDoubleClick(); };
        renderer.domElement.addEventListener('pointerdown', onDown);
        renderer.domElement.addEventListener('pointermove', onMoveCapture, true);
        renderer.domElement.addEventListener('pointerup', onUp);
        renderer.domElement.addEventListener('dblclick', onDbl);

        // HOVER (2026-11-10, Ketten-Modus — beim Hovern die Geometrie schon
        // hervorheben, SU-Nummer und Layername einblenden; nur bei Layern mit SU):
        // nur wenn `hoverInfo` gesetzt ist; Treffer per rAF gedrosselt, Overlay in
        // `hoverGroup` (gelb), Blase als DOM-Element am Host neben dem Cursor.
        // Beides lebt außerhalb von React — kein Re-Render der Seite je Mausbewegung.
        const tip = document.createElement('div');
        Object.assign(tip.style, { position: 'absolute', display: 'none', pointerEvents: 'none', zIndex: '3', font: '12px Inter, system-ui, sans-serif', lineHeight: '1.3', padding: '3px 8px', borderRadius: '4px', whiteSpace: 'nowrap', boxShadow: '0 1px 4px rgba(0,0,0,0.25)' });
        host.appendChild(tip);
        let hoverId: string | null = null;
        let hoverRaf = 0;
        let hoverAt = { x: 0, y: 0 };
        const setHover = (id: string | null) => {
            if (id === hoverId) return;
            hoverId = id;
            clearGroup(t.hoverGroup);
            if (id) {
                const g = propsRef.current.geometries.find(x => x.id === id);
                if (g && g.vertices.length >= 3) t.hoverGroup.add(overlayFor(t, g, propsRef.current.frame.origin, HOVER, 13));
            }
            requestRender(t);
        };
        const modeCursor = () => (propsRef.current.mode === 'navigate' ? '' : 'crosshair');
        const clearHover = () => {
            setHover(null);
            tip.style.display = 'none';
            renderer.domElement.style.cursor = modeCursor();
        };
        t.clearHover = clearHover;
        const onHoverMove = (e: PointerEvent) => {
            if (!propsRef.current.hoverInfo) return;
            if (down?.dragging) { if (hoverId) clearHover(); return; }
            hoverAt = { x: e.clientX, y: e.clientY };
            if (hoverRaf) return;
            hoverRaf = requestAnimationFrame(() => {
                hoverRaf = 0;
                const p = propsRef.current;
                if (!p.hoverInfo) return;
                const rect = renderer.domElement.getBoundingClientRect();
                const px = hoverAt.x - rect.left, py = hoverAt.y - rect.top;
                const id = hitGeometry(px, py, rect);
                const info = id ? p.hoverInfo(id) : null;
                if (!info) { clearHover(); return; }
                setHover(id);
                const dark = p.colorScheme === 'dark';
                tip.replaceChildren();
                const a = document.createElement('div');
                a.textContent = info.title;
                a.style.fontWeight = '600';
                tip.appendChild(a);
                if (info.subtitle) {
                    const b = document.createElement('div');
                    b.textContent = info.subtitle;
                    b.style.opacity = '0.75';
                    tip.appendChild(b);
                }
                Object.assign(tip.style, {
                    display: 'block', left: `${px + 14}px`, top: `${py + 14}px`,
                    background: dark ? 'rgba(20,21,23,0.92)' : 'rgba(255,255,255,0.95)',
                    color: dark ? '#dee2e6' : '#212529', border: `1px solid ${HOVER}`,
                });
                renderer.domElement.style.cursor = 'pointer';
            });
        };
        renderer.domElement.addEventListener('pointermove', onHoverMove);
        renderer.domElement.addEventListener('pointerleave', clearHover);

        // RECHTECK-AUSWAHL (2026-11-09, Markieren durch Aufziehen eines Rechtecks
        // mit gedrückter Maustaste): Modus „Rechteck" → Linksziehen zieht einen
        // Rahmen; OrbitControls bekommt das pointerdown nicht (Capture am Host,
        // stopImmediatePropagation). In „Navigieren" dasselbe mit Shift. Klick
        // ohne Ziehen wählt wie sonst; Rechtsziehen/Rad bleiben Navigation.
        const box = document.createElement('div');
        Object.assign(box.style, { position: 'absolute', border: '1px dashed #fd7e14', background: 'rgba(253,126,20,0.12)', display: 'none', pointerEvents: 'none', zIndex: '2' });
        host.appendChild(box);
        // Strg beim Aufziehen = BERÜHRTE Geometrien (gestrichelt), sonst nur ganz UMSCHLOSSENE (durchgezogen) — 2026-11-09.
        let marquee: { x: number; y: number; touch: boolean } | null = null;
        const onBoxMove = (e: PointerEvent) => {
            if (!marquee) return;
            const rect = renderer.domElement.getBoundingClientRect();
            const x0 = Math.min(marquee.x, e.clientX) - rect.left, y0 = Math.min(marquee.y, e.clientY) - rect.top;
            Object.assign(box.style, { display: 'block', left: `${x0}px`, top: `${y0}px`, width: `${Math.abs(e.clientX - marquee.x)}px`, height: `${Math.abs(e.clientY - marquee.y)}px` });
        };
        const onBoxUp = (e: PointerEvent) => {
            if (!marquee) return;
            const start = marquee;
            marquee = null;
            box.style.display = 'none';
            window.removeEventListener('pointermove', onBoxMove);
            window.removeEventListener('pointerup', onBoxUp);
            const rect = renderer.domElement.getBoundingClientRect();
            const p = propsRef.current;
            if (Math.hypot(e.clientX - start.x, e.clientY - start.y) <= CLICK_SLOP) {
                p.onSelect(hitGeometry(e.clientX - rect.left, e.clientY - rect.top, rect), true);
                return;
            }
            const ids = boxSelect(t, p.geometries, p.frame,
                Math.min(start.x, e.clientX) - rect.left, Math.min(start.y, e.clientY) - rect.top,
                Math.max(start.x, e.clientX) - rect.left, Math.max(start.y, e.clientY) - rect.top, rect.width, rect.height, start.touch);
            if (ids.length) p.onBoxSelect(ids);
        };
        const onHostDownCapture = (e: PointerEvent) => {
            const m = propsRef.current.mode;
            if (e.button !== 0 || !(m === 'box' || (m === 'navigate' && e.shiftKey))) return;
            if ((e.target as HTMLElement | null)?.closest('[data-id]')) return; // Label-Klick bleibt Label-Klick
            e.stopImmediatePropagation();
            e.preventDefault();
            marquee = { x: e.clientX, y: e.clientY, touch: e.ctrlKey || e.metaKey };
            box.style.borderStyle = marquee.touch ? 'dashed' : 'solid';
            window.addEventListener('pointermove', onBoxMove);
            window.addEventListener('pointerup', onBoxUp);
        };
        host.addEventListener('pointerdown', onHostDownCapture, true);

        return () => {
            host.removeEventListener('pointerdown', onHostDownCapture, true);
            window.removeEventListener('pointermove', onBoxMove);
            window.removeEventListener('pointerup', onBoxUp);
            box.remove();
            ro.disconnect();
            renderer.domElement.removeEventListener('pointerdown', onDown);
            renderer.domElement.removeEventListener('pointermove', onMoveCapture, true);
            renderer.domElement.removeEventListener('pointerup', onUp);
            renderer.domElement.removeEventListener('dblclick', onDbl);
            renderer.domElement.removeEventListener('pointermove', onHoverMove);
            renderer.domElement.removeEventListener('pointerleave', clearHover);
            if (hoverRaf) cancelAnimationFrame(hoverRaf);
            tip.remove();
            labels.domElement.removeEventListener('click', onLabelClick);
            labels.domElement.removeEventListener('contextmenu', onLabelCtx);
            controls.dispose();
            clearGroup(t.baseGroup);
            clearGroup(t.emphGroup);
            clearGroup(t.hoverGroup);
            clearGroup(t.flashGroup);
            clearGroup(t.labelGroup);
            clearGroup(t.draftGroup);
            t.points?.geometry.dispose();
            t.material?.dispose();
            t.sphere.dispose();
            t.dot.dispose();
            renderer.dispose();
            renderer.domElement.remove();
            labels.domElement.remove();
            threeRef.current = null;
        };
    }, []);

    // Rahmen (Ausdehnung) → Radius, Kamera-Clipping
    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        const { min, max } = frame.bbox;
        t.radius = Math.max(0.5 * Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]), 0.01);
    }, [frame]);

    // Wolke → Punkte
    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        if (t.points) {
            t.scene.remove(t.points);
            t.points.geometry.dispose();
            t.material?.dispose();
            t.points = null;
            t.material = null;
        }
        if (cloud) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(cloud.positions, 3));
            if (cloud.colors) geometry.setAttribute('color', new THREE.BufferAttribute(cloud.colors, 3, true));
            const material = new THREE.PointsMaterial({ size: pointSize, sizeAttenuation: false, vertexColors: !!cloud.colors, color: cloud.colors ? 0xffffff : monoColor(propsRef.current.colorScheme) });
            const points = new THREE.Points(geometry, material);
            // Wolke liegt relativ zu ihrem eigenen Ursprung; Rahmen-Ursprung kann abweichen (DXF zuerst geladen)
            points.position.set(cloud.origin[0] - frame.origin[0], cloud.origin[1] - frame.origin[1], cloud.origin[2] - frame.origin[2]);
            t.scene.add(points);
            t.points = points;
            t.material = material;
        }
        // Übersicht nur, wenn KEIN gezielter Fit-Auftrag wartet (2026-11-11,
        // „In 3D zeigen" markierte, zoomte aber nicht hin) — sonst zieht der
        // ?su-Zoom aus der Seite, der vor dem Mount angefordert wurde.
        // 2026-11-12 (derselbe Befund erneut): lädt die Wolke
        // erst NACH dem ?su-Zoom, bleibt die Kamera auf dem Ziel (statt Übersicht)
        // — Ursprung kann sich dabei geändert haben, darum neu rechnen.
        if (lastFitRef.current === fitSeq) {
            fitCamera(t, frame, targetRef.current ?? undefined);
            if (cloud) targetRef.current = null;
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- Punktgröße hat eigenen Effekt; Rahmen über fitSeq
    }, [cloud]);

    // Gezielter Fit: im nächsten Frame, damit er NACH Szenenaufbau und Größen-
    // messung (ResizeObserver) läuft und nichts aus demselben Commit ihn übersteuert.
    // Als erledigt gilt er erst IM Frame — StrictMode bricht den ersten Durchlauf
    // ab, der zweite muss ihn noch ausführen (2026-11-12).
    useEffect(() => {
        const t = threeRef.current;
        if (!t || lastFitRef.current === fitSeq) return;
        const raf = requestAnimationFrame(() => {
            if (threeRef.current !== t) return;
            lastFitRef.current = fitSeq;
            targetRef.current = fitBox;
            fitCamera(t, frame, fitBox ?? undefined);
        });
        return () => cancelAnimationFrame(raf);
    }, [fitSeq, frame, fitBox]);

    useEffect(() => {
        const t = threeRef.current;
        if (!t?.material) return;
        t.material.size = pointSize;
        requestRender(t);
    }, [pointSize]);

    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        t.scene.background = new THREE.Color(colorScheme === 'dark' ? '#141517' : '#f1f3f5');
        if (t.material && !t.material.vertexColors) t.material.color.set(monoColor(colorScheme));
        requestRender(t);
    }, [colorScheme]);

    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        t.renderer.domElement.style.cursor = mode === 'navigate' ? '' : 'crosshair';
    }, [mode]);

    // Aufleuchten (2026-11-11, Layer für 2 Sekunden hervorheben): gelbes
    // Overlay mit doppelt großen Markern, solange `flash` Ids enthält (Dauer steuert die Seite).
    // ANIMIERT seit 2026-11-12 (auffälliger): Farbe blinkt gelb ↔ weiß, Marker
    // pulsieren (Schockwellen-Ringe am selben Tag wieder raus — zu viel).
    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        clearGroup(t.flashGroup);
        if (!flash || flash.size === 0) { requestRender(t); return; }
        const o = frame.origin;
        const colored = new Set<THREE.MeshBasicMaterial | THREE.LineBasicMaterial>();
        const markers: THREE.Object3D[] = [];
        for (const g of geometries) {
            if (!flash.has(g.id) || g.vertices.length < 3) continue;
            const obj = overlayFor(t, g, o, HOVER, 14);
            obj.traverse(c => {
                if (typeof c.userData.k === 'number') { c.userData.k0 = c.userData.k * 2; c.userData.k = c.userData.k0; markers.push(c); }
                if (c instanceof THREE.Mesh || c instanceof THREE.Line) colored.add(c.material as THREE.MeshBasicMaterial);
            });
            t.flashGroup.add(obj);
        }
        if (markers.length === 0 && colored.size === 0) { requestRender(t); return; }
        const yellow = new THREE.Color(HOVER), white = new THREE.Color('#ffffff'), tmp = new THREE.Color();
        const start = performance.now();
        let raf = 0;
        const tick = (now: number) => {
            const s = (now - start) / 1000;
            const blink = 0.5 + 0.5 * Math.cos(s * Math.PI * 2 * 2.5); // 2,5 Hz
            tmp.copy(yellow).lerp(white, 1 - blink);
            for (const m of colored) m.color.copy(tmp);
            for (const c of markers) c.userData.k = c.userData.k0 * (1 + 0.8 * blink);
            requestRender(t);
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [flash, geometries, frame]);

    // Hover aus (Modus verlassen) oder Geometrien neu → Overlay/Blase weg
    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        if (!hoverInfo) t.clearHover();
    }, [hoverInfo]);
    useEffect(() => { threeRef.current?.clearHover(); }, [geometries]);

    // Alle Geometrien → je Raumzelle EIN LineSegments + EIN Points (lokaler Ursprung = Zellmitte)
    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        clearGroup(t.baseGroup);
        t.lines = [];
        t.pointIds = [];
        t.pointPos = new Float64Array(0);
        if (geometries.length === 0) { requestRender(t); return; }
        const o = frame.origin;
        interface Cell { c: [number, number, number]; segPos: number[]; segCol: number[]; segIds: string[]; ptPos: number[]; ptCol: number[] }
        const cells = new Map<string, Cell>();
        const cellFor = (x: number, y: number, z: number): Cell => {
            const ix = Math.floor(x / CELL), iy = Math.floor(y / CELL), iz = Math.floor(z / CELL);
            const key = `${ix},${iy},${iz}`;
            let cell = cells.get(key);
            if (!cell) {
                cell = { c: [(ix + 0.5) * CELL, (iy + 0.5) * CELL, (iz + 0.5) * CELL], segPos: [], segCol: [], segIds: [], ptPos: [], ptCol: [] };
                cells.set(key, cell);
            }
            return cell;
        };
        const ptIds: string[] = [], ptWorld: number[] = [];
        const color = new THREE.Color();
        for (const g of geometries) {
            const v = g.vertices;
            if (v.length < 3) continue;
            color.set(g.color);
            const cell = cellFor(v[0] - o[0], v[1] - o[1], v[2] - o[2]);
            const c = cell.c;
            if (g.kind === 'point') {
                cell.ptPos.push(v[0] - o[0] - c[0], v[1] - o[1] - c[1], v[2] - o[2] - c[2]);
                cell.ptCol.push(color.r, color.g, color.b);
                ptWorld.push(v[0] - o[0], v[1] - o[1], v[2] - o[2]);
                ptIds.push(g.id);
                continue;
            }
            const n = Math.floor(v.length / 3);
            const push = (i: number) => { cell.segPos.push(v[i * 3] - o[0] - c[0], v[i * 3 + 1] - o[1] - c[1], v[i * 3 + 2] - o[2] - c[2]); cell.segCol.push(color.r, color.g, color.b); };
            for (let i = 0; i + 1 < n; i++) { push(i); push(i + 1); cell.segIds.push(g.id); }
            if (g.closed && n >= 3) { push(n - 1); push(0); cell.segIds.push(g.id); }
        }
        for (const cell of cells.values()) {
            if (cell.segPos.length > 0) {
                const geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cell.segPos), 3));
                geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cell.segCol), 3));
                const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true }));
                lines.position.set(cell.c[0], cell.c[1], cell.c[2]);
                lines.userData.segIds = cell.segIds;
                t.baseGroup.add(lines);
                t.lines.push(lines);
            }
            if (cell.ptPos.length > 0) {
                const geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cell.ptPos), 3));
                geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cell.ptCol), 3));
                const material = new THREE.PointsMaterial({ size: DOT_PX, sizeAttenuation: false, vertexColors: true, map: t.dot, alphaTest: 0.5, transparent: true });
                const pts = new THREE.Points(geometry, material);
                pts.position.set(cell.c[0], cell.c[1], cell.c[2]);
                t.baseGroup.add(pts);
            }
        }
        t.pointIds = ptIds;
        t.pointPos = new Float64Array(ptWorld);
        requestRender(t);
    }, [geometries, frame]);

    // Gewählte/Ziel-/Ketten-Geometrien → Overlay (eigene Linie/Kugel + Stützpunkt-Marker), lokaler Ursprung = erster Stützpunkt
    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        clearGroup(t.emphGroup);
        if (selected.size > 0 || targets.size > 0 || chain.size > 0) {
            const o = frame.origin;
            // Kettenlinie (2026-11-10, die aktuell gezeichnete Kette auch
            // darstellen): gestrichelt durch die Anker der Glieder in Klick-
            // Reihenfolge (je Glied die erste Geometrie der SU, Anker wie das Label).
            const anchorOfPos = new globalThis.Map<number, [number, number, number]>();
            for (const g of geometries) {
                const color = chain.has(g.id) ? CHAIN : selected.has(g.id) ? SELECTED : targets.has(g.id) ? TARGET : null;
                if (!color || g.vertices.length < 3) continue;
                t.emphGroup.add(overlayFor(t, g, o, color, 10));
                const pos = chain.get(g.id);
                if (pos !== undefined && !anchorOfPos.has(pos)) anchorOfPos.set(pos, g.kind === 'point' ? [g.vertices[0], g.vertices[1], g.vertices[2]] : midpointAlong(g.vertices, g.closed));
            }
            if (anchorOfPos.size >= 2) {
                const anchors = [...anchorOfPos.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
                const first = anchors[0];
                const rel = new Float32Array(anchors.length * 3);
                anchors.forEach((a, i) => { rel[i * 3] = a[0] - first[0]; rel[i * 3 + 1] = a[1] - first[1]; rel[i * 3 + 2] = a[2] - first[2]; });
                const geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(rel, 3));
                const scale = t.camera.position.distanceTo(t.controls.target);
                const line = new THREE.Line(geometry, new THREE.LineDashedMaterial({ color: CHAIN, depthTest: false, dashSize: scale * 0.02, gapSize: scale * 0.012 }));
                line.computeLineDistances();
                line.position.set(first[0] - o[0], first[1] - o[1], first[2] - o[2]);
                line.renderOrder = 9;
                t.emphGroup.add(line);
            }
        }
        requestRender(t);
    }, [geometries, selected, targets, chain, frame]);

    // Labels: alle bis LABEL_LIMIT, sonst nur gewählte/Ziele; Anker = Object3D (double).
    // ANKER AM OBJEKT (2026-11-09, Markierungen brauchen 3D-Information und
    // müssen am gewählten Objekt liegen; sie lagen auf anderer Höhe, daher Versatz
    // beim Navigieren): vorher erster Stützpunkt + 1,6 Label-Höhen Bildschirm-
    // Versatz nach oben — das wanderte beim Drehen scheinbar in der Höhe. Jetzt
    // Polylinie: Punkt auf halber Länge AUF der Linie; Punkt: der Punkt selbst;
    // Label hängt mit minimalem Abstand (center.y 1.1) direkt darüber.
    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        clearGroup(t.labelGroup);
        // Alle Label-Elemente sicher weg (2026-11-09, Beschriftungs-
        // Überbleibsel): Labels gibt es nur in labelGroup, und die wird hier
        // komplett neu aufgebaut — verwaiste DOM-Knoten können nicht bleiben.
        t.labels.domElement.replaceChildren();
        const o = frame.origin;
        const dark = colorScheme === 'dark';
        const all = geometries.length <= LABEL_LIMIT;
        // Ketten-Glied: EIN Label je Glied (erste Geometrie der SU), nicht je
        // Geometrie des Layers (2026-11-10, eines reicht).
        const labeledPos = new Set<number>();
        for (const g of geometries) {
            const isSel = selected.has(g.id), isTarget = targets.has(g.id);
            let pos = chain.get(g.id);
            let text: string;
            if (labelFor) {
                // Eigene Beschriftung: nur, was der Aufrufer nennt (z. B. ein Label je SU)
                const own = labelFor(g);
                if (own === null) continue;
                text = own;
                pos = undefined;
            } else {
                if (pos !== undefined) {
                    if (labeledPos.has(pos)) { if (!all) continue; pos = undefined; }
                    else labeledPos.add(pos);
                }
                if (!all && !isSel && !isTarget && !pos) continue;
                // Ketten-Glied: Nummer vor dem Namen (Reihenfolge der Klicks)
                text = pos ? `${pos}. ${g.name}` : g.name;
            }
            const v = g.vertices;
            if (v.length < 3) continue;
            const a = g.kind === 'point' ? [v[0], v[1], v[2]] : midpointAlong(v, g.closed);
            const anchor = new THREE.Object3D();
            anchor.position.set(a[0] - o[0], a[1] - o[1], a[2] - o[2]);
            anchor.userData.id = g.id;
            const label = new CSS2DObject(labelElement(text, pos ? CHAIN : isSel ? SELECTED : isTarget ? TARGET : g.color, dark, g.id));
            label.center.set(0.5, 1.1);
            anchor.add(label);
            t.labelGroup.add(anchor);
        }
        requestRender(t);
    }, [geometries, selected, targets, chain, labelFor, frame, colorScheme]);

    // Polylinie in Arbeit (lokaler Ursprung = erster Stützpunkt)
    useEffect(() => {
        const t = threeRef.current;
        if (!t) return;
        clearGroup(t.draftGroup);
        if (draft && draft.length >= 3) {
            const o = frame.origin;
            const group = new THREE.Group();
            group.position.set(draft[0] - o[0], draft[1] - o[1], draft[2] - o[2]);
            const rel = new Float32Array(draft.length);
            for (let i = 0; i < draft.length; i += 3) { rel[i] = draft[i] - draft[0]; rel[i + 1] = draft[i + 1] - draft[1]; rel[i + 2] = draft[i + 2] - draft[2]; }
            if (draft.length >= 6) {
                const geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(rel, 3));
                group.add(new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: DRAFT, depthTest: false })));
            }
            const vm = new THREE.MeshBasicMaterial({ color: DRAFT, depthTest: false });
            for (let i = 0; i < rel.length; i += 3) {
                const s = new THREE.Mesh(t.sphere, vm);
                s.position.set(rel[i], rel[i + 1], rel[i + 2]);
                s.userData.k = 1;
                group.add(s);
            }
            group.renderOrder = 12;
            t.draftGroup.add(group);
        }
        requestRender(t);
    }, [draft, frame]);

    return <div ref={hostRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden', isolation: 'isolate', borderRadius: 'var(--mantine-radius-md)' }} />;
}

/** Overlay einer Geometrie (Linie/Kugel + Stützpunkt-Marker, depthTest aus), lokaler Ursprung = erster Stützpunkt. */
function overlayFor(t: Three, g: ViewGeometry, o: readonly number[], color: string, renderOrder: number): THREE.Object3D {
    const v = g.vertices;
    const material = new THREE.MeshBasicMaterial({ color, depthTest: false });
    let obj: THREE.Object3D;
    if (g.kind === 'point') {
        const mesh = new THREE.Mesh(t.sphere, material);
        mesh.userData.k = 1.4;
        obj = mesh;
    } else {
        const rel = new Float32Array(v.length);
        for (let i = 0; i < v.length; i += 3) { rel[i] = v[i] - v[0]; rel[i + 1] = v[i + 1] - v[1]; rel[i + 2] = v[i + 2] - v[2]; }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(rel, 3));
        const lm = new THREE.LineBasicMaterial({ color, depthTest: false });
        obj = g.closed ? new THREE.LineLoop(geometry, lm) : new THREE.Line(geometry, lm);
        // Stützpunkte der hervorgehobenen Linie
        for (let i = 0; i < rel.length; i += 3) {
            const s = new THREE.Mesh(t.sphere, material);
            s.position.set(rel[i], rel[i + 1], rel[i + 2]);
            s.userData.k = 0.7;
            s.renderOrder = renderOrder + 1;
            obj.add(s);
        }
    }
    obj.position.set(v[0] - o[0], v[1] - o[1], v[2] - o[2]);
    obj.renderOrder = renderOrder;
    obj.userData.id = g.id;
    return obj;
}

function labelElement(text: string, color: string, dark: boolean, id: string): HTMLDivElement {
    const el = document.createElement('div');
    el.textContent = text;
    el.dataset.id = id;
    Object.assign(el.style, {
        font: '600 12px Inter, system-ui, sans-serif',
        padding: '1px 5px',
        borderRadius: '4px',
        background: dark ? 'rgba(20,21,23,0.85)' : 'rgba(255,255,255,0.9)',
        color: dark ? '#dee2e6' : '#212529',
        border: `1px solid ${color}`,
        whiteSpace: 'nowrap',
        pointerEvents: 'auto',
        cursor: 'pointer',
        userSelect: 'none',
    });
    return el;
}

/** Punkt auf halber Länge einer Polylinie (xyz interleaved, Welt) — liegt immer AUF der Linie. */
function midpointAlong(v: readonly number[], closed: boolean): [number, number, number] {
    const n = Math.floor(v.length / 3);
    if (n === 1) return [v[0], v[1], v[2]];
    const segs = closed && n >= 3 ? n : n - 1;
    const len = (i: number, j: number) => Math.hypot(v[j * 3] - v[i * 3], v[j * 3 + 1] - v[i * 3 + 1], v[j * 3 + 2] - v[i * 3 + 2]);
    let total = 0;
    for (let s = 0; s < segs; s++) total += len(s, (s + 1) % n);
    let rest = total / 2;
    for (let s = 0; s < segs; s++) {
        const i = s, j = (s + 1) % n;
        const l = len(i, j);
        if (rest <= l || s === segs - 1) {
            const f = l > 0 ? Math.min(rest / l, 1) : 0;
            return [v[i * 3] + (v[j * 3] - v[i * 3]) * f, v[i * 3 + 1] + (v[j * 3 + 1] - v[i * 3 + 1]) * f, v[i * 3 + 2] + (v[j * 3 + 2] - v[i * 3 + 2]) * f];
        }
        rest -= l;
    }
    return [v[0], v[1], v[2]];
}

/** Runder weißer Punkt als Sprite-Textur (Punkt-Geometrien). */
function dotTexture(): THREE.Texture {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
        ctx.fill();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function monoColor(scheme: 'light' | 'dark'): number {
    return scheme === 'dark' ? 0xced4da : 0x495057;
}

function requestRender(t: Three): void {
    if (t.pending) return;
    t.pending = true;
    requestAnimationFrame(() => {
        t.pending = false;
        scaleMarkers(t);
        t.renderer.render(t.scene, t.camera);
        t.labels.render(t.scene, t.camera);
    });
}

/** Marker (userData.k) auf konstante Bildschirmgröße: Radius ∝ Kameraabstand zum Ziel. */
function scaleMarkers(t: Three): void {
    const base = t.camera.position.distanceTo(t.controls.target) * MARKER_K;
    const apply = (o: THREE.Object3D) => { if (typeof o.userData.k === 'number') o.scale.setScalar(base * o.userData.k); };
    t.emphGroup.traverse(apply);
    t.hoverGroup.traverse(apply);
    t.flashGroup.traverse(apply);
    t.draftGroup.traverse(apply);
}

/** Gruppe leeren; CSS2D-Elemente ausdrücklich entfernen (three räumt nur direkt entfernte Labels auf). Geteilte Kugel-Geometrie/Textur bleiben. */
function clearGroup(group: THREE.Group): void {
    const materials = new Set<THREE.Material>();
    for (const child of [...group.children]) {
        child.traverse(o => {
            if (o instanceof CSS2DObject) o.element.remove();
            else if (o instanceof THREE.Mesh) materials.add(o.material as THREE.Material);
            else if (o instanceof THREE.Line || o instanceof THREE.Points) { o.geometry.dispose(); materials.add(o.material as THREE.Material); }
        });
        group.remove(child);
    }
    for (const m of materials) m.dispose();
}

/** Kamera auf `box` (Welt) bzw. den ganzen Rahmen (2026-11-09: Zoom je Layer/Geometrie). Clipping folgt dem Ausschnitt, Fernebene bleibt am Rahmen. */
function fitCamera(t: Three, frame: Frame, box?: Frame['bbox']): void {
    const { min, max } = box ?? frame.bbox;
    const o = frame.origin;
    const center = new THREE.Vector3((min[0] + max[0]) / 2 - o[0], (min[1] + max[1]) / 2 - o[1], (min[2] + max[2]) / 2 - o[2]);
    // Mindestausschnitt 1 Einheit (2026-11-11): ein punktförmiger Layer bekäme sonst
    // einen 2-cm-Ausschnitt — Umgebung unsichtbar, nur Punkt + Label.
    const r = box ? Math.max(0.5 * Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]), 1) : t.radius;
    // Gezielter Anflug enger als die Übersicht (2026-11-11, noch näher heranzoomen).
    const dist = r * (box ? 1.4 : 2.2);
    t.camera.position.copy(center).add(new THREE.Vector3(-0.6, -0.7, 0.55).normalize().multiplyScalar(dist));
    t.camera.near = Math.max(r / 1000, 0.001);
    t.camera.far = Math.max(t.radius * 60, r * 200);
    t.camera.updateProjectionMatrix();
    t.controls.target.copy(center);
    t.controls.update();
    requestRender(t);
}

/**
 * Index des dem Betrachter nächsten Punkts (xyz interleaved, relativ zu
 * frame.origin, double) im Radius PICK_RADIUS um (px,py); −1 = keiner.
 * Ohne Raycaster: alle Punkte projiziert.
 */
function nearestProjected(t: Three, pos: ArrayLike<number>, px: number, py: number, w: number, h: number, ox = 0, oy = 0, oz = 0): number {
    if (pos.length === 0) return -1;
    t.camera.updateMatrixWorld();
    const mvp = new THREE.Matrix4().multiplyMatrices(t.camera.projectionMatrix, t.camera.matrixWorldInverse);
    const e = mvp.elements;
    const r2 = PICK_RADIUS * PICK_RADIUS;
    let best = -1;
    let bestDepth = Infinity;
    for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i] + ox, y = pos[i + 1] + oy, z = pos[i + 2] + oz;
        const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
        if (cw <= 0 || cw >= bestDepth) continue;
        const sx = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / cw + 1) * 0.5 * w;
        const dx = sx - px;
        if (dx * dx > r2) continue;
        const sy = (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / cw) * 0.5 * h;
        const dy = sy - py;
        if (dx * dx + dy * dy > r2) continue;
        bestDepth = cw;
        best = i;
    }
    return best < 0 ? -1 : best / 3;
}

/** Schneidet die Strecke a–b das achsparallele Rechteck (x0,y0)–(x1,y1)? (Liang–Barsky) */
function segmentHitsRect(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
    const dx = bx - ax, dy = by - ay;
    let t0 = 0, t1 = 1;
    const clip = (p: number, q: number): boolean => {
        if (p === 0) return q >= 0;
        const r = q / p;
        if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
        return true;
    };
    return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay);
}

/**
 * Ids der Geometrien im Bildschirm-Rechteck (x0,y0)–(x1,y1). `touch` = berührt
 * (ein Stützpunkt drin oder ein Segment schneidet den Rahmen), sonst ganz
 * umschlossen (alle Stützpunkte drin). Stützpunkte hinter der Kamera zählen
 * als „draußen".
 */
function boxSelect(t: Three, geometries: readonly ViewGeometry[], frame: Frame, x0: number, y0: number, x1: number, y1: number, w: number, h: number, touch: boolean): string[] {
    t.camera.updateMatrixWorld();
    const mvp = new THREE.Matrix4().multiplyMatrices(t.camera.projectionMatrix, t.camera.matrixWorldInverse);
    const e = mvp.elements;
    const o = frame.origin;
    const ids: string[] = [];
    const project = (v: readonly number[], i: number): [number, number] | null => {
        const x = v[i] - o[0], y = v[i + 1] - o[1], z = v[i + 2] - o[2];
        const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
        if (cw <= 0) return null;
        return [((e[0] * x + e[4] * y + e[8] * z + e[12]) / cw + 1) * 0.5 * w, (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / cw) * 0.5 * h];
    };
    const inside = (p: [number, number]) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
    for (const g of geometries) {
        const v = g.vertices;
        const n = Math.floor(v.length / 3);
        if (n === 0) continue;
        const pts: ([number, number] | null)[] = [];
        for (let i = 0; i < n; i++) pts.push(project(v, i * 3));
        if (!touch) {
            if (pts.every(p => p !== null && inside(p))) ids.push(g.id);
            continue;
        }
        let hit = pts.some(p => p !== null && inside(p));
        if (!hit && g.kind === 'polyline') {
            const segs = g.closed && n >= 3 ? n : n - 1;
            for (let s = 0; s < segs && !hit; s++) {
                const a = pts[s], b = pts[(s + 1) % n];
                if (a && b && segmentHitsRect(a[0], a[1], b[0], b[1], x0, y0, x1, y1)) hit = true;
            }
        }
        if (hit) ids.push(g.id);
    }
    return ids;
}

/** Dem Betrachter nächster Wolkenpunkt im Radius PICK_RADIUS um (px,py); Weltkoordinaten. */
function pickPoint(t: Three, cloud: PointCloud, frame: Frame, px: number, py: number, w: number, h: number): [number, number, number] | null {
    // Wolke ist um (cloud.origin − frame.origin) verschoben
    const i = nearestProjected(t, cloud.positions, px, py, w, h, cloud.origin[0] - frame.origin[0], cloud.origin[1] - frame.origin[1], cloud.origin[2] - frame.origin[2]);
    if (i < 0) return null;
    const pos = cloud.positions;
    return [cloud.origin[0] + pos[i * 3], cloud.origin[1] + pos[i * 3 + 1], cloud.origin[2] + pos[i * 3 + 2]];
}
