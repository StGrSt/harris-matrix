/**
 * PRÄSENTATIONS-HTML (2026-10-13, zum Vorzeigen von Ergebnissen).
 * Eine eigenständige HTML-Datei: Kopf, Graph mit Kontextmenü
 * je Knoten (liegt über / liegt unter / Periode / Phase / Subphase / ist
 * ident / ist zeitgleich), Datenänderungen (implizite Datierungen, nicht
 * dargestellte redundante Relationen) und Auszüge aus der Analyse
 * (Breitenprofil, Leithorizont-Kandidaten, chronologische Flaschenhälse).
 *
 * NUR DARSTELLEND — und ohne Rückschluss auf das Layout-Verfahren: kein
 * Engine-Name, keine Parameter, Kennzahlen, Prüfberichte oder Lauf-Daten;
 * vom Layout geht allein das fertige Bild (`layoutToSvg`) und die Lage der
 * Knoten (für die Klickflächen) hinein. Rein, ohne DOM.
 */

import type { ID, ImportLogEntry, Period, ProjectSnapshot } from '../../../state/types/domain';
import { edgeDrawItems, type CrossingRender } from '../../graph/layout/edgePath';
import type { EdgeStroke, RoutedEdge } from '../../graph/layout/types';
import { analyzeGraph } from '../../../state/utils/graphAnalysis';
import { computeRedundantEdgeIds } from '../../../state/utils/graphValidation';
import { buildPeriodChronology } from '../../../state/utils/periodTree';
import { computePeriodBounds, intrinsicPeriodBounds } from '../../../state/utils/periodValidation';
import { collapseSameAs } from '../../../state/utils/sameAs';
import type { HarrisLayout } from '../../graph/layout/types';
import { getLanguage, getLocale, i18n } from '../../../i18n';

/**
 * AUSWAHL DES INHALTS (2026-11-12): eine Auswahl der Abschnitte der
 * Präsentation und eine zweite für die Zeilen des Kontextmenüs am Knoten
 * (dort vor allem Typ und Subtyp). Der Graph
 * selbst ist immer drin; die übrigen Abschnitte und jede Zeile des Knoten-
 * Menüs sind schaltbar.
 */
export const PRESENTATION_SECTIONS = ['facts', 'changes', 'importLog', 'width', 'marker', 'bottleneck'] as const;
export type PresentationSection = typeof PRESENTATION_SECTIONS[number];
export const PRESENTATION_MENU_FIELDS = [
    'type', 'subtype', 'below', 'above', 'period', 'phase', 'subphase', 'group', 'ident', 'contemporary', 'implicit',
] as const;
export type PresentationMenuField = typeof PRESENTATION_MENU_FIELDS[number];

export interface PresentationOptions {
    sections: Record<PresentationSection, boolean>;
    menu: Record<PresentationMenuField, boolean>;
}

export const DEFAULT_PRESENTATION_OPTIONS: PresentationOptions = {
    sections: Object.fromEntries(PRESENTATION_SECTIONS.map(k => [k, true])) as Record<PresentationSection, boolean>,
    menu: Object.fromEntries(PRESENTATION_MENU_FIELDS.map(k => [k, true])) as Record<PresentationMenuField, boolean>,
};

/** Gespeicherte (ungeprüfte) Auswahl auf die bekannten Schlüssel bringen; Fehlendes = an. */
export function sanitizePresentationOptions(raw: unknown): PresentationOptions {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const pick = <K extends string>(keys: readonly K[], src: unknown): Record<K, boolean> => {
        const o = (src && typeof src === 'object' ? src : {}) as Record<string, unknown>;
        return Object.fromEntries(keys.map(k => [k, o[k] !== false])) as Record<K, boolean>;
    };
    return { sections: pick(PRESENTATION_SECTIONS, r.sections), menu: pick(PRESENTATION_MENU_FIELDS, r.menu) };
}

