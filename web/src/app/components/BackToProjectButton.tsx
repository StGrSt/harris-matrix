import { Button } from '@mantine/core';
import { IconArrowBackUp } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useAppSelector } from '../../state/hooks/redux';
import { selectActiveProject } from '../../state/slices/projectsSlice';

/**
 * „Zurück zum Projekt" auf der Einstellungs-Seite (2026-11-04:
 * von dort geht es direkt zurück zum Projekt).
 * Erscheint nur, wenn ein Projekt offen ist.
 */
export function BackToProjectButton() {
    const { t } = useTranslation('app');
    const navigate = useNavigate();
    const project = useAppSelector(selectActiveProject);
    if (!project) return null;
    return (
        <Button variant="default" leftSection={<IconArrowBackUp size={16} />} onClick={() => navigate('/app/project/dashboard')}>
            {t('shell.backToProject', { name: project.name })}
        </Button>
    );
}
