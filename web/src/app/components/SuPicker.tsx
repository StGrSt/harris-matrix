import { Button, ColorSwatch, Group, Popover, ScrollArea, Tabs, Text, TextInput, type FloatingPosition, type PopoverProps } from '@mantine/core';
import { IconChartDots3, IconChevronDown, IconPlus, IconSearch } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { ID } from '../../state/types/domain';
import css from './SuPickGrid.module.css';

/**
 * EINHEITLICHER SU-PICKER (2026-11-06: das Hinzufügen von SUs sieht
 * überall gleich aus — ein Dropdown mit Knöpfen für die SUs, wie im
 * Relationen-Screen unter „Auswählen", mit farblicher
 * Kennzeichnung). Genutzt von Perioden, Gruppen, Gruppenphasen,
 * Gleichsetzungen und Zeitgleichheiten — und SEIT 2026-12-01 (eine
 * Form des Auswahlfensters für alle vier, mit je eigener
 * Validierung) auch von den vier Wählern am SU-Panel: jünger, älter,
 * zeitgleich, gleich (dort breit, mit den Reitern 2D/3D und gesteuert).
 *
 * Lesart der Farben:
 *   - member    → blau gefüllt   (zugeordnet; Klick löst)
 *   - blocked   → rot getönt     (die Prüfung lehnt die Zuordnung ab; Klick
 *                                 zeigt die Meldung des Aufrufers)
 *   - conflict  → orange getönt  (Kreis über eine Zeitgleich-Klasse)
 *   - elsewhere → gelb getönt    (anderswo zugeordnet / indirekt verknüpft)
 *   - new       → gestrichelt    (Nummer, die es noch nicht gibt; Klick legt an)
 *   - free      → Standard
 *
 * `buildOptions` läuft erst beim Öffnen (Prüfungen je Kandidat können bei
 * großen Projekten etwas kosten) und bei jedem Render, solange offen —
 * so bleibt die Färbung nach einem Klick aktuell. Das Popover bleibt nach
 * dem Klick offen (mehrere SUs nacheinander, wie im Relationen-Screen).
 */
export type SuPickStatus = 'member' | 'elsewhere' | 'blocked' | 'conflict' | 'new' | 'free';

export interface SuPickOption {
    id: ID;
    label: string;
    status: SuPickStatus;
    /** Kurztext als Tooltip — bisherige Zuordnung oder Ablehnungsgrund. */
    hint?: string;
}

/** Zusätzlicher Reiter neben „Nodes" (2D, 3D); der Inhalt wird nur gebaut, solange der Reiter gezeigt ist. */
export interface SuPickerTab {
    value: string;
    label: string;
    icon?: ReactNode;
    content: () => ReactNode;
}

type LegendStatus = Exclude<SuPickStatus, 'free'>;

const LEGEND_COLOR: Record<Exclude<LegendStatus, 'new'>, string> = {
    member: 'var(--mantine-color-blue-6)',
    elsewhere: 'var(--mantine-color-yellow-5)',
    blocked: 'var(--mantine-color-red-5)',
    conflict: 'var(--mantine-color-orange-5)',
};
const LEGEND_ORDER = ['member', 'elsewhere', 'blocked', 'conflict', 'new'] as const;

/** Ab so vielen Kandidaten gibt es ein Suchfeld im Popover. */
const SEARCH_FROM = 20;

