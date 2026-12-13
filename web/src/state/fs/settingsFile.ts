/**
 * EINSTELLUNGS-DATEI im Projekt-Ordner (2026-09-26: eine Datei im
 * Arbeitsordner, die die Einstellungen der App speichert, auch wenn
 * sie zusätzlich im localStorage liegen).
 *
 * `hma-einstellungen.json` neben den Projektdateien. localStorage bleibt der
 * schnelle Arbeitswert (Theme wirkt sofort, ohne auf die Platte zu warten);
 * die Datei ist die haltbare Fassung — sie überlebt „Websitedaten löschen",
 * einen Browser-Wechsel und den Umzug auf einen anderen Rechner. Beim Start
 * gewinnt die Datei, danach schreibt jede Änderung in beide.
 *
 * `vorlagen` ist der Platz für WIEDERVERWENDBARES über Projekte hinweg:
 * `gespeichert` sind die Vorlagen des Dialogs „Vorlagen…" (Perioden,
 * Attribute, Typen — seit 2026-12-13 hier statt auf einem Server,
 * `templateStore.ts`); `parameter` sind die eigenen Parametermasken des
 * Graph-Screens (`presetStore.ts`); `suTypes` ist nur noch Altbestand;
 * `perioden` und `gruppen` sind als Struktur vorgesehen, aber ohne Oberfläche.
 *
 * Der Inhalt ist NICHT vertrauenswürdig — der Nutzer kann die Datei von Hand
 * bearbeiten oder eine fremde hineinlegen. Alles läuft deshalb durch
 * `sanitizeSettings` (Whitelist für Aufzählungen, Farb-Prüfung, Längen- und
 * Mengen-Grenzen) wie beim Import.
 */

import type { Group, Period, SuSubtypeDef, SuTypeDef, SuTypeShape } from '../types/domain';
import { SU_TYPE_SHAPE_OPTIONS } from '../config/suTypeShapes';

export const SETTINGS_MAGIC = 'hma-settings';
export const SETTINGS_VERSION = 1;

/** Oberflächen-Einstellungen, die bisher nur in localStorage lagen. */
export interface UiSettings {
    /** Design-Preset (`app/themes.ts`). */
    theme?: string;
    colorScheme?: 'light' | 'dark';
    projectsView?: 'cards' | 'list';
    projectsSort?: string;
    /** Sprache der Oberfläche (2026-10-14). */
    language?: 'de' | 'en';
}

/**
 * Wiederverwendbare Chronologie: der Perioden-Baum eines Projekts als Vorlage
 * (Mitglieder werden NICHT mitgenommen — Vorlage ist die Struktur).
 * STRUKTUR VORGESEHEN, NOCH KEINE OBERFLÄCHE.
 */
export interface PeriodTemplate {
    id: string;
    name: string;
    createdAt: string;
    periods: Period[];
}

/** Wiederverwendbare Gruppen-Struktur. STRUKTUR VORGESEHEN, NOCH KEINE OBERFLÄCHE. */
export interface GroupTemplate {
    id: string;
    name: string;
    createdAt: string;
    groups: Group[];
}

/** Art einer gespeicherten Vorlage — je Editor (Perioden, Attribute, Typen) eine. */
export type TemplateKind = 'periods' | 'attributes' | 'suTypes';

/**
 * Gespeicherte Vorlage (Dialog „Vorlagen…"). `data` ist das JSON aus
 * `state/utils/templates.ts` und bleibt UNGEPRÜFT — vor dem Anwenden läuft es
 * durch `parse*Template`.
 */
export interface StoredTemplate {
    id: string;
    kind: TemplateKind;
    name: string;
    data: unknown;
    updatedAt: string;
}

/**
 * Eigene Parametermaske des Graph-Screens. Hier nur die Hülle: welche
 * Parameter es gibt und welche Werte gelten, prüft der Graph-Screen beim Lesen.
 */
export interface StoredLayoutPreset {
    name: string;
    params: Record<string, string | number | boolean>;
}

