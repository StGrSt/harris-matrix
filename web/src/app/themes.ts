/**
 * App-weite DESIGN-PRESETS (2026-07-31: Theme-Auswahl in den
 * App-weiten Einstellungen).
 *
 * Jedes Preset ist ein vollständiges Mantine-Theme (createTheme). Die Wahl
 * liegt in localStorage (`hma-theme`, wie hma-projects-view) — App-weit,
 * kein Projekt-Datum. main.tsx liest sie über useLocalStorage und rendert
 * den MantineProvider damit; die Einstellungen-Seite schreibt denselben
 * Schlüssel, Mantines Hook synchronisiert beide Seiten.
 *
 * Hell/Dunkel bleibt davon UNABHÄNGIG (useMantineColorScheme) — jedes
 * Preset funktioniert in beiden Schemata.
 */
import { createTheme, type MantineThemeOverride, type MantineColorsTuple } from '@mantine/core';

import { i18n } from '../i18n';

export const THEME_STORAGE_KEY = 'hma-theme';

export type ThemeId = 'standard' | 'neon' | 'aurora' | 'carbon' | 'solaris';

const fontStack =
    '"Inter Variable", Inter, system-ui, -apple-system, "Segoe UI", sans-serif';

/** Größe ALLER Knöpfe, Felder und Schalter (Mantine `xs` = 30 px hoch) — nur hier ändern. */
const CONTROL_SIZE = 'xs';

/** Gemeinsame Basis aller Presets (bisheriges App-Theme). */
function base(over: MantineThemeOverride): MantineThemeOverride {
    const radius = over.defaultRadius ?? 'md';
    const sized = { defaultProps: { size: CONTROL_SIZE } };
    return createTheme({
        fontFamily: fontStack,
        fontFamilyMonospace: 'ui-monospace, "JetBrains Mono", Consolas, monospace',
        headings: { fontFamily: fontStack, fontWeight: '600' },
        cursorType: 'pointer',
        // „Bewegung reduzieren“ des Systems auch für Mantine-Übergänge (2026-11-18).
        respectReducedMotion: true,
        components: {
            Card: { defaultProps: { withBorder: true, radius } },
            // EINE FORM (2026-12-01: unterschiedliche Formen wirken unruhig — Ziel ist ein ruhiges,
            // konzentriertes Bild): Knöpfe, Felder und Schalter haben app-weit EINE Größe
            // (`CONTROL_SIZE`, 30 px hoch) und EINE Rundung — die Aufrufer geben KEINE Größe
            // mehr an (Ausnahmen: `compact-xs` für Knöpfe IN einer Zeile/Liste, die zwei
            // Suchfelder der Befehlspalette/des SU-Wählers, die öffentliche Startseite).
            Button: { defaultProps: { radius, size: CONTROL_SIZE } },
            // Symbol-Knöpfe so hoch wie Knöpfe; in Zeilen `sm` (22 px wie compact-xs).
            ActionIcon: { defaultProps: { radius, size: 'input-xs', variant: 'subtle' } },
            // Plaketten: eckig gerundet wie Knöpfe (keine Pillen), eine Größe. Eine Stufe kleiner
            // gerundet als Knöpfe — bei 18 px Höhe wäre die Knopf-Rundung schon wieder eine Pille.
            Badge: { defaultProps: { radius: radius === 'md' ? 'sm' : radius === 'lg' ? 'md' : radius, size: 'sm' } },
            TextInput: sized, PasswordInput: sized, NumberInput: sized, Textarea: sized,
            Select: sized, MultiSelect: sized, Autocomplete: sized, TagsInput: sized, ColorInput: sized,
            SegmentedControl: sized, Checkbox: sized, Switch: sized, Radio: sized,
            // Dropdown mit Abstand zum Feld (2026-11-17: klar als Dropdown erkennbar; Optik in index.css).
            // floatingStrategy 'fixed' (2026-11-28: Seite springt beim Öffnen manchmal an den Anfang):
            // Select scrollt beim Öffnen zur gewählten Option; steht das Dropdown da noch unpositioniert
            // bei 0/0 des Dokuments, scrollt der Browser die ganze Seite dorthin. Fest positioniert nicht.
            Combobox: { defaultProps: { offset: 6, shadow: 'lg', floatingStrategy: 'fixed' } },
        },
        ...over,
    });
}

