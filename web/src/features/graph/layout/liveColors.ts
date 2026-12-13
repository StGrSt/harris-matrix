/**
 * Farben von Gruppen-Rahmen und Perioden-/Phasen-Bändern LIVE aus dem Store
 * (2026-09-15: eine Farbänderung verlangte ein neues Layout, obwohl
 * sich nur die Farbe ändert).
 *
 * Der Adapter schreibt die Farben zwar ins `HarrisLayout` (Snapshots und
 * Node-Skripte brauchen sie), aber die Geometrie hängt nicht davon ab. Der
 * Layout-Hook vergleicht Gruppen/Perioden deshalb nur über ihre layout-
 * relevanten Felder (`groupsLayoutKey`/`periodsLayoutKey`), und die
 * Renderer (GraphView, Export des gerenderten Graphen) ziehen die Farben
 * mit `withLiveColors` über das gecachte Layout — ohne Re-Layout.
 */
import type { Group, GroupPhase, GroupPhaseContemporaryPair, Period, SameAsPair, SU } from '../../../state/types/domain';
import { buildSameAsRep, sameAsClassLabel, sameAsClassMembers } from '../../../state/utils/sameAs';
import type { HarrisLayout } from './types';

/** Layout-relevante Sicht auf die Gruppen — alles außer Farbe/Beschreibung. */
export function groupsLayoutKey(groups: Group[]): string {
    return JSON.stringify(groups.map(g => [
        g.id, g.name, g.members, g.subgroupIds ?? [], g.visible !== false, g.display ?? 'FRAME',
    ]));
}

/** Layout-relevante Sicht auf die Perioden — Reihenfolge, Baum, Mitglieder, Name (Band-Label). */
export function periodsLayoutKey(periods: Period[]): string {
    // `linkedToNext` nur, wenn gesetzt — gespeicherte Layouts ohne Verknüpfung behalten ihren Schlüssel.
    return JSON.stringify(periods.map(p => [p.id, p.name, p.members, p.subPeriodIds ?? [], p.undated === true, ...(p.linkedToNext ? [1] : [])]));
}

/**
 * Layout-relevante Sicht auf die Gruppenphasen — Folge, Gruppe, Mitglieder,
 * Name (Band-Label, Rahmen-Mindestbreite), Sichtbarkeit und die Zeitgleich-
 * Paare (die Engine prüft sie; ihr Hinweis steht im Engine-Bericht). Farbe und
 * Beschreibung lösen kein Re-Layout aus.
 */
export function groupPhasesLayoutKey(phases: GroupPhase[], pairs: GroupPhaseContemporaryPair[]): string {
    if (phases.length === 0) return '';
    return JSON.stringify([
        phases.map(p => [p.id, p.name, p.groupId, p.members, p.visible !== false]),
        pairs.map(p => [p.a, p.b]),
    ]);
}

/** Kopie des Layouts, in der Rahmen und Bänder die AKTUELLEN Store-Farben tragen. */
export function withLiveColors(
    layout: HarrisLayout,
    groups: Group[],
    periods: Period[],
    groupPhases: GroupPhase[] = [],
): HarrisLayout {
    const gc = new Map(groups.map(g => [g.id, g.color]));
    const pc = new Map(periods.map(p => [p.id, p.color]));
    const phaseById = new Map(groupPhases.map(p => [p.id, p]));
    let changed = false;
    const groupsOut = layout.groups.map(g => {
        const c = gc.get(g.id);
        if (c === undefined || c === g.color) return g;
        changed = true;
        return { ...g, color: c };
    });
    const bandsOut = layout.periodBands.map(b => {
        const c = pc.get(b.id);
        if (c === undefined || c === b.color) return b;
        changed = true;
        return { ...b, color: c };
    });
    // Gruppenphasen-Band: eigene Farbe, sonst die (aktuelle) der Gruppe.
    const gpOut = layout.groupPhaseBands?.map(b => {
        const c = phaseById.get(b.id)?.color ?? gc.get(b.groupId);
        if (c === undefined || c === b.color) return b;
        changed = true;
        return { ...b, color: c };
    });
    return changed
        ? { ...layout, groups: groupsOut, periodBands: bandsOut, ...(gpOut ? { groupPhaseBands: gpOut } : {}) }
        : layout;
}

