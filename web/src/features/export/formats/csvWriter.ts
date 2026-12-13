/**
 * CSV-Export (2026-09-05): zwei Tabellen im Spaltenschema, das der Import-
 * Wizard (suggestProfile) ohne Zutun erkennt — Rundlauf Export → Import
 * muss ohne manuelles Mapping gehen.
 *
 *   SU-Tabelle:        SU;Name;Typ;Subtyp;Beschreibung;Periode;Gruppe;Externe Kennung;<Metadaten-Schlüssel …>
 *   Relationen-Tabelle: Von;Nach;Relation   (Von = jünger, liegt über Nach)
 *
 * SUs werden über ihren NAMEN referenziert (Quell-Ids übernimmt der Import
 * ohnehin nie). „SU" und „Name" tragen denselben Wert: der Import braucht
 * eine Id-Spalte (ID_TOKENS), die Name-Spalte bleibt für Leser.
 * Relation-Werte: „liegt über" (Kante), „gleich" (Gleichsetzung),
 * „contemporary" (Zeitgleich — bewusst englisch: „zeitgleich" enthält
 * „gleich" und würde vom Import als Gleichsetzung gelesen).
 */

import type { ProjectSnapshot } from '../../../state/types/domain';
import { i18n } from '../../../i18n';
import { metaKeysOf } from './geopackageWriter';
import { buildSameAsRep } from '../../../state/utils/sameAs';

const SEP = ';';
const EOL = '\r\n';

function cell(v: string | undefined | null): string {
    const s = v ?? '';
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function row(cells: (string | undefined | null)[]): string {
    return cells.map(cell).join(SEP);
}

/** „Periode C / Phase C2" — Pfad im Chronologie-Baum. */
function periodPathOf(snapshot: ProjectSnapshot): Map<string, string> {
    const byId = new Map(snapshot.periods.map(p => [p.id, p]));
    const parent = new Map<string, string>();
    for (const p of snapshot.periods) for (const sub of p.subPeriodIds ?? []) parent.set(sub, p.id);
    const path = (id: string): string => {
        const names: string[] = [];
        let cur: string | undefined = id;
        const seen = new Set<string>();
        while (cur && !seen.has(cur)) {
            seen.add(cur);
            names.unshift(byId.get(cur)?.name ?? cur);
            cur = parent.get(cur);
        }
        return names.join(' / ');
    };
    const out = new Map<string, string>();
    for (const p of snapshot.periods) for (const m of p.members) if (!out.has(m)) out.set(m, path(p.id));
    return out;
}

export function snapshotToSuCsv(snapshot: ProjectSnapshot): string {
    const periodOf = periodPathOf(snapshot);
    const groupOf = new Map<string, string>();
    for (const g of snapshot.groups) for (const m of g.members) if (!groupOf.has(m)) groupOf.set(m, g.name);
    // GLEICHSETZUNG (2026-11-19, die Gruppenzugehörigkeit einer
    // gleichgesetzten SU war im CSV nicht sichtbar): Gruppe und Periode
    // hängen oft nur an EINEM Mitglied der Klasse (im Graphen ist die Klasse
    // ein Knoten). Mitglieder ohne eigene Angabe erben die der Klasse — so
    // steht in jeder Zeile, was der Graph zeigt. Eigene Angaben bleiben.
    const rep = buildSameAsRep(snapshot.sameAs ?? []);
    if (rep.size > 0) {
        const inherit = (own: Map<string, string>) => {
            const byClass = new Map<string, string>();
            for (const [su, r] of rep) { const v = own.get(su); if (v !== undefined && !byClass.has(r)) byClass.set(r, v); }
            for (const [su, r] of rep) { if (!own.has(su)) { const v = byClass.get(r); if (v !== undefined) own.set(su, v); } }
        };
        inherit(groupOf);
        inherit(periodOf);
    }
    // Kopfzeilen/Werte in der Sprache der Oberfläche (2026-10-14); der Import
    // erkennt beide Sprachen.
    const h = (k: 'su' | 'name' | 'type' | 'subtype' | 'description' | 'period' | 'group' | 'externalId') => i18n.t(`export:csv.suHeader.${k}`);
    // Externe Kennung + Metadaten (2026-10-29, GIS-Join): Kennung als eigene
    // Spalte (der Import liest sie über `externalIdColumn`), danach ALLE
    // Metadaten-Schlüssel des Projekts als Spalten (Vereinigung, sortiert;
    // der Import schlägt unbekannte Spalten als Metadaten vor).
    const metaKeys = metaKeysOf(snapshot.sus);
    const lines = [row([h('su'), h('name'), h('type'), h('subtype'), h('description'), h('period'), h('group'), h('externalId'), ...metaKeys])];
    for (const s of snapshot.sus) {
        lines.push(row([s.name, s.name, s.type, s.subtype, s.description, periodOf.get(s.id), groupOf.get(s.id), s.externalId, ...metaKeys.map(k => s.meta?.[k])]));
    }
    return lines.join(EOL) + EOL;
}

/**
 * Perioden-Tabelle (2026-10-08): trägt, was die Pfad-Spalte der SU-Tabelle
 * nicht kann — Chronologie auch leerer Perioden, Farbe, Beschreibung,
 * VERKNÜPFTE SUBPHASEN. Schema wie die „Perioden"-
 * Tabelle des `.hma.json`-Wizard-Wegs (Mutter per Name, Reihenfolge 0 =
 * jüngste); der Import erkennt die Datei am Namen („…_perioden.csv").
 */
export function snapshotToPeriodCsv(snapshot: ProjectSnapshot): string {
    const byId = new Map(snapshot.periods.map(p => [p.id, p]));
    const parent = new Map<string, string>();
    for (const p of snapshot.periods) for (const sub of p.subPeriodIds ?? []) if (!parent.has(sub)) parent.set(sub, p.id);
    const h = (k: 'name' | 'parent' | 'order' | 'description' | 'color' | 'linked') => i18n.t(`export:csv.periodHeader.${k}`);
    const yes = i18n.t('export:csv.yes');
    const lines = [row([h('name'), h('parent'), h('order'), h('description'), h('color'), h('linked')])];
    snapshot.periods.forEach((p, i) => {
        const m = parent.get(p.id);
        lines.push(row([
            p.name, m ? byId.get(m)?.name : '', String(i), p.description, p.color,
            p.linkedToNext ? yes : '',
        ]));
    });
    return lines.join(EOL) + EOL;
}

export function snapshotToRelationCsv(snapshot: ProjectSnapshot): string {
    const nameOf = new Map(snapshot.sus.map(s => [s.id, s.name]));
    const above = i18n.t('export:csv.relAbove');
    const same = i18n.t('export:csv.relSameAs');
    const contemporary = i18n.t('export:csv.relContemporary');
    const lines = [row([i18n.t('export:csv.relHeader.from'), i18n.t('export:csv.relHeader.to'), i18n.t('export:csv.relHeader.relation')])];
    for (const e of snapshot.edges) {
        const a = nameOf.get(e.from), b = nameOf.get(e.to);
        if (a === undefined || b === undefined) continue;
        lines.push(row([a, b, above]));
    }
    for (const p of snapshot.sameAs ?? []) {
        const a = nameOf.get(p.a), b = nameOf.get(p.b);
        if (a === undefined || b === undefined) continue;
        lines.push(row([a, b, same]));
    }
    for (const p of snapshot.contemporary ?? []) {
        const a = nameOf.get(p.a), b = nameOf.get(p.b);
        if (a === undefined || b === undefined) continue;
        lines.push(row([a, b, contemporary]));
    }
    return lines.join(EOL) + EOL;
}
