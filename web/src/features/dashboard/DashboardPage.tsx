import {
    Box,
    Button,
    Card,
    Code,
    Group,
    ActionIcon,
    Menu,
    Modal,
    NumberInput,
    SegmentedControl,
    Select,
    SimpleGrid,
    Stack,
    Table,
    Text,
    TextInput,
    ThemeIcon,
    Title,
    Tooltip,
} from '@mantine/core';
import { useDisclosure, useLocalStorage } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { nanoid } from '@reduxjs/toolkit';
import {
    IconArrowRight,
    IconCopy,
    IconDotsVertical,
    IconFileImport,
    IconPencil,
    IconTrash,
    IconFlask,
    IconFolderPlus,
    IconFolders,
    IconLayoutDashboard,
    IconLayoutGrid,
    IconList,
    IconTableImport,
} from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { PageHeader } from '../../app/components/PageHeader';
import type { Feature } from '../../app/featureRegistry';
import { getLocale, i18n } from '../../i18n';
import { FindingsList } from '../import/FindingsList';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { saveProject, selectProjectMeta, type ProjectMeta, projectCounts } from '../../state/slices/projectsSlice';
import {
    deleteProjectEverywhere,
    loadProject,
    renameProjectEverywhere,
} from '../../state/thunks/projectThunks';
import { WorkspaceSetupAlert } from '../../app/components/WorkspaceControls';
import { pickProjectFile } from '../../state/fs/fileSystemAccess';
import { useWorkspace } from '../../state/fs/useWorkspace';
import { getWorkspaceDirectory } from '../../state/fs/workspaceStore';
import {
    ensureProjectSnapshot,
    setProjectsSortPreference,
    setProjectsViewPreference,
    writeSnapshotToDisk,
} from '../../state/fs/workspaceSync';
import type { ID, ProjectSnapshot, SU } from '../../state/types/domain';
import type { ImportFinding } from '../../state/utils/importValidation';
import { validateProjectSnapshot } from '../../state/utils/importValidation';
import { runBusy } from '../../app/busyStore';
import { openExampleProject } from '../../app/exampleProject';
import { importLogEntryFrom, withImportLog } from '../../state/utils/importLog';
import { INITIAL_SU_COUNT } from '../../state/config/projectConfig';
import { SU_NUMBER_MAX, initialSuNames } from '../../state/utils/suNumbering';
import { readProjectFile } from '../../state/utils/projectIO';

/** SUs eines neuen Projekts: der ganze Vorrat, durchnummeriert ab `start` (2026-12-01). */
function buildInitialSus(start: number): SU[] {
    return initialSuNames(start, INITIAL_SU_COUNT).map(name => ({ id: nanoid(), name }));
}
/** Größte wählbare erste Nummer — der Vorrat muss darüber noch Platz haben. */
const FIRST_SU_NUMBER_MAX = SU_NUMBER_MAX - INITIAL_SU_COUNT + 1;

// ── Projekt-Liste: Sortierung + Ansicht (2026-07-27) ──────────
type SortKey = 'recent' | 'name' | 'size' | 'added';

const SORT_OPTIONS = [
    { value: 'recent', labelKey: 'dashboard.sort.recent' },
    { value: 'added', labelKey: 'dashboard.sort.added' },
    { value: 'name', labelKey: 'dashboard.sort.name' },
    { value: 'size', labelKey: 'dashboard.sort.size' },
] as const;

/** „zuletzt verwendet" = zuletzt geöffnet, ersatzweise zuletzt gespeichert. */
function lastUsed(meta: ProjectMeta | undefined): number {
    const stamps = [meta?.lastOpenedAt, meta?.lastSavedAt]
        .filter((s): s is string => !!s)
        .map(s => Date.parse(s))
        .filter(n => Number.isFinite(n));
    return stamps.length > 0 ? Math.max(...stamps) : 0;
}

// Formate je Sprache — nicht auf Modul-Ebene fest, sonst bliebe die
// Startsprache eingefroren.
function relativeFormat(): Intl.RelativeTimeFormat {
    return new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
}
function absoluteFormat(): Intl.DateTimeFormat {
    return new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' });
}

