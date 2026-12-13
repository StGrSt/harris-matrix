import { i18n } from '../../i18n';
import { nanoid } from '@reduxjs/toolkit';

import type { ContemporaryPair, Edge, ID, Period, SameAsPair, SU } from '../types/domain';
import type { ImportFinding } from './importValidation';
import { canAddContemporaryPair } from './contemporary';
import { validateEdge } from './graphValidation';
import { buildSameAsRep, canAddSameAsPair, collapseEdges } from './sameAs';

/**
 * Wiederverwendbares Graph-Merge (pures Modul): einen KANDIDATEN-Teilgraphen
 * (Foto-Extraktion, künftig auch Projekt-Merge o. Ä.) sauber in einen
 * bestehenden Graphen integrieren.
 *
 * Kern-Probleme, die hier zentral gelöst werden:
 * 1. IDENTITÄT: Kandidaten-Knoten sind nur NAMEN. Welche meinen eine
 *    bereits existierende SU? → Namens-Auflösung (exakt/fuzzy) + manuelle
 *    Overrides pro Knoten; nur unaufgelöste Namen werden neue SUs.
 * 2. KANTEN: gegen den GEMERGTEN Graphen validiert (same-as-bewusst,
 *    Klassen kollabiert) — Duplikate übersprungen, Zyklen verworfen
 *    (Finding), Redundante übernommen + gemeldet (Store-Konvention).
 * 3. same-as: Kandidaten-Gleichsetzungen laufen durch dieselbe Invariante
 *    wie die Eingabemaske (kein chronologischer Pfad zwischen den Klassen).
 *
 * planMerge ist eine reine Funktion (Plan + Findings, keine Mutation) —
 * der Aufrufer entscheidet über die Übernahme (Thunk dispatcht dann
 * addSu/addEdge/addSameAsPair).
 */

export interface GraphCandidate {
    /**
     * Knoten-Namen, wie gelesen (z. B. vom Foto). Optionale Attribute
     * (2026-09-14, Daten-Import) landen NUR auf neu angelegten SUs.
     */
    nodes: { name: string; description?: string; type?: string; subtype?: string; meta?: Record<string, string> }[];
    /** Relationen als Namens-Paare, from = JÜNGER (liegt oben). */
    edges: { from: string; to: string }[];
    /** Gleichsetzungen als Namens-Paare (symmetrisch). */
    sameAs?: [string, string][];
    /** Zeitgleichheiten als Namens-Paare (symmetrisch; 2026-09-14). */
    contemporary?: [string, string][];
}

export type NameNormalization = 'exact' | 'fuzzy';

export interface MergeOptions {
    /**
     * 'exact' = Name muss (nach trim) exakt übereinstimmen.
     * 'fuzzy'  = zusätzlich case-insensitiv, gängige Präfixe entfernt
     *            (SU/SE/US/Kontext/Befund/K/#), führende Nullen ignoriert.
     */
    normalization: NameNormalization;
    /** Zusätzliches firmenspezifisches Präfix für den Fuzzy-Vergleich. */
    customPrefix?: string;
    /**
     * Manuelle Zuordnung pro Kandidaten-Name: existierende SU-id oder
     * 'new' (erzwungen neu anlegen). Schlägt die Automatik.
     */
    overrides?: Map<string, ID | 'new'>;
}

export interface NodeResolution {
    /** Kandidaten-Name (bereinigt). */
    name: string;
    /** Aufgelöste existierende SU — null = wird neu angelegt. */
    suId: ID | null;
    suName?: string;
    via: 'exact' | 'fuzzy' | 'override' | 'new' | 'ambiguous';
}

export interface MergePlan {
    resolutions: NodeResolution[];
    newSus: SU[];
    newEdges: Edge[];
    newSameAs: SameAsPair[];
    /** Zeitgleich-Paare, die gegen den gemergten Graphen bestehen (Perioden-Übernahme prüft der Thunk). */
    newContemporary: ContemporaryPair[];
    skippedEdges: { from: string; to: string; reason: 'duplicate' | 'cycle' | 'self-loop' | 'unresolved' }[];
    findings: ImportFinding[];
}

