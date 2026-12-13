/**
 * EINHEITLICHER BEWEGUNGSSTIL (2026-11-18: UX Punkt 8 „eine gemeinsame
 * Dauer und Kurve für alle Übergänge, und Rücksicht auf die Systemeinstellung
 * ‚Bewegung reduzieren'"). Gegenstück in CSS: die Variablen `--hma-motion-*`
 * und `--hma-ease*` in `index.css` — beide Stellen gemeinsam ändern.
 *
 * - fast: Rückmeldung auf Zeiger (Hover, Druck)
 * - base: Ein-/Ausblenden, kleine Ortswechsel
 * - slow: Kamerafahrten
 * - morph: Gleiten der Knoten nach „Neu berechnen“
 */
export const MOTION_MS = { fast: 150, base: 250, slow: 600, morph: 750 } as const;

/** Standardkurve für Ortswechsel (= easeInOutCubic). */
export const MOTION_EASE = 'cubic-bezier(0.65, 0, 0.35, 1)';
/** Kurve für Einblenden/Rückmeldung (= easeOutCubic). */
export const MOTION_EASE_OUT = 'cubic-bezier(0.33, 1, 0.68, 1)';

/** JS-Gegenstück zu MOTION_EASE für Animationen per requestAnimationFrame. */
export function easeInOutCubic(t: number): number {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Systemeinstellung „Bewegung reduzieren“. */
export function prefersReducedMotion(): boolean {
    try {
        return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
        return false;
    }
}
