/**
 * NOCH NICHT GERENDERTE ÄNDERUNGEN (2026-12-01): Änderungen, die wegen der
 * Knotenzahl nicht gleich neu gerendert werden, sind farblich mit
 * geschwungenen Pfeilen markiert und im Dropdown des Knopfs
 * „Neu berechnen" aufgelistet.
 *
 * Rein, ohne DOM: `diffLayoutData` vergleicht die Daten, aus denen das gezeigte
 * Layout GERECHNET wurde (`useHarrisLayout › layoutData`), mit dem Store-Stand;
 * `describePendingChanges` macht daraus die Zeilen der Liste, `pendingMarks`
 * die Markierungen in Layout-Koordinaten (Bögen zwischen Knoten bzw. zum
 * Rahmen/Band, Ringe, wo es kein zweites Ende gibt).
 */
import { i18n } from '../../../i18n';
import type { ContemporaryPair, Edge, Group, GroupPhase, Period, SameAsPair, SU } from '../../../state/types/domain';
import { buildSameAsRep } from '../../../state/utils/sameAs';
import type { HarrisLayout } from './types';

export interface PendingData {
    sus: SU[];
    edges: Edge[];
    groups: Group[];
    periods: Period[];
    sameAs: SameAsPair[];
    contemporary: ContemporaryPair[];
    groupPhases: GroupPhase[];
}

export type PendingScope = 'group' | 'period' | 'groupPhase';

export type PendingChange =
    | { kind: 'su'; op: 'add' | 'remove' | 'change'; suId: string }
    | { kind: 'edge'; op: 'add' | 'remove'; from: string; to: string }
    | { kind: 'sameAs' | 'contemporary'; op: 'add' | 'remove'; a: string; b: string }
    | { kind: 'member'; op: 'add' | 'remove'; scope: PendingScope; containerId: string; suId: string }
    | { kind: 'container'; op: 'add' | 'remove' | 'change'; scope: PendingScope; containerId: string; memberIds: string[] }
    | { kind: 'order'; scope: PendingScope }
    | { kind: 'flag'; flag: 'periods' | 'contemporary'; on: boolean }
    | { kind: 'param'; key: string };

/** Felder, die LIVE auf das stehende Layout kommen (liveColors.ts) — keine Änderung. */
const LIVE_SU_FIELDS = new Set(['sameAsLabel', 'name']);

