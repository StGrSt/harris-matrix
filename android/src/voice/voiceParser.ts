/**
 * SPRACHBEFEHLE (2026-11-14): Spracheingabe am mobilen Gerät mit einfachen,
 * fest definierten Befehlen — kein KI-Agent.
 * Rein, ohne React/Expo — testbar in Node.
 *
 * Grammatik (Deutsch):
 *   <SU>                              → zur SU springen
 *   [<SU-Liste>] REL <SU-Liste> [REL <SU-Liste> …]
 *                                     → Kette; fehlt der Anfang, ist es die
 *                                       gerade angezeigte SU
 *   stopp | stop | fertig | ende       → bestätigen und beenden (auch am Ende
 *                                       eines Befehls)
 *   abbrechen | verwerfen             → verwerfen und beenden
 *   REL über   = „über", „liegt über", „ist jünger (als)", „ist später (als)"
 *   REL unter  = „unter", „liegt unter", „ist älter (als)", „ist früher (als)"
 *   [<SU>] zeitgleich|ist zeitgleich (mit) <SU-Liste>   → Zeitgleich-Paare
 *   [<SU>] gleich|ist gleich (mit|wie) <SU-Liste>        → Gleichsetzungen
 *     genau EINE SU vorn (fehlt sie: angezeigte SU), genau ein solches Wort,
 *     NIE mit über/unter in einem Satz (2026-11-14).
 *   Listen-Trenner: Komma, „und", „sowie" — oder einfach hintereinander.
 *   Bereich: „(von) 20 bis 25" = alle vorhandenen SUs mit Nummer 20…25 (max. 200).
 *   NEUE SUs (2026-12-03, Beispiel „102 über 210 bis 220" mit Nummern, zu denen es
 *   keine SU gibt — sie werden automatisch angelegt): in einer KETTE (über/unter)
 *   steht eine Nummer ohne SU für eine NEUE SU (Platzhalter-Id `newSuId`, angelegt wird
 *   erst beim Übernehmen); ein Bereich bis 200 Nummern nennt dann JEDE Nummer, größere
 *   Bereiche weiter nur die vorhandenen. Die Zerlegung einer „Zahlenwurst" in vorhandene
 *   Nummern geht vor. Springen, gleich/zeitgleich und Zuordnungen legen NICHTS an.
 * Kette: die erste Stufe ganz mit der nächsten, danach setzt sie an der
 * ZULETZT genannten SU fort: „1 über 2 über 3, 4, 5" = 1→2, 2→3, 2→4, 2→5;
 * „56 über 80 81 82 über 83 84" = 56→80/81/82, 82→83/84.
 * Beginnt ein Satz mit „über"/„unter", ist der Anfang `currentSuId` — der
 * Aufrufer gibt dort das Ende der vorigen Kette (Satz wegen Sprechpause
 * geteilt) bzw. die angesprungene oder angezeigte SU.
 */
import type { ID } from '@hma/state/types/domain';

export type Rel = 'above' | 'below' | 'sameAs' | 'contemporary';

/** Platzhalter-Id einer SU, die es noch nicht gibt (wird beim Übernehmen angelegt). */
const NEW_SU_PREFIX = 'new-su:';
export const newSuId = (name: string): ID => `${NEW_SU_PREFIX}${name}`;
export const isNewSuId = (id: ID): boolean => id.startsWith(NEW_SU_PREFIX);
/** Name der anzulegenden SU zu einer Platzhalter-Id. */
export const newSuName = (id: ID): string => id.slice(NEW_SU_PREFIX.length);
export type PairKind = 'sameAs' | 'contemporary';

export type VoiceCommand =
    | { kind: 'empty' }
    | { kind: 'stop' }
    | { kind: 'cancel' }
    | { kind: 'navigate'; suId: ID; stop: boolean }
    /** levels in Sprechfolge; edges from = jünger (oben). */
    | { kind: 'chain'; levels: ID[][]; edges: { from: ID; to: ID }[]; stop: boolean }
    /** „X zeitgleich/gleich Y, Z" (2026-11-14): je ein Paar subject–other; NIE mit über/unter verkettet. */
    | { kind: 'pairs'; pairKind: PairKind; subject: ID; others: ID[]; stop: boolean }
    /** „X, Y in (neue) Gruppe G" / „aus Gruppe G" (2026-11-14): SUs als Mitglieder, Gruppen als Untergruppen. */
    | { kind: 'group'; op: AssignOp; items: VoiceItem[]; target: GroupTarget; stop: boolean }
    /** „X, Y in/aus Periode|Phase|Subphase|Gruppenphase|Typ|Subtyp Z" (2026-11-14): nur SUs. */
    | { kind: 'assign'; category: AssignCategory; op: AssignOp; suIds: ID[]; target: AssignTarget | null; spoken: string; stop: boolean; newSubtype?: boolean }
    | {
          kind: 'error';
          /**
           * 'missing-sus' = verstanden, aber im Projekt gibt es keine SU mit dieser Nummer (und der
           * Befehl legt keine an).
           */
          reason: 'unknown-names' | 'missing-sus' | 'ambiguous' | 'no-relation' | 'empty-level' | 'no-current' | 'mixed' | 'one-subject' | 'group-exists' | 'no-new' | 'only-sus' | 'ambiguous-target';
          words: string[];
      };

export type AssignOp = 'add' | 'remove';
export type AssignCategory = 'period' | 'groupPhase' | 'type' | 'subtype';
/** Ziel einer Zuordnung: Periode/Gruppenphase per Id, Typ per Name, Subtyp per Typ + Name. */
export interface AssignTarget {
    id: string;
    name: string;
    typeName?: string;
}

