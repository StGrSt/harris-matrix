/**
 * Ziehen markierter Knoten in Gruppen hinein bzw. aus ihnen heraus
 * (2026-11-15, mit Validierung).
 *
 * Reine Funktionen ohne Store-Zugriff:
 * - `groupAtPoint`: innerster Gruppen-Rahmen unter dem Mauszeiger (Welt-
 *   Koordinaten) = Ablage-Ziel; außerhalb aller Rahmen → null.
 * - `planGroupDrop`: was das Ablegen bewirken würde (Vorschau während des
 *   Ziehens, Grundlage der Ausführung).
 * - `dropWarnings`: Validierung VOR dem Ausführen — Folgen, die der User
 *   bestätigen muss (löchrige Rahmen, leere Gruppen, verlorene Gruppenphasen).
 *
 * Semantik: das Ziel ist die neue DIREKTE Gruppe der gezogenen SUs. Voll
 * markierte Gruppen wandern als Ganzes (Untergruppe des Ziels bzw. beim
 * Herausziehen aus ihrer Muttergruppe gelöst) — ihre SUs bleiben in ihnen.
 */
import type { Group, GroupPhase, ID, Period } from '../../state/types/domain';
import { canAddSubgroup } from '../../state/slices/groupSlice';
import { findEnclosedGroupCandidates } from '../../state/utils/groupCascade';
import type { ContemporaryLink, GroupGeometry, GroupPhaseBand, HarrisLayout, PeriodBand } from './layout/types';

/**
 * Ziel-taugliche Rahmen: echte (nicht virtuelle) Gruppen mit Rahmen; die
 * Auswahl trifft `eligible`.
 */
export function groupAtPoint(
    layout: HarrisLayout,
    wx: number,
    wy: number,
    eligible: (rootId: ID) => boolean,
): ID | null {
    let best: { id: ID; depth: number; area: number } | null = null;
    for (const g of layout.groups) {
        const rootId = g.id.split('@@')[0];
        if (!eligible(rootId)) continue;
        if (!containsPoint(g, wx, wy)) continue;
        const area = g.width * g.height;
        if (!best || g.depth > best.depth || (g.depth === best.depth && area < best.area)) {
            best = { id: rootId, depth: g.depth, area };
        }
    }
    return best?.id ?? null;
}

/**
 * Griff eines Gruppen-Rahmens = sein Namensstreifen oben (Höhe `band`,
 * beim Umriss der oberste Teil-Rahmen). Innerster Treffer gewinnt.
 * Gruppen in Gruppen ziehen (2026-11-17).
 */
export function groupHandleAtPoint(
    layout: HarrisLayout,
    wx: number,
    wy: number,
    band: number,
    eligible: (rootId: ID) => boolean,
): ID | null {
    let best: { id: ID; depth: number } | null = null;
    for (const g of layout.groups) {
        const rootId = g.id.split('@@')[0];
        if (!eligible(rootId)) continue;
        const a = g.outlineRects?.length
            ? g.outlineRects.reduce((top, r) => (r.y < top.y || (r.y === top.y && r.x < top.x) ? r : top))
            : g;
        if (wx < a.x || wx > a.x + a.width || wy < a.y || wy > a.y + band) continue;
        if (!best || g.depth > best.depth) best = { id: rootId, depth: g.depth };
    }
    return best?.id ?? null;
}

/** Gruppe + alle (transitiven) Untergruppen. */
export function groupSubtree(groups: Group[], rootId: ID): Set<ID> {
    const byId = new Map(groups.map(g => [g.id, g]));
    const out = new Set<ID>();
    const stack = [rootId];
    while (stack.length) {
        const cur = stack.pop()!;
        if (out.has(cur)) continue;
        out.add(cur);
        for (const s of byId.get(cur)?.subgroupIds ?? []) stack.push(s);
    }
    return out;
}

function containsPoint(g: GroupGeometry, x: number, y: number): boolean {
    if (x < g.x || x > g.x + g.width || y < g.y || y > g.y + g.height) return false;
    if (!g.outlineRects || g.outlineRects.length === 0) return true;
    return g.outlineRects.some(r => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height);
}

export interface WholeGroupSel {
    id: ID;
    name: string;
    memberIds: ID[];
}

export type DropKind = 'add' | 'move' | 'remove' | 'none';

