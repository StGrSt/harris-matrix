import { ActionIcon, Tooltip } from '@mantine/core';
import { IconLayoutSidebarRightExpand } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { INSPECTOR_W } from '../../app/layouts/viewSize';
import type { ID } from '../../state/types/domain';
import { setCurrentSuId } from './currentSu';
import { SuInspector, type SuInspectorView } from './SuInspector';

// Offen/zu je Ansicht, überlebt Seitenwechsel (Modul-Singleton).
const openByView = new Map<SuInspectorView, boolean>();

/**
 * SU-Inspektor als Spalte rechts in Karte/3D (2026-11-16, Design-Konzept):
 * genau EINE gewählte SU der Ansicht wird die global gewählte SU; zu =
 * schmaler Knopf zum Wiederöffnen.
 */
export function SuInspectorSlot({ view, selectedSuId, width = INSPECTOR_W }: {
    view: SuInspectorView;
    /** Die eine gewählte SU der Ansicht (sonst null). */
    selectedSuId: ID | null;
    width?: number;
}) {
    const { t } = useTranslation('common');
    const [open, setOpenState] = useState(() => openByView.get(view) ?? true);
    const setOpen = (v: boolean) => { openByView.set(view, v); setOpenState(v); };

    useEffect(() => {
        if (selectedSuId) setCurrentSuId(selectedSuId);
    }, [selectedSuId]);

    if (!open) {
        return (
            <Tooltip label={t('inspector.open')} position="left">
                <ActionIcon variant="default" onClick={() => setOpen(true)} aria-label={t('inspector.open')} style={{ flexShrink: 0 }}>
                    <IconLayoutSidebarRightExpand size={18} />
                </ActionIcon>
            </Tooltip>
        );
    }
    return <SuInspector view={view} width={width} onClose={() => setOpen(false)} />;
}
