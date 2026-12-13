import { Center, Loader, MantineProvider, Stack, Text } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { RouterProvider } from 'react-router-dom';

import { router } from './router';
import { themeOf } from './themes';
import { BusyOverlay } from './components/BusyOverlay';
import {
    bootstrapWorkspace,
    getThemePreference,
    subscribeUiPrefs,
} from '../state/fs/workspaceSync';
import { getLanguage, i18n, subscribeLanguage } from '../i18n';

/**
 * ARBEITSORDNER VOR DEM ERSTEN RENDER (2026-09-26): Der gemerkte Ordner wird
 * gesucht, die Erlaubnis geprüft und — wenn sie steht — der Ordner eingelesen,
 * BEVOR die App erscheint. Sonst zeigt die Projekt-Liste einen Moment lang nur
 * die Arbeitskopie aus dem Browser-Speicher und füllt sich dann sprunghaft.
 * Das ist ein IndexedDB-Zugriff plus Dateien lesen, kein Netz und kein Dialog.
 */
/**
 * START DARF NICHT HÄNGEN (2026-11-24; die Anwendung hing beim Laden,
 * ohne Konsolenfehler): der Start-Schritt hat ein Zeitlimit — danach geht es
 * OHNE ihn weiter (er läuft im Hintergrund zu Ende), und die Konsole nennt
 * ihn. Nach BOOT_HINT_MS zeigt der Ladekreis, was läuft.
 */
const BOOT_STEP_TIMEOUT_MS = 12_000;
const BOOT_HINT_MS = 3_000;

function bootWorkspace(): Promise<void> {
    return new Promise(resolve => {
        const timer = setTimeout(() => {
            console.warn(`[start] Arbeitsordner nach ${BOOT_STEP_TIMEOUT_MS / 1000} s nicht gelesen — App startet ohne ihn`);
            resolve();
        }, BOOT_STEP_TIMEOUT_MS);
        void bootstrapWorkspace()
            .catch((err: unknown) => console.warn('[start] Arbeitsordner lesen fehlgeschlagen', err))
            .finally(() => { clearTimeout(timer); resolve(); });
    });
}

function WorkspaceBootstrap({ children }: { children: ReactNode }) {
    const [ready, setReady] = useState(false);
    const [slow, setSlow] = useState(false);
    useEffect(() => {
        let cancelled = false;
        const hint = setTimeout(() => { if (!cancelled) setSlow(true); }, BOOT_HINT_MS);
        void bootWorkspace().finally(() => {
            clearTimeout(hint);
            if (!cancelled) setReady(true);
        });
        return () => {
            cancelled = true;
            clearTimeout(hint);
        };
    }, []);
    if (!ready) {
        return (
            <Center mih="100vh">
                <Stack align="center" gap="xs">
                    <Loader />
                    {slow && <Text size="sm" c="dimmed">{i18n.t('app:boot.workspace')}</Text>}
                </Stack>
            </Center>
        );
    }
    return <>{children}</>;
}

/**
 * Design-Preset (2026-07-31): kommt seit 2026-09-26 aus dem Modul-Zustand in
 * `state/fs/workspaceSync.ts` statt direkt aus localStorage. Grund: Die
 * haltbare Fassung steht in `hma-einstellungen.json` im Arbeitsordner, und die
 * kann erst MITTEN in der Sitzung gelesen werden (wenn der Nutzer den Ordner
 * wählt oder den Zugriff erlaubt). Ein Schreiben in localStorage allein würde
 * React nicht erreichen.
 */
export function AppRoot() {
    const themeId = useSyncExternalStore(subscribeUiPrefs, getThemePreference);
    // Sprachwechsel baut die Oberfläche neu auf (`key`): auch Texte, die
    // außerhalb von `useTranslation` entstehen, folgen damit der neuen Sprache.
    const language = useSyncExternalStore(subscribeLanguage, getLanguage);
    return (
        <MantineProvider defaultColorScheme="dark" theme={themeOf(themeId)}>
            <Notifications />
            <BusyOverlay />
            <WorkspaceBootstrap>
                <RouterProvider key={language} router={router} />
            </WorkspaceBootstrap>
        </MantineProvider>
    );
}