// ── Beschriftung gleichgesetzter Knoten LIVE (2026-10-08: eine geänderte
// Anzeige für Gleichgesetzte gilt im Graph sofort —
// ohne neues Layout, nur der Knoten wird
// angepasst) ─────────────────────────────────────────────────────────────

/**
 * Gleiche SU bis auf `sameAsLabel` und `name`? (andere Felder per Referenz/Wert)
 * `name` seit 2026-10-22 (Umbenennen im Relationen-Screen): der Name kommt
 * wie die Gleichsetzungs-Beschriftung LIVE auf das gecachte Layout
 * (`withLiveSameAsLabels`), Box-Breite bleibt — kein Re-Layout, kein „stale".
 */
const LIVE_SU_FIELDS = new Set(['sameAsLabel', 'name']);
function sameExceptLabel(a: SU, b: SU): boolean {
    if (a === b) return true;
    const ka = Object.keys(a).filter(k => !LIVE_SU_FIELDS.has(k));
    const kb = Object.keys(b).filter(k => !LIVE_SU_FIELDS.has(k));
    if (ka.length !== kb.length) return false;
    const ra = a as unknown as Record<string, unknown>;
    const rb = b as unknown as Record<string, unknown>;
    return ka.every(k => ra[k] === rb[k]);
}

let viewIn: SU[] | null = null;
let viewOut: SU[] | null = null;

/**
 * SU-Liste für den LAYOUT-Vergleich: ändert sich nur `sameAsLabel`, bleibt
 * die Referenz der vorigen Liste — kein Re-Layout, kein „Daten geändert".
 * Modulweit, damit Graph-Screen und Export (`getRenderedLayoutStatus`)
 * dieselbe Referenz sehen.
 */
export function layoutSusView(sus: SU[]): SU[] {
    if (sus === viewIn && viewOut) return viewOut;
    const prevIn = viewIn;
    viewIn = sus;
    if (prevIn && viewOut && prevIn.length === sus.length && sus.every((s, i) => sameExceptLabel(s, prevIn[i]))) {
        return viewOut;
    }
    viewOut = sus;
    return sus;
}

/**
 * Namen der zusammengefassten Knoten nach dem AKTUELLEN `sameAsLabel` (Knoten-
 * Id = Repräsentant wie in `collapseSameAs`). Breite/Lage bleiben — nur der
 * Text ändert sich (die Schrift passt sich der Box an).
 */
export function withLiveSameAsLabels(layout: HarrisLayout, sus: SU[], pairs: SameAsPair[]): HarrisLayout {
    const suIds = sus.map(s => s.id);
    const idSet = new Set(suIds);
    const rep = buildSameAsRep(pairs.filter(p => idSet.has(p.a) && idSet.has(p.b)), suIds);
    const byId = new Map(sus.map(s => [s.id, s]));
    const orderIdx = new Map(suIds.map((id, i) => [id, i]));
    // Klassen-Knoten: Beschriftung nach `sameAsLabel`; Einzel-Knoten: der
    // AKTUELLE SU-Name (Umbenennen 2026-10-22).
    const nameOfRep = new Map<string, string>();
    for (const [r, members] of sameAsClassMembers(rep)) {
        const ordered = [...members].sort((a, b) => (orderIdx.get(a) ?? 0) - (orderIdx.get(b) ?? 0));
        nameOfRep.set(r, sameAsClassLabel(ordered, byId));
    }
    let changed = false;
    const nodes = layout.nodes.map(n => {
        const name = nameOfRep.get(n.id) ?? byId.get(n.id)?.name;
        if (name === undefined || name === n.name) return n;
        changed = true;
        return { ...n, name };
    });
    return changed ? { ...layout, nodes } : layout;
}
