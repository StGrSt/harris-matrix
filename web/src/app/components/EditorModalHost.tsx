import { Button, Group, Modal, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';

import { closeEditor, EditorModalContext, openEditor, useEditorModal } from '../editorModal';
import { features, getEditorFeatures, type Feature } from '../featureRegistry';
import { EDITOR_ROW_H } from '../layouts/viewSize';

/**
 * KNOPFREIHE DER EDITOREN (2026-12-01: unabhängig vom gerade gezeigten
 * Screen lassen sich diese Modals oben über eine Knopfreihe
 * öffnen) — zweite Zeile der Kopfleiste, nur im Projekt.
 */
export function EditorButtonRow() {
    const { t } = useTranslation('common');
    const { id } = useEditorModal();
    return (
        <Group
            h={EDITOR_ROW_H}
            // Kein sichtbarer Titel mehr (2026-12-03) — der Name bleibt für Vorlese-Programme.
            role="toolbar"
            aria-label={t('navSection.structure')}
            px="md"
            gap={4}
            wrap="nowrap"
            // WEICHER (2026-12-03, etwas weicher, trotzdem professionell): getöntes Band statt
            // Trennlinie, Beschriftung ohne Versalien, Knöpfe in normaler Schriftstärke und gedimmt.
            style={{ background: 'var(--mantine-color-default-hover)', overflowX: 'auto', overflowY: 'hidden' }}
        >
            {getEditorFeatures().map(f => {
                const Icon = f.nav!.Icon;
                return (
                    <Button
                        key={f.id}
                        variant={id === f.id ? 'light' : 'subtle'}
                        color={id === f.id ? undefined : 'gray'}
                        c={id === f.id ? undefined : 'dimmed'}
                        fw={500}
                        leftSection={<Icon size={15} stroke={1.4} />}
                        style={{ flexShrink: 0 }}
                        onClick={() => openEditor(f.id)}
                    >
                        {f.nav!.label}
                    </Button>
                );
            })}
        </Group>
    );
}

/**
 * Der Dialog selbst: zeigt die Seite des offenen Editors. Ein Seitenwechsel
 * (z. B. „Im Graph anzeigen" aus dem Editor) schließt ihn.
 */
export function EditorModalHost() {
    const { id } = useEditorModal();
    const location = useLocation();
    const feature = id ? features.find(f => f.modal && f.id === id) : undefined;
    // Inhalt bleibt beim Ausblenden stehen (sonst leert sich der Dialog, bevor er zu ist).
    const [shown, setShown] = useState<Feature | undefined>(feature);
    if (feature && feature !== shown) setShown(feature);

    // Jede Navigation (auch nur andere Parameter) schließt den Dialog.
    const lastKey = useRef(location.key);
    useEffect(() => {
        if (lastKey.current === location.key) return;
        lastKey.current = location.key;
        // Alter Link auf eine Editor-Seite (`EditorRoute`): nach der Umleitung öffnen statt schließen.
        const wanted = (location.state as { editor?: { id: string; focus: string | null } } | null)?.editor;
        if (wanted) openEditor(wanted.id, wanted.focus);
        else closeEditor();
    }, [location.key, location.state]);
    useEffect(() => closeEditor, []);

    const Icon = shown?.nav?.Icon;
    return (
        <Modal
            opened={!!feature}
            onClose={closeEditor}
            size="min(1500px, calc(100vw - 48px))"
            yOffset={28}
            title={shown?.nav && (
                <Group gap={8} wrap="nowrap">
                    {Icon && <Icon size={18} stroke={1.5} />}
                    <Text fw={600} size="lg">{shown.nav.label}</Text>
                </Group>
            )}
        >
            <EditorModalContext.Provider value>
                {/* `key`: ein anderer Editor startet frisch. */}
                {shown && <div key={shown.id} style={{ minHeight: '60vh' }}>{shown.element}</div>}
            </EditorModalContext.Provider>
        </Modal>
    );
}

/**
 * Route der früheren Editor-SEITEN (Lesezeichen, alte Links): leitet auf die
 * Projekt-Übersicht um und öffnet dort den Dialog; `?group=`/`?period=` wird
 * zum gewünschten Abschnitt.
 */
export function EditorRoute({ id }: { id: string }) {
    const [params] = useSearchParams();
    const focus = params.get('group') ?? params.get('period') ?? params.get('focus');
    return <Navigate to="/app/project/dashboard" replace state={{ editor: { id, focus } }} />;
}
