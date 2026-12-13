/**
 * VORLAGEN (2026-10-31; Perioden, Attribute und Typen lassen sich als Preset
 * speichern) — reine Helfer: Projekt-Stand → Vorlagen-JSON und
 * Vorlagen-JSON (untrusted, kommt aus Einstellungsdatei oder Browser-Speicher)
 * → geprüfte Struktur.
 *
 * Formate (`data` einer Vorlage, `state/fs/templateStore.ts`):
 * - periods:    { periods: PeriodTemplateNode[] } — Baum OHNE Mitglieder, jüngste zuerst
 * - attributes: { attributes: AttributeTemplateDef[] } — Definitionen ohne Ids
 * - suTypes:    { types: SuTypeTemplateDef[] } — Typen-Menü mit Subtypen
 * Die Anwendung auf ein Projekt macht `thunks/templateThunks.ts`.
 */
import {
    ATTRIBUTE_LIMITS,
    type AttributeDef,
    type AttributeValueType,
    type ID,
    type Period,
    type SuTypeDef,
    type SuTypeShape,
} from '../types/domain';
import { SU_TYPE_SHAPE_OPTIONS } from '../config/suTypeShapes';
import { isHexColor, pickColor } from '../config/groupColors';
import { isAttributeValueType } from './attributes';

export interface PeriodTemplateNode {
    name: string;
    description?: string;
    color: string;
    undated?: boolean;
    linkedToNext?: boolean;
    children: PeriodTemplateNode[];
}
export interface PeriodTemplate { periods: PeriodTemplateNode[] }

export type AttributeTemplateDef = Omit<AttributeDef, 'id'>;
export interface AttributeTemplate { attributes: AttributeTemplateDef[] }

export interface SuTypeTemplateDef {
    name: string;
    shape: SuTypeShape;
    color?: string;
    subtypes: { name: string; shape?: SuTypeShape; color?: string }[];
}
export interface SuTypeTemplate { types: SuTypeTemplateDef[] }

/** Obergrenzen beim Lesen einer Vorlage (Inhalt ist untrusted). */
const LIMITS = { nodes: 500, depth: 8, nameLen: 120, descLen: 2000, types: 200, subtypes: 200 } as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const s = v.trim();
    return s ? s.slice(0, max) : undefined;
};
const color = (v: unknown, fallback: string): string => (typeof v === 'string' && isHexColor(v.trim()) ? v.trim() : fallback);
const shape = (v: unknown): SuTypeShape | undefined =>
    SU_TYPE_SHAPE_OPTIONS.some(o => o.value === v) ? (v as SuTypeShape) : undefined;

// ── Perioden ───────────────────────────────────────────────────────────────

/** Perioden-Baum des Projekts als Vorlage (ohne Mitglieder, ohne Ids). */
export function periodsToTemplate(periods: Period[]): PeriodTemplate {
    const byId = new Map(periods.map(p => [p.id, p]));
    const childIds = new Set<ID>();
    for (const p of periods) for (const c of p.subPeriodIds ?? []) childIds.add(c);
    const seen = new Set<ID>();
    const node = (p: Period): PeriodTemplateNode => {
        seen.add(p.id);
        return {
            name: p.name,
            ...(p.description ? { description: p.description } : {}),
            color: p.color,
            ...(p.undated ? { undated: true } : {}),
            ...(p.linkedToNext ? { linkedToNext: true } : {}),
            children: (p.subPeriodIds ?? []).map(id => byId.get(id)).filter((c): c is Period => !!c && !seen.has(c.id)).map(node),
        };
    };
    return { periods: periods.filter(p => !childIds.has(p.id)).map(node) };
}

/** Vorlage prüfen; `null`, wenn das JSON keine Perioden-Vorlage ist. */
export function parsePeriodTemplate(data: unknown): PeriodTemplate | null {
    if (!isRecord(data) || !Array.isArray(data.periods)) return null;
    let count = 0;
    const walk = (raw: unknown, depth: number, index: number): PeriodTemplateNode | null => {
        if (!isRecord(raw) || depth > LIMITS.depth || count >= LIMITS.nodes) return null;
        const name = str(raw.name, LIMITS.nameLen);
        if (!name) return null;
        count++;
        const kids = Array.isArray(raw.children) ? raw.children : [];
        return {
            name,
            ...(str(raw.description, LIMITS.descLen) ? { description: str(raw.description, LIMITS.descLen) } : {}),
            color: color(raw.color, pickColor(index)),
            ...(raw.undated === true ? { undated: true } : {}),
            ...(raw.linkedToNext === true ? { linkedToNext: true } : {}),
            children: kids.map((k, i) => walk(k, depth + 1, i)).filter((k): k is PeriodTemplateNode => k !== null),
        };
    };
    const periods = data.periods.map((p, i) => walk(p, 0, i)).filter((p): p is PeriodTemplateNode => p !== null);
    return { periods };
}