export type VoiceItem = { type: 'su' | 'group'; id: ID };

/** Vorschlag für einen unbekannten Gruppennamen: gleiche Nummer, ähnlicher Anfang („objekt4" ↔ „obj.4"). */
export interface GroupSuggestion {
    groupId: ID;
    /** Gesprochener Schlüssel ohne Trennzeichen, z. B. „objekt4". */
    spokenKey: string;
    /** Gesprochener Buchstaben-Anfang, z. B. „objekt". */
    spokenPrefix: string;
    /** Geschriebener Anfang des Gruppennamens samt Satzzeichen, z. B. „obj.". */
    writtenPrefix: string;
}

export type GroupTarget =
    | { kind: 'existing'; groupId: ID }
    | { kind: 'new'; name: string }
    | { kind: 'unknown'; spoken: string; suggestion: GroupSuggestion | null };

/**
 * Gruppen-Aliase (2026-11-14, Beispiel: „obj.4" wird als „Objekt 4" gesprochen,
 * der Alias gilt auch für die anderen „obj."): `prefixes` ersetzt einen gesprochenen
 * Anfang durch den geschriebenen (für ALLE Gruppen), `single` ordnet einen
 * gesprochenen Schlüssel genau einer Gruppe zu.
 */
export interface GroupAliases {
    prefixes: { spoken: string; written: string }[];
    single: Record<string, ID>;
}

export const NO_ALIASES: GroupAliases = { prefixes: [], single: {} };

export interface VoiceIndex {
    /** normalisierter Schlüssel → SU-Ids (mehr als eine = mehrdeutig). */
    byKey: Map<string, ID[]>;
    /** Längste Namenslänge in Wörtern (Suchfenster). */
    maxWords: number;
    /** Rein numerische Namen (ohne SU-Vorsilbe), aufsteigend — für Bereiche „20 bis 25". */
    numeric: { n: number; id: ID }[];
    /** Gruppen mit Vergleichsschlüssel (Name und voller Name). */
    groups: { id: ID; name: string; keys: string[] }[];
    aliases: GroupAliases;
    /** Perioden-Baum flach: Tiefe 0 = Periode, 1 = Phase, ≥ 2 = Subphase. */
    periods: { id: ID; name: string; key: string; depth: number }[];
    groupPhases: { id: ID; name: string; key: string }[];
    suTypes: { name: string; key: string; subtypes: { name: string; key: string }[] }[];
}

/** Weitere Strukturen für Zuordnungs-Befehle (Perioden, Gruppenphasen, Typen). */
export interface VoiceStructures {
    periods?: { id: ID; name: string; subPeriodIds?: ID[] }[];
    groupPhases?: { id: ID; name: string }[];
    suTypes?: { name: string; subtypes?: { name: string }[] }[];
}

/** Gruppenname → Vergleichsschlüssel: klein, ohne Leer- und Satzzeichen („obj.4" → „obj4"). */
export function groupKey(raw: string): string {
    return raw.toLowerCase().replace(/[\s.\-_/,;:]+/g, '');
}

const REL_PHRASES: { words: string[]; rel: Rel }[] = [
    ['liegt', 'über'], ['ist', 'jünger', 'als'], ['ist', 'jünger'], ['jünger', 'als'], ['jünger'],
    ['ist', 'später', 'als'], ['ist', 'später'], ['später', 'als'], ['später'], ['über'],
].map(words => ({ words, rel: 'above' as Rel })).concat(
    [
        ['liegt', 'unter'], ['ist', 'älter', 'als'], ['ist', 'älter'], ['älter', 'als'], ['älter'],
        ['ist', 'früher', 'als'], ['ist', 'früher'], ['früher', 'als'], ['früher'], ['unter'],
    ].map(words => ({ words, rel: 'below' as Rel })),
    [
        ['ist', 'zeitgleich', 'mit'], ['ist', 'zeitgleich'], ['zeitgleich', 'mit'], ['zeitgleich'],
        ['ist', 'zeit', 'gleich', 'mit'], ['ist', 'zeit', 'gleich'], ['zeit', 'gleich', 'mit'], ['zeit', 'gleich'],
    ].map(words => ({ words, rel: 'contemporary' as Rel })),
    [
        ['ist', 'gleich', 'mit'], ['ist', 'gleich', 'wie'], ['ist', 'gleich'], ['gleich', 'mit'], ['gleich', 'wie'], ['gleich'],
    ].map(words => ({ words, rel: 'sameAs' as Rel })),
).sort((a, b) => b.words.length - a.words.length);

const STOP_WORDS = new Set(['stopp', 'stop', 'fertig', 'ende']); // „aus“ nicht (2026-11-14): kommt in „aus Gruppe …“ vor
const CANCEL_WORDS = new Set(['abbrechen', 'verwerfen']);
const SEPARATORS = new Set([',', 'und', 'sowie', 'komma', ';']);
/** Gesprochene Satzzeichen in Namen. */
const SPOKEN_CHARS: Record<string, string> = { punkt: '.', strich: '', bindestrich: '', minus: '', unterstrich: '', schrägstrich: '/' };

/** Name → Vergleichsschlüssel: klein, ohne Leer-/Trennzeichen, ohne „SU"-Vorsilbe. */
export function nameKey(raw: string): string {
    let s = raw.toLowerCase().replace(/[\s\-_]+/g, '');
    // „SU 102", „S U 102", „es u 102" → „102" (nur vor Ziffern; „Sud…" bleibt)
    s = s.replace(/^(su|esu|essu|se)(?=\d)/, '');
    return s;
}

