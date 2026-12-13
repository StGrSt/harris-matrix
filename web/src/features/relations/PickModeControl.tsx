import { SegmentedControl } from '@mantine/core';
import { useTranslation } from 'react-i18next';

import type { PickMode } from './relationPick';

/** Klick-Modus der 2D-/3D-Reiter: anzeigen | jüngere setzen | ältere setzen (relativ zur gezeigten SU). */
export function PickModeControl({ value, onChange }: { value: PickMode; onChange: (m: PickMode) => void }) {
    const { t } = useTranslation('relations');
    return (
        <SegmentedControl
            value={value}
            onChange={v => onChange(v as PickMode)}
            data={[
                { value: 'show', label: t('geoPanel.modeShow') },
                { value: 'younger', label: t('geoPanel.modeYounger') },
                { value: 'older', label: t('geoPanel.modeOlder') },
            ]}
        />
    );
}

