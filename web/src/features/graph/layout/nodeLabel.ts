/**
 * Knoten-Beschriftung: Breiten-Abschätzung, Box-Wachstum und Schrift-Fit
 * (2026-07-26 abends, Fall „X-Finds-from-1192+" in einem Testprojekt):
 * lange Namen liefen weit über die Box hinaus.
 *
 * Regel (der Name passt in den Knoten, oder der Knoten wird
 * größer), in dieser Reihenfolge:
 *   1. Passt der Name in die Standard-Box (NODE_W)? → alles bleibt wie es war.
 *   2. Sonst WÄCHST die Box mit — bis MAX_NODE_W (3× NODE_W). Die Breite
 *      geht als `widthOfSu` in ELK, das Layout rechnet also von Anfang an
 *      mit der echten Größe (kein nachträgliches Überlappen).
 *   3. Reicht auch das nicht, SCHRUMPFT die Schrift bis MIN_FONT_SIZE.
 *   4. Extremfälle darunter werden mit „…" gekürzt (Vollname im Tooltip).
 *
 * Die Breiten-Schätzung muss DETERMINISTISCH und überall gleich sein:
 * das Layout läuft im Web Worker und in Node-Debug-Skripten, wo es weder
 * Canvas-Messung noch DOM gibt. Darum eine Zeichen-Tabelle in Vielfachen
 * der Schriftgröße (kalibriert an der UI-Schrift bei 14 px) plus ein
 * expliziter Sicherheits-Zuschlag (SAFETY) — eine zu schmal geratene Box
 * ließe den Text wieder überstehen, ein paar Pixel Luft kosten nichts.
 */

import type { SuTypeShape } from '../../../state/types/domain';
import { NODE_W } from './types';

/**
 * Standard-Schriftgröße der Knoten-Beschriftung (px). Seit 2026-09-03 auf
 * die Boxen der Layout-Engine abgestimmt (34×19, seit layer-engine 3.1.0
 * 44×26; vorher 14 px für 88×40).
 */
export const LABEL_FONT_SIZE = 11;
/** Untergrenze der Schrumpfung — darunter ist nichts mehr lesbar. */
export const LABEL_MIN_FONT_SIZE = 6;
/** Seitliches Polster zwischen Text und Box-Rand (px, je Seite). */
const LABEL_PAD = 3;
/** Obergrenze der Box-Breite: darüber wird die Schrift kleiner statt der Knoten breiter. */
export const MAX_NODE_W = NODE_W * 3;

/** Zeichenbreiten als Vielfache der Schriftgröße (UI-Sans, Mittelwerte). */
const NARROW = 'iljtfIJ.,:;|!\'`()[]{}/\\-';
const WIDE = 'mwMW@%';
function charFactor(ch: string): number {
    if (ch === ' ') return 0.26;
    if (NARROW.includes(ch)) return 0.31;
    if (WIDE.includes(ch)) return 0.82;
    if (ch >= '0' && ch <= '9') return 0.56;
    if (ch >= 'a' && ch <= 'z') return 0.52;
    if (ch >= 'A' && ch <= 'Z') return 0.66;
    if (ch === '+' || ch === '=' || ch === '<' || ch === '>' || ch === '~') return 0.58;
    return 0.6; // Umlaute, Sonderzeichen, Unbekanntes
}

/**
 * Sicherheits-Zuschlag auf die Schätzung. Die Zeichen-Tabelle liegt gegen
 * die echte Renderbreite leicht zu niedrig (am Fall oben gemessen:
 * geschätzt 124 px gegen ~130 px gerendert) — und eine zu SCHMAL geratene
 * Box würde den Text wieder überstehen lassen, also lieber ein paar Pixel
 * Luft. Fließt in Dimensionierung UND Schrift-Fit ein, damit beide
 * dieselbe Reserve verwenden.
 */
const SAFETY = 1.08;

/** Geschätzte Textbreite in px (ohne Sicherheits-Zuschlag). */
export function estimateTextWidth(text: string, fontSize: number): number {
    let units = 0;
    for (const ch of text) units += charFactor(ch);
    return units * fontSize;
}

/** Geschätzte Textbreite inkl. Sicherheits-Zuschlag — Basis aller Fit-Rechnungen. */
function neededWidth(text: string, fontSize: number): number {
    return estimateTextWidth(text, fontSize) * SAFETY;
}