// ── Eigene Farbskalen (Mantine verlangt 10 Stufen) ──────────────────────
/** Elektrisches Violett — „Neon Flux". */
const neonViolet: MantineColorsTuple = [
    '#f4e9ff', '#e4ccff', '#d0a8ff', '#bb84ff', '#a75fff',
    '#9a45fa', '#8f30f0', '#7d20d9', '#6f16c2', '#5f0aa8',
];
/** Kühles Cyan-Türkis — „Aurora". */
const auroraTeal: MantineColorsTuple = [
    '#defffb', '#b3fff3', '#83fbe9', '#54f2dc', '#2ee5cd',
    '#14d2bb', '#02bda8', '#009e8d', '#008073', '#00635a',
];
/** Grelles Volt-Lime auf Graphit — „Carbon Volt". */
const voltLime: MantineColorsTuple = [
    '#f9ffe0', '#f0ffb8', '#e5ff8a', '#daff5e', '#cffa38',
    '#c2ec22', '#b0d914', '#98bd0a', '#7f9e03', '#657f00',
];
/** Warmes Sonnen-Amber — „Solaris". */
const solarAmber: MantineColorsTuple = [
    '#fff6df', '#ffeab3', '#ffdd85', '#ffcf57', '#ffc22e',
    '#fab514', '#e8a406', '#cc8e00', '#ab7600', '#8a5e00',
];

export interface ThemePreset {
    id: ThemeId;
    label: string;
    /** Ein Satz fürs Auswahl-Kärtchen. */
    description: string;
    /** Drei Vorschau-Farben (Kärtchen-Swatches). */
    swatches: [string, string, string];
    theme: MantineThemeOverride;
}

export const THEME_PRESETS: ThemePreset[] = [
    {
        id: 'standard',
        get label() { return i18n.t('app:themes.standard.label'); },
        get description() { return i18n.t('app:themes.standard.description'); },
        swatches: ['#4c6ef5', '#748ffc', '#1b1e2b'],
        theme: base({ primaryColor: 'indigo', defaultRadius: 'md' }),
    },
    {
        id: 'neon',
        label: 'Neon Flux',
        get description() { return i18n.t('app:themes.neon.description'); },
        swatches: ['#8f30f0', '#bb84ff', '#17101f'],
        theme: base({
            primaryColor: 'neon',
            colors: { neon: neonViolet },
            defaultRadius: 'lg',
            autoContrast: true,
        }),
    },
    {
        id: 'aurora',
        label: 'Aurora',
        get description() { return i18n.t('app:themes.aurora.description'); },
        swatches: ['#02bda8', '#54f2dc', '#0b1b1a'],
        theme: base({
            primaryColor: 'aurora',
            colors: { aurora: auroraTeal },
            defaultRadius: 'xl',
            autoContrast: true,
        }),
    },
    {
        id: 'carbon',
        label: 'Carbon Volt',
        get description() { return i18n.t('app:themes.carbon.description'); },
        swatches: ['#b0d914', '#daff5e', '#141414'],
        theme: base({
            primaryColor: 'volt',
            colors: { volt: voltLime },
            defaultRadius: 'xs',
            autoContrast: true,
            headings: { fontFamily: fontStack, fontWeight: '700' },
        }),
    },
    {
        id: 'solaris',
        label: 'Solaris',
        get description() { return i18n.t('app:themes.solaris.description'); },
        swatches: ['#e8a406', '#ffcf57', '#221a08'],
        theme: base({
            primaryColor: 'solar',
            colors: { solar: solarAmber },
            defaultRadius: 'md',
            autoContrast: true,
        }),
    },
];

export function themeOf(id: string | undefined): MantineThemeOverride {
    return (THEME_PRESETS.find(p => p.id === id) ?? THEME_PRESETS[0]).theme;
}
