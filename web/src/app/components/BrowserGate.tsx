import { Alert, Anchor, Card, Center, List, MantineProvider, Stack, Text, Title } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import '../../i18n';
import { isFolderAccessSupported } from '../../state/fs/fileSystemAccess';

/**
 * BROWSER-VORAUSSETZUNG (2026-09-26: Chrome/Edge ist
 * Voraussetzung). Die App speichert Projekte als Dateien im Ordner des
 * Nutzers; das kann nur die File System Access API, und die haben Firefox
 * (gar nicht) und Safari (ohne Ordner-Zugriff) nicht.
 *
 * Bewusst eine HARTE Sperre statt einer halb funktionierenden Oberfläche: eine
 * App, die Grabungsdaten sammelt und sie nicht dauerhaft ablegen kann, ist
 * schlimmer als eine, die klar sagt, dass sie hier nicht läuft.
 */
export function BrowserGate({ children }: { children: ReactNode }) {
    if (isFolderAccessSupported()) return <>{children}</>;
    return <UnsupportedBrowser />;
}

function UnsupportedBrowser() {
    const { t } = useTranslation('app');
    // Eigener Provider: Die Sperre liegt VOR dem App-Provider, damit sie ohne
    // Store und ohne Arbeitsordner auskommt.
    return (
        <MantineProvider defaultColorScheme="dark">
        <Center p="xl" mih="100vh">
            <Card padding="xl" maw={620} withBorder>
                <Stack>
                    <Title order={3}>{t('browserGate.title')}</Title>
                    <Alert color="yellow" icon={<IconAlertTriangle size={18} />}>
                        {t('browserGate.alert')}
                    </Alert>
                    <Text>{t('browserGate.useOneOf')}</Text>
                    <List>
                        <List.Item>Google Chrome</List.Item>
                        <List.Item>Microsoft Edge</List.Item>
                    </List>
                    <Text c="dimmed" size="sm">
                        {t('browserGate.why')}
                    </Text>
                    <Text c="dimmed" size="xs">
                        {t('browserGate.background')}{' '}
                        <Anchor
                            href="https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker"
                            target="_blank"
                            rel="noreferrer"
                        >
                            File System Access API
                        </Anchor>
                    </Text>
                </Stack>
            </Card>
        </Center>
        </MantineProvider>
    );
}