export interface GroupDropPlan {
    kind: DropKind;
    targetId: ID | null;
    /** Einzelne SUs, die ihre direkte Gruppe wechseln (from = bisherige direkte Gruppe oder null). */
    moves: { suId: ID; from: ID | null }[];
    /** Voll markierte Gruppen, die Untergruppe des Ziels werden. */
    attach: ID[];
    /** Voll markierte Gruppen, die aus ihrer Muttergruppe gelöst werden (Herausziehen). */
    detach: { childId: ID; parentId: ID }[];
    /** Direkte Gruppen, die SUs verlieren (für die Anzeige „aus X"). */
    sourceIds: ID[];
}

/** Direkte ECHTE Gruppe je SU (Single-Group-Constraint: höchstens eine). */
export function directGroupMap(groups: Group[]): Map<ID, ID> {
    const m = new Map<ID, ID>();
    for (const g of groups) {
        if (g.virtual) continue;
        for (const su of g.members) m.set(su, g.id);
    }
    return m;
}

function parentMap(groups: Group[]): Map<ID, ID> {
    const m = new Map<ID, ID>();
    for (const g of groups) {
        if (g.virtual) continue;
        for (const c of g.subgroupIds ?? []) m.set(c, g.id);
    }
    return m;
}

/** Gruppe + alle Vorfahren (über die Muttergruppen). */
function chainOf(groupId: ID | null, parents: Map<ID, ID>): ID[] {
    const out: ID[] = [];
    const seen = new Set<ID>();
    let cur = groupId;
    while (cur && !seen.has(cur)) {
        seen.add(cur);
        out.push(cur);
        cur = parents.get(cur) ?? null;
    }
    return out;
}

export function planGroupDrop(
    selectedIds: ID[],
    targetId: ID | null,
    groups: Group[],
    wholeGroups: WholeGroupSel[],
    direct: Map<ID, ID> = directGroupMap(groups),
): GroupDropPlan {
    const parents = parentMap(groups);
    const byId = new Map(groups.map(g => [g.id, g]));
    const attach: ID[] = [];
    const detach: { childId: ID; parentId: ID }[] = [];
    const covered = new Set<ID>();
    for (const wg of wholeGroups) {
        const g = byId.get(wg.id);
        if (!g || g.virtual) continue;
        if (targetId) {
            // Schon direkte Untergruppe des Ziels: nichts zu tun (canAddSubgroup
            // wäre false, die SUs dürfen aber nicht einzeln wandern).
            if (parents.get(wg.id) === targetId) {
                for (const id of wg.memberIds) covered.add(id);
                continue;
            }
            // Wie assignToGroup: nur einhängbare Gruppen wandern als Ganzes.
            if (!canAddSubgroup(groups, targetId, wg.id)) continue;
            for (const id of wg.memberIds) covered.add(id);
            attach.push(wg.id);
        } else {
            for (const id of wg.memberIds) covered.add(id);
            const p = parents.get(wg.id);
            if (p) detach.push({ childId: wg.id, parentId: p });
        }
    }
    const moves: { suId: ID; from: ID | null }[] = [];
    for (const su of selectedIds) {
        if (covered.has(su)) continue;
        const from = direct.get(su) ?? null;
        if (from === targetId) continue;
        moves.push({ suId: su, from });
    }
    const sourceIds = [...new Set([
        ...moves.map(m => m.from).filter((x): x is ID => x !== null),
        ...detach.map(d => d.parentId),
    ])];
    let kind: DropKind;
    if (moves.length === 0 && attach.length === 0 && detach.length === 0) kind = 'none';
    else if (!targetId) kind = 'remove';
    else kind = sourceIds.length > 0 ? 'move' : 'add';
    return { kind, targetId, moves, attach, detach, sourceIds };
}

export type DropWarning =
    | { kind: 'gap'; groupId: ID; suIds: ID[] }
    | { kind: 'empty'; groupId: ID }
    | { kind: 'phase'; phaseId: ID; suIds: ID[] };

/**
 * Validierung eines Ablage-Plans. Betrachtet, welche Gruppen SUs aus ihrer
 * REKURSIVEN Mitgliedschaft verlieren (alte Vorfahrenkette minus neue).
 */
