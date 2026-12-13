import {
    Alert,
    Badge,
    Button,
    Card,
    Code,
    Group,
    Menu,
    Stack,
    Text,
    Tooltip,
} from '@mantine/core';
import {
    IconAlertTriangle,
    IconCheck,
    IconDeviceFloppy,
    IconFolder,
    IconFolderOff,
    IconFolderOpen,
    IconLock,
    IconRefresh,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getLocale, i18n } from '../../i18n';

import { useWorkspace } from '../../state/fs/useWorkspace';
import {
    forgetFolder,
    type SaveStatus,
    type WorkspaceState,
} from '../../state/fs/workspaceStore';
import { flushAutosave, syncFromFolder } from '../../state/fs/workspaceSync';
import { grantAndActivate, pickAndActivate } from './workspaceActions';

/**
 * Bedienung des ARBEITSORDNERS (2026-09-26): Kopfzeilen-Anzeige mit Menü
 * (`WorkspaceMenu`) und die ausführliche Karte für die Einstellungen bzw. die
 * Projekt-Übersicht (`WorkspaceCard`).
 *
 * Der Speicher-Status ist bewusst DAUERHAFT sichtbar: Ein Autosave, das seit
 * zwanzig Minuten still scheitert, ist schlimmer als keines.
 */

function formatTime(iso: string | null): string {
    if (!iso) return '—';
    try {
        return new Date(iso).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
    } catch {
        return '—';
    }
}

function saveLabel(status: SaveStatus, lastSavedAt: string | null): string {
    switch (status) {
        case 'saving': return i18n.t('app:workspace.saving');
        case 'dirty': return i18n.t('app:workspace.dirty');
        case 'error': return i18n.t('app:workspace.saveFailed');
        default: return lastSavedAt
            ? i18n.t('app:workspace.savedAt', { time: formatTime(lastSavedAt) })
            : i18n.t('app:workspace.saved');
    }
}

function statusColor(ws: WorkspaceState): string {
    if (ws.status === 'error' || ws.saveStatus === 'error') return 'red';
    if (ws.status !== 'ready') return 'orange';
    if (ws.saveStatus === 'dirty' || ws.saveStatus === 'saving') return 'yellow';
    return 'teal';
}


export function WorkspaceMenu() {
    const { t } = useTranslation('app');
    const ws = useWorkspace();
    const [busy, setBusy] = useState(false);

    async function run(job: () => Promise<void>) {
        setBusy(true);
        try {
            await job();
        } finally {
            setBusy(false);
        }
    }

    const color = statusColor(ws);
    const label =
        ws.status === 'ready'
            ? saveLabel(ws.saveStatus, ws.lastSavedAt)
            : ws.status === 'permission'
                ? t('workspace.confirmFolderAccess')
                : ws.status === 'error'
                    ? (ws.error ?? t('workspace.folderError'))
                    : t('workspace.noFolderChosen');

    const Icon =
        ws.status === 'ready' ? IconFolder
            : ws.status === 'permission' ? IconLock
                : ws.status === 'none' ? IconFolderOff
                    : IconAlertTriangle;

    return (
        <Menu position="bottom-end" withArrow>
            <Menu.Target>
                <Tooltip label={label} withArrow>
                    <Button
                        variant={ws.status === 'ready' ? 'subtle' : 'light'}
                        color={color}
                        loading={busy || ws.scanning}
                        leftSection={<Icon size={14} />}
                        aria-label={t('workspace.workingFolder')}
                    >
                        {ws.status === 'ready' ? (ws.folderName ?? t('workspace.folder')) : t('workspace.folder')}
                    </Button>
                </Tooltip>
            </Menu.Target>
            <Menu.Dropdown>
                <Menu.Label>
                    {ws.status === 'ready'
                        ? saveLabel(ws.saveStatus, ws.lastSavedAt)
                        : t('workspace.workingFolder')}
                </Menu.Label>
                {ws.status === 'permission' && (
                    <Menu.Item
                        leftSection={<IconLock size={14} />}
                        onClick={() => void run(grantAndActivate)}
                    >
                        {t('workspace.allowAccess')}
                    </Menu.Item>
                )}
                {ws.status === 'ready' && (
                    <>
                        <Menu.Item
                            leftSection={<IconDeviceFloppy size={14} />}
                            onClick={flushAutosave}
                        >
                            {t('workspace.saveNow')}
                        </Menu.Item>
                        <Menu.Item
                            leftSection={<IconRefresh size={14} />}
                            onClick={() => void run(syncFromFolder)}
                        >
                            {t('workspace.rescan')}
                        </Menu.Item>
                    </>
                )}
                <Menu.Item
                    leftSection={<IconFolderOpen size={14} />}
                    onClick={() => void run(pickAndActivate)}
                >
                    {ws.status === 'ready' ? t('workspace.chooseOtherFolder') : t('workspace.chooseFolder')}
                </Menu.Item>
                {ws.status !== 'none' && (
                    <>
                        <Menu.Divider />
                        <Menu.Item
                            color="red"
                            leftSection={<IconFolderOff size={14} />}
                            onClick={() => void run(forgetFolder)}
                        >
                            {t('workspace.forgetFolder')}
                        </Menu.Item>
                    </>
                )}
            </Menu.Dropdown>
        </Menu>
    );
}