const MAX_CANDIDATE_NODES = 500;
const MAX_CANDIDATE_EDGES = 1000;
const MAX_NAME_LEN = 60;

const FUZZY_PREFIXES = ['su', 'se', 'us', 'kontext', 'context', 'befund', 'k', '#'];

/** Fuzzy-Schlüssel: lowercase, Trenner raus, gängige Präfixe + führende Nullen weg. */
export function fuzzyKey(name: string, customPrefix?: string): string {
    let key = name.toLowerCase().replace(/[\s._\-/]+/g, '');
    const prefixes = customPrefix
        ? [customPrefix.toLowerCase().replace(/[\s._\-/]+/g, ''), ...FUZZY_PREFIXES]
        : FUZZY_PREFIXES;
    for (const p of prefixes) {
        if (p && key.startsWith(p) && key.length > p.length) {
            key = key.slice(p.length);
            break;
        }
    }
    key = key.replace(/^0+(?=.)/, '');
    return key;
}

/**
 * Kandidaten-Name bereinigt — derselbe Schlüssel, unter dem `planMerge`
 * den Knoten in `resolutions`/`newSus` führt (exportiert, damit Aufrufer
 * Kandidaten-ids auf Store-ids abbilden können).
 */
export function candidateNameKey(raw: string): string {
    return sanitizeName(raw);
}

function sanitizeName(raw: string): string {
    // eslint-disable-next-line no-control-regex
    return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_NAME_LEN);
}