function suChanged(a: SU, b: SU): boolean {
    if (a === b) return false;
    const ra = a as unknown as Record<string, unknown>;
    const rb = b as unknown as Record<string, unknown>;
    const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
    for (const k of keys) {
        if (LIVE_SU_FIELDS.has(k)) continue;
        if (ra[k] !== rb[k] && JSON.stringify(ra[k] ?? null) !== JSON.stringify(rb[k] ?? null)) return true;
    }
    return false;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function diffPairs(
    kind: 'sameAs' | 'contemporary',
    prev: { a: string; b: string }[],
    cur: { a: string; b: string }[],
    out: PendingChange[],
) {
    if (prev === cur) return;
    const before = new Set(prev.map(p => pairKey(p.a, p.b)));
    const after = new Set(cur.map(p => pairKey(p.a, p.b)));
    for (const p of cur) if (!before.has(pairKey(p.a, p.b))) out.push({ kind, op: 'add', a: p.a, b: p.b });
    for (const p of prev) if (!after.has(pairKey(p.a, p.b))) out.push({ kind, op: 'remove', a: p.a, b: p.b });
}

interface Container { id: string; members: string[] }

function diffContainers<T extends Container>(
    scope: PendingScope,
    prev: T[],
    cur: T[],
    /** Layout-relevante Felder außer `members` (liveColors.ts › …LayoutKey). */
    shape: (c: T) => unknown,
    out: PendingChange[],
) {
    if (prev === cur) return;
    const before = new Map(prev.map(c => [c.id, c]));
    const after = new Map(cur.map(c => [c.id, c]));
    for (const c of cur) {
        const old = before.get(c.id);
        if (!old) { out.push({ kind: 'container', op: 'add', scope, containerId: c.id, memberIds: c.members }); continue; }
        if (old === c) continue;
        if (JSON.stringify(shape(old)) !== JSON.stringify(shape(c))) {
            out.push({ kind: 'container', op: 'change', scope, containerId: c.id, memberIds: c.members });
        }
        if (old.members === c.members) continue;
        const was = new Set(old.members);
        const is = new Set(c.members);
        for (const suId of c.members) if (!was.has(suId)) out.push({ kind: 'member', op: 'add', scope, containerId: c.id, suId });
        for (const suId of old.members) if (!is.has(suId)) out.push({ kind: 'member', op: 'remove', scope, containerId: c.id, suId });
    }
    for (const c of prev) {
        if (!after.has(c.id)) out.push({ kind: 'container', op: 'remove', scope, containerId: c.id, memberIds: c.members });
    }
    // Reihenfolge der gemeinsamen Einträge (Chronologie der Perioden, Phasenfolge).
    const a = prev.filter(c => after.has(c.id));
    const b = cur.filter(c => before.has(c.id));
    if (a.some((c, i) => c.id !== b[i]?.id)) out.push({ kind: 'order', scope });
}

/**
 * Unterschiede zwischen den gerechneten Daten (`prev`) und dem Store (`cur`).
 * `skipPeriods`: der Schalter „Perioden im Graph" wurde umgelegt — dann steht
 * dafür EINE Zeile (vom Aufrufer), nicht jede Periode einzeln.
 */
export function diffLayoutData(prev: PendingData, cur: PendingData, skipPeriods = false): PendingChange[] {
    const out: PendingChange[] = [];
    if (prev.sus !== cur.sus) {
        const before = new Map(prev.sus.map(s => [s.id, s]));
        const after = new Set(cur.sus.map(s => s.id));
        for (const s of cur.sus) {
            const old = before.get(s.id);
            if (!old) out.push({ kind: 'su', op: 'add', suId: s.id });
            else if (suChanged(old, s)) out.push({ kind: 'su', op: 'change', suId: s.id });
        }
        for (const s of prev.sus) if (!after.has(s.id)) out.push({ kind: 'su', op: 'remove', suId: s.id });
    }
    if (prev.edges !== cur.edges) {
        const key = (e: Edge) => `${e.from}→${e.to}`;
        const before = new Set(prev.edges.map(key));
        const after = new Set(cur.edges.map(key));
        for (const e of cur.edges) if (!before.has(key(e))) out.push({ kind: 'edge', op: 'add', from: e.from, to: e.to });
        for (const e of prev.edges) if (!after.has(key(e))) out.push({ kind: 'edge', op: 'remove', from: e.from, to: e.to });
    }
    diffPairs('sameAs', prev.sameAs, cur.sameAs, out);
    diffPairs('contemporary', prev.contemporary, cur.contemporary, out);
    diffContainers('group', prev.groups, cur.groups,
        g => [g.name, g.subgroupIds ?? [], g.visible !== false, g.display ?? 'FRAME'], out);
    if (!skipPeriods) {
        diffContainers('period', prev.periods, cur.periods,
            p => [p.name, p.subPeriodIds ?? [], p.undated === true, p.linkedToNext === true], out);
    }
    diffContainers('groupPhase', prev.groupPhases, cur.groupPhases,
        p => [p.name, p.groupId, p.visible !== false], out);
    return out;
}

/** Zeilen für die Liste im Aufklapp-Menü von „Neu berechnen" (in der Oberflächensprache). */
export function describePendingChanges(changes: PendingChange[], prev: PendingData, cur: PendingData): string[] {
    const t = i18n.t.bind(i18n) as unknown as (key: string, opts?: Record<string, unknown>) => string;
    const suName = new Map<string, string>();
    for (const s of prev.sus) suName.set(s.id, s.name);
    for (const s of cur.sus) suName.set(s.id, s.name);
    const containerName: Record<PendingScope, Map<string, string>> = { group: new Map(), period: new Map(), groupPhase: new Map() };
    for (const d of [prev, cur]) {
        for (const g of d.groups) containerName.group.set(g.id, g.name);
        for (const p of d.periods) containerName.period.set(p.id, p.name);
        for (const p of d.groupPhases) containerName.groupPhase.set(p.id, p.name);
    }
    const su = (id: string) => suName.get(id) ?? id;
    const scopeLabel = (s: PendingScope) => t(`graph:pending.scope.${s}`);
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    return changes.map(c => {
        switch (c.kind) {
            case 'su': return t(`graph:pending.su.${c.op}`, { su: su(c.suId) });
            case 'edge': return t(`graph:pending.edge.${c.op}`, { from: su(c.from), to: su(c.to) });
            case 'sameAs': return t(`graph:pending.sameAs.${c.op}`, { a: su(c.a), b: su(c.b) });
            case 'contemporary': return t(`graph:pending.contemporary.${c.op}`, { a: su(c.a), b: su(c.b) });
            case 'member': return t(`graph:pending.member.${c.op}`, {
                su: su(c.suId), scope: scopeLabel(c.scope), name: containerName[c.scope].get(c.containerId) ?? c.containerId,
            });
            case 'container': return cap(t(`graph:pending.container.${c.op}`, {
                scope: scopeLabel(c.scope), name: containerName[c.scope].get(c.containerId) ?? c.containerId, n: c.memberIds.length,
            }));
            case 'order': return t(`graph:pending.order.${c.scope}`);
            case 'flag': return t(`graph:pending.flag.${c.flag}.${c.on ? 'on' : 'off'}`);
            case 'param': return t('graph:pending.param', { name: t(`graph:params.${c.key}.label`, { defaultValue: c.key }) });
        }
    });
}

// ── Markierungen im Graphen ───────────────────────────────────────────────

export type PendingMark =
    | {
        kind: 'curve';
        key: string;
        /** Quadratische Bézier-Kurve in Layout-Koordinaten. */
        d: string;
        /** Pfeilspitze am Ende (Relation, Zuweisung); ohne = symmetrisch (gleich / zeitgleich). */
        arrow: boolean;
        /** Gestrichelt = fällt weg. */
        dashed: boolean;
        /** Zeichen in der Bogenmitte („=" / „~"). */
        label?: string;
        lx: number;
        ly: number;
    }
    | { kind: 'ring'; key: string; x: number; y: number; width: number; height: number; dashed: boolean };

interface Rect { x: number; y: number; width: number; height: number }

const center = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** Austrittspunkt des Strahls Mitte → `to` aus dem Rechteck (+ `pad`). */
function exitPoint(r: Rect, to: { x: number; y: number }, pad: number): { x: number; y: number } {
    const c = center(r);
    const dx = to.x - c.x;
    const dy = to.y - c.y;
    if (dx === 0 && dy === 0) return c;
    const hw = r.width / 2 + pad;
    const hh = r.height / 2 + pad;
    const k = Math.min(dx !== 0 ? hw / Math.abs(dx) : Infinity, dy !== 0 ? hh / Math.abs(dy) : Infinity, 1);
    return { x: c.x + dx * k, y: c.y + dy * k };
}

/** Bogen von `a` nach `b` (Knoten-Box oder Punkt); null, wenn beide am selben Ort liegen. */
function curveBetween(a: Rect, b: Rect | { x: number; y: number }): { d: string; lx: number; ly: number } | null {
    const ca = center(a);
    const isRect = 'width' in b;
    const cb = isRect ? center(b) : b;
    const dx = cb.x - ca.x;
    const dy = cb.y - ca.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return null;
    // Auswölbung quer zur Verbindung; A→B und B→A wölben sich zu verschiedenen Seiten.
    const bulge = Math.min(160, Math.max(14, len * 0.22));
    const ctrl = { x: (ca.x + cb.x) / 2 - (dy / len) * bulge, y: (ca.y + cb.y) / 2 + (dx / len) * bulge };
    const s = exitPoint(a, ctrl, 2);
    const e = isRect ? exitPoint(b, ctrl, 3) : cb;
    const r = (v: number) => Math.round(v * 10) / 10;
    return {
        d: `M ${r(s.x)} ${r(s.y)} Q ${r(ctrl.x)} ${r(ctrl.y)} ${r(e.x)} ${r(e.y)}`,
        lx: 0.25 * s.x + 0.5 * ctrl.x + 0.25 * e.x,
        ly: 0.25 * s.y + 0.5 * ctrl.y + 0.25 * e.y,
    };
}

/** Nächster Punkt des Rechtecks zu `p` (etwas nach innen gerückt); null, wenn `p` darin liegt. */
function nearestInside(r: Rect, p: { x: number; y: number }): { x: number; y: number } | null {
    if (p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height) return null;
    const ix = Math.min(10, r.width / 2);
    const iy = Math.min(10, r.height / 2);
    return {
        x: Math.min(r.x + r.width - ix, Math.max(r.x + ix, p.x)),
        y: Math.min(r.y + r.height - iy, Math.max(r.y + iy, p.y)),
    };
}

/** Höchstens so viele Markierungen (Import, Sammel-Änderungen). */
export const PENDING_MARKS_MAX = 400;

/**
 * Markierungen der Änderungen auf dem STEHENDEN Layout. `prev` = die Daten des
 * Layouts (daraus die Knoten-Id gleichgesetzter SUs). Änderungen ohne Knoten im
 * Bild (neue SU, ausgeblendete Gruppe) stehen nur in der Liste.
 */
export function pendingMarks(layout: HarrisLayout, changes: PendingChange[], prev: PendingData): PendingMark[] {
    if (changes.length === 0) return [];
    const suIds = prev.sus.map(s => s.id);
    const idSet = new Set(suIds);
    const rep = buildSameAsRep(prev.sameAs.filter(p => idSet.has(p.a) && idSet.has(p.b)), suIds);
    const nodeById = new Map(layout.nodes.map(n => [n.id, n]));
    const nodeOf = (suId: string) => nodeById.get(rep.get(suId) ?? suId);

    const containerRects = (scope: PendingScope, id: string): Rect[] => {
        if (scope === 'group') return layout.groups.filter(g => g.id === id);
        if (scope === 'groupPhase') return (layout.groupPhaseBands ?? []).filter(b => b.id === id);
        return layout.periodBands
            .filter(b => b.id === id || (b.linkIds?.includes(id) ?? false))
            .map(b => ({ x: 0, y: b.y, width: layout.width, height: b.height }));
    };

    const curves: PendingMark[] = [];
    const rings = new Map<string, PendingMark & { kind: 'ring' }>();
    const ring = (key: string, r: Rect, dashed: boolean, pad = 5) => {
        const old = rings.get(key);
        // Durchgezogen (kommt dazu / ändert sich) gewinnt gegen gestrichelt (fällt weg).
        if (old && (!old.dashed || dashed)) return;
        rings.set(key, { kind: 'ring', key, x: r.x - pad, y: r.y - pad, width: r.width + 2 * pad, height: r.height + 2 * pad, dashed });
    };
    const link = (key: string, aId: string, bId: string, arrow: boolean, dashed: boolean, label?: string) => {
        const a = nodeOf(aId);
        const b = nodeOf(bId);
        if (a && b && a !== b) {
            const c = curveBetween(a, b);
            if (c) { curves.push({ kind: 'curve', key, arrow, dashed, label, ...c }); return; }
        }
        // Nur ein Ende im Bild (oder beide im selben Knoten): das markieren.
        if (a) ring(`n-${a.id}`, a, dashed);
        if (b && b !== a) ring(`n-${b.id}`, b, dashed);
    };

    for (const c of changes) {
        if (curves.length + rings.size >= PENDING_MARKS_MAX) break;
        switch (c.kind) {
            case 'edge':
                link(`e-${c.op}-${c.from}-${c.to}`, c.from, c.to, true, c.op === 'remove');
                break;
            case 'sameAs':
                link(`s-${c.op}-${c.a}-${c.b}`, c.a, c.b, false, c.op === 'remove', '=');
                break;
            case 'contemporary':
                link(`c-${c.op}-${c.a}-${c.b}`, c.a, c.b, false, c.op === 'remove', '~');
                break;
            case 'su': {
                const n = nodeOf(c.suId);
                if (n) ring(`n-${n.id}`, n, c.op === 'remove');
                break;
            }
            case 'member': {
                const n = nodeOf(c.suId);
                if (!n) break;
                if (c.op === 'add') {
                    const from = center(n);
                    let best: { x: number; y: number } | null = null;
                    let bestD = Infinity;
                    for (const r of containerRects(c.scope, c.containerId)) {
                        const p = nearestInside(r, from);
                        // Steht schon im Rahmen/Band → kein Pfeil, nur der Ring.
                        if (!p) { best = null; break; }
                        const d = Math.hypot(p.x - from.x, p.y - from.y);
                        if (d < bestD) { best = p; bestD = d; }
                    }
                    const cv = best ? curveBetween(n, best) : null;
                    if (cv) {
                        curves.push({ kind: 'curve', key: `m-${c.scope}-${c.containerId}-${c.suId}`, arrow: true, dashed: false, ...cv });
                        break;
                    }
                }
                ring(`n-${n.id}`, n, c.op === 'remove');
                break;
            }
            case 'container': {
                if (c.op === 'add') {
                    for (const suId of c.memberIds) {
                        if (curves.length + rings.size >= PENDING_MARKS_MAX) break;
                        const n = nodeOf(suId);
                        if (n) ring(`n-${n.id}`, n, false);
                    }
                    break;
                }
                containerRects(c.scope, c.containerId).forEach((r, i) => ring(`k-${c.scope}-${c.containerId}-${i}`, r, c.op === 'remove', 3));
                break;
            }
            default:
                break;
        }
    }
    return [...rings.values(), ...curves];
}