/** Vorlage → neue Perioden-Objekte (frische Ids, keine Mitglieder), flach in Vorordnung (jüngste zuerst). */
export function templateToPeriods(tpl: PeriodTemplate, newId: () => ID): Period[] {
    const out: Period[] = [];
    const build = (n: PeriodTemplateNode): ID => {
        const id = newId();
        const p: Period = { id, name: n.name, color: n.color, members: [], subPeriodIds: [] };
        if (n.description) p.description = n.description;
        if (n.undated) p.undated = true;
        if (n.linkedToNext) p.linkedToNext = true;
        out.push(p);
        p.subPeriodIds = n.children.map(build);
        return id;
    };
    for (const n of tpl.periods) build(n);
    return out;
}

export function countPeriodNodes(tpl: PeriodTemplate): number {
    let n = 0;
    const walk = (x: PeriodTemplateNode) => { n++; x.children.forEach(walk); };
    tpl.periods.forEach(walk);
    return n;
}

// ── Attribute ──────────────────────────────────────────────────────────────

export function attributesToTemplate(defs: AttributeDef[]): AttributeTemplate {
    return {
        attributes: defs.map(d => {
            const { id: _id, ...rest } = d;
            void _id;
            return rest;
        }),
    };
}

export function parseAttributeTemplate(data: unknown): AttributeTemplate | null {
    if (!isRecord(data) || !Array.isArray(data.attributes)) return null;
    const seen = new Set<string>();
    const attributes: AttributeTemplateDef[] = [];
    for (const raw of data.attributes) {
        if (!isRecord(raw) || attributes.length >= ATTRIBUTE_LIMITS.defs) continue;
        const name = str(raw.name, ATTRIBUTE_LIMITS.nameLen);
        if (!name || seen.has(name.toLowerCase()) || !isAttributeValueType(raw.type)) continue;
        seen.add(name.toLowerCase());
        const type: AttributeValueType = raw.type;
        const def: AttributeTemplateDef = { name, type };
        const description = str(raw.description, ATTRIBUTE_LIMITS.descriptionLen);
        if (description) def.description = description;
        const group = str(raw.group, ATTRIBUTE_LIMITS.groupLen);
        if (group) def.group = group;
        if (type === 'enum') {
            const opts: string[] = [];
            if (Array.isArray(raw.options)) {
                for (const o of raw.options) {
                    const v = str(o, ATTRIBUTE_LIMITS.optionLen);
                    if (v && !opts.includes(v) && opts.length < ATTRIBUTE_LIMITS.options) opts.push(v);
                }
            }
            def.options = opts;
        }
        if (isRecord(raw.graph)) {
            def.graph = { show: raw.graph.show === true, color: color(raw.graph.color, pickColor(attributes.length)) };
            if (type === 'enum' && isRecord(raw.graph.optionColors)) {
                const src = raw.graph.optionColors;
                const optionColors: Record<string, string> = {};
                for (const o of def.options ?? []) {
                    const c = color(src[o], '');
                    if (c) optionColors[o] = c;
                }
                if (Object.keys(optionColors).length > 0) def.graph.optionColors = optionColors;
            }
        }
        attributes.push(def);
    }
    return { attributes };
}

// ── SU-Typen ───────────────────────────────────────────────────────────────

export function suTypesToTemplate(defs: SuTypeDef[]): SuTypeTemplate {
    return {
        types: defs.map(d => ({
            name: d.name,
            shape: d.shape,
            ...(d.color ? { color: d.color } : {}),
            subtypes: (d.subtypes ?? []).map(s => ({
                name: s.name,
                ...(s.shape ? { shape: s.shape } : {}),
                ...(s.color ? { color: s.color } : {}),
            })),
        })),
    };
}

export function parseSuTypeTemplate(data: unknown): SuTypeTemplate | null {
    if (!isRecord(data) || !Array.isArray(data.types)) return null;
    const seen = new Set<string>();
    const types: SuTypeTemplateDef[] = [];
    for (const raw of data.types) {
        if (!isRecord(raw) || types.length >= LIMITS.types) continue;
        const name = str(raw.name, LIMITS.nameLen);
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        const subtypes: SuTypeTemplateDef['subtypes'] = [];
        const seenSub = new Set<string>();
        if (Array.isArray(raw.subtypes)) {
            for (const s of raw.subtypes) {
                if (!isRecord(s) || subtypes.length >= LIMITS.subtypes) continue;
                const sn = str(s.name, LIMITS.nameLen);
                if (!sn || seenSub.has(sn.toLowerCase())) continue;
                seenSub.add(sn.toLowerCase());
                const sh = shape(s.shape);
                const sc = typeof s.color === 'string' && isHexColor(s.color.trim()) ? s.color.trim() : undefined;
                subtypes.push({ name: sn, ...(sh ? { shape: sh } : {}), ...(sc ? { color: sc } : {}) });
            }
        }
        const tc = typeof raw.color === 'string' && isHexColor(raw.color.trim()) ? raw.color.trim() : undefined;
        types.push({ name, shape: shape(raw.shape) ?? 'RECT', ...(tc ? { color: tc } : {}), subtypes });
    }
    return { types };
}