export function buildVoiceIndex(
    sus: { id: ID; name: string }[],
    groups: { id: ID; name: string; fullName?: string }[] = [],
    aliases: GroupAliases = NO_ALIASES,
    structures: VoiceStructures = {},
): VoiceIndex {
    const byKey = new Map<string, ID[]>();
    let maxWords = 1;
    for (const su of sus) {
        const k = nameKey(su.name);
        if (!k) continue;
        const list = byKey.get(k);
        if (list) list.push(su.id);
        else byKey.set(k, [su.id]);
        maxWords = Math.max(maxWords, su.name.trim().split(/[\s\-_.]+/).length + 1);
    }
    const numeric: { n: number; id: ID }[] = [];
    for (const [k, ids] of byKey) if (/^\d+$/.test(k) && ids.length === 1) numeric.push({ n: Number(k), id: ids[0] });
    numeric.sort((a, b) => a.n - b.n);
    const groupList = groups.map(g => ({
        id: g.id,
        name: g.name,
        keys: [...new Set([groupKey(g.name), ...(g.fullName ? [groupKey(g.fullName)] : [])])].filter(Boolean),
    }));
    // Perioden-Tiefe aus dem Baum (Wurzeln = keine Mutter).
    const periodList = structures.periods ?? [];
    const childIds = new Set(periodList.flatMap(p => p.subPeriodIds ?? []));
    const byPid = new Map(periodList.map(p => [p.id, p]));
    const depth = new Map<ID, number>();
    const walk = (id: ID, d: number) => {
        if (depth.has(id)) return;
        depth.set(id, d);
        for (const c of byPid.get(id)?.subPeriodIds ?? []) walk(c, d + 1);
    };
    for (const p of periodList) if (!childIds.has(p.id)) walk(p.id, 0);
    return {
        byKey,
        maxWords: Math.min(maxWords, 8),
        numeric,
        groups: groupList,
        aliases,
        periods: periodList.map(p => ({ id: p.id, name: p.name, key: groupKey(p.name), depth: depth.get(p.id) ?? 0 })),
        groupPhases: (structures.groupPhases ?? []).map(p => ({ id: p.id, name: p.name, key: groupKey(p.name) })),
        suTypes: (structures.suTypes ?? []).map(t => ({
            name: t.name,
            key: groupKey(t.name),
            subtypes: (t.subtypes ?? []).map(s => ({ name: s.name, key: groupKey(s.name) })),
        })),
    };
}

/** Gruppe zu einem gesprochenen Schlüssel: Name, Einzel-Alias, Anfangs-Alias; null = keine (oder mehrdeutig). */
export function findGroup(key: string, index: VoiceIndex): ID | null {
    if (!key) return null;
    const exact = (k: string) => {
        const hits = index.groups.filter(g => g.keys.includes(k));
        return hits.length === 1 ? hits[0].id : null;
    };
    const direct = exact(key);
    if (direct) return direct;
    const single = index.aliases.single[key];
    if (single && index.groups.some(g => g.id === single)) return single;
    for (const a of index.aliases.prefixes) {
        if (key.startsWith(a.spoken)) {
            const hit = exact(groupKey(a.written) + key.slice(a.spoken.length));
            if (hit) return hit;
        }
    }
    // „Gruppe" gehört oft zum Namen (2026-11-14: „Gruppe 1" per Sprache angelegt,
    // danach „gruppe 1" nicht erkannt) — mit und ohne vorangestelltes „gruppe" suchen.
    if (key.startsWith('gruppe') && key.length > 'gruppe'.length) return exact(key.slice('gruppe'.length));
    return exact(`gruppe${key}`);
}

/** Vorschlag für einen unbekannten Gruppennamen (gleiche Nummer, Anfang ähnlich) — nur wenn eindeutig. */
export function suggestGroup(key: string, index: VoiceIndex): GroupSuggestion | null {
    const m = /^([a-zäöüß]+)(\d+)$/.exec(key);
    if (!m) return null;
    const [, letters, digits] = m;
    const hits: GroupSuggestion[] = [];
    for (const g of index.groups) {
        const gm = /^(.*?)(\d+)$/.exec(g.name.trim());
        if (!gm || gm[2] !== digits) continue;
        const gl = groupKey(gm[1]);
        if (gl.length < 2) continue;
        const similar = letters.startsWith(gl) || gl.startsWith(letters) || editDistance(letters, gl) <= 2;
        if (similar) hits.push({ groupId: g.id, spokenKey: key, spokenPrefix: letters, writtenPrefix: gm[1] });
    }
    return hits.length === 1 ? hits[0] : null;
}

function editDistance(a: string, b: string): number {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
    }
    return d[a.length][b.length];
}

// ── Zahlwörter (2026-11-14: „10 jünger" kommt manchmal als Wort an) ──
// Die Erkennung liefert Zahlen mal als Ziffern, mal als Wort („zehn",
// „zweihundertdreiundvierzig"). Jedes Token, das GANZ ein deutsches Zahlwort
// ist, wird zu Ziffern. „ein" allein bleibt Wort (Artikel), „eins" nicht.
const UNITS: Record<string, number> = {
    null: 0, eins: 1, ein: 1, eine: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9,
};
const TEENS: Record<string, number> = {
    zehn: 10, elf: 11, zwölf: 12, dreizehn: 13, vierzehn: 14, fünfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19,
};
const TENS: Record<string, number> = {
    zwanzig: 20, dreißig: 30, dreissig: 30, vierzig: 40, fünfzig: 50, sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90,
};

