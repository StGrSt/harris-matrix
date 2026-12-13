import { Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { saveProjectAs } from '../../state/fs/workspaceSync';
import { useAppSelector } from '../../state/hooks/redux';
import { selectActiveProject } from '../../state/slices/projectsSlice';

/** „Speichern unter…"-Dialog für das offene Projekt (2026-11-12; Ablauf: `workspaceSync › saveProjectAs`). */
export function SaveAsModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
    const { t } = useTranslation(['app', 'common']);
    const active = useAppSelector(selectActiveProject);
    const [name, setName] = useState('');

    // Beim Öffnen vorbelegen: „Name (Kopie)".
    const [initFor, setInitFor] = useState<boolean>(false);
    if (opened !== initFor) {
        setInitFor(opened);
        if (opened && active) setName(t('saveAs.defaultName', { name: active.name }));
    }

    function submit() {
        if (!name.trim()) return;
        const copy = saveProjectAs(name);
        if (!copy) return;
        notifications.show({ color: 'teal', title: t('saveAs.doneTitle'), message: t('saveAs.doneMessage', { name: copy.name }) });
        onClose();
    }

    return (
        <Modal opened={opened} onClose={onClose} title={t('saveAs.title')} centered>
            <Stack>
                <TextInput
                    label={t('saveAs.name')}
                    value={name}
                    onChange={e => setName(e.currentTarget.value)}
                    data-autofocus
                    onKeyDown={e => { if (e.key === 'Enter') submit(); }}
                />
                <Text size="xs" c="dimmed">{t('saveAs.note')}</Text>
                <Group justify="flex-end">
                    <Button variant="default" onClick={onClose}>{t('common:cancel')}</Button>
                    <Button onClick={submit} disabled={!name.trim()}>
                        {t('saveAs.submit')}
                    </Button>
                </Group>
            </Stack>
        </Modal>
    );
}
