import { ActionIcon, Badge, Box, Button, Group, ScrollArea, Stack, Tabs, Text, Tooltip } from '@mantine/core';
import { IconChartDots3, IconCube, IconLayoutGrid, IconLink, IconMap, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useAppSelector } from '../../state/hooks/redux';
import { selectEdges } from '../../state/slices/graphSlice';
import { SuPropertiesPanel } from '../properties/SuPropertiesPanel';
import { SuPanelForm } from '../relations/SuPanelForm';
import { INSPECTOR_W } from '../../app/layouts/viewSize';
import { useCurrentSu } from './currentSu';
import { SuGridPicker } from './SuGridPicker';

export type SuInspectorTab = 'relations' | 'assignments' | 'properties' | 'actions';
export type SuInspectorView = 'graph' | 'map' | 'cloud' | 'relations';

// Gewählter Tab überlebt Unmount und Seitenwechsel (Modul-Singleton wie
// die global gewählte SU in currentSu.ts).
let persistedTab: SuInspectorTab = 'relations';

/**
 * SU-INSPEKTOR (2026-11-16: Design-Konzept „SU als Mittelpunkt“ —
 * Relationen und Zuordnungen an EINER Stelle, in allen Ansichten gleich).
 * Rechtes Seitenpanel für die global gewählte SU (features/su/currentSu.ts):
 * Tabs Relationen · Zuordnungen · Merkmale. Die Inhalte sind dieselben
 * Bausteine wie auf den Seiten „Relationen“ und „Merkmale“
 * (`SuPanelForm variant="inspector"`, `SuPropertiesPanel`).
 */
