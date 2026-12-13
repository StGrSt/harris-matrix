/**
 * FESTE ANSICHTS-GEOMETRIE (2026-11-17: Inhalts-Fenster von Graph, 3D
 * und 2D und der Inspektor haben feste Position und Größe; Schaltflächen
 * springen nicht in ihrer Position; oben steht nichts außer einem
 * einheitlich großen Info-Fenster):
 *
 * - Die Seite füllt genau den Viewport (`PAGE_HEIGHT`, Flex-Spalte).
 * - Oben nur `ViewTopBar` in fester Höhe `INFO_H`: Info-Fenster (Hinweise,
 *   Banner, Status) + Aktions-Knöpfe; keine Überschrift.
 * - Werkzeuge schweben in der Ansicht (`ViewFloatingBar`).
 * - Die Ansicht füllt den Rest (`flex: 1`), rechts der Inspektor in fester
 *   Breite `INSPECTOR_W` — in Graph, Karte und 3D identisch.
 */
export const PAGE_HEIGHT = 'calc(100dvh - var(--app-shell-header-height, 60px) - 2 * var(--app-shell-padding, 16px))';
export const PAGE_MIN_HEIGHT = 560;
/** Höhe der Kopfzeile = Info-Fenster (ViewTopBar). */
export const INFO_H = 56;
export const INSPECTOR_W = 380;
/** Höhe der Knopfreihe der Editoren unter der Kopfzeile (AppShell rechnet sie in die Kopfhöhe ein). */
export const EDITOR_ROW_H = 36;