export interface SettingsTemplates {
    /** Altbestand des früher app-weiten Typen-Menüs (für Projekte ohne `suTypes`). */
    suTypes?: SuTypeDef[];
    perioden?: PeriodTemplate[];
    gruppen?: GroupTemplate[];
    /** Vorlagen des Dialogs „Vorlagen…" (2026-12-13). */
    gespeichert?: StoredTemplate[];
    /** Eigene Parametermasken des Graph-Screens. */
    parameter?: StoredLayoutPreset[];
}

export interface AppSettingsFile {
    magic: typeof SETTINGS_MAGIC;
    version: number;
    updatedAt: string;
    ui: UiSettings;
    vorlagen: SettingsTemplates;
}

export function emptySettings(): AppSettingsFile {
    return {
        magic: SETTINGS_MAGIC,
        version: SETTINGS_VERSION,
        updatedAt: new Date().toISOString(),
        ui: {},
        vorlagen: {},
    };
}

// ─── Bereinigung ───────────────────────────────────────────────────────────

const MAX_NAME_LEN = 120;
export const MAX_TYPES = 200;
const MAX_SUBTYPES = 200;
const MAX_TEMPLATES = 50;
const MAX_STORED_TEMPLATES = 300;
const MAX_LAYOUT_PRESETS = 100;
const MAX_PRESET_PARAMS = 200;
const TEMPLATE_KINDS: readonly TemplateKind[] = ['periods', 'attributes', 'suTypes'];
const HEX = /^#[0-9a-fA-F]{6}$/;

const SHAPES = new Set<string>(SU_TYPE_SHAPE_OPTIONS.map(o => o.value));

const str = (v: unknown, max = MAX_NAME_LEN): string | undefined =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
const color = (v: unknown): string | undefined =>
    typeof v === 'string' && HEX.test(v) ? v : undefined;
const shape = (v: unknown): SuTypeShape | undefined =>
    typeof v === 'string' && SHAPES.has(v) ? (v as SuTypeShape) : undefined;

function cleanSubtype(raw: unknown): SuSubtypeDef | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const name = str(r.name);
    const id = str(r.id, 64);
    if (!name || !id) return null;
    const out: SuSubtypeDef = { id, name };
    const s = shape(r.shape);
    if (s) out.shape = s;
    const c = color(r.color);
    if (c) out.color = c;
    return out;
}

export function cleanSuType(raw: unknown): SuTypeDef | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const name = str(r.name);
    const id = str(r.id, 64);
    if (!name || !id) return null;
    const out: SuTypeDef = { id, name, shape: shape(r.shape) ?? 'RECT' };
    const c = color(r.color);
    if (c) out.color = c;
    if (Array.isArray(r.subtypes)) {
        const subs = r.subtypes
            .slice(0, MAX_SUBTYPES)
            .map(cleanSubtype)
            .filter((s): s is SuSubtypeDef => s !== null);
        if (subs.length) out.subtypes = subs;
    }
    return out;
}

/**
 * Vorlagen mit Domain-Objekten (Perioden/Gruppen) werden hier NICHT inhaltlich
 * geprüft — sie werden erst beim Anwenden gebraucht, und das läuft dann über
 * die normalen Slice-Prüfungen. Hier nur Hülle, Mengen- und Namensgrenzen,
 * damit eine kaputte Datei nicht den Start verhindert.
 */
function cleanTemplateList<T extends { id: string; name: string; createdAt: string }>(
    raw: unknown,
    payloadKey: 'periods' | 'groups',
): T[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: T[] = [];
    for (const item of raw.slice(0, MAX_TEMPLATES)) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const id = str(r.id, 64);
        const name = str(r.name);
        if (!id || !name) continue;
        const payload = Array.isArray(r[payloadKey]) ? r[payloadKey] : [];
        out.push({
            id,
            name,
            createdAt: str(r.createdAt, 40) ?? new Date().toISOString(),
            [payloadKey]: payload,
        } as unknown as T);
    }
    return out.length ? out : undefined;
}

/**
 * Liste gespeicherter Vorlagen bereinigen (Einstellungs-Datei UND localStorage):
 * Hülle, Art, Namens- und Mengengrenzen; je Art und Name nur ein Eintrag.
 */