function below100(s: string): number | null {
    if (s === '') return 0;
    if (s in TEENS) return TEENS[s];
    if (s in TENS) return TENS[s];
    if (s in UNITS && s !== 'ein' && s !== 'eine') return UNITS[s];
    const m = /^(.+)und(.+)$/.exec(s);
    if (m && m[1] in UNITS && m[2] in TENS) return UNITS[m[1]] + TENS[m[2]];
    return null;
}

function below1000(s: string): number | null {
    const i = s.indexOf('hundert');
    if (i < 0) return below100(s);
    const head = s.slice(0, i);
    // „hundert", „einhundert", „zweihundert", „neunzehnhundert"
    const h = head === '' || head === 'ein' ? 1 : below100(head);
    const rest = below100(s.slice(i + 'hundert'.length));
    return h === null || h === 0 || rest === null ? null : h * 100 + rest;
}

/** Deutsches Zahlwort → Zahl (bis 999 999); null = kein Zahlwort. */
export function germanNumber(word: string): number | null {
    const s = word.toLowerCase();
    if (s === 'ein' || s === 'eine') return null;
    const i = s.indexOf('tausend');
    if (i < 0) return below1000(s);
    const head = s.slice(0, i);
    const t = head === '' || head === 'ein' ? 1 : below1000(head);
    const rest = below1000(s.slice(i + 'tausend'.length));
    return t === null || t === 0 || rest === null ? null : t * 1000 + rest;
}