export function SuPicker({
    buildOptions,
    onPick,
    label,
    size = 'xs',
    variant = 'default',
    disabled,
    width = 360,
    legend,
    renderTarget,
    position = 'bottom-start',
    searchAlways = false,
    title,
    checking = false,
    opened: openedProp,
    onOpenChange,
    wide = false,
    tabs,
    listInput,
    onOptionMouseDown,
    onOptionMouseEnter,
    middlewares,
}: {
    /**
     * Die Prüfung der Kandidaten läuft noch (der Aufrufer rechnet sie im
     * Hintergrund nach) — wandernder Balken über dem Raster.
     */
    checking?: boolean;
    /** Gesteuert: der Aufrufer hält den Zustand (z. B. um den Wähler zu schließen, wenn ein Dialog erscheint). */
    opened?: boolean;
    /** Meldet Öffnen/Schließen (der Aufrufer rechnet nur bei offenem Wähler). */
    onOpenChange?: (opened: boolean) => void;
    /**
     * Eigenes Ziel statt der Schaltfläche (2026-11-30: die Kästchen „zeitgleich"/
     * „gleich" am Knoten des Nodes-Panels) — ein Element, das Ref und Props annimmt.
     */
    renderTarget?: (api: { toggle: () => void; opened: boolean }) => ReactElement;
    position?: FloatingPosition;
    middlewares?: PopoverProps['middlewares'];
    /** Suchfeld auch bei wenigen Kandidaten (Eingabe + Enter wählt den Treffer). */
    searchAlways?: boolean;
    /** Überschrift im Popover. */
    title?: string;
    /** Zehn statt fünf Spalten und höheres Raster (Wähler am SU-Panel). */
    wide?: boolean;
    /** Weitere Reiter neben dem Knopf-Raster. */
    tabs?: SuPickerTab[];
    /**
     * LISTEN-EINGABE (jünger/älter): das Feld gehört dem Aufrufer; es filtert
     * die Knöpfe wie die Suche, Enter übergibt aber den ganzen Text (z. B.
     * „1-3,7"). Passt kein Knopf zum Text, bleiben alle sichtbar.
     */
    listInput?: {
        value: string;
        onChange: (value: string) => void;
        onEnter: () => void;
        placeholder?: string;
        borderColor?: string;
        /** Unter dem Feld (Vorschau der Eingabe). */
        below?: ReactNode;
    };
    /** Wischen über die Knöpfe (jünger/älter). */
    onOptionMouseDown?: (opt: SuPickOption, e: ReactMouseEvent) => void;
    onOptionMouseEnter?: (opt: SuPickOption, e: ReactMouseEvent) => void;
    buildOptions: () => SuPickOption[];
    onPick: (opt: SuPickOption) => void;
    /** Text der Schaltfläche (fehlt = „SU hinzufügen…"). */
    label?: string;
    size?: 'xs' | 'sm' | 'compact-xs' | 'compact-sm';
    variant?: string;
    disabled?: boolean;
    width?: number;
    /** Eigene Legenden-Texte je Status (fehlt = Standardtexte). */
    legend?: Partial<Record<LegendStatus, string>>;
}) {
    const { t } = useTranslation('common');
    const [openedState, setOpenedState] = useState(false);
    const opened = openedProp ?? openedState;
    const [ownFilter, setOwnFilter] = useState('');
    const [tab, setTab] = useState('list');
    const filter = listInput ? listInput.value : ownFilter;
    const setFilter = listInput ? listInput.onChange : setOwnFilter;
    // Von außen geschlossen (gesteuert): die eigene Suche nicht ins nächste Öffnen mitnehmen.
    const [wasOpened, setWasOpened] = useState(opened);
    if (wasOpened !== opened) {
        setWasOpened(opened);
        if (!opened && ownFilter) setOwnFilter('');
    }
    const setOpened = (next: boolean) => {
        setOpenedState(next);
        onOpenChange?.(next);
        if (!next) setFilter('');
    };
    // Suchfeld erst NACH dem Positionieren fokussieren und ohne Scrollen
    // (2026-11-06: beim Öffnen sprang die Seite an den Anfang). Mit
    // `autoFocus` lag das Portal beim ersten Render noch bei (0,0), und der
    // Browser scrollte dorthin.
    // Über mehrere Bilder versucht (2026-12-01, gemessen): bis zur ersten
    // Lage-Berechnung ist das Dropdown unsichtbar (index.css, gegen das Springen)
    // und nimmt den Fokus nicht an — der eine Versuch im ersten Bild ging leer aus.
    const searchRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!opened) return;
        let id = 0;
        let tries = 0;
        const tick = () => {
            const el = searchRef.current;
            if (el && document.activeElement !== el) el.focus({ preventScroll: true });
            if ((!el || document.activeElement !== el) && ++tries < 12) id = requestAnimationFrame(tick);
        };
        id = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(id);
    }, [opened]);
    // Esc schließt IMMER (2026-12-01: bei jünger/älter ging es nicht) — Mantine
    // hört nur, solange der Fokus im Popover steht. Abgefangen, damit dieselbe Taste
    // nicht zusätzlich etwas dahinter auslöst (z. B. die Auswahl im Graphen aufhebt).
    const closeRef = useRef<() => void>(() => {});
    useEffect(() => {
        closeRef.current = () => setOpened(false);
    });
    useEffect(() => {
        if (!opened) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            closeRef.current();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [opened]);

    const options = useMemo(() => (opened ? buildOptions() : []), [opened, buildOptions]);
    const q = filter.trim().toLowerCase();
    const matching = q ? options.filter(o => o.label.toLowerCase().includes(q)) : options;
    // Listen-Eingabe wie „1-3,7" passt auf keinen Namen — dann bleibt das ganze Raster stehen.
    const shown = listInput && matching.length === 0 ? options : matching;
    const present = new Set(options.map(o => o.status));
    const legendText: Record<LegendStatus, string> = {
        member: legend?.member ?? t('suPicker.legendMember'),
        elsewhere: legend?.elsewhere ?? t('suPicker.legendElsewhere'),
        blocked: legend?.blocked ?? t('suPicker.legendBlocked'),
        conflict: legend?.conflict ?? t('suPicker.legendConflict'),
        new: legend?.new ?? t('suPicker.legendNew'),
    };
    const legendShown = LEGEND_ORDER.filter(s => present.has(s));
    const hasTabs = !!tabs && tabs.length > 0;
    const activeTab = hasTabs && tabs.some(x => x.value === tab) ? tab : 'list';
    const showInput = searchAlways || !!listInput || options.length >= SEARCH_FROM;

    const list = options.length === 0 ? (
        <Text size="sm" c="dimmed" ta="center" py="sm">{t('suPicker.none')}</Text>
    ) : (
        <>
            {shown.length === 0 ? (
                <Text size="sm" c="dimmed" ta="center" py="sm">
                    {t('suPicker.noMatch', { filter: filter.trim() })}
                </Text>
            ) : (
                <>
                    <div className={checking ? css.checking : css.idle} data-loading-checks={checking || undefined} />
                    {/* In niedrigen Fenstern schrumpft das Raster, damit der Wähler ganz hineinpasst. */}
                    <ScrollArea.Autosize mah={wide ? 'min(440px, calc(100vh - 200px))' : 300}>
                        <div className={wide ? `${css.grid} ${css.gridWide}` : css.grid}>
                            {shown.map(opt => (
                                <button
                                    key={opt.id}
                                    type="button"
                                    className={css.btn}
                                    data-tone={opt.status === 'free' ? undefined : opt.status}
                                    title={opt.hint}
                                    onMouseDown={onOptionMouseDown && (e => onOptionMouseDown(opt, e))}
                                    onMouseEnter={onOptionMouseEnter && (e => onOptionMouseEnter(opt, e))}
                                    onClick={() => onPick(opt)}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                    </ScrollArea.Autosize>
                </>
            )}
            {legendShown.length > 0 && (
                <Group gap="sm" mt={8} wrap="wrap">
                    {legendShown.map(s => (
                        <Group key={s} gap={4} wrap="nowrap">
                            {s === 'new'
                                ? <span className={css.legendNew} />
                                : <ColorSwatch size={10} color={LEGEND_COLOR[s]} />}
                            <Text size="xs" c="dimmed">{legendText[s]}</Text>
                        </Group>
                    ))}
                </Group>
            )}
        </>
    );

    return (
        <Popover
            opened={opened}
            onChange={setOpened}
            position={position}
            middlewares={middlewares}
            shadow="md"
            withinPortal
            width={width}
            styles={{ dropdown: { maxWidth: 'calc(100vw - 32px)' } }}
        >
            <Popover.Target>
                {renderTarget ? renderTarget({ toggle: () => setOpened(!opened), opened }) : (
                <Button
                    variant={variant}
                    size={size}
                    leftSection={<IconPlus size={12} />}
                    rightSection={<IconChevronDown size={12} />}
                    disabled={disabled}
                    onClick={() => setOpened(!opened)}
                >
                    {label ?? t('suPicker.add')}
                </Button>
                )}
            </Popover.Target>
            <Popover.Dropdown p="xs">
                {title && <Text size="xs" c="dimmed" fw={600} mb={4}>{title}</Text>}
                {showInput && (options.length > 0 || hasTabs) && (
                    <TextInput
                        ref={searchRef}
                        mb={6}
                        leftSection={<IconSearch size={12} />}
                        placeholder={listInput?.placeholder ?? t('suPicker.search')}
                        value={filter}
                        onChange={e => setFilter(e.currentTarget.value)}
                        styles={listInput?.borderColor ? { input: { borderColor: listInput.borderColor } } : undefined}
                        onKeyDown={e => {
                            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                            if (listInput) {
                                e.preventDefault();
                                listInput.onEnter();
                                return;
                            }
                            // Enter: genauer Namenstreffer, sonst der einzige Teiltreffer.
                            const exact = shown.find(o => o.label.toLowerCase() === q);
                            const hit = exact ?? (shown.length === 1 ? shown[0] : undefined);
                            if (!hit) return;
                            e.preventDefault();
                            onPick(hit);
                            setFilter('');
                        }}
                    />
                )}
                {listInput?.below}
                {hasTabs ? (
                    <Tabs value={activeTab} onChange={v => setTab(v ?? 'list')}>
                        <Tabs.List mb="xs">
                            <Tabs.Tab value="list" leftSection={<IconChartDots3 size={14} />}>{t('suPicker.tabNodes')}</Tabs.Tab>
                            {tabs.map(x => (
                                <Tabs.Tab key={x.value} value={x.value} leftSection={x.icon}>{x.label}</Tabs.Tab>
                            ))}
                        </Tabs.List>
                        <Tabs.Panel value="list">{list}</Tabs.Panel>
                        {tabs.map(x => (
                            <Tabs.Panel key={x.value} value={x.value}>
                                {opened && activeTab === x.value && x.content()}
                            </Tabs.Panel>
                        ))}
                    </Tabs>
                ) : list}
            </Popover.Dropdown>
        </Popover>
    );
}