export function dropWarnings(
    plan: GroupDropPlan,
    groups: Group[],
    edges: { from: ID; to: ID }[],
    phases: GroupPhase[],
): DropWarning[] {
    if (plan.kind === 'none') return [];
    const parents = parentMap(groups);
    const byId = new Map(groups.map(g => [g.id, g]));
    const newChain = new Set(chainOf(plan.targetId, parents));
    // Gruppe → SUs, die sie (rekursiv) verliert.
    const lost = new Map<ID, Set<ID>>();
    const lose = (gid: ID, su: ID) => {
        let s = lost.get(gid);
        if (!s) lost.set(gid, s = new Set());
        s.add(su);
    };
    for (const m of plan.moves) {
        for (const gid of chainOf(m.from, parents)) if (!newChain.has(gid)) lose(gid, m.suId);
    }
    const membersOf = (rootId: ID): Set<ID> => {
        const out = new Set<ID>();
        const stack = [rootId];
        const seen = new Set<ID>();
        while (stack.length) {
            const cur = stack.pop()!;
            if (seen.has(cur)) continue;
            seen.add(cur);
            const g = byId.get(cur);
            if (!g) continue;
            for (const id of g.members) out.add(id);
            for (const sub of g.subgroupIds ?? []) stack.push(sub);
        }
        return out;
    };
    // Gelöste/umgehängte ganze Gruppen: ihre Mitglieder verlassen die alte Kette.
    const moved = [
        ...plan.detach.map(d => ({ childId: d.childId, oldParent: d.parentId as ID | null })),
        ...plan.attach.map(id => ({ childId: id, oldParent: parents.get(id) ?? null })),
    ];
    const lostGroups = new Map<ID, Set<ID>>(); // Gruppe → verlorene Untergruppen
    for (const mv of moved) {
        if (!mv.oldParent) continue;
        const sus = membersOf(mv.childId);
        for (const gid of chainOf(mv.oldParent, parents)) {
            if (newChain.has(gid)) continue;
            for (const su of sus) lose(gid, su);
            let s = lostGroups.get(gid);
            if (!s) lostGroups.set(gid, s = new Set());
            s.add(mv.childId);
        }
    }

    const out: DropWarning[] = [];
    for (const [gid, sus] of lost) {
        const g = byId.get(gid);
        if (!g) continue;
        const remaining = [...membersOf(gid)].filter(id => !sus.has(id));
        // Leer: keine SU mehr übrig (rekursiv).
        if (remaining.length === 0) {
            out.push({ kind: 'empty', groupId: gid });
            continue;
        }
        // Rahmen-Lücke: herausgenommene SUs liegen zwischen verbleibenden
        // Mitgliedern — der Rahmen umschließt sie weiter bzw. wird löchrig.
        if ((g.display ?? 'FRAME') === 'FRAME') {
            const enclosed = findEnclosedGroupCandidates(remaining, edges, new Set());
            const gap = enclosed.filter(id => sus.has(id));
            if (gap.length > 0) out.push({ kind: 'gap', groupId: gid, suIds: gap });
        }
    }
    // Gruppenphasen: SUs verlieren die Phase, wenn sie deren Gruppe verlassen.
    for (const p of phases) {
        const sus = lost.get(p.groupId);
        if (!sus) continue;
        const hit = p.members.filter(id => sus.has(id));
        if (hit.length > 0) out.push({ kind: 'phase', phaseId: p.id, suIds: hit });
    }
    return out;
}

// ── PERIODE/PHASE PER ABLAGE (2026-11-28: ein Knoten bekommt durch
// Verschieben auch eine Periode/Phase zugeordnet — immer das, wohin
// er verschoben wird, z. B. Gruppe und Periode gleichzeitig) ───────────────

/**
 * Tiefstes Perioden-/Phasen-Band unter dem Punkt (Welt-Koordinaten). Bänder
 * reichen über die ganze Graph-Breite; je Tiefe rückt das Band um `inset`
 * ein (wie im Renderer).
 */
export function bandAtPoint(
    layout: HarrisLayout,
    wx: number,
    wy: number,
    maxDepth: number,
    inset: number,
): PeriodBand | null {
    let best: PeriodBand | null = null;
    for (const b of layout.periodBands) {
        if (b.kind !== 'period') continue;
        if (wy < b.y || wy > b.y + b.height) continue;
        const grow = (maxDepth - b.depth) * inset;
        if (wx < -grow || wx > layout.width + grow) continue;
        if (!best || b.depth > best.depth) best = b;
    }
    return best;
}