/**
 * Gruppen-Beschriftung im Rahmen. Die Layout-Engine hält oben im Rahmen je
 * Schachtel-Ebene `grpLbl` = 15 px frei (README layer-engine, `G.rects`),
 * kennt aber die Namensbreite nicht: die geht als `groups[].minW` hinein
 * (Rahmen-Mindestbreite, Etappe 4 rückt die rechte Wand nach). Schrift und
 * Polster hier, damit Adapter und Renderer dieselben Maße verwenden
 * (2026-09-03: der Text überdeckt keinen Knoten und keine Untergruppe).
 */
export const GROUP_LABEL_BAND = 15;
export const GROUP_LABEL_FONT = 11;
export const GROUP_LABEL_PAD = 5;

/** Mindestbreite eines Gruppen-Rahmens, damit der Name samt Polster hineinpasst (px). */
export function desiredGroupWidth(name: string): number {
    return Math.ceil(neededWidth(name, GROUP_LABEL_FONT) + 2 * GROUP_LABEL_PAD);
}

/**
 * Vertikales Beschriftungs-Kästchen einer Periode LINKS außerhalb des Bands
 * (GraphView + svgWriter). Seit 2026-09-15 (der Periodenname wurde vom
 * eigenen Rahmen abgeschnitten — der Rahmen passt sich der Größe an):
 * die Kästchen-HÖHE folgt dem Text (Breite × SAFETY + Polster) und wird
 * NICHT mehr auf die Bandhöhe gedeckelt — vorher ragte der Text bei
 * schmalen Bändern über das Kästchen hinaus. Damit sich Kästchen
 * benachbarter schmaler Bänder seltener überlappen, schrumpft die Schrift
 * zuerst von BAND_LABEL_FONT bis BAND_LABEL_MIN_FONT, bis der Text in die
 * Bandhöhe passt; reicht das nicht, ragt das Kästchen über das Band hinaus.
 */
export const BAND_LABEL_FONT = 26;
export const BAND_LABEL_MIN_FONT = 14;
const BAND_LABEL_PAD = 7;

export function bandLabelBox(name: string, bandHeight: number): { fontSize: number; length: number } {
    const lengthFor = (fs: number) => Math.max(fs + 12, Math.ceil(neededWidth(name, fs) + 2 * BAND_LABEL_PAD));
    let fs = BAND_LABEL_FONT;
    while (fs > BAND_LABEL_MIN_FONT && lengthFor(fs) > bandHeight) fs -= 1;
    return { fontSize: fs, length: lengthFor(fs) };
}

/**
 * Anteil der Box-Breite, der auf Höhe der Beschriftung tatsächlich zur
 * Verfügung steht. Beim Rechteck die volle Breite; bei Formen, die zum
 * Rand hin schmaler werden, entsprechend weniger.
 *
 * Hergeleitet für eine Box NODE_H=40 (ry=20) und eine Textzeile, die
 * ±5 px um die Mittellinie belegt (halbe Versalhöhe bei 14 px), also
 * t/ry = 0,25 — plus etwas Reserve:
 *   Ellipse         √(1−0,25²) = 0,97 → 0,90 (die Rundung wirkt optisch enger)
 *   Raute           1 − 0,25   = 0,75 → 0,72
 *   Sechseck        1 − 2·(w/4)/w·0,25 = 0,875 → 0,86
 *   Parallelogramm  1 − 0,22 (fester Schrägversatz)      → 0,78
 *   Achteck         volle Breite im Textband (c=12 > 5)  → 0,95
 */
export function shapeTextFraction(shape: SuTypeShape | undefined): number {
    switch (shape) {
        case 'ELLIPSE': return 0.90;
        case 'DIAMOND': return 0.72;
        case 'HEXAGON': return 0.86;
        case 'PARALLELOGRAM': return 0.78;
        case 'OCTAGON': return 0.95;
        // Moderne Formen (2026-07-31): Kappen/Kerben/Rundungen fressen
        // seitlich Platz — auf Textband-Höhe (±¼h um die Mitte) bleibt:
        case 'PILL': return 0.82;      // Halbkreis-Kappen à ~h/2
        case 'SQUIRCLE': return 0.92;  // weiche Ecken, Mitte fast voll
        case 'LEAF': return 0.80;      // eine stark gerundete Ecke je Seite
        case 'NOTCH': return 0.74;     // konkave Kerben ragen bis ~0,24·h hinein
        case 'CHAMFER': return 0.88;   // Fase liegt außerhalb des Textbands
        case 'TRAPEZOID': return 0.84; // Schrägen fressen oben Platz
        case 'ROUNDHEX': return 0.84;  // wie Sechseck, Rundung minimal enger
        case 'SHIELD': return 0.90;    // Spitze liegt unter dem Textband
        case 'DOGEAR': return 0.90;    // Knick nur oben rechts
        case 'LENS': return 0.70;      // seitliche Spitzen wie Raute, weicher
        default: return 1;
    }
}