export function cleanStoredTemplates(raw: unknown): StoredTemplate[] {
    if (!Array.isArray(raw)) return [];
    const out: StoredTemplate[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (out.length >= MAX_STORED_TEMPLATES) break;
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const id = str(r.id, 64);
        const name = str(r.name);
        const kind = TEMPLATE_KINDS.find(k => k === r.kind);
        if (!id || !name || !kind || !r.data || typeof r.data !== 'object') continue;
        const key = `${kind}\n${name.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ id, kind, name, data: r.data, updatedAt: str(r.updatedAt, 40) ?? new Date().toISOString() });
    }
    return out;
}

/**
 * Liste eigener Parametermasken bereinigen (Einstellungs-Datei UND localStorage):
 * Name, Mengengrenzen, nur einfache Werte; je Name nur ein Eintrag.
 */
export function cleanLayoutPresets(raw: unknown): StoredLayoutPreset[] {
    if (!Array.isArray(raw)) return [];
    const out: StoredLayoutPreset[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (out.length >= MAX_LAYOUT_PRESETS) break;
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const name = str(r.name);
        if (!name || seen.has(name.toLowerCase())) continue;
        if (!r.params || typeof r.params !== 'object' || Array.isArray(r.params)) continue;
        const params: Record<string, string | number | boolean> = {};
        for (const [k, v] of Object.entries(r.params).slice(0, MAX_PRESET_PARAMS)) {
            if (k === '__proto__') continue;
            if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) params[k] = v;
            else if (typeof v === 'string' && v.length <= MAX_NAME_LEN) params[k] = v;
        }
        seen.add(name.toLowerCase());
        out.push({ name, params });
    }
    return out;
}

export function sanitizeSettings(raw: unknown): AppSettingsFile {
    const out = emptySettings();
    if (!raw || typeof raw !== 'object') return out;
    const r = raw as Record<string, unknown>;
    if (r.magic !== SETTINGS_MAGIC) return out;

    const ui = (r.ui && typeof r.ui === 'object' ? r.ui : {}) as Record<string, unknown>;
    // Kein Abgleich gegen die Preset-Liste: die liegt in `app/themes.ts`, und
    // diese Schicht soll nicht in die Oberfläche greifen. Ein unbekanntes
    // Preset fällt in `themeOf()` ohnehin auf den Standard zurück.
    const theme = str(ui.theme, 40);
    if (theme) out.ui.theme = theme;
    if (ui.colorScheme === 'light' || ui.colorScheme === 'dark') out.ui.colorScheme = ui.colorScheme;
    if (ui.projectsView === 'cards' || ui.projectsView === 'list') out.ui.projectsView = ui.projectsView;
    const sort = str(ui.projectsSort, 40);
    if (sort) out.ui.projectsSort = sort;
    if (ui.language === 'de' || ui.language === 'en') out.ui.language = ui.language;

    const v = (r.vorlagen && typeof r.vorlagen === 'object' ? r.vorlagen : {}) as Record<string, unknown>;
    if (Array.isArray(v.suTypes)) {
        const types = v.suTypes
            .slice(0, MAX_TYPES)
            .map(cleanSuType)
            .filter((t): t is SuTypeDef => t !== null);
        if (types.length) out.vorlagen.suTypes = types;
    }
    const perioden = cleanTemplateList<PeriodTemplate>(v.perioden, 'periods');
    if (perioden) out.vorlagen.perioden = perioden;
    const gruppen = cleanTemplateList<GroupTemplate>(v.gruppen, 'groups');
    if (gruppen) out.vorlagen.gruppen = gruppen;

    const gespeichert = cleanStoredTemplates(v.gespeichert);
    if (gespeichert.length) out.vorlagen.gespeichert = gespeichert;

    const parameter = cleanLayoutPresets(v.parameter);
    if (parameter.length) out.vorlagen.parameter = parameter;

    const at = str(r.updatedAt, 40);
    if (at) out.updatedAt = at;
    return out;
}

export function serializeSettings(settings: AppSettingsFile): string {
    return JSON.stringify(
        { ...settings, magic: SETTINGS_MAGIC, version: SETTINGS_VERSION, updatedAt: new Date().toISOString() },
        null,
        2,
    );
}
