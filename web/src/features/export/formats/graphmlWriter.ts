/**
 * GraphML-Export (yEd-Dialekt), 2026-09-05 aus `scripts/export-graphml.mts`
 * in den App-Code geholt — dieselbe Struktur, als reine Funktion:
 *
 *   - SUs als Knoten (Form nach SU-Typ: Interface = Ellipse, sonst
 *     Rechteck), Füllfarbe = Farbe der zugewiesenen Periode/Phase
 *   - Relationen als gerichtete Kanten (Quelle = jünger, oben)
 *   - Gruppen als verschachtelte yEd-GRUPPENKNOTEN
 *   - Perioden/Phasen als Eigenschaften (yEd: Properties Mapper)
 *   - Gleichsetzungen und Zeitgleich-Paare als gestrichelte, ungerichtete Kanten
 *   - optional Koordinaten aus einem `HarrisLayout` (Layout-Knoten tragen bei
 *     Gleichsetzungen die Repräsentanten-Id; die übrigen Klassen-Mitglieder
 *     bekommen dieselbe Position)
 *
 * Nicht übertragen: Perioden-BÄNDER als Rahmen (yEd kennt nur EINE
 * Verschachtelung, die ist von den Gruppen belegt).
 */

import type { Group, Period, ProjectSnapshot, SU } from '../../../state/types/domain';
import { buildSameAsRep } from '../../../state/utils/sameAs';
import type { HarrisLayout } from '../../graph/layout/types';
import { i18n } from '../../../i18n';

