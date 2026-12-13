/**
 * MINIGRAPH der Nachbarschaft einer SU (2026-07-29): Minigraph der
 * Nachbarschaft eines Knotens, der auch exportierbar ist.
 *
 * Zweck: EINE Stratigrafie-Einheit mit ihrem unmittelbaren Umfeld isoliert
 * betrachten und als Bild aus der App herausbekommen (Publikation, Bericht,
 * Rückfrage per Mail) — im Gesamtgraphen ist genau das nicht möglich.
 *
 * WARUM DIE ECHTE PIPELINE UND KEIN EIGENER MINI-LAYOUTER: Der Ausschnitt
 * soll dieselbe Aussage machen wie der große Graph — oben jünger, orthogonal
 * geroutet, gleiche Knotenformen, gleiche Zeitgleich-Linien. Ein zweiter,
 * selbstgestrickter Layout-Weg wäre eine zweite Wahrheit. `computeHarrisLayout`
 * ist re-entrant (der Modul-Cache liegt im HOOK, nicht in der Funktion), ein
 * Aufruf auf ~20 Knoten kostet Millisekunden.
 *
 * Perioden/Gruppen bleiben per Default AUSSEN VOR: In einem Ausschnitt ist
 * eine Gruppe fast nie vollständig, ein Rahmen um zwei von neun Mitgliedern
 * behauptet etwas Falsches. Wer den Kontext braucht, schaltet ihn zu — dann
 * mit dem Hinweis, dass die Auswahl unvollständig sein kann.
 */

import { ActionIcon, Alert, Badge, Box, Button, Group, Loader, Modal, SegmentedControl, Stack, Switch, Text, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconDownload, IconPhoto, IconScissors } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { inkOnWhite, isFaintOnWhite, nodeFillHex, readableTextColor } from '../../state/config/groupColors';
import { shapePathD, shapePolygonPoints } from '../../state/config/suTypeShapes';
import { useAppSelector } from '../../state/hooks/redux';
import { selectAttributeDefs, selectAttributeValues } from '../../state/slices/attributeSlice';
import { selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAllGroupPhases, selectAllGroups, selectGroupPhaseContemporary } from '../../state/slices/groupSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { selectActiveProject } from '../../state/slices/projectsSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { colorOfTypeName, selectAllSuTypes, shapeOfTypeName } from '../../state/slices/suTypeSlice';
import type { SuTypeShape } from '../../state/types/domain';
import { attributeRings } from '../../state/utils/attributes';
import { buildSameAsRep } from '../../state/utils/sameAs';
import { getAppliedLayoutOptions } from './layout/appliedLayoutOptions';
import { contemporaryPrimitives } from './layout/contemporaryDraw';
import { edgeDrawItems } from './layout/edgePath';
import { DEFAULT_LAYOUT_OPTIONS, LAYOUT_ABORTED, computeHarrisLayout } from './layout/layoutEngine';
import { getCurrentRenderConfig } from './layout/renderConfig';
import { bandLabelBox, fitLabel, fittedFontSize } from './layout/nodeLabel';
import type { HarrisLayout } from './layout/types';
import { ShapeRings } from './ShapeRings';

/** Abstand der Attribut-Umrandungen (px) — wie svgWriter/ShapeRings. */
const RING_STEP = 3;
/** Rahmen virtueller Gruppen: sehr blass, hell (wie svgWriter). */
const VIRTUAL_STROKE = '#adb5bd';
import { downloadText, downloadUrl, sanitizeForFile, serializeStandaloneSvg, svgStringToPngDataUrl } from './svgExport';

/** Rand um die exportierte Zeichnung (px, Layout-Koordinaten). */
const PAD = 24;
/**
 * Breite der Perioden-Namenskästchen links außerhalb der Bänder — dieselbe
 * Lösung wie in der großen Canvas (dort `BAND_LABEL_W`), hier bewusst als
 * eigene Konstante: der Minigraph zeichnet kleiner und soll nicht an einem
 * Import aus GraphView hängen (Zirkelbezug — GraphView importiert diese
 * Datei).
 */
const BAND_LABEL_W = 36;
/**
 * Obergrenze der Knotenzahl im Ausschnitt. Seit die Stufen UNGERICHTET
 * wachsen (Seitenäste), kann Stufe 3–4 auf dicht vernetzten Graphen fast
 * alles einsammeln — das Layout liefe dann minutenlang in einem Dialog, der
 * ein schnelles Bild liefern soll. Wird die Grenze erreicht, sagt der Dialog
 * das ausdrücklich (ein stillschweigend abgeschnittener Ausschnitt wäre eine
 * falsche Aussage über die Nachbarschaft).
 */
const MAX_NODES = 300;

/** Nachbarschafts-Minigraph als Dialog (Graph-Screen, Relationen-Screen-Menü). */
export function NeighborhoodModal({
    opened,
    onClose,
    /** Ausgangs-SUs (Menü-Knoten bzw. die ganze Auswahl). */
    focusIds,
    onNodeClick,
    hideSelectionLevel,
}: {
    opened: boolean;
    onClose: () => void;
    focusIds: string[];
    /** s. NeighborhoodView; der Dialog schließt danach. */
    onNodeClick?: (suId: string) => void;
    hideSelectionLevel?: boolean;
}) {
    const { t } = useTranslation(['graphParts', 'common']);
    const allSus = useAppSelector(selectAllSus);
    const first = allSus.find(s => s.id === focusIds[0]);
    const suWord = t('common:su');
    const focusName = focusIds.length > 1 ? `${first?.name ?? suWord} + ${focusIds.length - 1}` : first?.name ?? suWord;
    return (
        <Modal opened={opened} onClose={onClose} title={t('neighborhood.title', { name: focusName })} size="xl" centered>
            <NeighborhoodView
                focusIds={focusIds}
                active={opened}
                hideSelectionLevel={hideSelectionLevel}
                onNodeClick={onNodeClick ? id => { onNodeClick(id); onClose(); } : undefined}
            />
        </Modal>
    );
}