export interface PresentationInput {
    /** Validierter (Teil-)Snapshot, aus dem das Layout gerechnet wurde. */
    snapshot: ProjectSnapshot;
    layout: HarrisLayout;
    /** Fertiges Bild aus `layoutToSvg` samt Ursprung (Welt-Koordinaten). */
    image: { svg: string; x: number; y: number; width: number; height: number };
    /** Auswahl-Beschreibung für den Kopf („Gesamter Graph", „Gruppen: …"). */
    selectionLabel: string;
    exportedAt: Date;
    /** Perioden-Bänder sind im Bild gezeichnet (Zähler „Perioden / Phasen" nur dann). */
    periodsShown: boolean;
    /** Kreuzungs-Darstellung des Bildes — die Kanten-Hervorhebung zeichnet gleich. */
    crossingStyle: 'ARCS' | 'GAPS' | 'NONE';
    /**
     * Import-Protokoll des Projekts (2026-10-21): was beim Einlesen verworfen
     * oder geändert wurde. Fehlt/leer = nichts protokolliert.
     */
    importLog?: readonly ImportLogEntry[];
    /** Abschnitte und Knoten-Menü (fehlt = alles). */
    options?: PresentationOptions;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const byName = (a: string, b: string) => a.localeCompare(b, 'de', { numeric: true });

interface NodeInfo {
    name: string;
    /** Typ / Subtyp der Einheit (gleichgesetzte SUs teilen ihn; 2026-11-12). */
    type: string;
    subtype: string;
    above: string[];
    below: string[];
    /** Datierungs-Pfad mit Ebene (Beschriftung im Skript aus `D.L`). */
    dating: { level: 'period' | 'phase' | 'subphase'; name: string }[];
    /** true = nicht zugewiesen, aber durch die Relationen eindeutig. */
    implicit: boolean;
    ident: string[];
    contemporary: string[];
    /** Gruppen-Pfade („Haus 1 › Raum A"), voller Name, je Mitglied der Einheit. */
    groups: string[];
}

export function buildPresentationHtml(input: PresentationInput): string {
    // Die Präsentation folgt der Sprache der Oberfläche (Texte, Datum, `lang`).
    const T = (key: string, opts?: Record<string, unknown>): string =>
        i18n.t(`export:presentation.${key}` as 'export:presentation.title', opts);
    const { snapshot: s, layout, image } = input;
    const opt = input.options ?? DEFAULT_PRESENTATION_OPTIONS;
    const on = (k: PresentationSection) => opt.sections[k];
    const sameAs = s.sameAs ?? [];
    const contemporaryRaw = s.contemporary ?? [];
    const collapsed = collapseSameAs(s.sus, s.edges, s.groups, s.periods, sameAs);
    const rep = (id: ID) => collapsed.rep.get(id) ?? id;
    const suById = new Map(s.sus.map(x => [x.id, x]));
    const unitName = new Map(collapsed.sus.map(x => [x.id, x.name]));
    for (const n of layout.nodes) unitName.set(n.id, n.name);
    const nameOfUnit = (id: ID) => unitName.get(rep(id)) ?? suById.get(id)?.name ?? id;
    const membersOf = new Map<ID, ID[]>();
    for (const su of s.sus) {
        const r = rep(su.id);
        const l = membersOf.get(r);
        if (l) l.push(su.id); else membersOf.set(r, [su.id]);
    }

    // ── Datierung: Pfad je Periode, implizite Datierung über die Schranken ──
    const chrono = buildPeriodChronology(s.periods, s.periods.map(p => p.id));
    const periodById = new Map(s.periods.map(p => [p.id, p]));
    const depthOf = new Map(chrono.flat.map(n => [n.id, n.depth]));
    const pathOf = (pid: ID): NodeInfo['dating'] => {
        const chain: Period[] = [];
        for (let c: ID | undefined = pid; c !== undefined && chain.length < 20; c = chrono.parentOf.get(c)) {
            const p = periodById.get(c);
            if (p) chain.unshift(p);
        }
        return chain.map(p => {
            const d = depthOf.get(p.id) ?? 0;
            return { level: d === 0 ? 'period' : d === 1 ? 'phase' : 'subphase', name: p.name + (p.undated ? T('nonDating') : '') };
        });
    };
    const suToPeriod = new Map<ID, ID>();
    for (const p of s.periods) for (const m of p.members) if (!suToPeriod.has(m)) suToPeriod.set(m, p.id);
    const bounds = computePeriodBounds(chrono, new Map([...suToPeriod].filter(([, pid]) => chrono.span.has(pid))),
        s.edges, intrinsicPeriodBounds(s.sus, chrono));
    const last = chrono.slots.length - 1;
    /** Tiefster Knoten, dessen Spanne den erlaubten Bereich ganz enthält. */
    const implicitPeriodOf = (suId: ID): ID | undefined => {
        const b = bounds.get(suId);
        if (!b || last < 0 || (b.younger === null && b.older === null)) return undefined;
        const lo = b.younger ?? 0, hi = b.older ?? last;
        if (lo > hi) return undefined;
        let best: ID | undefined;
        let bestDepth = -1;
        for (const n of chrono.flat) {
            const sp = chrono.span.get(n.id);
            if (sp && sp.lo <= lo && sp.hi >= hi && n.depth > bestDepth) { best = n.id; bestDepth = n.depth; }
        }
        return best;
    };

    // ── Knoten-Infos (je gezeichnetem Knoten = Einheit) ──────────────────
    const above = new Map<ID, Set<ID>>(); // Einheit → Einheiten, über denen sie liegt
    const below = new Map<ID, Set<ID>>();
    for (const e of s.edges) {
        const a = rep(e.from), b = rep(e.to);
        if (a === b) continue;
        (above.get(a) ?? above.set(a, new Set()).get(a)!).add(b);
        (below.get(b) ?? below.set(b, new Set()).get(b)!).add(a);
    }
    // Zeitgleich-KLASSEN transitiv (Union-Find über die Einheiten): A~B, B~C
    // ⇒ A~C, auch wenn die Datei nicht alle Paare trägt (2026-10-13;
    // sonst fehlten an manchen Knoten Zeitgleiche).
    const zParent = new Map<ID, ID>();
    const zFind = (x: ID): ID => {
        let r = x;
        while (zParent.has(r) && zParent.get(r) !== r) r = zParent.get(r)!;
        let c = x;
        while (c !== r) { const nx = zParent.get(c)!; zParent.set(c, r); c = nx; }
        return r;
    };
    for (const p of contemporaryRaw) {
        const a = zFind(rep(p.a)), b = zFind(rep(p.b));
        if (!zParent.has(a)) zParent.set(a, a);
        if (a !== b) zParent.set(b, a);
    }
    const zClass = new Map<ID, ID[]>();
    for (const x of zParent.keys()) {
        const r = zFind(x);
        const l = zClass.get(r);
        if (l) l.push(x); else zClass.set(r, [x]);
    }
    const contemp = new Map<ID, Set<ID>>();
    for (const members of zClass.values()) {
        for (const m of members) contemp.set(m, new Set(members.filter(o => o !== m)));
    }
    // Gruppen: Pfad über die Untergruppen-Beziehung, voller Name (2026-10-13).
    const groupById = new Map(s.groups.map(g => [g.id, g]));
    const groupParent = new Map<ID, ID>();
    for (const g of s.groups) for (const c of g.subgroupIds ?? []) if (!groupParent.has(c)) groupParent.set(c, g.id);
    const groupPath = (gid: ID): string => {
        const names: string[] = [];
        const seen = new Set<ID>();
        for (let c: ID | undefined = gid; c !== undefined && !seen.has(c); c = groupParent.get(c)) {
            seen.add(c);
            const g = groupById.get(c);
            if (g) names.unshift(g.fullName ?? g.name);
        }
        return names.join(' › ');
    };
    const implicitList: { su: string; path: string }[] = [];
    const infos: NodeInfo[] = layout.nodes.map(n => {
        const members = membersOf.get(n.id) ?? [n.id];
        const assigned = members.map(m => suToPeriod.get(m)).find(x => x !== undefined);
        let dating: NodeInfo['dating'] = [];
        let implicit = false;
        if (assigned) dating = pathOf(assigned);
        else {
            const imp = members.map(implicitPeriodOf).find(x => x !== undefined);
            if (imp) {
                dating = pathOf(imp);
                implicit = true;
                implicitList.push({ su: n.name, path: dating.map(d => d.name).join(' › ') });
            }
        }
        const names = (set: Set<ID> | undefined) => [...(set ?? [])].map(nameOfUnit).sort(byName);
        // 'other' = Altwert „ohne Typ".
        const typed = members.map(m => suById.get(m)).find(x => x?.type && x.type !== 'other');
        return {
            name: n.name,
            type: typed?.type ?? '',
            subtype: typed?.subtype ?? '',
            above: names(above.get(n.id)),
            below: names(below.get(n.id)),
            dating,
            implicit,
            ident: members.length > 1 ? members.map(m => suById.get(m)?.name ?? m).sort(byName) : [],
            contemporary: names(contemp.get(n.id)),
            groups: [...new Set(s.groups.filter(g => g.members.some(m => members.includes(m))).map(g => groupPath(g.id)))].sort(byName),
        };
    });

    // ── Redundante Relationen (in den Daten, nicht gezeichnet) ───────────
    const redundantIds = computeRedundantEdgeIds(collapsed.edges);
    const redundant = collapsed.edges
        .filter(e => redundantIds.has(e.id) && e.from !== e.to)
        .map(e => `${nameOfUnit(e.from)} → ${nameOfUnit(e.to)}`)
        .sort(byName);

    // ── Analyse ──────────────────────────────────────────────────────────
    const analysis = analyzeGraph(
        collapsed.sus.map(x => x.id), collapsed.edges, redundantIds,
        contemporaryRaw.map(p => ({ ...p, a: rep(p.a), b: rep(p.b) })),
    );

    // ── Bild + Klickflächen ──────────────────────────────────────────────
    const svgBody = image.svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/<\/svg>\s*$/, '');
    const hits = layout.nodes.map((n, i) =>
        `<rect class="hit" data-i="${i}" x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}"/>`).join('');
    const svg = `${svgBody}<g id="sel"></g><g id="hits">${hits}</g></svg>`
        .replace(/^<svg /, '<svg id="graph" ');

