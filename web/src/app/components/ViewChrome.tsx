import { ActionIcon, Box, Group, Paper, ScrollArea, Stack, Text, Tooltip } from '@mantine/core';
import { IconStack2 } from '@tabler/icons-react';
import { Children, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { INFO_H, PAGE_HEIGHT, PAGE_MIN_HEIGHT } from '../layouts/viewSize';

/** Seite mit fester Höhe = Viewport (Flex-Spalte); der letzte Teil füllt den Rest. */
export function ViewPage({ children }: { children: ReactNode }) {
    return (
        <Stack gap="sm" style={{ height: PAGE_HEIGHT, minHeight: PAGE_MIN_HEIGHT }}>
            {children}
        </Stack>
    );
}

/**
 * KOPFZEILE DER ANSICHTEN (2026-11-17: oben steht möglichst nichts,
 * und wenn, dann in einem einheitlich großen Info-Fenster; die Überschrift
 * entfällt; es bleiben nur die Import-/Speicher-Knöpfe): links ein
 * Info-Fenster fester Höhe (Hinweise, Banner, Status; mehrere scrollen
 * darin, ohne Inhalt der Text `fallback`), rechts die Aktions-Knöpfe.
 */
export function ViewTopBar({ children, fallback, actions }: { children?: ReactNode; fallback?: ReactNode; actions?: ReactNode }) {
    const items = Children.toArray(children);
    return (
        <Group gap="sm" wrap="nowrap" align="center" h={INFO_H} style={{ flexShrink: 0 }}>
            <Box
                className="hma-info-window"
                style={{
                    flex: 1,
                    minWidth: 0,
                    height: INFO_H,
                    overflowY: 'auto',
                    border: '1px solid var(--mantine-color-default-border)',
                    borderRadius: 'var(--mantine-radius-md)',
                    background: 'var(--mantine-color-default)',
                    padding: '4px 8px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: items.length > 1 ? 'flex-start' : 'center',
                    gap: 4,
                }}
            >
                {items.length > 0 ? items : <Text size="sm" c="dimmed" truncate>{fallback}</Text>}
            </Box>
            {actions && <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>{actions}</Group>}
        </Group>
    );
}

/** Schwebende Werkzeugleiste IN der Ansicht (Relationen unten mittig, Zeichnen oben links). */
export function ViewFloatingBar({ position, children }: { position: 'bottom' | 'top-left'; children: ReactNode }) {
    const pos: CSSProperties = position === 'bottom'
        ? { bottom: 12, left: '50%', transform: 'translateX(-50%)' }
        : { top: 8, left: 8 };
    return (
        <Paper shadow="md" withBorder p={6} style={{ position: 'absolute', zIndex: 20, maxWidth: 'calc(100% - 16px)', ...pos }}>
            <Group gap={6} wrap="nowrap" align="center">{children}</Group>
        </Paper>
    );
}

/** Zeile Ansicht + rechte Spalte, füllt den Rest der Seite. */
export function ViewBody({ children }: { children: ReactNode }) {
    return (
        <Group align="stretch" gap="sm" wrap="nowrap" style={{ flex: 1, minHeight: 0 }}>
            {children}
        </Group>
    );
}

const sidePanelOpen = new Map<number, boolean>();

/**
 * Seitenleiste (Ebenen, Suche, Auswahl) als einklappbares Overlay rechts IN
 * der Ansicht — nimmt der Ansicht keine Breite weg (2026-11-17). Offen/zu
 * bleibt modulweit erhalten (Schlüssel = Breite, Karte 340 / 3D 360).
 */
export function SidePanelOverlay({ width, children }: { width: number; children: ReactNode }) {
    const { t } = useTranslation('common');
    const [open, setOpenState] = useState(() => sidePanelOpen.get(width) ?? true);
    const setOpen = (v: boolean) => { sidePanelOpen.set(width, v); setOpenState(v); };
    return (
        <>
            <Tooltip label={open ? t('sidePanel.hide') : t('sidePanel.show')} position="left">
                <ActionIcon
                    variant={open ? 'filled' : 'default'}
                    onClick={() => setOpen(!open)}
                    aria-label={open ? t('sidePanel.hide') : t('sidePanel.show')}
                    style={{ position: 'absolute', top: 8, right: 8, zIndex: 22 }}
                >
                    <IconStack2 size={18} />
                </ActionIcon>
            </Tooltip>
            {open && (
                <Paper
                    shadow="md"
                    withBorder
                    style={{ position: 'absolute', top: 52, right: 8, bottom: 8, width, zIndex: 21, display: 'flex', flexDirection: 'column' }}
                >
                    <ScrollArea type="auto" style={{ flex: 1, minHeight: 0 }}>
                        <Box p="sm">{children}</Box>
                    </ScrollArea>
                </Paper>
            )}
        </>
    );
}
