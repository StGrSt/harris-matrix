/**
 * VORLAGEN-DIALOG (2026-10-31: Perioden, Attribute und Typen lassen sich als
 * Vorlage speichern). Ein Knopf „Vorlagen…" im Kopf des
 * Perioden-, Attribut- und Typen-Editors öffnet denselben Dialog: aktuellen
 * Stand unter einem Namen speichern (gleicher Name → Rückfrage
 * „überschreiben"), Liste der Vorlagen, je Vorlage „Anwenden" (Modus wählbar,
 * wenn es mehrere gibt) und „Löschen".
 *
 * Die Vorlagen liegen seit 2026-12-13 LOKAL (`state/fs/templateStore.ts`:
 * Browser-Speicher als Arbeitskopie, Einstellungs-Datei des Arbeitsordners als
 * haltbare Fassung) und gelten für alle Projekte dieses Rechners.
 */
import { ActionIcon, Alert, Button, Group, Modal, SegmentedControl, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconDownload, IconTemplate, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getLocale } from '../../i18n';
import type { StoredTemplate, TemplateKind } from '../../state/fs/settingsFile';
import { listTemplates, removeTemplate, saveTemplate } from '../../state/fs/templateStore';

export interface TemplateMode {
    value: string;
    label: string;
}

export function TemplateMenu({ kind, buildData, modes, onApply }: {
    kind: TemplateKind;
    /** Aktueller Stand als Vorlagen-JSON (`state/utils/templates.ts`). */
    buildData: () => unknown;
    /** Anwendungs-Modi; bei genau einem kein Auswahl-Feld. */
    modes: TemplateMode[];
    /** Wendet an und liefert den Meldungstext; wirft bei ungültiger Vorlage. */
    onApply: (data: unknown, mode: string) => string;
}) {
    const { t } = useTranslation(['structure', 'common']);
    const [opened, setOpened] = useState(false);
    const [items, setItems] = useState<StoredTemplate[]>([]);
    const [name, setName] = useState('');
    const [overwriteAsk, setOverwriteAsk] = useState<string | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<StoredTemplate | null>(null);
    const [mode, setMode] = useState(modes[0]?.value ?? '');

    function open() {
        setItems(listTemplates(kind));
        setOpened(true);
    }

    function save(overwrite: boolean) {
        const n = name.trim();
        if (!n) return;
        if (saveTemplate(kind, n, buildData(), overwrite) === 'name-taken') {
            setOverwriteAsk(n);
            return;
        }
        notifications.show({ color: 'teal', message: t('templates.saved', { name: n }) });
        setOverwriteAsk(null);
        setName('');
        setItems(listTemplates(kind));
    }

    function apply(tpl: StoredTemplate) {
        try {
            const msg = onApply(tpl.data, mode);
            notifications.show({ color: 'teal', title: tpl.name, message: msg });
            setOpened(false);
        } catch (e) {
            notifications.show({ color: 'red', title: tpl.name, message: e instanceof Error ? e.message : String(e) });
        }
    }

    function remove(tpl: StoredTemplate) {
        removeTemplate(tpl.id);
        notifications.show({ message: t('templates.deleted', { name: tpl.name }) });
        setItems(listTemplates(kind));
        setConfirmDelete(null);
    }

    const fmtDate = (iso: string) => {
        try {
            return new Date(iso).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' });
        } catch {
            return iso;
        }
    };

    return (
        <>
            <Button variant="default" leftSection={<IconTemplate size={16} />} onClick={open}>
                {t('templates.button')}
            </Button>

            <Modal opened={opened} onClose={() => setOpened(false)} title={t('templates.title', { what: t(`templates.kind.${kind}`) })} size="lg">
                <Stack gap="md">
                    <Text size="xs" c="dimmed">{t('templates.localHint')}</Text>

                    <Group align="flex-end" gap="xs" wrap="nowrap">
                        <TextInput
                            label={t('templates.saveLabel')}
                            placeholder={t('templates.namePlaceholder')}
                            value={name}
                            maxLength={120}
                            onChange={e => { setName(e.currentTarget.value); setOverwriteAsk(null); }}
                            onKeyDown={e => { if (e.key === 'Enter') save(false); }}
                            style={{ flex: 1 }}
                        />
                        <Button disabled={!name.trim()} onClick={() => save(false)}>
                            {t('common:save')}
                        </Button>
                    </Group>
                    {overwriteAsk && (
                        <Alert color="orange" variant="light">
                            <Group justify="space-between" wrap="wrap" gap="xs">
                                <Text size="sm">{t('templates.overwriteAsk', { name: overwriteAsk })}</Text>
                                <Group gap="xs">
                                    <Button variant="default" onClick={() => setOverwriteAsk(null)}>{t('common:cancel')}</Button>
                                    <Button color="orange" onClick={() => save(true)}>{t('templates.overwrite')}</Button>
                                </Group>
                            </Group>
                        </Alert>
                    )}

                    {modes.length > 1 && (
                        <Group gap="xs" align="center">
                            <Text size="sm">{t('templates.modeLabel')}</Text>
                            <SegmentedControl value={mode} onChange={setMode} data={modes} />
                        </Group>
                    )}

                    {items.length === 0 ? (
                        <Text size="sm" c="dimmed">{t('templates.empty')}</Text>
                    ) : (
                        <Stack gap={6}>
                            {items.map(tpl => (
                                <Group key={tpl.id} justify="space-between" wrap="nowrap" p={6} style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 'var(--mantine-radius-default)' }}>
                                    <Stack gap={0} style={{ minWidth: 0 }}>
                                        <Text size="sm" fw={600} truncate>{tpl.name}</Text>
                                        <Text size="xs" c="dimmed">
                                            {t('templates.savedAt', { date: fmtDate(tpl.updatedAt) })}
                                        </Text>
                                    </Stack>
                                    <Group gap={4} wrap="nowrap">
                                        <Button size="compact-xs" leftSection={<IconDownload size={14} />} onClick={() => apply(tpl)}>
                                            {t('templates.apply')}
                                        </Button>
                                        <Tooltip label={t('common:delete')}>
                                            <ActionIcon variant="subtle" color="red" onClick={() => setConfirmDelete(tpl)} aria-label={t('common:delete')}>
                                                <IconTrash size={16} />
                                            </ActionIcon>
                                        </Tooltip>
                                    </Group>
                                </Group>
                            ))}
                        </Stack>
                    )}
                </Stack>
            </Modal>

            <Modal opened={confirmDelete !== null} onClose={() => setConfirmDelete(null)} title={t('common:delete')} centered>
                {confirmDelete && (
                    <Stack gap="md">
                        <Text size="sm">{t('templates.deleteConfirm', { name: confirmDelete.name })}</Text>
                        <Group justify="flex-end">
                            <Button variant="default" onClick={() => setConfirmDelete(null)}>{t('common:cancel')}</Button>
                            <Button color="red" onClick={() => remove(confirmDelete)}>{t('common:delete')}</Button>
                        </Group>
                    </Stack>
                )}
            </Modal>
        </>
    );
}