    // ── Kanten-Hervorhebung je Knoten (2026-10-21, wie im Graph-Screen) ──
    // Dieselbe Zeichnung wie dort: `edgeDrawItems` mit den Kanten des Knotens,
    // Engine-Striche auf die benutzten Teilstücke beschnitten. Je Knoten nur
    // die Striche seiner Kanten übergeben — sonst liefe jeder Aufruf über alle.
    const crossing: CrossingRender = input.crossingStyle === 'ARCS' ? 'arc' : input.crossingStyle === 'GAPS' ? 'gap' : 'none';
    const edgesOfNode = new Map<ID, RoutedEdge[]>();
    for (const e of layout.edges) {
        for (const end of e.fromId === e.toId ? [e.fromId] : [e.fromId, e.toId]) {
            const l = edgesOfNode.get(end);
            if (l) l.push(e); else edgesOfNode.set(end, [e]);
        }
    }
    const strokesOfEdge = new Map<string, EdgeStroke[]>();
    for (const st of layout.strokes ?? []) {
        for (const id of st.edgeIds) {
            const l = strokesOfEdge.get(id);
            if (l) l.push(st); else strokesOfEdge.set(id, [st]);
        }
    }
    const highlight = layout.nodes.map(n => {
        const own = edgesOfNode.get(n.id) ?? [];
        if (own.length === 0) return '';
        const ids = new Set(own.map(e => e.id));
        const strokes = layout.strokes ? [...new Set(own.flatMap(e => strokesOfEdge.get(e.id) ?? []))] : undefined;
        return edgeDrawItems({ nodes: layout.nodes, edges: own, strokes }, id => ids.has(id), crossing, false)
            .map(it => it.d).join(' ');
    });

