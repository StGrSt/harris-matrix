import { IconEqual } from '@tabler/icons-react';

import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { EquivalenceClassEditor } from './EquivalenceClassEditor';

/** Gleichsetzungen als Klassen bearbeiten (2026-10-08). */
export default function SameAsPage() {
    return <EquivalenceClassEditor kind="sameAs" />;
}

export const feature: Feature = {
    id: 'same-as',
    modal: true,
    path: '/app/project/same-as',
    layout: 'app',
    scope: 'project',
    element: <SameAsPage />,
    nav: {
        get label() {
            return i18n.t('structure:nav.sameAs');
        },
        Icon: IconEqual,
        order: 32,
        get section() {
            return i18n.t('common:navSection.structure');
        },
    },
};