/** Kurzform „vor 5 Minuten" / „vor 3 Tagen"; älter als eine Woche: Datum. */
function formatUsed(ts: number): string {
    if (!ts) return '—';
    const RELATIVE = relativeFormat();
    const diffMs = ts - Date.now();
    const min = Math.round(diffMs / 60000);
    if (Math.abs(min) < 60) return RELATIVE.format(min, 'minute');
    const hours = Math.round(diffMs / 3600000);
    if (Math.abs(hours) < 24) return RELATIVE.format(hours, 'hour');
    const days = Math.round(diffMs / 86400000);
    if (Math.abs(days) < 7) return RELATIVE.format(days, 'day');
    return absoluteFormat().format(new Date(ts));
}

function sortProjects(
    saved: ProjectSnapshot[],
    meta: Record<ID, ProjectMeta>,
    key: SortKey,
): ProjectSnapshot[] {
    const list = [...saved];
    switch (key) {
        case 'name':
            return list.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
        case 'size':
            return list.sort((a, b) => projectCounts(b).sus - projectCounts(a).sus);
        case 'added':
            return list.reverse(); // Speicher-Reihenfolge, neuestes zuerst
        case 'recent':
        default:
            // Nie geöffnete Projekte hinten, dort nach Anlage-Reihenfolge
            return list
                .map((p, i) => ({ p, i, used: lastUsed(meta[p.id]) }))
                .sort((a, b) => (b.used - a.used) || (b.i - a.i))
                .map(x => x.p);
    }
}

/**
 * Umbenennen/Löschen je Projekt (2026-09-26). Bewusst in einem Menü und
 * nicht als sichtbare Knöpfe: Löschen ist der einzige Vorgang in der App, der
 * Daten des Nutzers endgültig entfernt, und soll keine Nachbarschaft zum
 * Öffnen-Klick haben. `stopPropagation` überall — Karte und Zeile öffnen das
 * Projekt beim Klick.
 *
 * KEIN „Im Explorer anzeigen" (gewünscht 2026-09-26, NICHT machbar): Eine
 * Webseite kann den Datei-Manager des Betriebssystems nicht öffnen — dafür gibt
 * es keine Browser-Schnittstelle, und die File System Access API gibt uns nicht
 * einmal den absoluten Pfad des Ordners, nur dessen Namen. Stattdessen steht
 * der Dateiname hier und lässt sich kopieren (zum Einfügen in die Suche des
 * Explorers); der „Öffnen"-Dialog beginnt im Arbeitsordner.
 */
function ProjectActionsMenu({
    project, fileName, onRename, onDelete,
}: {
    project: ProjectSnapshot;
    fileName: string | undefined;
    onRename: (p: ProjectSnapshot) => void;
    onDelete: (p: ProjectSnapshot) => void;
}) {
    const { t } = useTranslation('app');
    async function copyFileName() {
        if (!fileName) return;
        try {
            await navigator.clipboard.writeText(fileName);
            notifications.show({
                color: 'teal', title: t('dashboard.fileNameCopied'), message: fileName,
            });
        } catch {
            notifications.show({
                color: 'red', title: t('dashboard.copyFailed'),
                message: t('dashboard.clipboardDenied', { fileName }),
            });
        }
    }

    return (
        <Menu position="bottom-end" withArrow>
            <Menu.Target>
                <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={t('dashboard.actionsFor', { name: project.name })}
                    onClick={e => e.stopPropagation()}
                >
                    <IconDotsVertical size={16} />
                </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown onClick={e => e.stopPropagation()}>
                {fileName && (
                    <>
                        <Menu.Label>{t('dashboard.fileInFolder')}</Menu.Label>
                        <Menu.Item
                            leftSection={<IconCopy size={14} />}
                            onClick={() => void copyFileName()}
                        >
                            <Text size="xs" ff="monospace" truncate maw={220}>
                                {fileName}
                            </Text>
                        </Menu.Item>
                        <Menu.Divider />
                    </>
                )}
                <Menu.Item
                    leftSection={<IconPencil size={14} />}
                    onClick={() => onRename(project)}
                >
                    {t('dashboard.renameEllipsis')}
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                    color="red"
                    leftSection={<IconTrash size={14} />}
                    onClick={() => onDelete(project)}
                >
                    {t('dashboard.deleteEllipsis')}
                </Menu.Item>
            </Menu.Dropdown>
        </Menu>
    );
}

