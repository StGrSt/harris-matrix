import { useEffect } from 'react';
import { Button, Paper, Portal, Text } from '@mantine/core';
import { IconBinaryTree } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

export interface ShowInGraphTarget {
    /** Mausposition (clientX/clientY) des Rechtsklicks. */
    x: number;
    y: number;
    kind: 'group' | 'period';
    id: string;
    name: string;
}

/**
 * Kleines Rechtsklick-Menü für Gruppen-/Perioden-Editor
 * (2026-08-01): „Im Graph anzeigen" navigiert mit ?group=<id> bzw.
 * ?period=<id> zum Graph-Screen — GraphView konsumiert den Param beim Mount
 * und fliegt zur Gruppen-Geometrie bzw. zum Perioden-Band (wie ?su=).
 * Schließen per Klick daneben, Escape oder Aktion — gleiche Konvention wie
 * die Kontextmenüs der Graph-Canvas.
 */
export function ShowInGraphMenu({
    target,
    onClose,
}: {
    target: ShowInGraphTarget | null;
    onClose: () => void;
}) {
    const navigate = useNavigate();
    const { t } = useTranslation('app');

    useEffect(() => {
        if (!target) return;
        function onDown() { onClose(); }
        function onKey(e: KeyboardEvent) {
            if (e.key === 'Escape') onClose();
        }
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [target, onClose]);

    if (!target) return null;
    return (
        <Portal>
            <Paper
                shadow="md"
                withBorder
                p={4}
                style={{ position: 'fixed', left: target.x + 4, top: target.y + 4, zIndex: 3000, minWidth: 200 }}
                onMouseDown={e => e.stopPropagation()}
            >
                <Text size="xs" c="dimmed" px="sm" py={2} truncate maw={260}>
                    {target.kind === 'group' ? t('showInGraph.group') : t('showInGraph.periodPhase')} {target.name}
                </Text>
                <Button
                    variant="subtle"
                    fullWidth
                    justify="flex-start"
                    leftSection={<IconBinaryTree size={14} />}
                    onClick={() => {
                        onClose();
                        navigate(`/app/project/graph?${target.kind}=${encodeURIComponent(target.id)}`);
                    }}
                >
                    {t('showInGraph.action')}
                </Button>
            </Paper>
        </Portal>
    );
}