/** Liegt der Rahmen der Gruppe (alle Teile) ganz im Band — überragt er es also nicht? */
export function groupInsideBand(layout: HarrisLayout, groupId: ID, band: PeriodBand): boolean {
    const parts = layout.groups.filter(g => g.id.split('@@')[0] === groupId);
    if (parts.length === 0) return false;
    return parts.every(g => g.y >= band.y && g.y + g.height <= band.y + band.height);
}

export interface PeriodDropPlan {
    /** Ziel-Periode; null = außerhalb aller Bänder abgelegt → Zuweisung fällt weg (2026-11-29). */
    periodId: ID | null;
    /** SUs, deren direkte Zuweisung sich ändert (noch nicht Mitglied dieser Periode bzw. bisher zugewiesen). */
    suIds: ID[];
    /** Nur beim Entfernen: bisherige Periode je SU. */
    remove: { suId: ID; periodId: ID }[];
    /**
     * Die Zielgruppe liegt ganz in diesem Band: wer in die Gruppe zieht, trifft
     * zwangsläufig auch die Periode — darum Rückfrage statt stiller Zuweisung.
     */
    ask: boolean;
}

/**
 * Was das Ablegen bewirkt: im Band → dessen Periode, außerhalb aller Bänder
 * (`band` null) → die Zuweisung fällt weg. null = keine Änderung.
 */
export function planPeriodDrop(
    selectedIds: ID[],
    band: PeriodBand | null,
    periods: Period[],
    ask: boolean,
): PeriodDropPlan | null {
    if (!band) {
        const owner = new Map<ID, ID>();
        for (const p of periods) for (const m of p.members) owner.set(m, p.id);
        const remove = selectedIds.flatMap(id => (owner.has(id) ? [{ suId: id, periodId: owner.get(id)! }] : []));
        if (remove.length === 0) return null;
        return { periodId: null, suIds: remove.map(r => r.suId), remove, ask: false };
    }
    const members = new Set(periods.find(p => p.id === band.id)?.members ?? []);
    const suIds = selectedIds.filter(id => !members.has(id));
    if (suIds.length === 0) return null;
    return { periodId: band.id, suIds, remove: [], ask };
}

// ── ZEITGLEICH-KLASSE PER ABLAGE (2026-11-29: Hinzufügen und
// Entfernen von Knoten in Zeitgleich-Klassen durch Schieben) ────────────────

/** Gezeichneter Klassen-Verbinder unter dem Punkt (Welt), `pad` px Toleranz; der schmalste gewinnt. */
export function linkAtPoint(layout: HarrisLayout, wx: number, wy: number, pad: number): ContemporaryLink | null {
    let best: ContemporaryLink | null = null;
    for (const l of layout.contemporaryLinks ?? []) {
        if (!l.memberIds || l.height === undefined) continue;
        if (wx < l.x1 - pad || wx > l.x2 + pad) continue;
        if (Math.abs(wy - l.y) > l.height / 2 + pad) continue;
        if (!best || l.x2 - l.x1 < best.x2 - best.x1) best = l;
    }
    return best;
}

export interface ClassDropPlan {
    /** Klasse unter dem Zeiger, der die SUs beitreten (null = nur Verlassen). */
    targetLinkId: string | null;
    /** Mitglied der Zielklasse, an das angehängt wird. */
    anchorId: ID | null;
    /** Gezogene SUs, die der Zielklasse noch nicht angehören. */
    join: ID[];
    /** Gezogene SUs, die ihre bisherige Klasse verlassen. */
    leave: ID[];
    /** Verbinder der verlassenen Klassen (Anzeige). */
    leaveLinkIds: string[];
}

/**
 * Wirkung der Ablage auf Zeitgleich-Klassen — nur GEZEICHNETE Klassen zählen
 * (Verbinder im Layout). Auf einem Verbinder abgelegt → Beitritt; ein Mitglied,
 * das seine Klasse räumlich verlässt, verlässt sie auch in den Daten. Ist die
 * GANZE Klasse markiert, wandert sie als Einheit und bleibt bestehen (wie voll
 * markierte Gruppen). null = keine Änderung.
 */
