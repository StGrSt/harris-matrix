import { Button, Group, Modal, Select, Stack, TextInput } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { GROUP_NAME_MAX_LEN } from '../../state/types/domain';

export type QuickCreateKind = 'group' | 'period' | 'phase' | 'subphase';

export interface QuickCreateRequest {
    kind: QuickCreateKind;
    /** Auswahl der Mutter (Untergruppe von / Periode / Phase); leer = ohne Feld. */
    parents: { value: string; label: string }[];
    /** Mutter Pflicht (Phase, Subphase) oder optional (Untergruppe). */
    parentRequired: boolean;
    /** Vorbelegte Mutter (z. B. Periode der gezeigten SU). */
    parentId?: string | null;
}

interface Props {
    request: QuickCreateRequest | null;
    onClose: () => void;
    onCreate: (name: string, parentId: string | null) => void;
}

/**
 * Schnell-Anlage aus dem SU-Panel (2026-11-10: Plus-Knopf neben Gruppen
 * und Perioden zum Anlegen neuer Gruppen, Perioden, Phasen und Subphasen):
 * Name + ggf. Mutter; angelegt und der gezeigten SU zugewiesen wird in der Seite.
 */
export function QuickCreateModal({ request, onClose, onCreate }: Props) {
    const { t } = useTranslation(['relations', 'common']);
    return (
        <Modal opened={request !== null} onClose={onClose} title={request ? t(`quickCreate.title.${request.kind}`) : ''} centered size="sm">
            {request && <QuickCreateForm key={request.kind + (request.parentId ?? '')} request={request} onClose={onClose} onCreate={onCreate} />}
        </Modal>
    );
}

function QuickCreateForm({ request, onClose, onCreate }: { request: QuickCreateRequest } & Omit<Props, 'request'>) {
    const { t } = useTranslation(['relations', 'common']);
    const [name, setName] = useState('');
    const [parentId, setParentId] = useState<string | null>(request.parentId ?? (request.parentRequired ? request.parents[0]?.value ?? null : null));
    const canCreate = name.trim().length > 0 && (!request.parentRequired || !!parentId);
    const submit = () => { if (canCreate) onCreate(name.trim(), parentId); };
    return (
        <Stack gap="sm">
            <TextInput
                label={t('common:name')}
                value={name}
                onChange={e => setName(e.currentTarget.value)}
                maxLength={GROUP_NAME_MAX_LEN}
                onKeyDown={e => { if (e.key === 'Enter') submit(); }}
                data-autofocus
            />
            {request.parents.length > 0 && (
                <Select
                    label={t(`quickCreate.parent.${request.kind}`)}
                    data={request.parents}
                    value={parentId}
                    onChange={setParentId}
                    searchable
                    clearable={!request.parentRequired}
                    allowDeselect={!request.parentRequired}
                    placeholder={request.parentRequired ? undefined : t('quickCreate.noParent')}
                />
            )}
            <Group justify="flex-end">
                <Button variant="default" onClick={onClose}>{t('common:cancel')}</Button>
                <Button disabled={!canCreate} onClick={submit}>{t('quickCreate.create')}</Button>
            </Group>
        </Stack>
    );
}
