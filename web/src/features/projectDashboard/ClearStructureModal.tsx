import { Button, Checkbox, Divider, Group, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CLEAR_MODE_KEYS, useClearCounts } from './useClearCounts';
import { useAppDispatch } from '../../state/hooks/redux';
import { CLEAR_EVERYTHING, CLEAR_NOTHING, clearStructure, type ClearMode, type ClearSelection } from '../../state/thunks/clearStructureThunks';

type FlagKey = 'relations' | 'contemporary' | 'sameAs';
type ModeKey = (typeof CLEAR_MODE_KEYS)[number];
const FLAG_KEYS: FlagKey[] = ['relations', 'contemporary', 'sameAs'];
const MODE_KEYS = CLEAR_MODE_KEYS;

/**
 * „Struktur löschen" (2026-12-02): Liste mit Kästchen — Alles · Relationen ·
 * Zeitgleich · Gleichsetzungen, und für Perioden, Gruppen, Typen, Attribute je
 * „nur Zuordnungen" (der Bestand bleibt) oder „alle …". SUs bleiben immer.
 */
export function ClearStructureModal({ opened, onClose, projectName }: { opened: boolean; onClose: () => void; projectName: string }) {
    const { t } = useTranslation(['app', 'common']);
    return (
        <Modal opened={opened} onClose={onClose} title={t('projectDashboard.clearConfirmTitle')} centered>
            {opened && <ClearBody onClose={onClose} projectName={projectName} />}
        </Modal>
    );
}

function ClearBody({ onClose, projectName }: { onClose: () => void; projectName: string }) {
    const { t } = useTranslation(['app', 'common']);
    const dispatch = useAppDispatch();
    const counts = useClearCounts();
    const [sel, setSel] = useState<ClearSelection>(CLEAR_NOTHING);

    const everything = FLAG_KEYS.every(k => sel[k]) && MODE_KEYS.every(k => sel[k] === 'all');
    const anything = FLAG_KEYS.some(k => sel[k]) || MODE_KEYS.some(k => sel[k] !== 'none');
    // Löschen nur, wenn die Auswahl auch etwas trifft.
    const affected = FLAG_KEYS.reduce((n, k) => n + (sel[k] ? counts[k] : 0), 0)
        + MODE_KEYS.reduce((n, k) => n + (sel[k] === 'none' ? 0 : counts[k].assignments + (sel[k] === 'all' ? counts[k].all : 0)), 0);

    const setMode = (key: ModeKey, mode: ClearMode) => setSel(s => ({ ...s, [key]: mode }));

    function apply() {
        if (affected === 0) return;
        dispatch(clearStructure(sel));
        onClose();
        notifications.show({ color: 'teal', title: t('projectDashboard.clearedTitle'), message: t('projectDashboard.clearedMessage') });
    }

    const withCount = (label: string, n: number) => (
        <>{label} <Text span c="dimmed">({n})</Text></>
    );

    return (
        <Stack gap="md">
            <Text size="sm">{t('projectDashboard.clearConfirmIntro', { name: projectName })}</Text>
            <Stack gap="xs">
                <Checkbox
                    fw={600}
                    label={t('projectDashboard.clearItem.all')}
                    checked={everything}
                    indeterminate={anything && !everything}
                    onChange={e => setSel(e.currentTarget.checked ? CLEAR_EVERYTHING : CLEAR_NOTHING)}
                />
                <Divider />
                {FLAG_KEYS.map(key => (
                    <Checkbox
                        key={key}
                        label={withCount(t(`projectDashboard.clearItem.${key}`), counts[key])}
                        checked={sel[key]}
                        onChange={e => { const on = e.currentTarget.checked; setSel(s => ({ ...s, [key]: on })); }}
                    />
                ))}
                {MODE_KEYS.map(key => (
                    <Stack key={key} gap={6}>
                        <Text size="sm" fw={600}>{t(`projectDashboard.clearItem.${key}`)}</Text>
                        <Stack gap={6} pl="md">
                            {/* „alle …" schließt die Zuordnungen ein — das Kästchen ist dann gesetzt und gesperrt. */}
                            <Checkbox
                                label={withCount(t('projectDashboard.clearItem.assignmentsOnly'), counts[key].assignments)}
                                checked={sel[key] !== 'none'}
                                disabled={sel[key] === 'all'}
                                onChange={e => setMode(key, e.currentTarget.checked ? 'assignments' : 'none')}
                            />
                            <Checkbox
                                label={withCount(t(`projectDashboard.clearItem.all_${key}`), counts[key].all)}
                                checked={sel[key] === 'all'}
                                onChange={e => setMode(key, e.currentTarget.checked ? 'all' : 'none')}
                            />
                        </Stack>
                    </Stack>
                ))}
            </Stack>
            <Text size="sm" c="dimmed">{t('projectDashboard.clearConfirmNote')}</Text>
            <Group justify="space-between">
                <Button variant="default" onClick={onClose}>{t('common:cancel')}</Button>
                <Button color="red" onClick={apply} disabled={affected === 0}>{t('projectDashboard.deletePermanently')}</Button>
            </Group>
        </Stack>
    );
}
