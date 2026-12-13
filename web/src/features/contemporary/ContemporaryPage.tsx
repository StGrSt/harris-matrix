import { IconArrowsLeftRight } from '@tabler/icons-react';

import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { EquivalenceClassEditor } from '../sameAs/EquivalenceClassEditor';

/** Zeitgleichheiten als Klassen bearbeiten (2026-10-08). */
export default function ContemporaryPage() {
    return <EquivalenceClassEditor kind="contemporary" />;
}

export const feature: Feature = {
    id: 'contemporary',
    modal: true,
    path: '/app/project/contemporary',
    layout: 'app',
    scope: 'project',
    element: <ContemporaryPage />,
    nav: {
        get label() {
            return i18n.t('structure:nav.contemporary');
        },
        Icon: IconArrowsLeftRight,
        order: 33,
        get section() {
            return i18n.t('common:navSection.structure');
        },
    },
};