const XML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const esc = (s: string | undefined | null) => String(s ?? '').replace(/[&<>"']/g, c => XML_ESC[c]);

/** yEd färbt hell; die Domänen-Farben sind kräftig → auf ~35 % Deckung aufhellen. */
function tint(hex: string | undefined, fallback = '#FFFFFF'): string {
    if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return fallback;
    const n = parseInt(hex.slice(1), 16);
    const mix = (c: number) => Math.round(c + (255 - c) * 0.65);
    const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
    return '#' + [r, g, b].map(c => c.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function snapshotToGraphML(project: ProjectSnapshot, layout?: HarrisLayout | null): string {
    // ── Koordinaten (optional) ───────────────────────────────────────────
    const pos = new Map<string, { x: number; y: number; w: number; h: number }>();
    const groupPos = new Map<string, { x: number; y: number; w: number; h: number }>();
    if (layout) {
        const rep = buildSameAsRep(project.sameAs ?? [], project.sus.map(s => s.id));
        const byLayoutId = new Map(layout.nodes.map(n => [n.id, n]));
        for (const s of project.sus) {
            const n = byLayoutId.get(rep.get(s.id) ?? s.id);
            if (n) pos.set(s.id, { x: n.x, y: n.y, w: n.width, h: n.height });
        }
        // Gruppen-Rahmen: yEd passt Gruppenknoten selbst an (ProxyAutoBounds),
        // yFiles zeigt die geschriebene Geometrie — also die echte mitgeben.
        for (const g of layout.groups) {
            const id = g.id.split('@@')[0];
            const prev = groupPos.get(id);
            if (!prev) { groupPos.set(id, { x: g.x, y: g.y, w: g.width, h: g.height }); continue; }
            const x1 = Math.min(prev.x, g.x), y1 = Math.min(prev.y, g.y);
            const x2 = Math.max(prev.x + prev.w, g.x + g.width), y2 = Math.max(prev.y + prev.h, g.y + g.height);
            groupPos.set(id, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
        }
    }

    // ── Perioden-Baum ────────────────────────────────────────────────────
    const periodById = new Map(project.periods.map(p => [p.id, p]));
    const parentOfPeriod = new Map<string, string>();
    for (const p of project.periods) for (const sub of p.subPeriodIds ?? []) parentOfPeriod.set(sub, p.id);
    const periodPath = (id: string): string => {
        const names: string[] = [];
        let cur: string | undefined = id;
        const seen = new Set<string>();
        while (cur && !seen.has(cur)) {
            seen.add(cur);
            names.unshift(periodById.get(cur)?.name ?? cur);
            cur = parentOfPeriod.get(cur);
        }
        return names.join(' / ');
    };
    const periodOfSu = new Map<string, Period>();
    for (const p of project.periods) for (const m of p.members) if (!periodOfSu.has(m)) periodOfSu.set(m, p);

    // ── Gruppen-Baum ─────────────────────────────────────────────────────
    const groupById = new Map(project.groups.map(g => [g.id, g]));
    const isSubgroup = new Set<string>();
    for (const g of project.groups) for (const s of g.subgroupIds ?? []) isSubgroup.add(s);
    const rootGroups = project.groups.filter(g => !isSubgroup.has(g.id));
    const suById = new Map(project.sus.map(s => [s.id, s]));
    const groupOfSu = new Map<string, Group>();
    for (const g of project.groups) for (const m of g.members) if (suById.has(m) && !groupOfSu.has(m)) groupOfSu.set(m, g);

    const out: string[] = [];
    out.push('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
    out.push(
        '<graphml xmlns="http://graphml.graphdrawing.org/xmlns" '
        + 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        + 'xmlns:y="http://www.yworks.com/xml/graphml" '
        + 'xmlns:yed="http://www.yworks.com/xml/yed/3" '
        + 'xsi:schemaLocation="http://graphml.graphdrawing.org/xmlns http://www.yworks.com/xml/schema/graphml/1.1/ygraphml.xsd">',
    );
    out.push('<key for="node" id="d6" yfiles.type="nodegraphics"/>');
    out.push('<key for="edge" id="d10" yfiles.type="edgegraphics"/>');
    out.push('<key for="graphml" id="d7" yfiles.type="resources"/>');
    // Eigenschafts-Namen (yEd: Properties Mapper) in der Sprache der Oberfläche.
    out.push(`<key for="node" id="p_name" attr.name="${esc(i18n.t('common:su'))}" attr.type="string"/>`);
    out.push(`<key for="node" id="p_type" attr.name="${esc(i18n.t('common:type'))}" attr.type="string"/>`);
    out.push(`<key for="node" id="p_subtype" attr.name="${esc(i18n.t('common:subtype'))}" attr.type="string"/>`);
    out.push(`<key for="node" id="p_period" attr.name="${esc(i18n.t('common:period'))}" attr.type="string"/>`);
    out.push(`<key for="node" id="p_group" attr.name="${esc(i18n.t('common:group'))}" attr.type="string"/>`);
    out.push(`<key for="edge" id="p_kind" attr.name="${esc(i18n.t('export:graphml.kind'))}" attr.type="string"/>`);
    out.push('<graph edgedefault="directed" id="G">');

    const nodeXml = (su: SU, indent: string): string => {
        const p = periodOfSu.get(su.id);
        const g = groupOfSu.get(su.id);
        const geo = pos.get(su.id);
        const w = geo?.w ?? 88, h = geo?.h ?? 40, x = geo?.x ?? 0, y = geo?.y ?? 0;
        const shape = (su.type ?? '').toLowerCase() === 'interface' ? 'ellipse' : 'rectangle';
        return (
            `${indent}<node id="n_${esc(su.id)}">\n`
            + `${indent}  <data key="p_name">${esc(su.name)}</data>\n`
            + `${indent}  <data key="p_type">${esc(su.type)}</data>\n`
            + `${indent}  <data key="p_subtype">${esc(su.subtype)}</data>\n`
            + `${indent}  <data key="p_period">${esc(p ? periodPath(p.id) : '')}</data>\n`
            + `${indent}  <data key="p_group">${esc(g?.name)}</data>\n`
            + `${indent}  <data key="d6">\n`
            + `${indent}    <y:ShapeNode>\n`
            + `${indent}      <y:Geometry height="${h}" width="${w}" x="${x}" y="${y}"/>\n`
            + `${indent}      <y:Fill color="${tint(p?.color)}" transparent="false"/>\n`
            + `${indent}      <y:BorderStyle color="#333333" type="line" width="1.0"/>\n`
            + `${indent}      <y:NodeLabel alignment="center" autoSizePolicy="content" fontFamily="Dialog" fontSize="12" `
            + 'hasBackgroundColor="false" hasLineColor="false" horizontalTextPosition="center" verticalTextPosition="bottom" '
            + `modelName="internal" modelPosition="c" textColor="#000000" visible="true">${esc(su.name)}</y:NodeLabel>\n`
            + `${indent}      <y:Shape type="${shape}"/>\n`
            + `${indent}    </y:ShapeNode>\n`
            + `${indent}  </data>\n`
            + `${indent}</node>`
        );
    };

    const groupRealizer = (g: Group, closed: boolean, indent: string): string => {
        const border = /^#[0-9a-fA-F]{6}$/.test(g.color ?? '') ? g.color : '#666666';
        const geo = groupPos.get(g.id) ?? { x: 0, y: 0, w: 140, h: 80 };
        return (
            `${indent}<y:GroupNode>\n`
            + `${indent}  <y:Geometry height="${geo.h}" width="${geo.w}" x="${geo.x}" y="${geo.y}"/>\n`
            + `${indent}  <y:Fill color="${tint(g.color, '#F5F5F5')}" transparent="false"/>\n`
            + `${indent}  <y:BorderStyle color="${border}" type="dashed" width="1.0"/>\n`
            + `${indent}  <y:NodeLabel alignment="right" autoSizePolicy="node_width" backgroundColor="#EBEBEB" `
            + 'fontFamily="Dialog" fontSize="13" hasLineColor="false" modelName="internal" modelPosition="t" '
            + `textColor="#000000" visible="true">${esc(g.name)}</y:NodeLabel>\n`
            + `${indent}  <y:Shape type="roundrectangle"/>\n`
            + `${indent}  <y:State closed="${closed}" closedHeight="80" closedWidth="140" innerGraphDisplayEnabled="false"/>\n`
            + `${indent}  <y:Insets bottom="15" bottomF="15.0" left="15" leftF="15.0" right="15" rightF="15.0" top="15" topF="15.0"/>\n`
            + `${indent}  <y:BorderInsets bottom="0" bottomF="0.0" left="0" leftF="0.0" right="0" rightF="0.0" top="0" topF="0.0"/>\n`
            + `${indent}</y:GroupNode>`
        );
    };

    const groupXml = (g: Group, indent: string, seen: Set<string>): string => {
        if (seen.has(g.id)) return '';
        seen.add(g.id);
        const parts: string[] = [];
        parts.push(`${indent}<node id="g_${esc(g.id)}" yfiles.foldertype="group">`);
        parts.push(`${indent}  <data key="d6">`);
        parts.push(`${indent}    <y:ProxyAutoBoundsNode>`);
        parts.push(`${indent}      <y:Realizers active="0">`);
        parts.push(groupRealizer(g, false, `${indent}        `));
        parts.push(groupRealizer(g, true, `${indent}        `));
        parts.push(`${indent}      </y:Realizers>`);
        parts.push(`${indent}    </y:ProxyAutoBoundsNode>`);
        parts.push(`${indent}  </data>`);
        parts.push(`${indent}  <graph edgedefault="directed" id="g_${esc(g.id)}:">`);
        for (const m of g.members) {
            const su = suById.get(m);
            if (su && groupOfSu.get(m) === g) parts.push(nodeXml(su, `${indent}    `));
        }
        for (const sid of g.subgroupIds ?? []) {
            const sub = groupById.get(sid);
            if (sub) parts.push(groupXml(sub, `${indent}    `, seen));
        }
        parts.push(`${indent}  </graph>`);
        parts.push(`${indent}</node>`);
        return parts.join('\n');
    };

    const seen = new Set<string>();
    for (const g of rootGroups) out.push(groupXml(g, '  ', seen));
    for (const su of project.sus) if (!groupOfSu.has(su.id)) out.push(nodeXml(su, '  '));

    let edgeNo = 0;
    const edgeXml = (from: string, to: string, kind: 'relation' | 'sameAs' | 'contemporary'): string => {
        const dashed = kind !== 'relation';
        const color = kind === 'sameAs' ? '#8e44ad' : kind === 'contemporary' ? '#2980b9' : '#000000';
        return (
            `  <edge id="e${edgeNo++}" source="n_${esc(from)}" target="n_${esc(to)}">\n`
            + `    <data key="p_kind">${kind}</data>\n`
            + '    <data key="d10">\n'
            + '      <y:PolyLineEdge>\n'
            + `        <y:LineStyle color="${color}" type="${dashed ? 'dashed' : 'line'}" width="1.0"/>\n`
            + `        <y:Arrows source="none" target="${dashed ? 'none' : 'standard'}"/>\n`
            + '        <y:BendStyle smoothed="false"/>\n'
            + '      </y:PolyLineEdge>\n'
            + '    </data>\n'
            + '  </edge>'
        );
    };
    for (const e of project.edges) if (suById.has(e.from) && suById.has(e.to)) out.push(edgeXml(e.from, e.to, 'relation'));
    for (const p of project.sameAs ?? []) if (suById.has(p.a) && suById.has(p.b)) out.push(edgeXml(p.a, p.b, 'sameAs'));
    for (const p of project.contemporary ?? []) if (suById.has(p.a) && suById.has(p.b)) out.push(edgeXml(p.a, p.b, 'contemporary'));

    out.push('</graph>');
    out.push('<data key="d7"><y:Resources/></data>');
    out.push('</graphml>');
    return out.join('\n');
}