    // ── Import-Protokoll (2026-10-21) ─────────────────────────────────────
    const fmtTime = (iso: string) => new Date(iso).toLocaleString(getLocale(), {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    const importLog = input.importLog ?? [];
    const importLogHtml = importLog.length === 0
        ? `<p class="mut">${esc(T('importLogNone'))}</p>`
        : importLog.map(entry => {
            const items = entry.items.map(it => {
                const details = it.details && it.details.length > 0
                    ? `<details><summary>${esc(T('importLogDetails', { count: it.details.length }))}</summary><ul>${it.details.map(d => `<li>${esc(d)}</li>`).join('')}</ul></details>`
                    : '';
                return `<li><span class="tag ${it.resolution}">${esc(T(`importLogResolution.${it.resolution}`))}</span> ${esc(it.message)}${details}</li>`;
            }).join('');
            const head = [fmtTime(entry.at), T(`importLogKind.${entry.kind}`), entry.source].filter(Boolean).map(esc).join(' · ');
            return `<div class="log"><h3>${head}</h3><ul class="logitems">${items}</ul></div>`;
        }).join('');

    const nodeCount = layout.nodes.length;
    const date = input.exportedAt.toLocaleDateString(getLocale(), { day: '2-digit', month: 'long', year: 'numeric' });
    // Nur, was im Bild ein Band hat (2026-10-21; nicht dargestellte Perioden/Phasen,
    // z. B. undatierbar, zählen nicht mit):
    // nicht datierende und leere Einträge bekommen von der Engine kein Band;
    // sind die Bänder im Export ausgeschaltet, zählt nichts.
    const shownPeriodIds = new Set<ID>();
    if (input.periodsShown) {
        for (const b of layout.periodBands) {
            if (b.kind !== 'period') continue;
            for (const id of [b.id, ...(b.linkIds ?? [])]) if (periodById.has(id)) shownPeriodIds.add(id);
        }
    }
    const periodCount = shownPeriodIds.size;
    const data = JSON.stringify({
        nodes: infos,
        boxes: layout.nodes.map(n => [n.x, n.y, n.width, n.height]),
        hl: highlight,
        view: [image.x, image.y, image.width, image.height],
        M: opt.menu,
        L: {
            type: T('menu.type'), subtype: T('menu.subtype'),
            below: T('menu.below'), above: T('menu.above'),
            period: T('menu.period'), phase: T('menu.phase'), subphase: T('menu.subphase'),
            group: T('menu.group'), ident: T('menu.ident'), contemporary: T('menu.contemporary'),
            implicit: T('menu.implicit'),
            findNone: T('searchNone'), findMany: T('searchMany'),
        },
    }).replace(/</g, '\\u003c');

    const table = (head: string[], rows: string[][], alignRight: number[] = []) =>
        `<table><thead><tr>${head.map((h, i) => `<th${alignRight.includes(i) ? ' class="r"' : ''}>${esc(h)}</th>`).join('')}</tr></thead>`
        + `<tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td${alignRight.includes(i) ? ' class="r"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

    const widthChart = (() => {
        const p = analysis.widthProfile;
        const rowH = 14, labelW = 46, width = 600, max = Math.max(1, ...p), barMax = width - labelW - 40;
        const height = p.length * rowH + 4;
        const rows = p.map((c, lvl) => {
            const w = Math.max(c > 0 ? 2 : 0, (c / max) * barMax);
            const y = lvl * rowH + 2;
            const lbl = lvl % 5 === 0 || lvl === p.length - 1
                ? `<text x="${labelW - 6}" y="${y + rowH - 5}" text-anchor="end" class="mut">${lvl}</text>` : '';
            const cnt = c > 0 ? `<text x="${labelW + w + 4}" y="${y + rowH - 5}" class="mut">${c}</text>` : '';
            return `${lbl}<rect x="${labelW}" y="${y}" width="${w}" height="${rowH - 4}" rx="2" class="bar"><title>${esc(T('levelTooltip', { level: lvl, count: c }))}</title></rect>${cnt}`;
        }).join('');
        return `<svg class="chart" viewBox="0 0 ${width} ${height}">${rows}<line x1="${labelW}" y1="0" x2="${labelW}" y2="${height}" class="axis"/></svg>`;
    })();

    const leit = analysis.topDegree.length === 0
        ? `<p class="mut">${esc(T('noMarkerHorizon'))}</p>`
        : table([T('colSu'), T('colYounger'), T('colOlder'), T('colTotal')],
            analysis.topDegree.map(d => [esc(nameOfUnit(d.id)), String(d.younger), String(d.older), String(d.total)]), [1, 2, 3]);
    const bottle = analysis.betweenness === null || analysis.topBetweenness.length === 0
        ? `<p class="mut">${esc(T('notAvailable'))}</p>`
        : table([T('colSu'), T('colCentrality'), T('colSeparates')],
            analysis.topBetweenness.map(b => [
                esc(nameOfUnit(b.id)),
                `<span class="meter"><span style="width:${Math.round(b.score * 100)}%"></span></span> ${Math.round(b.score * 100)} %`,
                b.ancestors !== undefined && b.descendants !== undefined ? `${b.ancestors} ↔ ${b.descendants}` : '—',
            ]), [2]);
    const list = (items: string[]) => items.length === 0
        ? `<p class="mut">${esc(T('none'))}</p>`
        : `<ul class="cols">${items.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;

    return `<!doctype html>
<html lang="${getLanguage()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(s.name)} — ${esc(T('title'))}</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--text:#1f2328;--mut:#6b7280;--line:#e5e7eb;--acc:#4c6ef5}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{padding:28px 32px 20px;background:var(--card);border-bottom:1px solid var(--line)}
header h1{margin:0 0 4px;font-size:24px}header p{margin:0;color:var(--mut)}
.facts{display:flex;gap:28px;margin-top:14px;flex-wrap:wrap}.facts b{display:block;font-size:20px}.facts span{color:var(--mut);font-size:12px}
main{max-width:1200px;margin:0 auto;padding:24px 16px 48px}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin-bottom:18px}
section h2{margin:0 0 6px;font-size:17px}section .lead{margin:0 0 12px;color:var(--mut);font-size:13px}
#stage{position:relative;height:72vh;min-height:420px;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:#fff;cursor:grab}
#stage.drag{cursor:grabbing}#graph{width:100%;height:100%;display:block;user-select:none}
.hit{fill:transparent;cursor:pointer}.selbox{fill:none;stroke:var(--acc);stroke-width:2.5}
.hl{fill:none;stroke:var(--acc);stroke-width:2.5;stroke-linecap:square;stroke-linejoin:miter}
.log{margin:0 0 14px}.log h3{margin:0 0 6px;font-size:14px}.logitems{margin:0;padding-left:18px}.logitems li{margin:0 0 6px}
.logitems details{margin:2px 0 0;font-size:13px}.logitems summary{cursor:pointer;color:var(--mut)}.logitems details ul{margin:4px 0 0;padding-left:18px;columns:2 260px}
.tag{display:inline-block;font-size:11px;padding:0 6px;border-radius:4px;background:#fde2e1;color:#9b1c1c}.tag.cleared{background:#fef3c7;color:#92400e}
.hint{position:absolute;right:10px;bottom:8px;font-size:12px;color:var(--mut);background:rgba(255,255,255,.85);padding:2px 8px;border-radius:6px}
.tools{position:absolute;right:10px;top:10px;display:flex;gap:6px;align-items:center}
#find{height:30px;width:180px;border:1px solid var(--line);border-radius:6px;padding:0 8px;font:inherit;background:#fff}
#findmsg{font-size:12px;color:#b45309;background:rgba(255,255,255,.9);border-radius:4px;padding:0 4px}#findmsg:empty{display:none}
.tools button{border:1px solid var(--line);background:#fff;border-radius:6px;width:30px;height:30px;font-size:16px;cursor:pointer}
#menu{position:fixed;z-index:10;display:none;min-width:240px;max-width:360px;max-height:70vh;overflow:auto;background:#fff;border:1px solid var(--line);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.14);padding:10px 12px;font-size:13px}
#menu h3{margin:0 0 6px;font-size:15px}#menu dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:3px 10px}
#menu dt{color:var(--mut)}#menu dd{margin:0}.imp{color:#b45309;font-size:12px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--line)}th{font-weight:600;color:var(--mut);font-size:12px}.r{text-align:right}
.mut{color:var(--mut);fill:var(--mut);font-size:9px}p.mut{font-size:13px}.bar{fill:var(--acc)}.axis{stroke:var(--line)}.chart{width:100%;height:auto}
.meter{display:inline-block;width:120px;height:6px;background:var(--line);border-radius:3px;vertical-align:middle;overflow:hidden}.meter span{display:block;height:100%;background:var(--acc)}
ul.cols{columns:3 220px;margin:0;padding-left:18px}
footer{text-align:center;color:var(--mut);font-size:12px;padding:12px}
</style>
</head>
<body>
<header>
<h1>${esc(s.name)}</h1>
<p>${esc(T('title'))} · ${esc(input.selectionLabel)} · ${esc(T('asOf', { date }))}</p>
${on('facts') ? `<div class="facts">
<div><b>${s.sus.length}</b><span>${esc(T('factUnits'))}</span></div>
<div><b>${s.edges.length}</b><span>${esc(T('factRelations'))}</span></div>
<div><b>${analysis.levelCount}</b><span>${esc(T('factLevels'))}</span></div>
${periodCount > 0 ? `<div><b>${periodCount}</b><span>${esc(T('factPeriods'))}</span></div>` : ''}
${sameAs.length > 0 ? `<div><b>${new Set(collapsed.rep.values()).size}</b><span>${esc(T('factSameAs'))}</span></div>` : ''}
</div>` : ''}
</header>
<main>
<section>
<h2>${esc(T('title'))}</h2>
<p class="lead">${esc(T('graphLead'))}</p>
<div id="stage">${svg}
<div class="tools"><input id="find" type="search" list="nodelist" placeholder="${esc(T('searchPlaceholder'))}" title="${esc(T('searchPlaceholder'))}" autocomplete="off"><span id="findmsg"></span><datalist id="nodelist">${[...new Set(layout.nodes.map(n => n.name))].sort(byName).map(nm => `<option value="${esc(nm)}"></option>`).join('')}</datalist><button id="zin" title="${esc(T('zoomIn'))}">+</button><button id="zout" title="${esc(T('zoomOut'))}">−</button><button id="zfit" title="${esc(T('zoomFit'))}">⤢</button></div>
<div class="hint">${esc(T('unitCount', { count: nodeCount }))}</div>
</div>
</section>
${on('changes') ? `<section>
<h2>${esc(T('changesTitle'))}</h2>
<p class="lead">${esc(T('changesLead'))}</p>
${implicitList.length === 0 ? `<p class="mut">${esc(T('none'))}</p>` : table([T('colUnit'), T('colImplicitDating')], implicitList.sort((a, b) => byName(a.su, b.su)).map(x => [esc(x.su), esc(x.path)]))}
<p class="lead" style="margin-top:16px">${esc(T('redundantLead', { count: redundant.length }))}</p>
${list(redundant)}
</section>` : ''}
${on('importLog') ? `<section>
<h2>${esc(T('importLogTitle'))}</h2>
<p class="lead">${esc(T('importLogLead'))}</p>
${importLogHtml}
</section>` : ''}
${on('width') ? `<section>
<h2>${esc(T('widthTitle'))}</h2>
<p class="lead">${esc(T('widthLead'))}</p>
${widthChart}
</section>` : ''}
${on('marker') ? `<section>
<h2>${esc(T('markerTitle'))}</h2>
<p class="lead">${esc(T('markerLead'))}</p>
${leit}
</section>` : ''}
${on('bottleneck') ? `<section>
<h2>${esc(T('bottleneckTitle'))}</h2>
<p class="lead">${esc(T('bottleneckLead'))}</p>
${bottle}
</section>` : ''}
</main>
<footer>${esc(T('asOf', { date }))}</footer>
<div id="menu"></div>
<script>
(function(){
var D=${data};
var svg=document.getElementById('graph'),stage=document.getElementById('stage'),menu=document.getElementById('menu'),sel=document.getElementById('sel');
var v=D.view.slice(),home=D.view.slice();
function apply(){svg.setAttribute('viewBox',v.join(' '));}
svg.setAttribute('preserveAspectRatio','xMidYMid meet');
function fit(){var r=stage.getBoundingClientRect(),a=r.width/r.height,w=home[2],h=home[3];if(w/h>a){h=w/a;}else{w=h*a;}v=[home[0]+(home[2]-w)/2,home[1]+(home[3]-h)/2,w,h];apply();}
function pt(e){var r=svg.getBoundingClientRect();return[v[0]+(e.clientX-r.left)/r.width*v[2],v[1]+(e.clientY-r.top)/r.height*v[3]];}
function zoom(f,cx,cy){var nw=Math.min(home[2]*4,Math.max(40,v[2]*f)),k=nw/v[2];v=[cx-(cx-v[0])*k,cy-(cy-v[1])*k,v[2]*k,v[3]*k];apply();}
stage.addEventListener('wheel',function(e){e.preventDefault();var p=pt(e);zoom(e.deltaY>0?1.15:1/1.15,p[0],p[1]);},{passive:false});
var drag=null,moved=false;
stage.addEventListener('mousedown',function(e){if(e.button!==0)return;drag=[e.clientX,e.clientY,v[0],v[1]];moved=false;stage.classList.add('drag');});
window.addEventListener('mousemove',function(e){if(!drag)return;var r=svg.getBoundingClientRect(),dx=e.clientX-drag[0],dy=e.clientY-drag[1];if(Math.abs(dx)+Math.abs(dy)>3)moved=true;v[0]=drag[2]-dx/r.width*v[2];v[1]=drag[3]-dy/r.height*v[3];apply();});
window.addEventListener('mouseup',function(){drag=null;stage.classList.remove('drag');});
document.getElementById('zin').onclick=function(){zoom(1/1.4,v[0]+v[2]/2,v[1]+v[3]/2);};
document.getElementById('zout').onclick=function(){zoom(1.4,v[0]+v[2]/2,v[1]+v[3]/2);};
document.getElementById('zfit').onclick=fit;
['mousedown','wheel'].forEach(function(t){document.querySelector('.tools').addEventListener(t,function(e){e.stopPropagation();});});
function h(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
var L=D.L,M=D.M;
function row(k,items){return M[k]?'<dt>'+h(L[k])+'</dt><dd>'+(items.length?items.map(h).join(', '):'—')+'</dd>':'';}
function show(i,e){var n=D.nodes[i],x='<h3>'+h(n.name)+'</h3><dl>';
x+=row('type',n.type?[n.type]:[])+row('subtype',n.subtype?[n.subtype]:[]);
x+=row('below',n.below)+row('above',n.above);
var lv={period:[],phase:[],subphase:[]};n.dating.forEach(function(d){lv[d.level].push(d.name);});
x+=row('period',lv.period)+row('phase',lv.phase)+row('subphase',lv.subphase);
x+=row('group',n.groups)+row('ident',n.ident)+row('contemporary',n.contemporary)+'</dl>';
if(n.implicit&&M.implicit)x+='<div class="imp">'+h(L.implicit)+'</div>';
menu.innerHTML=x;menu.style.display='block';
var mw=menu.offsetWidth,mh=menu.offsetHeight,px=Math.min(e.clientX+8,innerWidth-mw-8),py=Math.min(e.clientY+8,innerHeight-mh-8);
menu.style.left=Math.max(8,px)+'px';menu.style.top=Math.max(8,py)+'px';
mark(i);}
// Markieren ohne Menue: Linksklick markiert nur, das Kontextmenue kommt per Rechtsklick.
function mark(i){var b=D.boxes[i];sel.innerHTML=(D.hl[i]?'<path class="hl" d="'+D.hl[i]+'"/>':'')+'<rect class="selbox" x="'+(b[0]-3)+'" y="'+(b[1]-3)+'" width="'+(b[2]+6)+'" height="'+(b[3]+6)+'" rx="5"/>';}
function hide(){menu.style.display='none';sel.innerHTML='';}
svg.addEventListener('click',function(e){if(moved)return;var t=e.target;if(t.classList&&t.classList.contains('hit')){menu.style.display='none';mark(+t.getAttribute('data-i'));}else hide();});
svg.addEventListener('contextmenu',function(e){var t=e.target;if(t.classList&&t.classList.contains('hit')){e.preventDefault();show(+t.getAttribute('data-i'),e);}});
document.addEventListener('keydown',function(e){if(e.key==='Escape')hide();});
// Suche (2026-10-21): genauer Name, sonst eindeutiger Teiltreffer -> hinfliegen, Menue + Kanten zeigen.
var find=document.getElementById('find'),findmsg=document.getElementById('findmsg');
function locate(q){q=q.trim().toLowerCase();if(!q)return -1;var exact=-1,part=[];
for(var i=0;i<D.nodes.length;i++){var nm=String(D.nodes[i].name).toLowerCase();if(nm===q){exact=i;break;}if(nm.indexOf(q)>=0)part.push(i);}
if(exact>=0)return exact;return part.length===1?part[0]:(part.length>1?-2:-1);}
function go(i){var b=D.boxes[i],r=stage.getBoundingClientRect(),a=r.width/r.height,w=Math.min(v[2],Math.max(400,b[2]*12)),h=w/a;
v=[b[0]+b[2]/2-w/2,b[1]+b[3]/2-h/2,w,h];apply();
var s=svg.getBoundingClientRect(),cx=s.left+(b[0]+b[2]-v[0])/v[2]*s.width,cy=s.top+(b[1]+b[3]-v[1])/v[3]*s.height;show(i,{clientX:cx,clientY:cy});}
function search(){var i=locate(find.value);findmsg.textContent=i>=0||!find.value.trim()?'':(i===-2?L.findMany:L.findNone);if(i>=0)go(i);}
find.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();search();}});
find.addEventListener('change',search);
find.addEventListener('input',function(){findmsg.textContent='';});
document.addEventListener('mousedown',function(e){if(menu.style.display==='block'&&!menu.contains(e.target)&&!(e.target.classList&&e.target.classList.contains('hit')))hide();});
window.addEventListener('resize',fit);fit();
})();
</script>
</body>
</html>
`;
}
