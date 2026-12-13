/**
 * VORSCHAU STATT NUR FORTSCHRITT (2026-11-18, UX Punkt 7: längere Läufe
 * zeigen eine Vorschau statt nur einen Fortschrittsbalken). Beim Neu-
 * berechnen bleibt der alte Graph ohnehin stehen; fehlt ein passendes Layout
 * (Daten geändert, Neuladen, erster Lauf nach Import), zeigt diese Hülle das
 * zuletzt gespeicherte Graph-Bild des Projekts (IndexedDB, unabhängig vom
 * Daten-Stand) abgeblendet hinter der Fortschritts-Anzeige. Kein eigenes
 * Layout — Geometrie kommt weiter nur aus der Engine. Ohne gespeichertes
 * Bild nur die Fortschritts-Anzeige.
 */
import { Box, Text } from '@mantine/core';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { loadLatestPersistedImage, type PersistedImage } from './layout/layoutPersist';

export function LayoutPreview({ projectId, children }: { projectId: string | null; children: ReactNode }) {
    const { t } = useTranslation('graph');
    const [image, setImage] = useState<{ projectId: string; image: PersistedImage } | null>(null);
    useEffect(() => {
        if (!projectId) return;
        let alive = true;
        void loadLatestPersistedImage(projectId).then(img => {
            if (alive && img) setImage({ projectId, image: img });
        });
        return () => { alive = false; };
    }, [projectId]);
    const shown = image && image.projectId === projectId ? image.image : null;
    const url = useMemo(
        () => (shown ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(shown.svg) : null),
        [shown],
    );

    if (!url) {
        return <Box py="xl" style={{ display: 'flex', justifyContent: 'center' }}>{children}</Box>;
    }
    return (
        <Box
            style={{
                position: 'relative',
                flex: 1,
                minHeight: 320,
                overflow: 'hidden',
                border: '1px solid var(--mantine-color-default-border)',
                borderRadius: 'var(--mantine-radius-default)',
                background: 'var(--mantine-color-body)',
            }}
        >
            <img
                src={url}
                alt=""
                draggable={false}
                style={{
                    position: 'absolute',
                    inset: 12,
                    width: 'calc(100% - 24px)',
                    height: 'calc(100% - 24px)',
                    objectFit: 'contain',
                    opacity: 0.3,
                    filter: 'grayscale(1)',
                    pointerEvents: 'none',
                }}
            />
            <Text
                size="xs"
                c="dimmed"
                style={{ position: 'absolute', left: 10, bottom: 10, background: 'var(--mantine-color-body)', padding: '2px 8px', borderRadius: 'var(--mantine-radius-default)' }}
            >
                {t('preview.label')}
            </Text>
            <Box
                style={{
                    position: 'absolute',
                    top: 12,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    background: 'var(--mantine-color-body)',
                    border: '1px solid var(--mantine-color-default-border)',
                    borderRadius: 'var(--mantine-radius-default)',
                    padding: '10px 18px',
                    boxShadow: 'var(--mantine-shadow-md)',
                }}
            >
                {children}
            </Box>
        </Box>
    );
}
