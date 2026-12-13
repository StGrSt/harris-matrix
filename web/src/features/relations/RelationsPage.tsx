import { Stack } from '@mantine/core';
import { IconLink } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '../../app/components/PageHeader';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { SuPanelForm } from './SuPanelForm';

// Die frühere Tableiste (Formular / Bulk-Text / SU-Liste / Import) ist am
// 2026-07-26 entfernt — Bulk/Liste waren nie mehr als
// Platzhalter, und der Datenimport lebt als eigener Nav-Punkt
// („Daten-Import", features/projectImport). Übrig bleibt die Panel-Ansicht.
export default function RelationsPage() {
    const { t } = useTranslation('relations');
    return (
        <Stack>
            <PageHeader
                title={t('page.title')}
                subtitle={t('page.subtitle')}
            />
            <SuPanelForm />
        </Stack>
    );
}

export const feature: Feature = {
    id: 'relations',
    path: '/app/project/relations',
    layout: 'app',
    scope: 'project',
    element: <RelationsPage />,
    nav: {
        get label() { return i18n.t('relations:nav.label'); },
        Icon: IconLink,
        order: 11,
        get section() { return i18n.t('common:navSection.work'); },
    },
};