function ProjectCard({
    project, meta, fileName, onOpen, onRename, onDelete,
}: {
    project: ProjectSnapshot;
    meta: ProjectMeta | undefined;
    fileName: string | undefined;
    onOpen: (id: ID) => void;
    onRename: (p: ProjectSnapshot) => void;
    onDelete: (p: ProjectSnapshot) => void;
}) {
    const { t } = useTranslation(['app', 'common']);
    const used = lastUsed(meta);
    return (
        <Card
            padding="lg"
            style={{ cursor: 'pointer' }}
            onClick={() => onOpen(project.id)}
        >
            <Stack gap="md" h="100%">
                <Group justify="space-between" align="flex-start" wrap="nowrap">
                    <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
                        <Text fw={600} size="lg" truncate>{project.name}</Text>
                        <Text size="xs" c="dimmed">
                            {t('dashboard.countsLine', projectCounts(project))}
                        </Text>
                        <Text size="xs" c="dimmed">
                            {used ? t('dashboard.lastUsed', { when: formatUsed(used) }) : t('dashboard.notOpenedYet')}
                        </Text>
                    </Stack>
                    <Group gap={4} wrap="nowrap">
                        <ThemeIcon variant="light" size={36} radius="md">
                            <IconFolders size={18} stroke={1.6} />
                        </ThemeIcon>
                        <ProjectActionsMenu
                            project={project}
                            fileName={fileName}
                            onRename={onRename}
                            onDelete={onDelete}
                        />
                    </Group>
                </Group>
                <Button
                    variant="default"
                    rightSection={<IconArrowRight size={14} />}
                    onClick={e => { e.stopPropagation(); onOpen(project.id); }}
                    mt="auto"
                >
                    {t('common:open')}
                </Button>
            </Stack>
        </Card>
    );
}

function ProjectTable({
    projects, meta, fileNames, onOpen, onRename, onDelete,
}: {
    projects: ProjectSnapshot[];
    meta: Record<ID, ProjectMeta>;
    fileNames: Map<ID, string>;
    onOpen: (id: ID) => void;
    onRename: (p: ProjectSnapshot) => void;
    onDelete: (p: ProjectSnapshot) => void;
}) {
    const { t } = useTranslation(['app', 'common']);
    return (
        <Card padding={0} style={{ overflowX: 'auto' }}>
            <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="md" miw={640}>
                <Table.Thead>
                    <Table.Tr>
                        <Table.Th>{t('dashboard.colProject')}</Table.Th>
                        <Table.Th ta="right">{t('common:sus')}</Table.Th>
                        <Table.Th ta="right">{t('common:relations')}</Table.Th>
                        <Table.Th ta="right">{t('common:groups')}</Table.Th>
                        <Table.Th ta="right">{t('common:periods')}</Table.Th>
                        <Table.Th>{t('dashboard.sort.recent')}</Table.Th>
                        <Table.Th />
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                    {projects.map(p => {
                        const used = lastUsed(meta[p.id]);
                        return (
                            <Table.Tr
                                key={p.id}
                                style={{ cursor: 'pointer' }}
                                onClick={() => onOpen(p.id)}
                                // Ohne eigenen Öffnen-Knopf (2026-09-18)
                                // bleibt die Zeile per Tastatur erreichbar.
                                tabIndex={0}
                                onKeyDown={e => { if (e.key === 'Enter') onOpen(p.id); }}
                            >
                                <Table.Td>
                                    <Text fw={500} size="sm">{p.name}</Text>
                                </Table.Td>
                                <Table.Td ta="right">{projectCounts(p).sus}</Table.Td>
                                <Table.Td ta="right">{projectCounts(p).edges}</Table.Td>
                                <Table.Td ta="right">{p.groups.length}</Table.Td>
                                <Table.Td ta="right">{p.periods.length}</Table.Td>
                                <Table.Td>
                                    {used ? (
                                        <Tooltip label={absoluteFormat().format(new Date(used))} withArrow>
                                            <Text size="sm" c="dimmed">{formatUsed(used)}</Text>
                                        </Tooltip>
                                    ) : (
                                        <Text size="sm" c="dimmed">—</Text>
                                    )}
                                </Table.Td>
                                <Table.Td ta="right">
                                    <ProjectActionsMenu
                                        project={p}
                                        fileName={fileNames.get(p.id)}
                                        onRename={onRename}
                                        onDelete={onDelete}
                                    />
                                </Table.Td>
                            </Table.Tr>
                        );
                    })}
                </Table.Tbody>
            </Table>
        </Card>
    );
}

