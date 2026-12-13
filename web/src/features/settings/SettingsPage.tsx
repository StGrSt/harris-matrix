import { Badge, Card, ColorSwatch, Group, SegmentedControl, SimpleGrid, Stack, Switch, Text, UnstyledButton, useMantineColorScheme, useMantineTheme } from '@mantine/core';
import { IconSettings } from '@tabler/icons-react';
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { BackToProjectButton } from '../../app/components/BackToProjectButton';

import { PageHeader } from '../../app/components/PageHeader';
import type { Feature } from '../../app/featureRegistry';
import { THEME_PRESETS } from '../../app/themes';
import { WorkspaceCard } from '../../app/components/WorkspaceControls';
import {
    getThemePreference,
    setColorSchemePreference,
    setLanguagePreference,
    setThemePreference,
    subscribeUiPrefs,
} from '../../state/fs/workspaceSync';
import { getLanguage, i18n, isLanguage, LANGUAGES, subscribeLanguage } from '../../i18n';

/**
 * Auswahl-Kärtchen eines Design-Presets (2026-07-31): drei Farb-Swatches +
 * Name + Kurzbeschreibung, das aktive Preset trägt einen Primärfarben-Rand.
 * Die Wahl liegt im Modul-Zustand (`state/fs/workspaceSync.ts`), wird nach
 * localStorage UND in die Einstellungs-Datei des Arbeitsordners geschrieben;
 * main.tsx hängt am selben Zustand und wechselt sofort das ganze App-Design.
 */
function ThemeCard({
    active,
    label,
    description,
    swatches,
    onSelect,
}: {
    active: boolean;
    label: string;
    description: string;
    swatches: [string, string, string];
    onSelect: () => void;
}) {
    const { t } = useTranslation('app');
    const theme = useMantineTheme();
    return (
        <UnstyledButton onClick={onSelect} aria-pressed={active}>
            <Card
                padding="md"
                style={{
                    height: '100%',
                    borderColor: active
                        ? `var(--mantine-color-${theme.primaryColor}-6)`
                        : undefined,
                    borderWidth: active ? 2 : 1,
                }}
            >
                <Stack gap={8}>
                    <Group gap={6}>
                        {swatches.map((c, i) => (
                            <ColorSwatch key={i} color={c} size={18} />
                        ))}
                        {active && (
                            <Badge size="xs" variant="light" ml="auto">
                                {t('settings.active')}
                            </Badge>
                        )}
                    </Group>
                    <Text fw={600}>{label}</Text>
                    <Text c="dimmed" size="xs">
                        {description}
                    </Text>
                </Stack>
            </Card>
        </UnstyledButton>
    );
}

export default function SettingsPage() {
    const { t } = useTranslation(['app', 'common']);
    const { colorScheme, setColorScheme } = useMantineColorScheme();
    // Design-Preset kommt seit 2026-09-26 aus dem Modul-Zustand, nicht mehr
    // direkt aus localStorage: die haltbare Fassung steht in der
    // Einstellungs-Datei des Arbeitsordners (state/fs/settingsFile.ts).
    const themeId = useSyncExternalStore(subscribeUiPrefs, getThemePreference);
    const language = useSyncExternalStore(subscribeLanguage, getLanguage);
    return (
        <Stack>
            <PageHeader
                title={t('settings.title')}
                subtitle={t('settings.subtitle')}
                actions={<BackToProjectButton />}
            />
            <WorkspaceCard />
            <Card padding="md">
                <Group justify="space-between" wrap="nowrap">
                    <div>
                        <Text fw={500}>{t('common:language')}</Text>
                        <Text c="dimmed" size="sm">{t('settings.languageHint')}</Text>
                    </div>
                    <SegmentedControl
                        value={language}
                        data={LANGUAGES.map(l => ({ value: l.id, label: l.label }))}
                        onChange={v => {
                            if (isLanguage(v)) setLanguagePreference(v);
                        }}
                    />
                </Group>
            </Card>
            <Card padding="md">
                <Group justify="space-between" wrap="nowrap">
                    <div>
                        <Text fw={500}>{t('settings.darkMode')}</Text>
                        <Text c="dimmed" size="sm">{t('settings.darkModeHint')}</Text>
                    </div>
                    <Switch
                        checked={colorScheme === 'dark'}
                        onChange={e => {
                            const next = e.currentTarget.checked ? 'dark' : 'light';
                            setColorScheme(next);
                            setColorSchemePreference(next);
                        }}
                    />
                </Group>
            </Card>
            <Card padding="md">
                <Stack gap="sm">
                    <div>
                        <Text fw={500}>{t('settings.design')}</Text>
                        <Text c="dimmed" size="sm">
                            {t('settings.designHint')}
                        </Text>
                    </div>
                    <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
                        {THEME_PRESETS.map(p => (
                            <ThemeCard
                                key={p.id}
                                active={themeId === p.id}
                                label={p.label}
                                description={p.description}
                                swatches={p.swatches}
                                onSelect={() => setThemePreference(p.id)}
                            />
                        ))}
                    </SimpleGrid>
                </Stack>
            </Card>
        </Stack>
    );
}

export const feature: Feature = {
    id: 'settings',
    path: '/app/settings',
    layout: 'app',
    scope: 'user',
    element: <SettingsPage />,
    nav: {
        get label() { return i18n.t('app:nav.settings'); },
        Icon: IconSettings,
        order: 90,
    },
};