/**
 * Hervorhebung eines Konflikts im Minigraph (2026-10-31, Relationen-Screen):
 * beteiligte SUs und Relationen farbig, die geplante Relation gestrichelt.
 * Ids sind Original-SU-/Kanten-Ids; der Minigraph rechnet sie auf die
 * gezeichneten Vertreter um (Gleichsetzungen), Kanten werden über das
 * Einheiten-Paar gefunden — `collapseEdges` behält je Paar nur EINE Kante.
 */
export interface NeighborhoodHighlight {
    nodes: readonly string[];
    edges: readonly string[];
    /** Geplante Relation (from = jünger), gestrichelt gezeichnet, wenn sie nicht im Layout liegt. */
    planned?: { from: string; to: string };
    color: 'red' | 'yellow';
}

/**
 * Inhalt des Minigraphs (Steuerung, Zeichnung, Export) — im Dialog und seit
 * 2026-09-19 dauerhaft im Relationen-Screen (sofort sichtbar, ohne
 * Kontextmenü). Ein Wechsel der Ausgangs-SU oder das Aushängen bricht den
 * laufenden Engine-Lauf ab.
 */
export function NeighborhoodView({
    focusIds,
    active = true,
    compact = false,
    onNodeClick,
    hideSelectionLevel = false,
    initialDepth,
    onDepthChange,
    highlight,
    onCutEdge,
}: {
    focusIds: string[];
    /** false = nichts rechnen (geschlossener Dialog). */
    active?: boolean;
    /** Schmale Einbettung: ohne Erklärtext, niedrigere Zeichenfläche. */
    compact?: boolean;
    /**
     * Klick auf einen Knoten (2026-10-08: im SU-Panel Knoten klickbar
     * zum Hinnavigieren). Bei Gleichsetzungen kommt die Id des
     * zusammengefassten Knotens (Repräsentant).
     */
    onNodeClick?: (suId: string) => void;
    /**
     * Stufe „nur Auswahl" ausblenden (2026-10-08: im SU-Panel gibt es
     * keine Auswahl — nur im Graph-Screen).
     */
    hideSelectionLevel?: boolean;
    /** Startstufe (sonst 2 bei einer SU, 0 bei mehreren). */
    initialDepth?: number;
    onDepthChange?: (depth: number) => void;
    /** Konflikt-Hervorhebung (s. `NeighborhoodHighlight`). */
    highlight?: NeighborhoodHighlight;
    /**
     * SCHNEIDEWERKZEUG (2026-10-31, Werkzeug für Kanten, das bei
     * Anwendung die Relation löscht): ist der Rückruf gesetzt, gibt es
     * den Schere-Knopf; im Schneide-Modus löscht ein Klick auf eine
     * gezeichnete Kante — gemeldet wird das Einheiten-Paar (Vertreter-Ids),
     * der Aufrufer entscheidet über Rückfragen (Gleichgesetzte, Zeitgleiche).
     */
    onCutEdge?: (fromRep: string, toRep: string) => void;
}) {
    const { t } = useTranslation(['graphParts', 'common']);
    const allSus = useAppSelector(selectAllSus);
    const allEdges = useAppSelector(selectEdges);
    const allGroups = useAppSelector(selectAllGroups);
    const allGroupPhases = useAppSelector(selectAllGroupPhases);
    const groupPhaseContemporary = useAppSelector(selectGroupPhaseContemporary);
    const allPeriods = useAppSelector(selectAllPeriods);
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);
    const suTypeDefs = useAppSelector(selectAllSuTypes);
    const activeProject = useAppSelector(selectActiveProject);

    // Startstufe: bei EINER Ausgangs-SU die Nachbarschaft (2), bei einer
    // ganzen Gruppe/Periode zunächst nur deren Mitglieder (0) — dort ist der
    // Rahmen-Inhalt das Bild, alles Weitere Beiwerk.
    const [depth, setDepthState] = useState(initialDepth ?? (focusIds.length > 1 ? 0 : 2));
    const setDepth = (d: number) => {
        setDepthState(d);
        onDepthChange?.(d);
    };
    const [withContext, setWithContext] = useState(false);
    // Zeitgleich-Klassen im Minigraph (2026-10-18): standardmäßig AUS —
    // aus = keine Paare an die Engine, keine Verbinder, zeitgleiche Partner
    // werden nicht in den Ausschnitt gezogen.
    const [withContemporary, setWithContemporary] = useState(false);
    /**
     * Ausgangs-SU(s) blau hervorheben (2026-07-29: die
     * Markierung der Knoten im exportierten Bild ist
     * abschaltbar). Für die Orientierung im Dialog nützlich, in einer
     * Publikations-Abbildung meist störend — der Ausschnitt spricht dort für
     * sich. Wirkt auf Anzeige UND Export, weil exportiert wird, was zu sehen
     * ist.
     */
    // Bei einer ganzen Gruppe/Periode wäre JEDER Knoten markiert — das ist
    // keine Markierung mehr, sondern Rauschen. Dort startet der Schalter aus.
    const [markFocus, setMarkFocus] = useState(focusIds.length === 1);
    const [layout, setLayout] = useState<HarrisLayout | null>(null);
    const nodeById = useMemo(() => new Map((layout?.nodes ?? []).map(nd => [nd.id, nd])), [layout]);
    // Zeitgleich-Verbinder-Stil wie im Graph-Screen (beim Öffnen gelesen).
    const [contemporaryStyle] = useState(() => getCurrentRenderConfig().contemporaryStyle);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const svgRef = useRef<SVGSVGElement>(null);
    /** Schneide-Modus (nur mit `onCutEdge`). */
    const [cutMode, setCutMode] = useState(false);
    const [hoverEdge, setHoverEdge] = useState<string | null>(null);
    const cutting = cutMode && !!onCutEdge;

    // Hervorhebung auf Vertreter umgerechnet: Knoten-Ids und Einheiten-Paare der Kanten.
    const hl = useMemo(() => {
        if (!highlight) return null;
        const rep = buildSameAsRep(sameAsPairs, allSus.map(s => s.id));
        const r = (id: string) => rep.get(id) ?? id;
        const edgeById = new Map(allEdges.map(e => [e.id, e]));
        const pairs = new Set<string>();
        for (const id of highlight.edges) {
            const e = edgeById.get(id);
            if (e) pairs.add(`${r(e.from)}→${r(e.to)}`);
        }
        return {
            nodes: new Set(highlight.nodes.map(r)),
            pairs,
            planned: highlight.planned ? { from: r(highlight.planned.from), to: r(highlight.planned.to) } : null,
            stroke: highlight.color === 'red' ? 'var(--mantine-color-red-6)' : 'var(--mantine-color-yellow-6)',
        };
    }, [highlight, sameAsPairs, allSus, allEdges]);
    const polyD = (pts: { x: number; y: number }[]) => pts.map((q, i) => `${i === 0 ? 'M' : 'L'} ${q.x} ${q.y}`).join(' ');

    // ── Teilgraph bestimmen ──────────────────────────────────────────────
    // UNGERICHTETE BFS über die Relationen (2026-07-29, Korrektur:
    // Stufe zwei erweitert nicht nur vertikal, sondern auch um andere Kinder
    // der Parents und andere Parents der Kinder).
    //
    // Stufe 1 ist damit unverändert die direkte Nachbarschaft (Jüngere +
    // Ältere). Ab Stufe 2 kommen die SEITENÄSTE dazu: Geschwister über einen
    // gemeinsamen Elternknoten und die weiteren Elternknoten der eigenen
    // Kinder. Fachlich richtig — wer eine Einheit einordnen will, braucht
    // genau die Vergleichsstücke derselben Schnittstelle, nicht nur die
    // eigene Kette. Preis: der Ausschnitt wächst pro Stufe deutlich
    // schneller, deshalb die Obergrenze unten.
    /** Gruppe → alle SUs (direkt + über Untergruppen), für den Ausschnitt und „teilweise". */
    const groupSus = useMemo(() => {
        const byId = new Map(allGroups.map(g => [g.id, g]));
        const out = new Map<string, string[]>();
        for (const g of allGroups) {
            const sus = new Set<string>();
            const seen = new Set<string>();
            const stack = [g.id];
            while (stack.length > 0) {
                const gid = stack.pop()!;
                if (seen.has(gid)) continue;
                seen.add(gid);
                const cur = byId.get(gid);
                if (!cur) continue;
                for (const m of cur.members) sus.add(m);
                stack.push(...(cur.subgroupIds ?? []));
            }
            out.set(g.id, [...sus]);
        }
        return out;
    }, [allGroups]);

    const sub = useMemo(() => {
        const focus = new Set(focusIds);
        const adj = new Map<string, string[]>();
        const link = (a: string, b: string) => {
            const list = adj.get(a);
            if (list) list.push(b);
            else adj.set(a, [b]);
        };
        for (const e of allEdges) {
            link(e.from, e.to);
            link(e.to, e.from);
        }
        // GLEICHSETZUNGS-KLASSE = EINE EINHEIT (2026-10-18, Befund: die
        // Minigraphen gleichgesetzter SUs unterschieden sich, weil jede SU
        // ihre EIGENEN Relationen behaelt — 2=38: SU 2 hat 2 Nachbarn, SU 38
        // dreizehn — und die Suche nur den Kanten der Ausgangs-SU folgte).
        // Darum wird jeder erreichte Knoten sofort um seine Klasse erweitert,
        // ohne Stufenkosten; die Suche laeuft dann von allen Mitgliedern weiter.
        // So zeigt der Minigraph dieselbe Nachbarschaft wie die Relationen-
        // Listen des SU-Panels (Klasse als Einheit seit 2026-10-08).
        const classOf = new Map<string, string[]>();
        {
            const rep = buildSameAsRep(sameAsPairs, allSus.map(s => s.id));
            const members = new Map<string, string[]>();
            for (const s of allSus) {
                const r = rep.get(s.id) ?? s.id;
                const list = members.get(r);
                if (list) list.push(s.id);
                else members.set(r, [s.id]);
            }
            for (const list of members.values()) {
                if (list.length > 1) for (const id of list) classOf.set(id, list);
            }
        }
        const expand = (id: string): readonly string[] => classOf.get(id) ?? [id];
        const ids = new Set<string>();
        let truncated = false;
        {
            const seen = new Set<string>();
            let frontier: string[] = [];
            for (const f of focus) {
                for (const m of expand(f)) {
                    if (seen.has(m)) continue;
                    seen.add(m);
                    ids.add(m);
                    frontier.push(m);
                }
            }
            for (let level = 0; level < depth && frontier.length > 0; level++) {
                const next: string[] = [];
                for (const id of frontier) {
                    for (const other of adj.get(id) ?? []) {
                        if (seen.has(other)) continue;
                        for (const m of expand(other)) {
                            if (seen.has(m)) continue;
                            if (ids.size >= MAX_NODES) { truncated = true; continue; }
                            seen.add(m);
                            ids.add(m);
                            next.push(m);
                        }
                    }
                }
                frontier = next;
            }
        }
        // Zeitgleiche Partner gehoeren dazu (gleiche Zeitstellung), wenn der
        // Schalter an ist; ihre eigenen Nachbarn werden NICHT erkundet.
        if (withContemporary) {
            for (const p of contemporaryPairs) {
                if (ids.has(p.a)) ids.add(p.b);
                if (ids.has(p.b)) ids.add(p.a);
            }
        }
        const sus = allSus.filter(s => ids.has(s.id));
        const edges = allEdges.filter(e => ids.has(e.from) && ids.has(e.to));
        return {
            ids,
            truncated,
            sus,
            edges,
            sameAs: sameAsPairs.filter(p => ids.has(p.a) && ids.has(p.b)),
            contemporary: withContemporary ? contemporaryPairs.filter(p => ids.has(p.a) && ids.has(p.b)) : [],
            // Nur Gruppen/Perioden mit Mitgliedern im Ausschnitt, auf diese
            // Mitglieder beschnitten. MIT Untergruppen (2026-11-10, der Rahmen
            // der Obergruppe wurde nicht gezeichnet, wenn ihre SUs in Untergruppen
            // lagen — bei Gruppenphasen schon): eine Gruppe zählt,
            // wenn sie DIREKT ODER ÜBER UNTERGRUPPEN ein Mitglied im Ausschnitt
            // hat (vorher nur direkt, Verschachtelung gekappt — eine Obergruppe,
            // deren SUs alle in Untergruppen liegen, fiel damit heraus).
            groups: (() => {
                const inSubset = new Set(allGroups.filter(g => groupSus.get(g.id)?.some(id => ids.has(id))).map(g => g.id));
                return allGroups
                    .filter(g => inSubset.has(g.id))
                    .map(g => ({ ...g, members: g.members.filter(id => ids.has(id)), subgroupIds: (g.subgroupIds ?? []).filter(id => inSubset.has(id)) }));
            })(),
            periods: allPeriods.map(p => ({ ...p, members: p.members.filter(id => ids.has(id)) })),
            // GRUPPENPHASEN (2026-11-07, in allen Minigraphen): die der
            // Gruppen im Ausschnitt, Mitglieder beschnitten, leere weggelassen
            // (Band ohne Mitglied hätte keine Geometrie).
            groupPhases: allGroupPhases
                .map(p => ({ ...p, members: p.members.filter(id => ids.has(id)) }))
                .filter(p => p.members.length > 0),
            groupPhaseContemporary,
            /** Gruppen, von denen nur ein TEIL im Ausschnitt liegt. */
            partialGroups: allGroups.filter(g => {
                const all = groupSus.get(g.id) ?? [];
                return all.some(id => ids.has(id)) && all.some(id => !ids.has(id));
            }),
        };
    }, [focusIds, depth, allSus, allEdges, allGroups, groupSus, allGroupPhases, groupPhaseContemporary, allPeriods, sameAsPairs, contemporaryPairs, withContemporary]);

    // ── Layout rechnen (echte Pipeline) ──────────────────────────────────
    useEffect(() => {
        if (!active) return;
        let cancelled = false;
        // Schließen des Dialogs (Unmount) oder neue Stufe/Kontext bricht den
        // laufenden Lauf AB — der Worker wird beendet (2026-09-19: große
        // Phasen rechneten nach dem Schließen weiter). Der Main-Thread-
        // Rückfall ist nicht abbrechbar.
        const abort = new AbortController();
        // Zustands-Updates in einem Mikrotask statt synchron im Effekt-Body
        // (react-hooks/set-state-in-effect) — dasselbe Muster wie in
        // useHarrisLayout; React committet sie ohnehin gemeinsam.
        Promise.resolve()
            .then(() => {
                if (cancelled) return undefined;
                setBusy(true);
                setError(null);
                // Der Minigraph ist ein BILD, kein Diagnose-Werkzeug: keine
                // Perioden-Zonen, solange der Kontext aus ist.
                return computeHarrisLayout({
                    sus: sub.sus,
                    edges: sub.edges,
                    groups: withContext ? sub.groups : [],
                    periods: withContext ? sub.periods : [],
                    groupPhases: withContext ? sub.groupPhases : [],
                    groupPhaseContemporary: withContext ? sub.groupPhaseContemporary : [],
                    sameAs: sub.sameAs,
                    contemporary: sub.contemporary,
                    // ALLE Parameter wie im Graph-Screen (2026-10-08);
                    // nur die Daten-Schalter bleiben eigene: Bänder je nach
                    // „Kontext", Ausgangs-SUs ohne Relation trotzdem zeigen.
                    options: {
                        ...getAppliedLayoutOptions(),
                        periodBands: withContext,
                        showUnconnectedSus: DEFAULT_LAYOUT_OPTIONS.showUnconnectedSus,
                    },
                }, undefined, abort.signal);
            })
            .then(result => {
                if (!cancelled && result) setLayout(result);
            })
            .catch(err => {
                if (err instanceof Error && err.message === LAYOUT_ABORTED) return;
                if (!cancelled) setError(err instanceof Error ? err.message : String(err));
            })
            .finally(() => {
                if (!cancelled) setBusy(false);
            });
        return () => { cancelled = true; abort.abort(); };
    }, [active, sub, withContext]);

    // Zeichenform + Typ-Farbe wie in der großen Canvas — seit 2026-08-01
    // ebenfalls über die same-as-Klasse aufgelöst (der gezeichnete Knoten
    // trägt die Repräsentanten-Id; ein Typ an einer anderen gleichgesetzten
    // SU der Klasse war sonst unsichtbar, Repräsentant gewinnt).
    const shapeOf = useMemo(() => {
        const rep = buildSameAsRep(sameAsPairs, allSus.map(s => s.id));
        const m = new Map<string, SuTypeShape>();
        for (const s of allSus) {
            const shape = shapeOfTypeName(suTypeDefs, s.type, s.subtype);
            if (shape === 'RECT') continue;
            const key = rep.get(s.id) ?? s.id;
            if (s.id === key || !m.has(key)) m.set(key, shape);
        }
        return m;
    }, [allSus, suTypeDefs, sameAsPairs]);
    const fillOf = useMemo(() => {
        const rep = buildSameAsRep(sameAsPairs, allSus.map(s => s.id));
        const m = new Map<string, string>();
        for (const s of allSus) {
            const c = colorOfTypeName(suTypeDefs, s.type, s.subtype);
            if (!c) continue;
            const key = rep.get(s.id) ?? s.id;
            if (s.id === key || !m.has(key)) m.set(key, c);
        }
        return m;
    }, [allSus, suTypeDefs, sameAsPairs]);

    // Umrandungen freier Attribute (2026-11-06: auch im Minigraph) —
    // Klasse als Einheit, dieselbe Rechnung wie Graph und Export.
    const attrDefs = useAppSelector(selectAttributeDefs);
    const attrValues = useAppSelector(selectAttributeValues);
    const ringsOf = useMemo(
        () => attributeRings(attrDefs, attrValues, allSus, sameAsPairs),
        [attrDefs, attrValues, allSus, sameAsPairs],
    );

    // Virtuelle Gruppen (2026-11-06): blasser Rahmen nur mit dem Schalter des Graph-Screens.
    const virtualIds = useMemo(() => new Set(allGroups.filter(g => g.virtual).map(g => g.id)), [allGroups]);
    const showVirtualFrames = getCurrentRenderConfig().showVirtualFrames !== false;
    const isVirtualGroup = (id: string) => virtualIds.has(id.split('@@')[0]);

    const focusName = useMemo(() => {
        const first = allSus.find(s => s.id === focusIds[0]);
        const name = first?.name ?? t('common:su');
        return focusIds.length > 1 ? `${name} + ${focusIds.length - 1}` : name;
    }, [allSus, focusIds, t]);

    const baseName = `${sanitizeForFile(activeProject?.name ?? t('neighborhood.fileProject'))}_${sanitizeForFile(focusName)}_${t('neighborhood.fileSuffix')}`;

    function exportSvg() {
        const el = svgRef.current;
        if (!el || !layout) return;
        const svg = serializeStandaloneSvg(el, {
            width: viewW,
            height: viewH,
            background: '#ffffff',
        });
        downloadText(svg, `${baseName}.svg`, 'image/svg+xml');
    }

    async function exportPng() {
        const el = svgRef.current;
        if (!el || !layout) return;
        try {
            const w = viewW;
            const h = viewH;
            const svg = serializeStandaloneSvg(el, { width: w, height: h, background: '#ffffff' });
            const png = await svgStringToPngDataUrl(svg, w, h, 2);
            downloadUrl(png, `${baseName}.png`);
        } catch (err) {
            notifications.show({
                color: 'red',
                title: t('neighborhood.pngFailed'),
                message: err instanceof Error ? err.message : String(err),
            });
        }
    }

    const nodes = layout?.nodes ?? [];
    // Beschriftungs-Streifen links der Bänder (wie in der großen Canvas):
    // die Namen stehen in kleinen Rahmen AUSSERHALB des Bandes.
    const gutter = layout?.periodBands.some(b => b.kind === 'period') ? BAND_LABEL_W + 8 : 0;
    const viewX = -PAD - gutter;
    const viewW = (layout?.width ?? 0) + 2 * PAD + gutter;
    // Perioden-Kästchen dürfen über ihr Band hinausragen (Höhe folgt dem
    // Text) — der Ausschnitt wächst dann nach oben/unten mit.
    const labelSpans = (layout?.periodBands ?? [])
        .filter(b => b.kind === 'period' && b.depth === 0)
        .map(b => {
            const { length } = bandLabelBox(b.name, b.height);
            return [b.y + (b.height - length) / 2 - 2, b.y + (b.height + length) / 2 + 2] as const;
        });
    const viewY = Math.min(-PAD, ...labelSpans.map(r => r[0]));
    const viewH = Math.max((layout?.height ?? 0) + PAD, ...labelSpans.map(r => r[1])) - viewY;

    return (
            <Stack gap="sm">
                <Group justify="space-between" wrap="wrap">
                    <Group gap="xs">
                        <Text size="sm">{t('neighborhood.surroundings')}</Text>
                        <SegmentedControl
                            value={String(depth)}
                            onChange={v => setDepth(Number(v))}
                            // Stufe 0 = nur die Ausgangsmenge selbst. Sinnvoll
                            // beim Export einer ganzen Gruppe oder Periode
                            // (2026-07-29): dort ist der Rahmen-Inhalt das
                            // Bild, die Nachbarschaft wäre Beiwerk.
                            data={[
                                ...(hideSelectionLevel ? [] : [{ value: '0', label: t('neighborhood.selectionOnly') }]),
                                { value: '1', label: t('neighborhood.oneLevel') },
                                { value: '2', label: '2' },
                                { value: '3', label: '3' },
                                { value: '4', label: '4' },
                            ]}
                        />
                        <Tooltip
                            multiline
                            w={300}
                            label={t('neighborhood.contextTooltip')}
                        >
                            <Switch
                                label={t('neighborhood.contextSwitch')}
                                checked={withContext}
                                onChange={e => setWithContext(e.currentTarget.checked)}
                            />
                        </Tooltip>
                        <Tooltip
                            multiline
                            w={300}
                            label={t('neighborhood.contemporaryTooltip')}
                        >
                            <Switch
                                label={t('neighborhood.contemporarySwitch')}
                                checked={withContemporary}
                                onChange={e => setWithContemporary(e.currentTarget.checked)}
                            />
                        </Tooltip>
                        {/* Nur im Dialog (dort liegt der Export), nicht in der Einbettung der Nodes-Seite (2026-11-22). */}
                        {!compact && (
                        <Tooltip
                            multiline
                            w={280}
                            label={t('neighborhood.markTooltip')}
                        >
                            <Switch
                                label={t('neighborhood.markSwitch')}
                                checked={markFocus}
                                onChange={e => setMarkFocus(e.currentTarget.checked)}
                            />
                        </Tooltip>
                        )}
                    </Group>
                    <Group gap="xs">
                        <Badge variant="light" size="sm">
                            {t('neighborhood.badge', { nodes: nodes.length, edges: layout?.edges.length ?? 0 })}
                        </Badge>
                        {onCutEdge && (
                            <Tooltip multiline w={280} label={t('neighborhood.cutTooltip')}>
                                <ActionIcon
                                    size="input-xs"
                                    variant={cutMode ? 'filled' : 'default'}
                                    color={cutMode ? 'red' : undefined}
                                    aria-label={t('neighborhood.cutTool')}
                                    aria-pressed={cutMode}
                                    onClick={() => setCutMode(m => !m)}
                                    disabled={!layout}
                                >
                                    <IconScissors size={14} />
                                </ActionIcon>
                            </Tooltip>
                        )}
                        <Button
                            variant="default"
                            leftSection={<IconDownload size={14} />}
                            onClick={exportSvg}
                            disabled={!layout}
                        >
                            SVG
                        </Button>
                        <Button
                            variant="default"
                            leftSection={<IconPhoto size={14} />}
                            onClick={exportPng}
                            disabled={!layout}
                        >
                            PNG
                        </Button>
                    </Group>
                </Group>

                {sub.truncated && (
                    <Alert color="orange" p="xs">
                        <Text size="xs">
                            {t('neighborhood.truncated', { max: MAX_NODES })}
                        </Text>
                    </Alert>
                )}

                {withContext && sub.partialGroups.length > 0 && (
                    <Alert color="yellow" p="xs">
                        <Text size="xs">
                            {t('neighborhood.partial', { names: sub.partialGroups.map(g => g.name).join(', ') })}
                        </Text>
                    </Alert>
                )}

                {error && <Alert color="red" title={t('neighborhood.layoutError')}>{error}</Alert>}

                {cutting && (
                    <Text size="xs" c="red">{t('neighborhood.cutHint')}</Text>
                )}

                <Box
                    style={{
                        border: '1px solid var(--mantine-color-default-border)',
                        borderRadius: 'var(--mantine-radius-default)',
                        background: 'var(--mantine-color-body)',
                        // FESTE HÖHE in der Einbettung (2026-11-19, kein
                        // Ruckeln beim Wechsel zwischen SUs im Relationen-
                        // Screen): vorher folgte der Rahmen der Größe des gerade
                        // gezeichneten Graphen (und dem Lade-Kringel) — die
                        // Seite sprang bei jedem Wechsel. Der Graph wird in die
                        // feste Fläche eingepasst.
                        ...(compact
                            ? { height: 'clamp(260px, 50vh, 560px)' }
                            : { minHeight: 240, maxHeight: '60vh' }),
                        overflow: compact ? 'hidden' : 'auto',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    {busy && !layout ? (
                        <Loader size="sm" my="xl" />
                    ) : layout ? (
                        <svg
                            ref={svgRef}
                            viewBox={`${viewX} ${viewY} ${viewW} ${viewH}`}
                            width="100%"
                            height={compact ? '100%' : undefined}
                            style={{ maxHeight: compact ? undefined : '60vh', display: 'block', cursor: cutting ? 'crosshair' : undefined }}
                            preserveAspectRatio="xMidYMid meet"
                            onMouseLeave={() => setHoverEdge(null)}
                        >
                            <defs>
                                {hl && (
                                    <marker
                                        id="mini-arrow-hl"
                                        viewBox="0 0 10 10"
                                        refX="9"
                                        refY="5"
                                        markerWidth="5"
                                        markerHeight="5"
                                        orient="auto-start-reverse"
                                    >
                                        <path d="M 0 0 L 10 5 L 0 10 z" fill={hl.stroke} />
                                    </marker>
                                )}
                                <marker
                                    id="mini-arrow"
                                    viewBox="0 0 10 10"
                                    refX="9"
                                    refY="5"
                                    markerWidth="5"
                                    markerHeight="5"
                                    orient="auto-start-reverse"
                                >
                                    <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--mantine-color-dimmed)" />
                                </marker>
                            </defs>

                            {/* Perioden-Bänder (nur mit Kontext). Beschriftung
                                VERTIKAL im linken Rand (wie in der großen
                                Canvas): waagerecht lief sie über die oberste
                                Knotenreihe und stand danach als Buchstaben-
                                Fragment zwischen den Boxen. */}
                            {(layout.periodBands ?? [])
                                .filter(b => b.kind === 'period')
                                .map(b => (
                                    <g key={b.id}>
                                        <rect
                                            x={-PAD}
                                            y={b.y}
                                            width={layout.width + 2 * PAD}
                                            height={b.height}
                                            fill={b.color}
                                            fillOpacity={0.07 + 0.04 * Math.min(b.depth, 3)}
                                            {...(isFaintOnWhite(b.color) ? { stroke: inkOnWhite(b.color), strokeOpacity: 0.5, strokeWidth: 1 } : {})}
                                        />
                                    </g>
                                ))}

                            {/* Gruppen-Rahmen (nur mit Kontext).
                                BESCHRIFTUNG (2026-07-29, Befund: im
                                Hintergrund tauchten einzelne Buchstaben der
                                Gruppennamen auf): Bei echten ELK-Containern
                                liegt der Name im oberen Polster des Rahmens
                                und ist frei. Hüllen und Zonen-Teile
                                (hull/part) haben KEIN Polster — ihr Rechteck
                                beginnt an der obersten Mitglieds-Box, der Name
                                landete also mitten in der Knotenreihe und war
                                nur noch in den Lücken zwischen den Boxen zu
                                sehen. Diese Namen stehen jetzt ÜBER dem
                                Rahmen; zusätzlich wird der Text auf die
                                Rahmenbreite geclippt, damit er nie darüber
                                hinausläuft. */}
                            {layout.groups.map(g => {
                                const floating = g.hull === true || g.part === true;
                                const virtual = isVirtualGroup(g.id);
                                if (virtual && !showVirtualFrames) return null;
                                const stroke = virtual ? VIRTUAL_STROKE : g.color;
                                const fillOpacity = virtual ? 0 : 0.05;
                                const strokeWidth = virtual ? 1 : 1.5;
                                return (
                                <g key={g.id}>
                                    <clipPath id={`mini-clip-${g.id}`}>
                                        <rect
                                            x={g.x}
                                            y={floating ? g.y - 14 : g.y}
                                            width={g.width}
                                            height={16}
                                        />
                                    </clipPath>
                                    {/* Kontur statt Bounding-Box, wo das
                                        Layout eine liefert (Hüllen mit
                                        Fremd-Konflikt) — die Box umfasst dort
                                        absichtlich mehr als die Gruppe. */}
                                    {g.outline ? (
                                        <path
                                            d={g.outline
                                                .map(loop =>
                                                    loop
                                                        .map((p, k) => `${k === 0 ? 'M' : 'L'} ${p.x} ${p.y}`)
                                                        .join(' ') + ' Z')
                                                .join(' ')}
                                            fillRule="evenodd"
                                            fill={g.color}
                                            fillOpacity={fillOpacity}
                                            stroke={stroke}
                                            strokeWidth={strokeWidth}
                                            strokeOpacity={virtual ? 0.45 : undefined}
                                            strokeDasharray={virtual ? '2 4' : '5 4'}
                                        />
                                    ) : (
                                        <rect
                                            x={g.x}
                                            y={g.y}
                                            width={g.width}
                                            height={g.height}
                                            rx={6}
                                            fill={g.color}
                                            fillOpacity={fillOpacity}
                                            stroke={stroke}
                                            strokeWidth={strokeWidth}
                                            strokeOpacity={virtual ? 0.45 : undefined}
                                            strokeDasharray={virtual ? '2 4' : floating ? '5 4' : undefined}
                                        />
                                    )}
                                </g>
                                );
                            })}

                            {/* Gruppenphasen-Bänder (2026-11-07): nach den Rahmen,
                                gestrichelt und kaum gefüllt wie im SVG-Export;
                                der Name steht in der Schriftzone oben links. */}
                            {(layout.groupPhaseBands ?? []).map(b => (
                                <g key={`gp-${b.id}`}>
                                    <rect
                                        x={b.x}
                                        y={b.y}
                                        width={b.width}
                                        height={b.height}
                                        rx={5}
                                        fill={b.color}
                                        fillOpacity={0.07}
                                        stroke={b.color}
                                        strokeWidth={1}
                                        strokeOpacity={0.75}
                                        strokeDasharray="5 3"
                                    />
                                    <text
                                        x={b.x + 4}
                                        y={b.y + 11}
                                        fontSize={10}
                                        fontWeight={600}
                                        fontStyle="italic"
                                        fontFamily="var(--mantine-font-family)"
                                        fill={b.color}
                                        fillOpacity={0.9}
                                    >
                                        {b.name}
                                    </text>
                                </g>
                            ))}

                            {/* Zeitgleich-Klassen (beide Engine-Modi): hinter
                                Kanten und Knoten, Stil wie im Graph-Screen. */}
                            <g stroke="var(--mantine-color-dimmed)" fill="var(--mantine-color-dimmed)">
                                {(layout.contemporaryLinks ?? []).map(l =>
                                    contemporaryPrimitives(l, contemporaryStyle, id => nodeById.get(id), id => (ringsOf.get(id)?.length ?? 0) * RING_STEP).map((p, i) => {
                                        const key = `${l.id}~${i}`;
                                        if (p.kind === 'capsule') {
                                            return <rect key={key} x={p.x} y={p.y} width={p.w} height={p.h} rx={p.h / 2} fillOpacity={0.1} strokeWidth={1} strokeDasharray="4 3" />;
                                        }
                                        if (p.kind === 'line') {
                                            return <line key={key} x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2} strokeWidth={1.4} strokeDasharray={p.dotted ? '1 4' : undefined} strokeLinecap={p.dotted ? 'round' : undefined} />;
                                        }
                                        return <circle key={key} cx={p.cx} cy={p.cy} r={p.r} stroke="none" />;
                                    }),
                                )}
                            </g>

                            {/* Kanten */}
                            {edgeDrawItems(layout, () => true, 'arc', true).map(item => (
                                <path
                                    key={item.key}
                                    d={item.d}
                                    fill="none"
                                    stroke="var(--mantine-color-dimmed)"
                                    strokeWidth={1.4}
                                    strokeLinecap="square"
                                    markerEnd={item.arrow ? 'url(#mini-arrow)' : undefined}
                                />
                            ))}

                            {/* Konflikt-Hervorhebung: beteiligte Relationen (Polylinie je Kante,
                                über dem Grundbild) und die geplante Relation gestrichelt,
                                wenn sie nicht im Layout liegt (bei Redundanz liegt sie). */}
                            {hl && (
                                <g fill="none" stroke={hl.stroke} strokeWidth={3} strokeOpacity={0.85} strokeLinecap="round" strokeLinejoin="round">
                                    {layout.edges
                                        .filter(e => hl.pairs.has(`${e.fromId}→${e.toId}`) && e.points.length >= 2)
                                        .map(e => <path key={`hl-${e.id}`} d={polyD(e.points)} />)}
                                    {hl.planned && !layout.edges.some(e => e.fromId === hl.planned!.from && e.toId === hl.planned!.to) && (() => {
                                        const a = nodeById.get(hl.planned.from);
                                        const b = nodeById.get(hl.planned.to);
                                        if (!a || !b) return null;
                                        const down = a.y <= b.y;
                                        const x1 = a.x + a.width / 2, y1 = down ? a.y + a.height : a.y;
                                        const x2 = b.x + b.width / 2, y2 = down ? b.y : b.y + b.height;
                                        return (
                                            <line
                                                x1={x1} y1={y1} x2={x2} y2={y2}
                                                strokeWidth={2}
                                                strokeDasharray="6 4"
                                                markerEnd="url(#mini-arrow-hl)"
                                            >
                                                <title>{t('neighborhood.plannedEdge')}</title>
                                            </line>
                                        );
                                    })()}
                                </g>
                            )}

                            {/* Knoten */}
                            {nodes.map(n => {
                                const isFocus = markFocus && focusIds.includes(n.id);
                                const isHl = hl?.nodes.has(n.id) ?? false;
                                const shape = shapeOf.get(n.id) ?? 'RECT';
                                // Typ-Füllung deckend, Schrift nach Kontrast (wie Graph/Export).
                                const typeFill = nodeFillHex(fillOf.get(n.id));
                                const fill = typeFill ?? 'var(--mantine-color-body)';
                                const stroke = isHl
                                    ? hl!.stroke
                                    : isFocus
                                        ? 'var(--mantine-color-blue-6)'
                                        : 'var(--mantine-color-default-border)';
                                const nodeClick = onNodeClick && !cutting ? () => onNodeClick(n.id) : undefined;
                                const poly = shapePolygonPoints(shape, n.width, n.height);
                                const pathD = shapePathD(shape, n.width, n.height);
                                const label = fitLabel(n.name, n.width, shape);
                                return (
                                    <g
                                        key={n.id}
                                        transform={`translate(${n.x}, ${n.y})`}
                                        onClick={nodeClick}
                                        style={nodeClick ? { cursor: 'pointer' } : undefined}
                                    >
                                        {nodeClick && <title>{t('neighborhood.goTo', { name: n.name })}</title>}
                                        {shape === 'ELLIPSE' ? (
                                            <ellipse
                                                cx={n.width / 2}
                                                cy={n.height / 2}
                                                rx={n.width / 2}
                                                ry={n.height / 2}
                                                fill={fill}
                                                stroke={stroke}
                                                strokeWidth={isFocus || isHl ? 2.5 : 1}
                                            />
                                        ) : pathD ? (
                                            <path
                                                d={pathD}
                                                fill={fill}
                                                stroke={stroke}
                                                strokeWidth={isFocus || isHl ? 2.5 : 1}
                                                strokeLinejoin="round"
                                            />
                                        ) : poly ? (
                                            <polygon
                                                points={poly}
                                                fill={fill}
                                                stroke={stroke}
                                                strokeWidth={isFocus || isHl ? 2.5 : 1}
                                                strokeLinejoin="round"
                                            />
                                        ) : (
                                            <rect
                                                width={n.width}
                                                height={n.height}
                                                rx={4}
                                                fill={fill}
                                                stroke={stroke}
                                                strokeWidth={isFocus || isHl ? 2.5 : 1}
                                            />
                                        )}
                                        <ShapeRings shape={shape} width={n.width} height={n.height} colors={ringsOf.get(n.id)} />
                                        <text
                                            x={n.width / 2}
                                            y={n.height / 2}
                                            textAnchor="middle"
                                            dominantBaseline="central"
                                            fontSize={fittedFontSize(n.name, n.width, shape)}
                                            fontFamily="var(--mantine-font-family)"
                                            fill={typeFill ? readableTextColor(typeFill) : 'var(--mantine-color-text)'}
                                        >
                                            {label}
                                        </text>
                                    </g>
                                );
                            })}

                            {/* BESCHRIFTUNGEN ÜBER ALLEM (2026-11-06: Gruppen- und
                                Perioden-Namen wurden im Export von Kanten und
                                Zeitgleich-Halos überlagert — Festlegung wie in der
                                großen Canvas: Labels liegen immer oben). Band-Namen,
                                vertikale Perioden-Kästchen, Gruppen-Namen; die
                                Flächen selbst bleiben unten. */}
                            {(layout.periodBands ?? [])
                                .filter(b => b.kind === 'period')
                                .map(b => (
                                    <g key={`label-${b.id}`}>
                                        <text
                                            x={-PAD + 6}
                                            y={b.y + 12}
                                            fontSize={10}
                                            fontWeight={600}
                                            fontFamily="var(--mantine-font-family)"
                                            fill={inkOnWhite(b.color)}
                                            fillOpacity={0.8}
                                        >
                                            {b.name}
                                        </text>
                                        {b.depth === 0 && (() => {
                                            const { fontSize: fs, length: boxH } = bandLabelBox(b.name, b.height);
                                            const boxW = BAND_LABEL_W;
                                            const boxX = -PAD - 6 - boxW;
                                            const boxY = b.y + (b.height - boxH) / 2;
                                            const cx = boxX + boxW / 2;
                                            const cy = boxY + boxH / 2;
                                            return (
                                                <>
                                                    <rect
                                                        x={boxX}
                                                        y={boxY}
                                                        width={boxW}
                                                        height={boxH}
                                                        rx={5}
                                                        fill="var(--mantine-color-body)"
                                                        stroke={inkOnWhite(b.color)}
                                                        strokeWidth={1.5}
                                                        strokeOpacity={0.9}
                                                    />
                                                    <text
                                                        x={cx}
                                                        y={cy}
                                                        transform={`rotate(-90, ${cx}, ${cy})`}
                                                        textAnchor="middle"
                                                        dominantBaseline="central"
                                                        fontSize={fs}
                                                        fontWeight={700}
                                                        fontFamily="var(--mantine-font-family)"
                                                        fill={inkOnWhite(b.color)}
                                                    >
                                                        {b.name}
                                                    </text>
                                                </>
                                            );
                                        })()}
                                    </g>
                                ))}
                            {layout.groups.map(g => {
                                const floating = g.hull === true || g.part === true;
                                const virtual = isVirtualGroup(g.id);
                                if (virtual && !showVirtualFrames) return null;
                                return (
                                    <text
                                        key={`label-${g.id}`}
                                        x={g.x + 4}
                                        y={floating ? g.y - 3 : g.y + 12}
                                        fontSize={10}
                                        fontFamily="var(--mantine-font-family)"
                                        fill={virtual ? VIRTUAL_STROKE : g.color}
                                        clipPath={`url(#mini-clip-${g.id})`}
                                    >
                                        {g.name}
                                    </text>
                                );
                            })}

                            {/* Schneide-Modus: unsichtbare breite Trefferflaeche je Kante
                                (Polylinie der Kante), Hover rot, Klick meldet das
                                Einheiten-Paar. Liegt ueber den Knoten, damit auch
                                Stuecke dicht an einer Box treffbar sind. */}
                            {cutting && layout.edges.map(e => {
                                if (e.points.length < 2) return null;
                                const a = nodeById.get(e.fromId);
                                const b = nodeById.get(e.toId);
                                const d = polyD(e.points);
                                return (
                                    <g key={`cut-${e.id}`}>
                                        {hoverEdge === e.id && (
                                            <path d={d} fill="none" stroke="var(--mantine-color-red-6)" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" />
                                        )}
                                        <path
                                            d={d}
                                            fill="none"
                                            stroke="transparent"
                                            strokeWidth={12}
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                            style={{ cursor: 'crosshair', pointerEvents: 'stroke' }}
                                            onMouseEnter={() => setHoverEdge(e.id)}
                                            onMouseLeave={() => setHoverEdge(cur => (cur === e.id ? null : cur))}
                                            onClick={() => onCutEdge?.(e.fromId, e.toId)}
                                        >
                                            <title>{t('neighborhood.cutEdge', { from: a?.name ?? e.fromId, to: b?.name ?? e.toId })}</title>
                                        </path>
                                    </g>
                                );
                            })}
                        </svg>
                    ) : (
                        <Text size="sm" c="dimmed" my="xl">{t('neighborhood.empty')}</Text>
                    )}
                </Box>
                {!compact && (
                    <Text size="xs" c="dimmed">
                        {t('neighborhood.explanation')}
                    </Text>
                )}
            </Stack>
    );
}
