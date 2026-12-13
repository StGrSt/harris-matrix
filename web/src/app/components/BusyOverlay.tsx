/**
 * App-weites Beschäftigt-Overlay (2026-10-22), gespeist aus `busyStore`:
 * abgedunkelter Grund über allem, Karte mit Lader und Text. Liegt in
 * `AppRoot` außerhalb des Routers, überlebt also den Seitenwechsel.
 */

import { Box, Group, Loader, Paper, Text } from '@mantine/core';
import { useSyncExternalStore } from 'react';

import { getBusy, subscribeBusy } from '../busyStore';

export function BusyOverlay() {
    const busy = useSyncExternalStore(subscribeBusy, getBusy);
    if (!busy.active) return null;
    return (
        <Box
            role="status"
            aria-live="polite"
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 10_000,
                background: 'rgba(0, 0, 0, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'progress',
            }}
        >
            <Paper p="lg" radius="md" shadow="md" withBorder>
                <Group gap="md" wrap="nowrap">
                    <Loader size="sm" />
                    <Text size="sm" fw={500}>{busy.label}</Text>
                </Group>
            </Paper>
        </Box>
    );
}