/** Nutzbare Textbreite einer Box (Breite abzüglich Polster und Form-Verjüngung). */
function usableWidth(boxWidth: number, shape: SuTypeShape | undefined): number {
    return Math.max(8, boxWidth * shapeTextFraction(shape) - 2 * LABEL_PAD);
}

/**
 * Form-Annahme der BOX-DIMENSIONIERUNG. Die Breite muss VOR ELK feststehen,
 * das Layout kennt die Typ-Formen aber nicht (die liegen im suTypeSlice und
 * sind reine Render-Information). Statt die Layout-Signatur dafür
 * aufzubohren, wird konservativ mit dem Ellipsen-Faktor dimensioniert:
 * Rechtecke werden dadurch minimal breiter als nötig, Ellipsen (der
 * gemeldete Fall) passen exakt. Die tatsächliche Form fließt nur noch in
 * den Schrift-Fit des Renderers ein — Formwechsel im Typen-Menü lösen so
 * KEIN Re-Layout aus.
 */
const SIZING_SHAPE: SuTypeShape = 'ELLIPSE';

/**
 * Box-Breite für eine Beschriftung: NODE_W, solange der Name hineinpasst —
 * sonst so breit wie nötig, gedeckelt auf MAX_NODE_W. Auf 4 px gerundet,
 * damit die Geometrie glatt bleibt.
 */
export function nodeWidthForLabel(name: string): number {
    const need = neededWidth(name, LABEL_FONT_SIZE);
    if (need <= usableWidth(NODE_W, SIZING_SHAPE)) return NODE_W;
    const want = (need + 2 * LABEL_PAD) / shapeTextFraction(SIZING_SHAPE);
    return Math.min(MAX_NODE_W, Math.ceil(want / 4) * 4);
}

/**
 * Wunsch-Breite einer Box für `name` bei Standard-Schrift (2026-09-03):
 * die Layout-Engine liefert feste Boxen (44×26 seit 3.1.0); der Adapter verbreitert eine
 * Box nachträglich bis zu diesem Wert, sofern daneben Platz ist. Nie
 * kleiner als `baseWidth`, auf 2 px gerundet.
 */
export function desiredNodeWidth(name: string, baseWidth: number): number {
    const need = neededWidth(name, LABEL_FONT_SIZE);
    if (need <= usableWidth(baseWidth, SIZING_SHAPE)) return baseWidth;
    const want = (need + 2 * LABEL_PAD) / shapeTextFraction(SIZING_SHAPE);
    return Math.ceil(want / 2) * 2;
}

/**
 * Schriftgröße, mit der `name` in eine Box der Breite `boxWidth` passt —
 * normal LABEL_FONT_SIZE, bei Überlänge kleiner (bis LABEL_MIN_FONT_SIZE).
 * Auf halbe px gerundet: identische Namen bekommen identische Schrift.
 */
export function fittedFontSize(name: string, boxWidth: number, shape?: SuTypeShape): number {
    const avail = usableWidth(boxWidth, shape);
    const need = neededWidth(name, LABEL_FONT_SIZE);
    if (need <= avail) return LABEL_FONT_SIZE;
    const scaled = (LABEL_FONT_SIZE * avail) / need;
    return Math.max(LABEL_MIN_FONT_SIZE, Math.floor(scaled * 2) / 2);
}

/**
 * Beschriftung, notfalls mit „…" gekürzt: greift erst, wenn der Name
 * selbst bei MIN_FONT_SIZE in der (bereits maximal gewachsenen) Box nicht
 * unterkommt. Der vollständige Name bleibt über den Tooltip erreichbar.
 */
export function fitLabel(name: string, boxWidth: number, shape?: SuTypeShape): string {
    const fontSize = fittedFontSize(name, boxWidth, shape);
    const avail = usableWidth(boxWidth, shape);
    if (neededWidth(name, fontSize) <= avail) return name;
    let cut = name.length - 1;
    while (cut > 1 && neededWidth(`${name.slice(0, cut)}…`, fontSize) > avail) cut--;
    return `${name.slice(0, cut)}…`;
}