function tokenize(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[„“”"!?]/g, ' ')
        .replace(/([,;])/g, ' $1 ')
        .replace(/\.(?=\s|$)/g, ' ') // Satzende-Punkt, nicht „1195.x3"
        .split(/\s+/)
        .filter(Boolean)
        .map(t => {
            const n = germanNumber(t);
            return n === null ? t : String(n);
        });
}

type Tok = { rel: Rel } | { word: string };

function markRelations(tokens: string[]): Tok[] {
    const out: Tok[] = [];
    let i = 0;
    outer: while (i < tokens.length) {
        for (const p of REL_PHRASES) {
            if (p.words.every((w, j) => tokens[i + j] === w)) {
                out.push({ rel: p.rel });
                i += p.words.length;
                continue outer;
            }
        }
        out.push({ word: tokens[i] });
        i++;
    }
    return out;
}

const isDigits = (w: string) => /^\d+$/.test(w);
/**
 * „Zahlenwurst" (2026-11-14: aufeinanderfolgende Zahlen kommen oft als eine
 * Ziffernfolge an, z. B. „37 38 39" → „373839"): Ziffernfolge OHNE
 * eigene SU in vorhandene SU-Nummern zerlegen. Wahl: (1) aufeinanderfolgende
 * Nummern (±1), (2) sonst die einzige Zerlegung, (3) sonst die einzige mit
 * gleich langen Teilen; sonst null (mehrdeutig/keine).
 */
function splitDigits(w: string, index: VoiceIndex): ID[] | null {
    if (w.length < 2 || w.length > 24) return null;
    const one = (k: string) => {
        if (k.length > 1 && k.startsWith('0')) return null;
        const ids = index.byKey.get(k);
        return ids && ids.length === 1 ? ids[0] : null;
    };
    const all: string[][] = [];
    const walk = (pos: number, parts: string[]) => {
        if (all.length > 500) return; // Deckel gegen Kombinatorik
        if (pos === w.length) {
            if (parts.length >= 2) all.push([...parts]);
            return;
        }
        if (parts.length >= 10) return;
        for (let len = 1; len <= Math.min(6, w.length - pos); len++) {
            const part = w.slice(pos, pos + len);
            if (!one(part)) continue;
            parts.push(part);
            walk(pos + len, parts);
            parts.pop();
        }
    };
    walk(0, []);
    if (all.length === 0) return null;
    const toIds = (parts: string[]) => parts.map(p => one(p)!);
    const consecutive = all.filter(ps => ps.every((p, i) => i === 0 || Math.abs(Number(p) - Number(ps[i - 1])) === 1 && Math.sign(Number(p) - Number(ps[i - 1])) === Math.sign(Number(ps[1]) - Number(ps[0]))));
    if (consecutive.length >= 1) return toIds(consecutive.sort((a, b) => b.length - a.length)[0]);
    if (all.length === 1) return toIds(all[0]);
    const even = all.filter(ps => ps.every(p => p.length === ps[0].length));
    return even.length === 1 ? toIds(even[0]) : null;
}

/** Höchstens so viele SUs je Bereich (Schutz gegen Fehlerkennung wie „1 bis 1000"). */
const MAX_RANGE = 200;

/** Wörter einer Stufe → SU-Ids (gierig, längster Name zuerst; zwei reine Zahlen werden nie verbunden). */
/**
 * `missing` (2026-12-03: „102 über 210 bis 220" richtig transkribiert, Meldung
 * „nicht erkannt"): Zahlen/Bereiche, die verstanden wurden, zu denen es aber keine SU
 * gibt — eigene Meldung statt „nicht erkannt".
 */
type Errors = { unknown: string[]; ambiguous: string[]; missing: string[] };
const noErrors = (): Errors => ({ unknown: [], ambiguous: [], missing: [] });

/** Fehler-Befehl aus den gesammelten Namens-Fehlern; null = keine. Unverstandenes geht vor. */
function nameError(errors: Errors): VoiceCommand | null {
    if (errors.unknown.length) return { kind: 'error', reason: 'unknown-names', words: errors.unknown };
    if (errors.missing.length) return { kind: 'error', reason: 'missing-sus', words: errors.missing };
    if (errors.ambiguous.length) return { kind: 'error', reason: 'ambiguous', words: errors.ambiguous };
    return null;
}

function resolveNames(words: string[], index: VoiceIndex, errors: Errors, allowNew: boolean): ID[] {
    return resolveItems(words, index, errors, false, allowNew).map(x => x.id);
}

/** Nummer als SU-Name einer neuen SU („007" → „7"); null = zu lang für eine SU-Nummer. */
function newNumberName(w: string): string | null {
    return w.length <= 9 ? String(Number(w)) : null;
}

/** Gruppe ab Position i (längste Spanne bis 5 Wörter); null = keine. */
function groupAt(words: string[], i: number, index: VoiceIndex): { len: number; id: ID } | null {
    for (let len = Math.min(5, words.length - i); len >= 1; len--) {
        const span = words.slice(i, i + len);
        if (span.some(x => SEPARATORS.has(x))) continue;
        const id = findGroup(groupKey(span.map(x => SPOKEN_CHARS[x] ?? x).join('')), index);
        if (id) return { len, id };
    }
    return null;
}

/**
 * Wörter → SUs (und mit `allowGroups` Gruppen). SU-Namen haben Vorrang;
 * „gruppe <Name>" in der Liste erzwingt eine Gruppe.
 */
function resolveItems(words: string[], index: VoiceIndex, errors: Errors, allowGroups: boolean, allowNew = false): VoiceItem[] {
    const items: VoiceItem[] = [];
    const ids: ID[] = []; // SU-Ids (Bereiche/Aufteilung wie bisher)
    const pushGroup = (id: ID) => {
        if (!items.some(x => x.type === 'group' && x.id === id)) items.push({ type: 'group', id });
    };
    const flushSus = () => {
        for (const id of ids.splice(0)) if (!items.some(x => x.type === 'su' && x.id === id)) items.push({ type: 'su', id });
    };
    let i = 0;
    while (i < words.length) {
        const w = words[i];
        if (SEPARATORS.has(w) || w === 'als' || w === 'die' || w === 'der' || w === 'das' || w === 'von' || w === 'mit' || w === 'wie') {
            i++;
            continue;
        }
        if (allowGroups && w === 'gruppe') {
            const g = groupAt(words, i + 1, index);
            if (g) {
                flushSus();
                pushGroup(g.id);
                i += 1 + g.len;
            } else {
                errors.unknown.push(words.slice(i, i + 3).join(' '));
                i += 2;
            }
            continue;
        }
        // „hundert eins" langsam gesprochen kommt als „100 1" (2026-11-14: je nach
        // Sprechgeschwindigkeit „100 1" oder „101"): volle Hundert/Tausend + kleinere Zahl
        // OHNE Trenner = eine Zahl, wenn es diese SU gibt. Getrennt: „100 und 1".
        if (isDigits(w) && words[i + 1] !== undefined && isDigits(words[i + 1])) {
            const a = Number(w);
            const b = Number(words[i + 1]);
            const step = a >= 1000 && a % 1000 === 0 ? 1000 : a >= 100 && a % 100 === 0 ? 100 : 0;
            const merged = step && b > 0 && b < step ? index.byKey.get(String(a + b)) : undefined;
            if (merged && merged.length === 1) {
                ids.push(merged[0]);
                i += 2;
                continue;
            }
        }
        // Bereich „20 bis 25" (2026-11-14): alle vorhandenen SUs mit numerischem Namen dazwischen.
        if (isDigits(w) && words[i + 1] === 'bis' && words[i + 2] !== undefined && isDigits(words[i + 2])) {
            const a = Number(w);
            const b = Number(words[i + 2]);
            const [lo, hi] = a <= b ? [a, b] : [b, a];
            const inRange = index.numeric.filter(x => x.n >= lo && x.n <= hi);
            if (allowNew && hi - lo + 1 <= MAX_RANGE && hi <= 999_999_999) {
                // Kette: JEDE Nummer des Bereichs — vorhandene SUs, sonst neue (Platzhalter).
                const have = new Map(inRange.map(x => [x.n, x.id]));
                for (let n = lo; n <= hi; n++) {
                    const known = index.byKey.get(String(n));
                    if (known && known.length > 1) {
                        errors.ambiguous.push(String(n));
                        continue;
                    }
                    const id = have.get(n) ?? known?.[0] ?? newSuId(String(n));
                    if (!ids.includes(id)) ids.push(id);
                }
            } else if (inRange.length === 0) errors.missing.push(`${w} bis ${words[i + 2]}`);
            else if (inRange.length > MAX_RANGE) errors.unknown.push(`${w} bis ${words[i + 2]}`);
            else for (const x of inRange) if (!ids.includes(x.id)) ids.push(x.id);
            i += 3;
            continue;
        }
        let hit: { len: number; ids: ID[] } | null = null;
        for (let len = Math.min(index.maxWords, words.length - i); len >= 1; len--) {
            const span = words.slice(i, i + len);
            if (span.some(x => SEPARATORS.has(x))) continue;
            if (len > 1 && span.some((x, j) => j > 0 && isDigits(x) && isDigits(span[j - 1]))) continue;
            const key = nameKey(span.map(x => SPOKEN_CHARS[x] ?? x).join(''));
            const found = index.byKey.get(key);
            if (found) {
                hit = { len, ids: found };
                break;
            }
        }
        if (!hit) {
            // Gruppe in der Liste (nur bei Gruppen-Befehlen): „obj 3" ohne SU dieses Namens.
            const g = allowGroups ? groupAt(words, i, index) : null;
            if (g) {
                flushSus();
                pushGroup(g.id);
                i += g.len;
                continue;
            }
            // „3, 4" kommt von der Erkennung teils als „34" (2026-11-14): gibt es keine SU 34,
            // aber GENAU eine Aufteilung in zwei vorhandene Nummern, gilt diese.
            const split = isDigits(w) ? splitDigits(w, index) : null;
            if (split) {
                for (const id of split) if (!ids.includes(id)) ids.push(id);
            } else if (!isDigits(w)) errors.unknown.push(w);
            else {
                const fresh = allowNew ? newNumberName(w) : null;
                if (fresh === null) errors.missing.push(w);
                else if (!ids.includes(newSuId(fresh))) ids.push(newSuId(fresh));
            }
            i++;
            continue;
        }
        if (hit.ids.length > 1) errors.ambiguous.push(words.slice(i, i + hit.len).join(' '));
        else if (!ids.includes(hit.ids[0])) ids.push(hit.ids[0]);
        i += hit.len;
    }
    flushSus();
    return items;
}

// ── Gruppen-Befehl ─────────────────────────────────────────────────────────

type MarkerCategory = 'group' | AssignCategory;
/** Kategorie-Wörter; „phase"/„subphase"/„periode" = Periodenbaum (Tiefe als Vorzug). */
const CATEGORY_WORDS: Record<string, { category: MarkerCategory; depth?: number }> = {
    gruppe: { category: 'group' },
    periode: { category: 'period', depth: 0 },
    phase: { category: 'period', depth: 1 },
    subphase: { category: 'period', depth: 2 },
    unterphase: { category: 'period', depth: 2 },
    gruppenphase: { category: 'groupPhase' },
    typ: { category: 'type' },
    typen: { category: 'type' },
    subtyp: { category: 'subtype' },
    untertyp: { category: 'subtype' },
};
const ADD_PREP = new Set(['in', 'zur', 'zu', 'zum', 'ist']);
const REMOVE_PREP = new Set(['aus', 'von', 'vom']);
const ARTICLES = new Set(['die', 'der', 'den', 'dem', 'das', 'eine', 'einer', 'einen', 'ein']);

interface Marker {
    start: number;
    /** Index des letzten Kategorie-Worts (danach beginnt der Name). */
    end: number;
    category: MarkerCategory;
    depth?: number;
    op: AssignOp;
    isNew: boolean;
}

/**
 * Marker „in|zur|aus (die|eine) (neue) <Kategorie>" (2026-11-14). „gruppen
 * phase" in zwei Wörtern = Gruppenphase. Ohne Präposition davor ist das
 * Kategorie-Wort Teil der Liste („gruppe 1 37 in …").
 */
function findAssignMarker(tokens: string[]): Marker | null {
    for (let c = 0; c < tokens.length; c++) {
        let cat = CATEGORY_WORDS[tokens[c]];
        if (!cat) continue;
        let j = c - 1;
        if (tokens[c] === 'phase' && tokens[j] === 'gruppen') {
            cat = CATEGORY_WORDS.gruppenphase;
            j--;
        }
        let isNew = false;
        if (tokens[j] === 'neue' || tokens[j] === 'neuen' || tokens[j] === 'neuer' || tokens[j] === 'neuem' || tokens[j] === 'neues') {
            isNew = true;
            j--;
        }
        if (ARTICLES.has(tokens[j])) j--;
        const prep = tokens[j];
        if (prep !== undefined && (ADD_PREP.has(prep) || REMOVE_PREP.has(prep))) {
            return { start: j, end: c, category: cat.category, depth: cat.depth, op: REMOVE_PREP.has(prep) ? 'remove' : 'add', isNew };
        }
    }
    return null;
}

/** Ziel eines Zuordnungs-Befehls im Index; 'ambiguous' bei mehreren Treffern. */
function findAssignTarget(category: AssignCategory, key: string, index: VoiceIndex, depth?: number): AssignTarget | 'ambiguous' | null {
    const one = <T>(hits: T[]): T | 'ambiguous' | null => (hits.length === 1 ? hits[0] : hits.length > 1 ? 'ambiguous' : null);
    if (category === 'period') {
        const hits = index.periods.filter(p => p.key === key);
        const atDepth = depth === undefined ? [] : hits.filter(p => (depth >= 2 ? p.depth >= 2 : p.depth === depth));
        const hit = one(atDepth.length ? atDepth : hits);
        return hit && hit !== 'ambiguous' ? { id: hit.id, name: hit.name } : hit;
    }
    if (category === 'groupPhase') {
        const hit = one(index.groupPhases.filter(p => p.key === key));
        return hit && hit !== 'ambiguous' ? { id: hit.id, name: hit.name } : hit;
    }
    if (category === 'type') {
        const hit = one(index.suTypes.filter(t => t.key === key));
        return hit && hit !== 'ambiguous' ? { id: hit.name, name: hit.name } : hit;
    }
    const hits = index.suTypes.flatMap(t => t.subtypes.filter(s => s.key === key).map(s => ({ typeName: t.name, name: s.name })));
    const hit = one(hits);
    return hit && hit !== 'ambiguous' ? { id: `${hit.typeName}/${hit.name}`, name: hit.name, typeName: hit.typeName } : hit;
}

const NAME_FILLERS = new Set(['namens', 'mit', 'dem', 'namen', 'name']);

/** Name einer NEUEN Gruppe aus dem Originaltext (Schreibweise der Erkennung, Zahlwörter → Ziffern, Anfangs-Alias). */
function newGroupName(rawText: string, index: VoiceIndex): string | null {
    const m = /\b(?:neue|neuen)\s+gruppe\s+(.+)$/i.exec(rawText.replace(/[„“”"!?]/g, ' '));
    if (!m) return null;
    const words = m[1]
        .replace(/[\s,;.]*\bb(stopp|stop|fertig|ende)\s*[.!]?\s*$/i, '')
        .split(/\s+/)
        .filter(w => w && !NAME_FILLERS.has(w.toLowerCase()))
        .map(w => {
            const n = germanNumber(w.replace(/[.,;]$/, ''));
            return n === null ? w.replace(/[,;]$/, '') : String(n);
        });
    if (words.length === 0) return null;
    // Anfangs-Alias: „Objekt 5" → „obj.5", wenn „objekt" = „obj." vereinbart ist.
    const key = groupKey(words.join(''));
    for (const a of index.aliases.prefixes) {
        const rest = key.startsWith(a.spoken) ? key.slice(a.spoken.length) : null;
        if (rest && /^\d+$/.test(rest)) return a.written + rest;
    }
    return words.join(' ');
}

function parseGroupCommand(rawText: string, tokens: string[], index: VoiceIndex, currentSuId: ID | null, stop: boolean): VoiceCommand | null {
    const marker = findAssignMarker(tokens);
    if (!marker) return null;
    const { start, end: g, isNew, op } = marker;
    const itemWords = tokens.slice(0, start);
    const targetWords = tokens.slice(g + 1).filter(w => !NAME_FILLERS.has(w));
    // Keine Verkettung mit über/unter/gleich in einem Zuordnungs-Befehl.
    if (markRelations(itemWords).some(t => 'rel' in t)) return { kind: 'error', reason: 'mixed', words: [] };
    if (marker.category !== 'group') return parseAssign(marker, itemWords, targetWords, index, currentSuId, stop, rawText);
    if (isNew && op === 'remove') return { kind: 'error', reason: 'no-new', words: [] };

    const errors = noErrors();
    let items = resolveItems(itemWords, index, errors, true);
    const itemError = nameError(errors);
    if (itemError) return itemError;
    if (items.length === 0) {
        if (itemWords.length > 0 || !currentSuId) return { kind: 'error', reason: currentSuId ? 'empty-level' : 'no-current', words: itemWords };
        items = [{ type: 'su', id: currentSuId }];
    }
    if (targetWords.length === 0) return { kind: 'error', reason: 'empty-level', words: [] };

    if (isNew) {
        const name = newGroupName(rawText, index) ?? targetWords.join(' ');
        if (findGroup(groupKey(name), index)) return { kind: 'error', reason: 'group-exists', words: [name] };
        return { kind: 'group', op, items, target: { kind: 'new', name }, stop };
    }
    const key = groupKey(targetWords.map(x => SPOKEN_CHARS[x] ?? x).join(''));
    const id = findGroup(key, index);
    if (id) return { kind: 'group', op, items: items.filter(x => !(x.type === 'group' && x.id === id)), target: { kind: 'existing', groupId: id }, stop };
    return { kind: 'group', op, items, target: { kind: 'unknown', spoken: targetWords.join(' '), suggestion: suggestGroup(key, index) }, stop };
}

const TYPE_PREP = new Set(['von', 'vom', 'zu', 'zum', 'für', 'beim']);

/**
 * „neuer Subtyp <Name> [von|zu|für Typ <Typ>]" (2026-11-14, neue Subtypen
 * per Sprache anlegen): Name in der Schreibweise der Erkennung, Typ
 * optional (fehlt er, gilt beim Übernehmen der Typ der SU).
 */
function newSubtypeTarget(rawText: string, index: VoiceIndex): { name: string; typeName?: string; typeSpoken?: string } | null {
    const m = /\b(?:neue[nmrs]?)\s+(?:subtyp|untertyp)\s+(.+)$/i.exec(rawText.replace(/[„“”"!?]/g, ' '));
    if (!m) return null;
    const rest = m[1].replace(/[\s,;.]*\bb(stopp|stop|fertig|ende)\s*[.!]?\s*$/i, '').trim();
    const split = new RegExp(`\\s+(?:${[...TYPE_PREP].join('|')})\\s+(?:dem\\s+)?typ\\s+(.+)$`, 'i').exec(rest);
    const name = (split ? rest.slice(0, split.index) : rest).replace(/[,;.]+$/, '').trim();
    if (!name) return null;
    if (!split) return { name };
    const typeSpoken = split[1].trim();
    const t = index.suTypes.find(x => x.key === groupKey(typeSpoken));
    return { name, typeName: t?.name, typeSpoken };
}

/** Periode/Phase/Subphase, Gruppenphase, Typ, Subtyp: nur SUs; „neue" nur beim Subtyp. */
function parseAssign(marker: Marker, itemWords: string[], targetWords: string[], index: VoiceIndex, currentSuId: ID | null, stop: boolean, rawText = ''): VoiceCommand {
    if (marker.isNew && !(marker.category === 'subtype' && marker.op === 'add')) return { kind: 'error', reason: 'no-new', words: [] };
    const errors = noErrors();
    const items = resolveItems(itemWords, index, errors, true);
    const itemError = nameError(errors);
    if (itemError) return itemError;
    if (items.some(x => x.type === 'group')) return { kind: 'error', reason: 'only-sus', words: [] };
    let suIds = items.map(x => x.id);
    if (suIds.length === 0) {
        if (itemWords.length > 0 || !currentSuId) return { kind: 'error', reason: currentSuId ? 'empty-level' : 'no-current', words: itemWords };
        suIds = [currentSuId];
    }
    if (targetWords.length === 0) return { kind: 'error', reason: 'empty-level', words: [] };
    if (marker.isNew) {
        const nt = newSubtypeTarget(rawText, index);
        if (!nt) return { kind: 'error', reason: 'empty-level', words: [] };
        // Typ genannt, aber unbekannt → wie ein unbekanntes Ziel melden.
        if (nt.typeSpoken && !nt.typeName) return { kind: 'assign', category: 'type', op: 'add', suIds, target: null, spoken: nt.typeSpoken, stop };
        return { kind: 'assign', category: 'subtype', op: 'add', suIds, target: { id: `new/${nt.name}`, name: nt.name, typeName: nt.typeName }, spoken: nt.name, stop, newSubtype: true };
    }
    const spoken = targetWords.join(' ');
    const target = findAssignTarget(marker.category as AssignCategory, groupKey(targetWords.map(x => SPOKEN_CHARS[x] ?? x).join('')), index, marker.depth);
    if (target === 'ambiguous') return { kind: 'error', reason: 'ambiguous-target', words: [spoken] };
    return { kind: 'assign', category: marker.category as AssignCategory, op: marker.op, suIds, target, spoken, stop };
}

export function parseVoiceCommand(text: string, index: VoiceIndex, currentSuId: ID | null): VoiceCommand {
    let tokens = tokenize(text);
    if (tokens.length === 0) return { kind: 'empty' };
    if (tokens.some(t => CANCEL_WORDS.has(t))) return { kind: 'cancel' };
    // Stopp-Wort am Ende: Befehl davor ausführen, dann beenden.
    let stop = false;
    while (tokens.length && (STOP_WORDS.has(tokens[tokens.length - 1]) || SEPARATORS.has(tokens[tokens.length - 1]))) {
        if (STOP_WORDS.has(tokens[tokens.length - 1])) stop = true;
        tokens = tokens.slice(0, -1);
    }
    if (tokens.length === 0) return stop ? { kind: 'stop' } : { kind: 'empty' };

    const group = parseGroupCommand(text, tokens, index, currentSuId, stop);
    if (group) return group;

    const marked = markRelations(tokens);
    const segments: string[][] = [[]];
    const rels: Rel[] = [];
    for (const t of marked) {
        if ('rel' in t) {
            rels.push(t.rel);
            segments.push([]);
        } else segments[segments.length - 1].push(t.word);
    }

    const errors = noErrors();
    // Neue SUs nur in einer Kette (über/unter) — nicht beim Springen, nicht bei gleich/zeitgleich.
    const allowNew = rels.length > 0 && rels.every(r => r === 'above' || r === 'below');
    const levels = segments.map(words => resolveNames(words, index, errors, allowNew));
    const levelError = nameError(errors);
    if (levelError) return levelError;

    if (rels.length === 0) {
        if (levels[0].length === 1) return { kind: 'navigate', suId: levels[0][0], stop };
        return { kind: 'error', reason: 'no-relation', words: [] };
    }

    // Zeitgleich / gleich (2026-11-14): genau EIN solches Wort, keine Verkettung mit über/unter.
    const pairRels = rels.filter((r): r is PairKind => r === 'sameAs' || r === 'contemporary');
    if (pairRels.length > 0) {
        if (pairRels.length > 1 || rels.length > 1) return { kind: 'error', reason: 'mixed', words: [] };
        let subjects = levels[0];
        if (subjects.length === 0 && segments[0].length === 0) {
            if (!currentSuId) return { kind: 'error', reason: 'no-current', words: [] };
            subjects = [currentSuId];
        }
        if (subjects.length !== 1) return { kind: 'error', reason: 'one-subject', words: segments[0] };
        const others = levels[1].filter(id => id !== subjects[0]);
        if (others.length === 0) return { kind: 'error', reason: 'empty-level', words: segments[1] };
        return { kind: 'pairs', pairKind: pairRels[0], subject: subjects[0], others, stop };
    }
    // „über 5, 6" → Anfang = angezeigte SU
    if (levels[0].length === 0 && segments[0].length === 0) {
        if (!currentSuId) return { kind: 'error', reason: 'no-current', words: [] };
        levels[0] = [currentSuId];
    }
    const emptyAt = levels.findIndex(l => l.length === 0);
    if (emptyAt >= 0) return { kind: 'error', reason: 'empty-level', words: segments[emptyAt] };

    const edges: { from: ID; to: ID }[] = [];
    const seen = new Set<string>();
    for (let k = 0; k < rels.length; k++) {
        // Ab der zweiten Stufe setzt die Kette an der ZULETZT genannten SU fort (2026-11-14:
        // „56 über 80 81 82 über 83 84" = 56→80/81/82, 82→83/84); die erste Stufe gilt ganz.
        const from = k === 0 ? levels[0] : [levels[k][levels[k].length - 1]];
        const [top, bottom] = rels[k] === 'above' ? [from, levels[k + 1]] : [levels[k + 1], from];
        for (const a of top) {
            for (const b of bottom) {
                const key = `${a}\u0000${b}`;
                if (a === b || seen.has(key)) continue;
                seen.add(key);
                edges.push({ from: a, to: b });
            }
        }
    }
    return { kind: 'chain', levels, edges, stop };
}
