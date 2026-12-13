/**
 * Größe des SU-Vorrats (2026-11-10, vorher 100):
 * so viele SUs legt ein neues Projekt an, und so viele Nummern
 * zeigt der Picker. KEINE Obergrenze mehr für verwendete SUs (2026-12-13:
 * das Kontingent je Konto ist mit Server und Abo entfallen).
 */
export const SU_LIMIT = 1000;

/** SUs, die „Neues Projekt" (Dashboard) anlegt — eine Quelle, wie in der Android-App. */
export const INITIAL_SU_COUNT = SU_LIMIT;

/**
 * Visueller Swipe-Effekt (leichte horizontale Verschiebung beim Wischen).
 * Kann in Einstellungen deaktiviert werden.
 */
export const SWIPE_ANIMATION_ENABLED = true;