export default function DashboardPage() {
    const { t } = useTranslation(['app', 'common']);
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    const saved = useAppSelector(s => s.projects.saved);
    const projectMeta = useAppSelector(selectProjectMeta);
    // Dateinamen im Arbeitsordner, EINMAL für die ganze Seite (nicht je Zeile
    // ein eigenes Abo auf den Ordner-Zustand).
    const workspace = useWorkspace();
    const fileNames = useMemo(
        () => new Map(workspace.files.map(f => [f.projectId, f.fileName])),
        [workspace.files],
    );

    // Ansicht + Sortierung überleben den Seitenwechsel (localStorage).
    // Ansicht und Sortierung wandern zusätzlich in die Einstellungs-Datei des
    // Arbeitsordners (2026-09-26) — localStorage bleibt der schnelle Wert.
    const [view, setViewRaw] = useLocalStorage<'cards' | 'list'>({
        key: 'hma-projects-view', defaultValue: 'cards', getInitialValueInEffect: false,
    });
    const [sortKey, setSortKeyRaw] = useLocalStorage<SortKey>({
        key: 'hma-projects-sort', defaultValue: 'recent', getInitialValueInEffect: false,
    });
    const setView = (next: 'cards' | 'list') => {
        setViewRaw(next);
        setProjectsViewPreference(next);
    };
    const setSortKey = (next: SortKey) => {
        setSortKeyRaw(next);
        setProjectsSortPreference(next);
    };
    const sortedProjects = useMemo(
        () => sortProjects(saved, projectMeta, sortKey),
        [saved, projectMeta, sortKey],
    );
    const [modalOpened, { open: openCreateModal, close: closeCreateModal }] = useDisclosure(false);
    const [newName, setNewName] = useState('');
    // Erste SU-Nummer (2026-12-01: Matrizen, deren SUs erst bei 2000 beginnen).
    const [newStart, setNewStart] = useState<number | string>(1);
    const firstSuNumber = typeof newStart === 'number' ? newStart : 1;

    function openProject(id: ID) {
        // Beschäftigt-Overlay (2026-10-22): bei großen Projekten dauert der
        // Aufbau der Projekt-Übersicht spürbar.
        void runBusy(t('dashboard.busyOpen'), async () => {
            // Lazy-Eintrag (2026-11-09): Inhalt erst jetzt aus der Datei des Arbeitsordners holen.
            if (!(await ensureProjectSnapshot(id))) {
                notifications.show({ color: 'red', message: t('dashboard.openFailed') });
                return;
            }
            dispatch(loadProject(id));
            navigate('/app/project/dashboard');
        });
    }

    function createProject() {
        const name = newName.trim();
        if (!name) return;
        const id = nanoid();
        const snapshot = {
            id,
            name,
            sus: buildInitialSus(firstSuNumber),
            edges: [],
            groups: [],
            periods: [],
        };
        dispatch(saveProject(snapshot));
        // Sofort anlegen, nicht erst mit der ersten Änderung (2026-09-26):
        // ein neues Projekt soll im Ordner sichtbar sein.
        void writeSnapshotToDisk(snapshot);
        // loadProject also resets the working slices, so a fresh project
        // doesn't inherit data from a previously opened one.
        dispatch(loadProject(id));
        setNewName('');
        setNewStart(1);
        closeCreateModal();
        navigate('/app/project/dashboard');
    }

    // Umbenennen und Löschen (2026-09-26). Beides läuft über einen Dialog:
    // Umbenennen, weil ein Name eingegeben werden muss; Löschen, weil es der
    // einzige endgültige Vorgang der App ist.
    const [renaming, setRenaming] = useState<ProjectSnapshot | null>(null);
    const [renameValue, setRenameValue] = useState('');
    const [deleting, setDeleting] = useState<ProjectSnapshot | null>(null);

    function askRename(project: ProjectSnapshot) {
        setRenaming(project);
        setRenameValue(project.name);
    }

    function askDelete(project: ProjectSnapshot) {
        setDeleting(project);
    }

    function confirmRename() {
        const name = renameValue.trim();
        if (!renaming || !name || name === renaming.name) {
            setRenaming(null);
            return;
        }
        const ok = dispatch(renameProjectEverywhere(renaming.id, name));
        notifications.show({
            color: ok ? 'teal' : 'red',
            title: ok ? t('dashboard.renamedTitle') : t('common:error'),
            message: ok
                ? t('dashboard.renamedMessage', { name })
                : t('dashboard.renameFailed'),
        });
        setRenaming(null);
    }

    function confirmDelete() {
        if (!deleting) return;
        const name = deleting.name;
        const ok = dispatch(deleteProjectEverywhere(deleting.id));
        notifications.show({
            color: ok ? 'teal' : 'red',
            title: ok ? t('dashboard.deletedTitle') : t('common:error'),
            message: ok
                ? t('dashboard.deletedMessage', { name })
                : t('dashboard.deleteFailed'),
        });
        setDeleting(null);
    }

    const [pendingImport, setPendingImport] = useState<{
        cleaned: ProjectSnapshot;
        findings: ImportFinding[];
        fileName: string;
    } | null>(null);

    function commitSnapshot(project: ProjectSnapshot) {
        const isOverwrite = saved.some(p => p.id === project.id);
        dispatch(saveProject(project));
        dispatch(loadProject(project.id));
        void writeSnapshotToDisk(project);
        notifications.show({
            color: 'teal',
            title: isOverwrite ? t('dashboard.updatedTitle') : t('dashboard.openedTitle'),
            message: isOverwrite
                ? t('dashboard.updatedMessage', { name: project.name })
                : t('dashboard.openedMessage', { name: project.name }),
        });
        navigate('/app/project/dashboard');
    }

    /**
     * „Öffnen" beginnt IM ARBEITSORDNER (2026-09-26). Dafür der
     * Datei-Dialog der File System Access API statt eines `<input type=file>`
     * — nur der kennt `startIn`. Chrome/Edge sind ohnehin Voraussetzung.
     */
    async function openProjectFile() {
        try {
            const file = await pickProjectFile(getWorkspaceDirectory());
            if (file) await handleImport(file);
        } catch (err) {
            notifications.show({
                color: 'red',
                title: t('dashboard.openFailed'),
                message: err instanceof Error ? err.message : t('dashboard.pickerFailed'),
            });
        }
    }

    async function handleImport(file: File | null) {
        if (!file) return;
        try {
            await runBusy(t('dashboard.busyFile'), async () => {
                const project = await readProjectFile(file);
                // Volle Regel-Validierung — auch das
                // eigene Format kann Zyklen/kaputte Referenzen enthalten.
                const { findings, cleaned } = validateProjectSnapshot(project);
                if (!cleaned) {
                    throw new Error(findings[0]?.message ?? i18n.t('app:dashboard.fileUnusable'));
                }
                if (findings.length === 0) {
                    commitSnapshot(cleaned);
                } else {
                    setPendingImport({ cleaned, findings, fileName: file.name });
                }
            });
        } catch (err) {
            notifications.show({
                color: 'red',
                title: t('dashboard.openFailed'),
                message: err instanceof Error ? err.message : t('dashboard.unknownError'),
            });
        }
    }

    return (
        <Stack gap="xl">
            <WorkspaceSetupAlert />
            <PageHeader
                title={t('dashboard.welcome')}
                subtitle={t('dashboard.subtitle')}
                actions={
                    <Group gap="xs">
                        <Tooltip
                            label={workspace.status === 'ready'
                                ? t('dashboard.openTooltipFolder', { folder: workspace.folderName })
                                : t('dashboard.openTooltip')}
                            withArrow
                        >
                            <Button
                                variant="default"
                                leftSection={<IconFileImport size={16} />}
                                onClick={() => void openProjectFile()}
                            >
                                {t('common:open')}
                            </Button>
                        </Tooltip>
                        <Button
                            variant="default"
                            leftSection={<IconTableImport size={16} />}
                            onClick={() => navigate('/app/import')}
                        >
                            {t('dashboard.foreignData')}
                        </Button>
                        <Tooltip label={t('example.openHint')} withArrow multiline maw={280}>
                            <Button
                                variant="default"
                                leftSection={<IconFlask size={16} />}
                                onClick={() => {
                                    openExampleProject(dispatch);
                                    notifications.show({ color: 'teal', message: t('example.created') });
                                    navigate('/app/project/graph');
                                }}
                            >
                                {t('example.open')}
                            </Button>
                        </Tooltip>
                        <Button leftSection={<IconFolderPlus size={16} />} onClick={openCreateModal}>
                            {t('dashboard.newProject')}
                        </Button>
                    </Group>
                }
            />

            <Modal
                opened={modalOpened}
                onClose={closeCreateModal}
                title={t('dashboard.newProject')}
                centered
            >
                <Stack>
                    <TextInput
                        label={t('dashboard.projectName')}
                        value={newName}
                        onChange={e => setNewName(e.currentTarget.value)}
                        placeholder={t('dashboard.projectNamePlaceholder')}
                        data-autofocus
                        onKeyDown={e => {
                            if (e.key === 'Enter') createProject();
                        }}
                    />
                    <NumberInput
                        label={t('dashboard.firstSuNumber')}
                        description={t('dashboard.firstSuNumberHint', {
                            count: INITIAL_SU_COUNT, from: firstSuNumber, to: firstSuNumber + INITIAL_SU_COUNT - 1,
                        })}
                        value={newStart}
                        onChange={setNewStart}
                        min={0}
                        max={FIRST_SU_NUMBER_MAX}
                        allowDecimal={false}
                        allowNegative={false}
                        onKeyDown={e => {
                            if (e.key === 'Enter') createProject();
                        }}
                    />
                    <Group justify="flex-end">
                        <Button variant="default" onClick={closeCreateModal}>{t('common:cancel')}</Button>
                        <Button onClick={createProject} disabled={!newName.trim()}>{t('common:create')}</Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={renaming !== null}
                onClose={() => setRenaming(null)}
                title={t('dashboard.renameTitle')}
                centered
            >
                <Stack>
                    <TextInput
                        label={t('dashboard.projectName')}
                        value={renameValue}
                        onChange={e => setRenameValue(e.currentTarget.value)}
                        data-autofocus
                        onKeyDown={e => { if (e.key === 'Enter') confirmRename(); }}
                    />
                    <Text c="dimmed" size="xs">
                        {t('dashboard.renameNote')}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setRenaming(null)}>{t('common:cancel')}</Button>
                        <Button onClick={confirmRename} disabled={!renameValue.trim()}>
                            {t('common:rename')}
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={deleting !== null}
                onClose={() => setDeleting(null)}
                title={t('dashboard.deleteTitle')}
                centered
            >
                <Stack>
                    <Text>
                        {t('dashboard.deleteText', { name: deleting?.name ?? '' })}
                    </Text>
                    <Text size="sm" c="dimmed">
                        {t('dashboard.deleteCounts', deleting ? projectCounts(deleting) : { sus: 0, edges: 0 })}{' '}
                        {t('dashboard.deleteBackupsBefore')}<Code>.bak</Code>{t('dashboard.deleteBackupsAfter')}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setDeleting(null)}>{t('common:cancel')}</Button>
                        <Button color="red" onClick={confirmDelete}>{t('dashboard.deletePermanently')}</Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={pendingImport !== null}
                onClose={() => setPendingImport(null)}
                title={t('dashboard.importReport')}
                size="lg"
                centered
            >
                {pendingImport && (
                    <Stack>
                        <FindingsList findings={pendingImport.findings} />
                        <Group justify="flex-end">
                            <Button variant="default" onClick={() => setPendingImport(null)}>
                                {t('common:cancel')}
                            </Button>
                            <Button
                                onClick={() => {
                                    // Verworfenes/Geändertes ins Import-Protokoll des Projekts (2026-10-21).
                                    commitSnapshot(withImportLog(
                                        pendingImport.cleaned,
                                        importLogEntryFrom(pendingImport.findings, 'open', pendingImport.fileName),
                                    ));
                                    setPendingImport(null);
                                }}
                            >
                                {pendingImport.findings.some(f => f.severity === 'error')
                                    ? t('dashboard.openCleaned')
                                    : t('common:open')}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            <Stack gap="md">
                <Group justify="space-between" align="flex-end" wrap="wrap" gap="xs">
                    <Group gap="sm" align="baseline">
                        <Title order={3} fw={600}>{t('dashboard.yourProjects')}</Title>
                        <Text size="sm" c="dimmed">
                            {saved.length === 0
                                ? t('dashboard.noProjectsYet')
                                : t('dashboard.projectCount', { count: saved.length })}
                        </Text>
                    </Group>
                    {saved.length > 0 && (
                        <Group gap="xs">
                            <Select
                                w={200}
                                data={SORT_OPTIONS.map(o => ({ value: o.value, label: t(o.labelKey) }))}
                                value={sortKey}
                                onChange={v => v && setSortKey(v as SortKey)}
                                allowDeselect={false}
                                aria-label={t('dashboard.sortLabel')}
                            />
                            <SegmentedControl
                                value={view}
                                onChange={v => setView(v as 'cards' | 'list')}
                                data={[
                                    {
                                        value: 'cards',
                                        label: (
                                            <Tooltip label={t('dashboard.viewCards')} withArrow>
                                                <Group gap={4} wrap="nowrap"><IconLayoutGrid size={14} /></Group>
                                            </Tooltip>
                                        ),
                                    },
                                    {
                                        value: 'list',
                                        label: (
                                            <Tooltip label={t('dashboard.viewList')} withArrow>
                                                <Group gap={4} wrap="nowrap"><IconList size={14} /></Group>
                                            </Tooltip>
                                        ),
                                    },
                                ]}
                            />
                        </Group>
                    )}
                </Group>

                {saved.length === 0 ? (
                    <Card padding={48}>
                        <Stack align="center" gap="md">
                            <ThemeIcon variant="light" size={56} radius="xl">
                                <IconFolderPlus size={28} stroke={1.5} />
                            </ThemeIcon>
                            <Box ta="center">
                                <Text fw={500} mb={4}>{t('dashboard.emptyTitle')}</Text>
                                <Text size="sm" c="dimmed">
                                    {t('dashboard.emptyText')}
                                </Text>
                            </Box>
                            <Button
                                leftSection={<IconFolderPlus size={16} />}
                                mt="sm"
                                onClick={openCreateModal}
                            >
                                {t('dashboard.createFirst')}
                            </Button>
                        </Stack>
                    </Card>
                ) : view === 'list' ? (
                    <ProjectTable
                        projects={sortedProjects}
                        meta={projectMeta}
                        fileNames={fileNames}
                        onOpen={openProject}
                        onRename={askRename}
                        onDelete={askDelete}
                    />
                ) : (
                    <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md">
                        {sortedProjects.map(p => (
                            <ProjectCard
                                key={p.id}
                                project={p}
                                meta={projectMeta[p.id]}
                                fileName={fileNames.get(p.id)}
                                onOpen={openProject}
                                onRename={askRename}
                                onDelete={askDelete}
                            />
                        ))}
                    </SimpleGrid>
                )}
            </Stack>
        </Stack>
    );
}

export const feature: Feature = {
    id: 'dashboard',
    path: '/app/dashboard',
    layout: 'app',
    scope: 'user',
    element: <DashboardPage />,
    nav: {
        get label() { return i18n.t('app:nav.dashboard'); },
        Icon: IconLayoutDashboard,
        order: 0,
    },
};
