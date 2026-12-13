/**
 * Graphviz-DOT-Export (2026-09-05). Zielgruppe: Kolleg*innen mit Graphviz/
 * dot, ohne unsere App. Bewusst schlicht:
 *   - digraph, rankdir=TB (oben = jünger, wie in der App)
 *   - SUs als Knoten, Label = Name, Form nach Typ (Interface = ellipse,
 *     sonst box), Füllfarbe = Periode/Phase (aufgehellt)
 *   - Gruppen als geschachtelte `subgraph cluster_…`
 *   - Gleichsetzungen/Zeitgleichheiten als ungerichtete, gestrichelte Kanten
 *     mit constraint=false (sie sollen die Ebenen nicht verziehen)
 *   - Perioden zusätzlich als Kommentar-Legende (Bänder kennt DOT nicht)
 */

import type { Group, ProjectSnapshot } from '../../../state/types/domain';
import { i18n } from '../../../i18n';

const q = (s: string | undefined | null) => `"${String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;

function tint(hex: string | undefined, amount = 0.65): string | undefined {
    if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return undefined;
    const n = parseInt(hex.slice(1), 16);
    const mix = (c: number) => Math.round(c + (255 - c) * amount);
    return '#' + [mix((n >> 16) & 255), mix((n >> 8) & 255), mix(n & 255)].map(c => c.toString(16).padStart(2, '0')).join('');
}

export function snapshotToDot(project: ProjectSnapshot): string {
    const suById = new Map(project.sus.map(s => [s.id, s]));
    const periodOfSu = new Map<string, { name: string; color: string }>();
    for (const p of project.periods) for (const m of p.members) if (!periodOfSu.has(m)) periodOfSu.set(m, p);

    const groupById = new Map(project.groups.map(g => [g.id, g]));
    const isSubgroup = new Set<string>();
    for (const g of project.groups) for (const s of g.subgroupIds ?? []) isSubgroup.add(s);
    const inGroup = new Set<string>();
    for (const g of project.groups) for (const m of g.members) inGroup.add(m);

    const out: string[] = [];
    out.push(`digraph ${q(project.name)} {`);
    out.push('  rankdir=TB;');
    out.push('  node [shape=box, style=filled, fillcolor=white, fontname="Helvetica", fontsize=10];');
    out.push('  edge [arrowsize=0.7];');
    if (project.periods.length > 0) {
        out.push(`  // ${i18n.t('export:dot.periodsComment')}`);
        for (const p of project.periods) out.push(`  //   ${p.name} ${p.color} (${i18n.t('export:dot.suCount', { count: p.members.length })})`);
    }

    const nodeLine = (id: string, indent: string): string => {
        const su = suById.get(id)!;
        const attrs = [`label=${q(su.name)}`];
        if ((su.type ?? '').toLowerCase() === 'interface') attrs.push('shape=ellipse');
        const p = periodOfSu.get(id);
        const fill = tint(p?.color);
        if (fill) attrs.push(`fillcolor="${fill}"`);
        if (su.type) attrs.push(`tooltip=${q(su.subtype ? `${su.type} / ${su.subtype}` : su.type)}`);
        return `${indent}${q(id)} [${attrs.join(', ')}];`;
    };

    let clusterNo = 0;
    const groupBlock = (g: Group, indent: string, seen: Set<string>): void => {
        if (seen.has(g.id)) return;
        seen.add(g.id);
        out.push(`${indent}subgraph cluster_${clusterNo++} {`);
        out.push(`${indent}  label=${q(g.name)};`);
        if (/^#[0-9a-fA-F]{6}$/.test(g.color)) {
            out.push(`${indent}  color="${g.color}"; fontcolor="${g.color}";`);
        }
        out.push(`${indent}  style=rounded;`);
        for (const m of g.members) if (suById.has(m)) out.push(nodeLine(m, `${indent}  `));
        for (const sid of g.subgroupIds ?? []) {
            const sub = groupById.get(sid);
            if (sub) groupBlock(sub, `${indent}  `, seen);
        }
        out.push(`${indent}}`);
    };
    const seen = new Set<string>();
    for (const g of project.groups) if (!isSubgroup.has(g.id)) groupBlock(g, '  ', seen);
    for (const s of project.sus) if (!inGroup.has(s.id)) out.push(nodeLine(s.id, '  '));

    for (const e of project.edges) {
        if (!suById.has(e.from) || !suById.has(e.to)) continue;
        out.push(`  ${q(e.from)} -> ${q(e.to)};`);
    }
    for (const p of project.sameAs ?? []) {
        if (!suById.has(p.a) || !suById.has(p.b)) continue;
        out.push(`  ${q(p.a)} -> ${q(p.b)} [dir=none, style=dashed, color="#8e44ad", constraint=false, label="="];`);
    }
    for (const p of project.contemporary ?? []) {
        if (!suById.has(p.a) || !suById.has(p.b)) continue;
        out.push(`  ${q(p.a)} -> ${q(p.b)} [dir=none, style=dashed, color="#2980b9", constraint=false];`);
    }
    out.push('}');
    return out.join('\n') + '\n';
}