export function planMerge(
    existing: {
        sus: SU[];
        edges: Edge[];
        /** Gleichsetzungen — Aufrufer geben hier auch Zeitgleich-Paare mit (Kanten-Validierung gegen Zeit-Klassen). */
        sameAs: SameAsPair[];
        /** Bestehende Zeitgleich-Paare (für die Prüfung neuer Zeitgleichheiten). */
        contemporary?: ContemporaryPair[];
        /** Perioden des Bestands (Perioden-Konsistenz neuer Zeitgleichheiten). */
        periods?: Period[];
    },
    candidate: GraphCandidate,
    options: MergeOptions,
): MergePlan {
    const findings: ImportFinding[] = [];

    // ── Kandidat bereinigen (untrusted: Foto/LLM-Output) ─────────────────
    const nodeNames: string[] = [];
    const seen = new Set<string>();
    const attrsOf = new Map<string, { description?: string; type?: string; subtype?: string; meta?: Record<string, string> }>();
    for (const n of candidate.nodes.slice(0, MAX_CANDIDATE_NODES)) {
        const name = sanitizeName(n.name ?? '');
        if (!name || seen.has(name)) continue;
        seen.add(name);
        nodeNames.push(name);
        if (n.description || n.type || n.subtype || n.meta) {
            attrsOf.set(name, { description: n.description, type: n.type, subtype: n.subtype, meta: n.meta });
        }
    }
    // Namen, die nur in Kanten/sameAs vorkommen, mit aufnehmen
    const mentionEdge = (raw: string) => {
        const name = sanitizeName(raw ?? '');
        if (name && !seen.has(name)) {
            seen.add(name);
            nodeNames.push(name);
        }
        return name;
    };
    const candEdges = candidate.edges.slice(0, MAX_CANDIDATE_EDGES)
        .map(e => ({ from: mentionEdge(e.from), to: mentionEdge(e.to) }))
        .filter(e => e.from && e.to);
    const candSameAs = (candidate.sameAs ?? []).slice(0, MAX_CANDIDATE_NODES)
        .map(([a, b]) => [mentionEdge(a), mentionEdge(b)] as [string, string])
        .filter(([a, b]) => a && b && a !== b);
    const candContemporary = (candidate.contemporary ?? []).slice(0, MAX_CANDIDATE_NODES)
        .map(([a, b]) => [mentionEdge(a), mentionEdge(b)] as [string, string])
        .filter(([a, b]) => a && b && a !== b);

    // ── Namens-Auflösung ──────────────────────────────────────────────────
    const byExact = new Map<string, SU[]>();
    const byFuzzy = new Map<string, SU[]>();
    for (const su of existing.sus) {
        const exact = su.name.trim();
        (byExact.get(exact) ?? byExact.set(exact, []).get(exact)!).push(su);
        const fk = fuzzyKey(su.name, options.customPrefix);
        (byFuzzy.get(fk) ?? byFuzzy.set(fk, []).get(fk)!).push(su);
    }

    const resolutions: NodeResolution[] = [];
    const idOfName = new Map<string, ID>();
    const newSus: SU[] = [];
    for (const name of nodeNames) {
        const override = options.overrides?.get(name);
        let res: NodeResolution;
        if (override === 'new') {
            res = { name, suId: null, via: 'new' };
        } else if (override !== undefined) {
            const su = existing.sus.find(s => s.id === override);
            res = su
                ? { name, suId: su.id, suName: su.name, via: 'override' }
                : { name, suId: null, via: 'new' };
        } else {
            const exact = byExact.get(name) ?? [];
            const fuzzy = options.normalization === 'fuzzy'
                ? byFuzzy.get(fuzzyKey(name, options.customPrefix)) ?? []
                : [];
            if (exact.length === 1) {
                res = { name, suId: exact[0].id, suName: exact[0].name, via: 'exact' };
            } else if (exact.length === 0 && fuzzy.length === 1) {
                res = { name, suId: fuzzy[0].id, suName: fuzzy[0].name, via: 'fuzzy' };
            } else if (exact.length > 1 || fuzzy.length > 1) {
                // mehrere Treffer → nicht raten, als neu behandeln + melden
                res = { name, suId: null, via: 'ambiguous' };
                findings.push({
                    severity: 'warning', code: 'merge-ambiguous-name', resolution: 'kept',
                    message: i18n.t('validation:merge.ambiguousName', { name }),
                });
            } else {
                res = { name, suId: null, via: 'new' };
            }
        }
        if (res.suId === null) {
            const su: SU = { id: nanoid(), name };
            const attrs = attrsOf.get(name);
            if (attrs?.description) su.description = attrs.description;
            if (attrs?.type) su.type = attrs.type;
            if (attrs?.subtype) su.subtype = attrs.subtype;
            if (attrs?.meta) su.meta = attrs.meta;
            newSus.push(su);
            idOfName.set(name, su.id);
        } else {
            idOfName.set(name, res.suId);
        }
        resolutions.push(res);
    }
    const matched = resolutions.filter(r => r.suId !== null).length;
    if (matched > 0) {
        findings.push({
            severity: 'info', code: 'merge-matched', resolution: 'kept',
            message: i18n.t('validation:merge.matched', { count: matched, created: newSus.length }),
        });
    }

    // ── same-as des Kandidaten (vor den Kanten — beeinflusst den Collapse) ─
    const newSameAs: SameAsPair[] = [];
    let sameAsRejected = 0;
    const allPairs = [...existing.sameAs];
    for (const [a, b] of candSameAs) {
        const ia = idOfName.get(a)!;
        const ib = idOfName.get(b)!;
        const check = canAddSameAsPair(allPairs, existing.edges, ia, ib);
        if (!check.valid) {
            if (check.reason !== 'duplicate') sameAsRejected++;
            continue;
        }
        const pair: SameAsPair = { id: nanoid(), a: ia, b: ib };
        newSameAs.push(pair);
        allPairs.push(pair);
    }
    if (sameAsRejected > 0) {
        findings.push({
            severity: 'error', code: 'merge-same-as-conflict', resolution: 'dropped',
            message: i18n.t('validation:merge.sameAsConflict', { count: sameAsRejected }),
        });
    }

    // ── Kanten gegen den gemergten, klassen-kollabierten Graphen ──────────
    const rep = buildSameAsRep(allPairs);
    const repOf = (id: ID) => rep.get(id) ?? id;
    const accepted: Edge[] = collapseEdges(existing.edges, rep).map(e => ({ ...e }));
    const newEdges: Edge[] = [];
    const skippedEdges: MergePlan['skippedEdges'] = [];
    let redundantCount = 0;
    for (const e of candEdges) {
        const from = repOf(idOfName.get(e.from)!);
        const to = repOf(idOfName.get(e.to)!);
        const result = validateEdge(accepted, from, to);
        if (!result.valid) {
            skippedEdges.push({
                from: e.from, to: e.to,
                reason: result.reason === 'would-create-cycle' ? 'cycle'
                    : result.reason === 'duplicate' ? 'duplicate' : 'self-loop',
            });
            continue;
        }
        if (result.redundant) redundantCount++;
        // Original-Endpunkte speichern (nicht die Repräsentanten) — der
        // Store hält den unkollabierten Graphen.
        const edge: Edge = { id: nanoid(), from: idOfName.get(e.from)!, to: idOfName.get(e.to)! };
        newEdges.push(edge);
        accepted.push({ ...edge, from, to });
    }

    const cycles = skippedEdges.filter(s => s.reason === 'cycle');
    if (cycles.length > 0) {
        findings.push({
            severity: 'error', code: 'merge-cycle', resolution: 'dropped',
            message: i18n.t('validation:merge.cycle', {
                count: cycles.length,
                list: cycles.slice(0, 5).map(c => `${c.from}→${c.to}`).join(', ') + (cycles.length > 5 ? ' …' : ''),
            }),
        });
    }
    const dupes = skippedEdges.filter(s => s.reason === 'duplicate').length;
    if (dupes > 0) {
        findings.push({
            severity: 'info', code: 'merge-duplicate-edge', resolution: 'dropped',
            message: i18n.t('validation:merge.duplicateEdge', { count: dupes }),
        });
    }
    if (redundantCount > 0) {
        findings.push({
            severity: 'info', code: 'merge-redundant-edge', resolution: 'kept',
            message: i18n.t('validation:merge.redundantEdge', { count: redundantCount }),
        });
    }

    // ── Zeitgleichheiten gegen den gemergten Graphen (Kanten + Gleichsetzungen inkl. neuer) ─
    // Perioden-Konsistenz/-Übernahme prüft `safeAddContemporaryPair` beim
    // Anwenden noch einmal gegen den dann aktuellen Store.
    const newContemporary: ContemporaryPair[] = [];
    if (candContemporary.length > 0) {
        const allEdges = [...existing.edges, ...newEdges];
        const allContemporary = [...(existing.contemporary ?? [])];
        let chronoRejected = 0;
        let periodRejected = 0;
        for (const [a, b] of candContemporary) {
            const ia = idOfName.get(a)!;
            const ib = idOfName.get(b)!;
            const check = canAddContemporaryPair(allContemporary, allPairs, allEdges, existing.periods ?? [], ia, ib);
            if (!check.valid) {
                if (check.reason === 'chronological-path') chronoRejected++;
                else if (check.reason === 'period-conflict') periodRejected++;
                continue; // duplicate / same-class / self: still
            }
            const pair: ContemporaryPair = { id: nanoid(), a: ia, b: ib };
            newContemporary.push(pair);
            allContemporary.push(pair);
        }
        if (chronoRejected > 0) {
            findings.push({
                severity: 'error', code: 'merge-contemporary-conflict', resolution: 'dropped',
                message: i18n.t('validation:merge.contemporaryConflict', { count: chronoRejected }),
            });
        }
        if (periodRejected > 0) {
            findings.push({
                severity: 'error', code: 'merge-contemporary-period', resolution: 'dropped',
                message: i18n.t('validation:merge.contemporaryPeriod', { count: periodRejected }),
            });
        }
    }

    return { resolutions, newSus, newEdges, newSameAs, newContemporary, skippedEdges, findings };
}
