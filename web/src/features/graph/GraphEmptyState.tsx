/**
 * LEERER GRAPH (2026-11-18: UX Punkt 6 „Leere Zustände und erste
 * Schritte"). Ohne Relationen zeigt die Engine keinen Knoten — statt eines
 * grauen Satzes führen hier drei Wege zum ersten Graphen.
 */
import { Button, Card, Group, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { IconChartDots3, IconFlask, IconLink, IconTableImport } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { openExampleProject } from '../../app/exampleProject';
import { useAppDispatch } from '../../state/hooks/redux';

export function GraphEmptyState() {
    const { t } = useTranslation('graph');
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    return (
        <Stack align="center" py={48}>
            <Card withBorder padding="xl" maw={560} w="100%">
                <Stack gap="md" align="center" ta="center">
                    <ThemeIcon variant="light" size={56} radius="xl">
                        <IconChartDots3 size={30} stroke={1.6} />
                    </ThemeIcon>
                    <Title order={3} fw={600}>{t('emptyState.title')}</Title>
                    <Text size="sm" c="dimmed">{t('emptyState.detail')}</Text>
                    <Group justify="center" gap="sm">
                        <Button leftSection={<IconLink size={16} />} onClick={() => navigate('/app/project/relations')}>
                            {t('emptyState.relations')}
                        </Button>
                        <Button variant="default" leftSection={<IconTableImport size={16} />} onClick={() => navigate('/app/project/import')}>
                            {t('emptyState.import')}
                        </Button>
                        <Button variant="subtle" leftSection={<IconFlask size={16} />} onClick={() => { openExampleProject(dispatch); }}>
                            {t('emptyState.example')}
                        </Button>
                    </Group>
                </Stack>
            </Card>
        </Stack>
    );
}
