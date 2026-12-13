import { IconTableImport } from '@tabler/icons-react';

import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { ImportWizard } from '../import/ImportWizardPage';

/**
 * Daten-Import INNERHALB des aktiven Projekts (2026-07-26):
 * derselbe Wizard wie unter /app/import, aber statt „neues Projekt anlegen"
 * folgt nach der Stichproben-Vorschau ein Übernahme-Schritt mit
 * Namens-Abgleich (planMerge) gegen die vorhandenen SUs.
 */
export default function ProjectImportPage() {
    return <ImportWizard intoProject />;
}

export const feature: Feature = {
    id: 'project-import',
    path: '/app/project/import',
    layout: 'app',
    scope: 'project',
    element: <ProjectImportPage />,
    // Nav-Platz zwischen Relationen (20) und Foto-Import (25).
    nav: { get label() { return i18n.t('import:nav.label'); }, Icon: IconTableImport, order: 12, get section() { return i18n.t('common:navSection.work'); } },
};