export function planClassDrop(
    selectedIds: ID[],
    target: ContemporaryLink | null,
    layout: HarrisLayout,
): ClassDropPlan | null {
    const sel = new Set(selectedIds);
    const leave: ID[] = [];
    const leaveLinkIds: string[] = [];
    for (const l of layout.contemporaryLinks ?? []) {
        if (!l.memberIds || l.id === target?.id) continue;
        const dragged = l.memberIds.filter(id => sel.has(id));
        if (dragged.length === 0 || dragged.length === l.memberIds.length) continue;
        leave.push(...dragged);
        leaveLinkIds.push(l.id);
    }
    const members = target?.memberIds ?? [];
    const inTarget = new Set(members);
    const join = target ? selectedIds.filter(id => !inTarget.has(id)) : [];
    if (join.length === 0 && leave.length === 0) return null;
    const anchorId = join.length > 0 ? (members.find(id => !sel.has(id)) ?? members[0] ?? null) : null;
    return { targetLinkId: anchorId ? target!.id : null, anchorId, join: anchorId ? join : [], leave, leaveLinkIds };
}

// ── GRUPPENPHASE PER ABLAGE (2026-11-29: das Ziehen in Gruppenphasen
// ordnete vorher nur der Gruppe zu) ──────────────────

/** Zielgruppe + ihre Muttergruppen (innen → außen). */
export function groupChain(groups: Group[], groupId: ID | null): ID[] {
    return chainOf(groupId, parentMap(groups));
}

/**
 * Gruppenphasen-Band unter dem Punkt. Es zählen nur Bänder der Zielgruppe
 * oder einer ihrer Muttergruppen (`chain`, innen → außen; das innerste gewinnt)
 * — eine SU kann nur in einer Gruppenphase ihrer eigenen Gruppen liegen.
 */
export function groupPhaseBandAtPoint(layout: HarrisLayout, wx: number, wy: number, chain: ID[]): GroupPhaseBand | null {
    let best: { band: GroupPhaseBand; rank: number } | null = null;
    for (const b of layout.groupPhaseBands ?? []) {
        if (wx < b.x || wx > b.x + b.width || wy < b.y || wy > b.y + b.height) continue;
        const rank = chain.indexOf(b.groupId.split('@@')[0]);
        if (rank < 0) continue;
        if (!best || rank < best.rank) best = { band: b, rank };
    }
    return best?.band ?? null;
}

export interface PhaseDropPlan {
    /** Gruppenphase unter dem Zeiger; null = nur lösen. */
    phaseId: ID | null;
    /** SUs, die der Gruppenphase noch nicht angehören. */
    suIds: ID[];
    /** SUs, die ihre bisherige Gruppenphase verlassen (im Rahmen, aber in keinem Band abgelegt). */
    remove: { suId: ID; phaseId: ID }[];
}

/**
 * Wirkung der Ablage auf Gruppenphasen: im Band → dessen Gruppenphase (eine
 * SU in einer anderen wechselt); im Rahmen, aber in KEINEM Band → die
 * Zuordnung fällt weg — nur für Gruppenphasen der Ziel-Kette, die ein Band im
 * Layout haben (`drawn`; ausgeblendete bleiben unberührt). Wer die Gruppe
 * verlässt, verliert die Gruppenphase ohnehin (Reducer). null = keine Änderung.
 */
export function planPhaseDrop(
    selectedIds: ID[],
    band: GroupPhaseBand | null,
    chain: ID[],
    phases: GroupPhase[],
    drawn: Set<ID>,
): PhaseDropPlan | null {
    if (band) {
        const members = new Set(phases.find(p => p.id === band.id)?.members ?? []);
        const suIds = selectedIds.filter(id => !members.has(id));
        return suIds.length > 0 ? { phaseId: band.id, suIds, remove: [] } : null;
    }
    const sel = new Set(selectedIds);
    const inChain = new Set(chain);
    const remove: { suId: ID; phaseId: ID }[] = [];
    for (const p of phases) {
        if (!inChain.has(p.groupId) || !drawn.has(p.id)) continue;
        for (const m of p.members) if (sel.has(m)) remove.push({ suId: m, phaseId: p.id });
    }
    return remove.length > 0 ? { phaseId: null, suIds: [], remove } : null;
}
