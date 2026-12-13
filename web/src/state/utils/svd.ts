import type { Edge, ID } from '../types/domain';

/**
 * Singulärwertzerlegung (SVD) der Adjazenzmatrix — Spaß-/Experimentier-
 * Sektion des Analyse-Tabs. Ohne Fremdbibliothek: Potenziteration mit
 * Deflation auf AᵀA, Matrix-Vektor-Produkte laufen dünn besetzt über die
 * Kantenliste (O(E) je Produkt) — auch große Graphen bleiben schnell.
 *
 * A ist n×n mit A[i][j] = 1, wenn Kante i→j existiert (i jünger, j älter).
 * Interpretation der dominanten Vektoren (Perron-Frobenius, Einträge ≥ 0):
 *   u1 (links)  = „Hub"-Score       — liegt ÜBER vielen gut vernetzten SUs
 *   v1 (rechts) = „Authority"-Score — wird VON vielen gut vernetzten SUs überlagert
 * Frobenius-Norm² = Kantenzahl (alle Einträge 0/1) → Energie-Anteile der
 * Singulärwerte sind exakt bestimmbar, ohne die volle Zerlegung zu rechnen.
 */

export interface AdjacencySvd {
    /** index → SU-id (Zeilen-/Spaltenordnung der Matrix). */
    ids: ID[];
    /** Singulärwerte, absteigend (nur die berechneten Top-K). */
    singularValues: number[];
    /** Linke Singulärvektoren u1, u2 (Hub-Ebene). */
    u1: Float64Array;
    u2: Float64Array;
    /** Rechte Singulärvektoren v1, v2 (Authority-Ebene). */
    v1: Float64Array;
    v2: Float64Array;
    /** Σσ² aller Werte = ‖A‖²_F = Kantenzahl. */
    totalEnergy: number;
    /** Anteil der Energie, den die berechneten Top-K abdecken (0..1). */
    coveredEnergy: number;
    /** Kleinstes k, dessen Top-k ≥ 90 % der Energie abdecken; null wenn K nicht reicht. */
    effectiveRank90: number | null;
}

const MAX_K = 24;
const MAX_ITER = 300;
const TOL = 1e-12;

export function computeAdjacencySvd(suIds: ID[], edges: Edge[]): AdjacencySvd | null {
    const n = suIds.length;
    if (n === 0 || edges.length === 0) return null;
    const index = new Map<ID, number>();
    suIds.forEach((id, i) => index.set(id, i));
    const eFrom: number[] = [];
    const eTo: number[] = [];
    for (const e of edges) {
        const f = index.get(e.from);
        const t = index.get(e.to);
        if (f === undefined || t === undefined) continue;
        eFrom.push(f);
        eTo.push(t);
    }
    const m = eFrom.length;
    if (m === 0) return null;

    const applyA = (v: Float64Array, out: Float64Array) => {
        out.fill(0);
        for (let e = 0; e < m; e++) out[eFrom[e]] += v[eTo[e]];
    };
    const applyAt = (u: Float64Array, out: Float64Array) => {
        out.fill(0);
        for (let e = 0; e < m; e++) out[eTo[e]] += u[eFrom[e]];
    };
    const norm = (v: Float64Array) => {
        let s = 0;
        for (let i = 0; i < v.length; i++) s += v[i] * v[i];
        return Math.sqrt(s);
    };
    const scale = (v: Float64Array, f: number) => {
        for (let i = 0; i < v.length; i++) v[i] *= f;
    };
    /** v ⟂ zu allen bereits gefundenen rechten Vektoren machen. */
    const orthogonalize = (v: Float64Array, basis: Float64Array[]) => {
        for (const b of basis) {
            let dot = 0;
            for (let i = 0; i < v.length; i++) dot += v[i] * b[i];
            for (let i = 0; i < v.length; i++) v[i] -= dot * b[i];
        }
    };

    const K = Math.min(MAX_K, n);
    const rightVecs: Float64Array[] = [];
    const leftVecs: Float64Array[] = [];
    const sigmas: number[] = [];
    const av = new Float64Array(n);
    const w = new Float64Array(n);

    for (let k = 0; k < K; k++) {
        // Deterministischer Start (kein Math.random): pseudozufällige, aber
        // reproduzierbare Einträge, damit v nicht senkrecht auf dem Ziel steht.
        const v = new Float64Array(n);
        for (let i = 0; i < n; i++) v[i] = 1 + (((i + 1) * 7919 + (k + 1) * 104729) % 1000) / 1000;
        orthogonalize(v, rightVecs);
        let vn = norm(v);
        if (vn < 1e-12) break;
        scale(v, 1 / vn);

        let prevLambda = 0;
        for (let iter = 0; iter < MAX_ITER; iter++) {
            applyA(v, av);
            applyAt(av, w);
            orthogonalize(w, rightVecs);
            const lambda = norm(w); // ≈ σ² nach Konvergenz
            if (lambda < 1e-14) { vn = 0; break; }
            for (let i = 0; i < n; i++) v[i] = w[i] / lambda;
            if (Math.abs(lambda - prevLambda) <= TOL * Math.max(1, lambda)) break;
            prevLambda = lambda;
        }
        if (vn === 0) break;

        applyA(v, av);
        const sigma = norm(av);
        if (sigma < 1e-9) break;
        const u = new Float64Array(av);
        scale(u, 1 / sigma);
        // Vorzeichen normieren: dominante Masse positiv (Anzeige-Konvention)
        let sum = 0;
        for (let i = 0; i < n; i++) sum += v[i];
        if (sum < 0) { scale(v as Float64Array, -1); scale(u, -1); }
        rightVecs.push(new Float64Array(v));
        leftVecs.push(u);
        sigmas.push(sigma);
    }

    if (sigmas.length === 0) return null;

    const totalEnergy = m; // ‖A‖²_F bei 0/1-Einträgen
    let covered = 0;
    let effectiveRank90: number | null = null;
    for (let i = 0; i < sigmas.length; i++) {
        covered += sigmas[i] * sigmas[i];
        if (effectiveRank90 === null && covered >= 0.9 * totalEnergy) effectiveRank90 = i + 1;
    }

    const zero = new Float64Array(n);
    return {
        ids: suIds,
        singularValues: sigmas,
        u1: leftVecs[0],
        u2: leftVecs[1] ?? zero,
        v1: rightVecs[0],
        v2: rightVecs[1] ?? zero,
        totalEnergy,
        coveredEnergy: covered / totalEnergy,
        effectiveRank90,
    };
}
