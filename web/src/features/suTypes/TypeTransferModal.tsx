/**
 * „Typen aus anderem Projekt übernehmen" (2026-11-19). Quelle wählen,
 * Stand aus der Datei des Arbeitsordners laden, Vorschau je Modus, anwenden.
 * Logik: `utils/typeTransfer.ts` + `suTypeThunks › applyTypeTransfer`.
 */
import { Alert, Button, Group, Loader, Modal, Radio, Select, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { ensureProjectSnapshot } from '../../state/fs/workspaceSync';
import { selectActiveProjectId, selectSavedProjects } from '../../state/slices/projectsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { applyTypeTransfer } from '../../state/thunks/suTypeThunks';
import type { ProjectSnapshot } from '../../state/types/domain';
import { planTypeTransfer, type TypeTransferMode } from '../../state/utils/typeTransfer';

const MAX_MISSING = 30;

export function TypeTransferModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
    const { t } = useTranslation(['structure', 'common']);
    return (
        <Modal opened={opened} onClose={onClose} title={t('types.transfer.title')} size="lg" centered>
            {opened && <Body onClose={onClose} />}
        </Modal>
    );
}

function Body({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const saved = useAppSelector(selectSavedProjects);
    const activeId = useAppSelector(selectActiveProjectId);
    const sus = useAppSelector(selectAllSus);
    const [sourceId, setSourceId] = useState<string | null>(null);
    const [source, setSource] = useState<{ id: string; snap: ProjectSnapshot | null } | null>(null);
    const [mode, setMode] = useState<TypeTransferMode>('fill');

    const options = useMemo(
        () => saved
            .filter(p => p.id !== activeId)
            .map(p => ({ value: p.id, label: p.name }))
            .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
        [saved, activeId],
    );

    const loading = sourceId !== null && source?.id !== sourceId;
    const snap = source && source.id === sourceId ? source.snap : null;
    const plan = useMemo(() => (snap ? planTypeTransfer(snap, sus) : null), [snap, sus]);

    function pick(id: string | null) {
        setSourceId(id);
        if (!id) return;
        void ensureProjectSnapshot(id).then(s => setSource({ id, snap: s }));
    }

    function apply() {
        if (!plan) return;
        const r = dispatch(applyTypeTransfer(plan, mode));
        notifications.show({
            color: 'teal',
            title: t('types.transfer.doneTitle'),
            message: t('types.transfer.done', { types: r.typesCreated, subtypes: r.subtypesCreated, assigned: r.assigned }),
        });
        onClose();
    }

    const count = plan ? (mode === 'fill' ? plan.fill.length : mode === 'replace' ? plan.replace.length : 0) : 0;

    return (
        <Stack gap="md">
            <Select
                label={t('types.transfer.source')}
                placeholder={t('types.transfer.sourcePlaceholder')}
                data={options}
                value={sourceId}
                onChange={pick}
                searchable
                nothingFoundMessage={t('types.transfer.noProjects')}
            />
            {loading && <Group gap="xs"><Loader size="xs" /><Text size="sm" c="dimmed">{t('types.transfer.loading')}</Text></Group>}
            {sourceId && !loading && !snap && <Alert color="red">{t('types.transfer.loadFailed')}</Alert>}
            {plan && (
                <>
                    <Text size="sm">
                        {t('types.transfer.summary', { defs: plan.defs.length, typed: plan.sourceTyped, matched: plan.matched })}
                    </Text>
                    <Radio.Group value={mode} onChange={v => setMode(v as TypeTransferMode)} label={t('types.transfer.mode')}>
                        <Stack gap={6} mt={6}>
                            <Radio value="defs" label={t('types.transfer.modeDefs')} />
                            <Radio value="fill" label={t('types.transfer.modeFill', { count: plan.fill.length })} />
                            <Radio value="replace" label={t('types.transfer.modeReplace', { count: plan.replace.length })} />
                        </Stack>
                    </Radio.Group>
                    {plan.missing.length > 0 && (
                        <Alert color="yellow" title={t('types.transfer.missingTitle', { count: plan.missing.length })}>
                            <Text size="xs">
                                {plan.missing.slice(0, MAX_MISSING).join(', ')}
                                {plan.missing.length > MAX_MISSING ? ` … (+${plan.missing.length - MAX_MISSING})` : ''}
                            </Text>
                        </Alert>
                    )}
                </>
            )}
            <Group justify="flex-end" gap="xs">
                <Button variant="default" onClick={onClose}>{t('common:cancel')}</Button>
                <Button disabled={!plan} onClick={apply}>
                    {mode === 'defs' ? t('types.transfer.applyDefs') : t('types.transfer.apply', { count })}
                </Button>
            </Group>
        </Stack>
    );
}