/**
 * Ausführliche Karte — erklärt, WO die Daten liegen. Die Nutzer müssen das
 * wissen: Die Projekte liegen auf diesem Rechner, nirgends sonst.
 */
export function WorkspaceCard() {
    const { t } = useTranslation(['app', 'common']);
    const ws = useWorkspace();
    const [busy, setBusy] = useState(false);

    async function run(job: () => Promise<void>) {
        setBusy(true);
        try {
            await job();
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card padding="md">
            <Stack gap="sm">
                <Group justify="space-between" align="flex-start" wrap="nowrap">
                    <div>
                        <Group gap="xs">
                            <Text fw={500}>{t('workspace.workingFolder')}</Text>
                            <Badge size="sm" variant="light" color={statusColor(ws)}>
                                {ws.status === 'ready'
                                    ? saveLabel(ws.saveStatus, ws.lastSavedAt)
                                    : ws.status === 'permission'
                                        ? t('workspace.confirmAccess')
                                        : ws.status === 'error'
                                            ? t('common:error')
                                            : t('workspace.notSetUp')}
                            </Badge>
                        </Group>
                        <Text c="dimmed" size="sm">
                            {t('workspace.cardIntro')}
                        </Text>
                    </div>
                    <Button
                        variant="default"
                        loading={busy}
                        leftSection={<IconFolderOpen size={14} />}
                        onClick={() => void run(pickAndActivate)}
                    >
                        {ws.status === 'ready' ? t('workspace.change') : t('workspace.chooseFolder')}
                    </Button>
                </Group>

                {ws.status === 'ready' && (
                    <Group gap="xs">
                        <IconCheck size={16} color="var(--mantine-color-teal-6)" />
                        <Text size="sm">
                            {t('workspace.folderLabel')} <Code>{ws.folderName}</Code> ·{' '}
                            {t('workspace.projectFiles', { count: ws.files.length })}
                        </Text>
                    </Group>
                )}

                {ws.status === 'none' && (
                    <Alert color="orange" icon={<IconAlertTriangle size={18} />}>
                        {t('workspace.noneAlert')}
                    </Alert>
                )}

                {ws.status === 'permission' && (
                    <Alert color="orange" icon={<IconLock size={18} />}>
                        <Stack gap="xs" align="flex-start">
                            <Text size="sm">
                                {t('workspace.rememberedBefore')}<Code>{ws.folderName}</Code>
                                {t('workspace.rememberedAfter')}
                            </Text>
                            <Button
                                loading={busy}
                                onClick={() => void run(grantAndActivate)}
                            >
                                {t('workspace.allowAccess')}
                            </Button>
                        </Stack>
                    </Alert>
                )}

                {ws.error && ws.status !== 'permission' && (
                    <Alert color="red" icon={<IconAlertTriangle size={18} />} title={t('workspace.folderError')}>
                        {ws.error}
                    </Alert>
                )}

                <Text c="dimmed" size="xs">
                    {t('workspace.backupsBefore')}
                    <Code>.bak</Code>{t('workspace.backupsMiddle')}{' '}
                    <Code>hma-einstellungen.json</Code>{t('workspace.backupsAfter')}
                </Text>
            </Stack>
        </Card>
    );
}

/** Kurzer Hinweis für die Projekt-Übersicht, wenn noch kein Ordner steht. */
export function WorkspaceSetupAlert() {
    const { t } = useTranslation('app');
    const ws = useWorkspace();
    const [busy, setBusy] = useState(false);
    if (ws.status === 'ready') return null;

    const grant = ws.status === 'permission';
    return (
        <Alert
            color="orange"
            icon={grant ? <IconLock size={18} /> : <IconAlertTriangle size={18} />}
            title={grant ? t('workspace.setupGrantTitle') : t('workspace.setupNoneTitle')}
        >
            <Stack gap="xs" align="flex-start">
                <Text size="sm">
                    {grant
                        ? t('workspace.setupGrantText', { folder: ws.folderName })
                        : t('workspace.setupNoneText')}
                </Text>
                <Button
                    loading={busy}
                    leftSection={grant ? <IconLock size={14} /> : <IconFolderOpen size={14} />}
                    onClick={() => {
                        setBusy(true);
                        void (grant ? grantAndActivate() : pickAndActivate()).finally(() =>
                            setBusy(false),
                        );
                    }}
                >
                    {grant ? t('workspace.allowAccess') : t('workspace.chooseFolder')}
                </Button>
            </Stack>
        </Alert>
    );
}