export function SuInspector({
    view,
    onClose,
    width = INSPECTOR_W,
    actionsSlot,
}: {
    /**
     * Platz für den Tab „Aktionen" (2026-11-30, Graph-Screen: die Funktionen des
     * Kontextmenüs). Die Ansicht füllt ihn selbst (Portal); fehlt = kein Tab.
     */
    actionsSlot?: (el: HTMLDivElement | null) => void;
    /** Ansicht, in der das Panel steht — deren „Zeigen in“-Knopf entfällt. */
    view: SuInspectorView;
    onClose?: () => void;
    width?: number;
}) {
    const { t } = useTranslation('common');
    const navigate = useNavigate();
    const { currentSu, setCurrentSuId } = useCurrentSu();
    const [pickerOpen, setPickerOpen] = useState(false);
    const edges = useAppSelector(selectEdges);
    const [storedTab, setTab] = useState<SuInspectorTab>(persistedTab);
    // „Aktionen" gibt es nur, wo die Ansicht den Platz füllt.
    const tab: SuInspectorTab = storedTab === 'actions' && !actionsSlot ? 'relations' : storedTab;

    function changeTab(v: string | null) {
        const next = (v as SuInspectorTab | null) ?? 'relations';
        persistedTab = next;
        setTab(next);
    }

    const above = currentSu ? edges.filter(e => e.to === currentSu.id).length : 0;
    const below = currentSu ? edges.filter(e => e.from === currentSu.id).length : 0;

    const targets: { view: SuInspectorView; path: string; label: string; Icon: typeof IconMap }[] = [
        { view: 'graph', path: '/app/project/graph', label: t('inspector.showGraph'), Icon: IconChartDots3 },
        { view: 'map', path: '/app/project/map', label: t('inspector.showMap'), Icon: IconMap },
        { view: 'cloud', path: '/app/project/cloud', label: t('inspector.showCloud'), Icon: IconCube },
        { view: 'relations', path: '/app/project/relations', label: t('inspector.showRelations'), Icon: IconLink },
    ];

    return (
        <Box
            component="aside"
            aria-label={t('inspector.aria')}
            style={{
                width,
                flexShrink: 0,
                display: 'flex',
                flexDirection: 'column',
                border: '1px solid var(--mantine-color-default-border)',
                borderRadius: 'var(--mantine-radius-md)',
                background: 'var(--mantine-color-body)',
                height: '100%',
                minHeight: 0,
            }}
        >
            <Group justify="space-between" align="flex-start" wrap="nowrap" px="md" pt="sm" pb={6}>
                <Box style={{ minWidth: 0 }}>
                    <Text size="xs" c="dimmed" fw={600} tt="uppercase" style={{ letterSpacing: '0.05em' }}>
                        {t('inspector.title')}
                    </Text>
                    {currentSu ? (
                        <>
                            <Text fw={700} size="xl" truncate style={{ cursor: 'pointer' }} onClick={() => setPickerOpen(true)}>{currentSu.name}</Text>
                            <Group gap={6} mt={2}>
                                <Badge variant="default" size="sm">{t('inspector.aboveCount', { count: above })}</Badge>
                                <Badge variant="default" size="sm">{t('inspector.belowCount', { count: below })}</Badge>
                            </Group>
                        </>
                    ) : (
                        <Text size="sm" c="dimmed">{t('inspector.empty')}</Text>
                    )}
                </Box>
                <Group gap={4} wrap="nowrap">
                <Button variant="default" leftSection={<IconLayoutGrid size={14} />} onClick={() => setPickerOpen(true)}>
                    {t('suGrid.open')}
                </Button>
                {onClose && (
                    <Tooltip label={t('inspector.close')}>
                        <ActionIcon variant="subtle" color="gray" onClick={onClose} aria-label={t('inspector.close')}>
                            <IconX size={16} />
                        </ActionIcon>
                    </Tooltip>
                )}
                </Group>
            </Group>
            <SuGridPicker opened={pickerOpen} onClose={() => setPickerOpen(false)} currentId={currentSu?.id ?? null} onPick={setCurrentSuId} />

            {currentSu && (
                <>
                    <Tabs value={tab} onChange={changeTab} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
                        <Tabs.List px="sm">
                            <Tabs.Tab value="relations">{t('inspector.tabRelations')}</Tabs.Tab>
                            <Tabs.Tab value="assignments">{t('inspector.tabAssignments')}</Tabs.Tab>
                            <Tabs.Tab value="properties">{t('inspector.tabProperties')}</Tabs.Tab>
                            {actionsSlot && <Tabs.Tab value="actions">{t('inspector.tabActions')}</Tabs.Tab>}
                        </Tabs.List>
                        {/* Relationen füllen die Höhe (2026-12-01) — eigener Behälter, weil sich der
                            Inhalt eines ScrollArea nicht streckt; wird es zu eng, scrollt er. */}
                        {tab === 'relations' && (
                            <Box p="sm" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
                                <SuPanelForm variant="inspector" section="relations" />
                            </Box>
                        )}
                        <ScrollArea type="auto" style={{ flex: 1, minHeight: 0, display: tab === 'relations' ? 'none' : undefined }}>
                            <Box p="sm">
                                {/* Nur der aktive Tab ist gemountet (SuPanelForm ist groß). */}
                                {tab === 'assignments' && <SuPanelForm variant="inspector" section="assignments" />}
                                {tab === 'properties' && <Stack gap="sm"><SuPropertiesPanel su={currentSu} /></Stack>}
                                {tab === 'actions' && actionsSlot && <div ref={actionsSlot} />}
                            </Box>
                        </ScrollArea>
                    </Tabs>
                    <Group gap={6} px="md" py="xs" wrap="wrap" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
                        <Text size="xs" c="dimmed">{t('inspector.showIn')}</Text>
                        {targets.filter(x => x.view !== view).map(x => (
                            <Button
                                key={x.view}
                                size="compact-xs"
                                variant="default"
                                leftSection={<x.Icon size={12} />}
                                onClick={() => navigate(`${x.path}?su=${encodeURIComponent(currentSu.id)}`)}
                            >
                                {x.label}
                            </Button>
                        ))}
                    </Group>
                </>
            )}
        </Box>
    );
}
