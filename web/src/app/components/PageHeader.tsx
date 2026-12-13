import { Group, VisuallyHidden } from '@mantine/core';
import { useContext, type ReactNode } from 'react';

import { EditorModalContext } from '../editorModal';

interface Props {
    title: string;
    /** Wird nicht mehr gezeigt (2026-12-01); bleibt, damit die Aufrufer unverändert sind. */
    subtitle?: string;
    actions?: ReactNode;
}

/**
 * Seitenkopf OHNE sichtbare Überschrift und ohne Untertitel (2026-12-01,
 * Titel-/Untertitel-Texte wie „Nodes — Create SUs and maintain …" entfallen
 * generell): gezeigt werden nur noch die Aktionen der Seite, rechtsbündig.
 * Die Überschrift bleibt für Vorleseprogramme als unsichtbare h1 (im Editor-Dialog
 * nicht — dort steht sie im Dialog-Titel).
 */
export function PageHeader({ title, actions }: Props) {
    const inModal = useContext(EditorModalContext);
    return (
        <>
            {!inModal && <VisuallyHidden component="h1">{title}</VisuallyHidden>}
            {actions && (
                <Group justify="flex-end" align="center" gap="xs" wrap="nowrap" mb="xs" style={{ flexShrink: 0 }}>
                    {actions}
                </Group>
            )}
        </>
    );
}
