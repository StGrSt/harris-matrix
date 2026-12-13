import {
    ActionIcon,
    AppShell,
    Box,
    Burger,
    Button,
    Divider,
    Group,
    Menu,
    NavLink,
    ScrollArea,
    Stack,
    Text,
    Title,
    Tooltip,
    UnstyledButton,
    Kbd,
    useMantineColorScheme,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
    IconArrowBackUp,
    IconArrowForwardUp,
    IconDoorExit,
    IconFolderOpen,
    IconLayoutDashboard,
    IconChevronDown,
    IconCopy,
    IconDeviceFloppy,
    IconMoon,
    IconSettings,
    IconSun,
    IconSearch,
} from '@tabler/icons-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink as RouterNavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';

import { features, getNavFeatures, scopeFromPath } from '../featureRegistry';
import { getRecentPages, subscribeRecentPages, visitPage } from '../recentPages';
import { subscribeUndoEvents } from '../../state/undo/undoHistory';
import { WorkspaceMenu } from '../components/WorkspaceControls';
import { CommandPalette } from '../components/CommandPalette';
import { EditorButtonRow, EditorModalHost } from '../components/EditorModalHost';
import { EDITOR_ROW_H } from './viewSize';
import { flushAutosave } from '../../state/fs/workspaceSync';
import { SaveAsModal } from '../components/SaveAsModal';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { useUndoRedo } from '../../state/hooks/useUndoRedo';
import {
    clearActiveProject,
    selectActiveProject,
} from '../../state/slices/projectsSlice';
import { saveActiveProject } from '../../state/thunks/projectThunks';

export function AppShellLayout() {
    const { t } = useTranslation(['app', 'common']);
    const [opened, { toggle }] = useDisclosure();
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const location = useLocation();
    const activeProject = useAppSelector(selectActiveProject);
    const { colorScheme, toggleColorScheme } = useMantineColorScheme();
    // Speichern unter (2026-11-12).
    const [saveAsOpen, setSaveAsOpen] = useState(false);

    const scope = scopeFromPath(location.pathname);
    // TESTWEISE OHNE SEITENLEISTE IM PROJEKT (2026-11-18): die Übersicht
    // trägt je Menüpunkt eine Karte; zurück über den Knopf „Übersicht" im
    // Kopf, über die zuletzt besuchten Seiten daneben oder die
    // Befehlspalette (Strg+K).
    const showNavbar = scope !== 'project';
    const navItems = getNavFeatures(scope);

    // ZULETZT BESUCHTE SEITEN (2026-11-19): jede Projekt-Seite außer
    // der Übersicht wird beim Betreten gemerkt; der Kopf zeigt die jüngsten
    // (ohne die aktuelle) als Sprungknöpfe neben „Übersicht".
    const OVERVIEW_PATH = '/app/project/dashboard';
    const currentPage = scope === 'project'
        ? features.find(f => f.nav && f.scope === 'project'
            && (location.pathname === f.path || location.pathname.startsWith(f.path + '/')))
        : undefined;
    const currentPagePath = currentPage?.path;
    const activeProjectId = activeProject?.id ?? null;
    // Browser-Tab trägt den Projektnamen (2026-12-03): mehrere Tabs mit verschiedenen Projekten bleiben unterscheidbar.
    const tabProjectName = scope === 'project' ? activeProject?.name : undefined;
    useEffect(() => {
        document.title = tabProjectName ? `${tabProjectName} – Harris Matrix` : 'Harris Matrix';
        return () => { document.title = 'Harris Matrix'; };
    }, [tabProjectName]);
    useEffect(() => {
        if (currentPagePath && currentPagePath !== OVERVIEW_PATH) visitPage(activeProjectId, currentPagePath);
    }, [currentPagePath, activeProjectId]);
    const recentPaths = useSyncExternalStore(subscribeRecentPages, getRecentPages);
    const recentPages = recentPaths
        .filter(path => path !== currentPagePath)
        .map(path => features.find(f => f.path === path))
        // Editoren sind keine Seiten mehr (Dialog, 2026-12-01) — alte Einträge fallen weg.
        .filter((f): f is (typeof features)[number] => !!f?.nav && !f.modal)
        .slice(0, 3);

    // Globales Rückgängig/Wiederherstellen (2026-07-25): Strg+Z / Strg+Y
    // (bzw. Strg+Umschalt+Z) + Header-Buttons. In Eingabefeldern bleibt
    // das native Text-Undo des Browsers zuständig.
    const { canUndo, canRedo, undo, redo } = useUndoRedo();
    // Befehlspalette (2026-11-16): Strg+K / ⌘K überall.
    const [paletteOpen, setPaletteOpen] = useState(false);
    useEffect(() => {
        function onKey(e: KeyboardEvent) {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                setPaletteOpen(o => !o);
            }
        }
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);
    useEffect(() => {
        function onKey(e: KeyboardEvent) {
            if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
            const key = e.key.toLowerCase();
            const isUndo = key === 'z' && !e.shiftKey;
            const isRedo = key === 'y' || (key === 'z' && e.shiftKey);
            if (!isUndo && !isRedo) return;
            // Natives Text-Undo nur, wo wirklich Text bearbeitet wird
            // (2026-10-08): ein LEERES oder schreibgeschütztes Eingabefeld
            // (z. B. die Relations-Eingabe im SU-Panel nach dem Absenden,
            // Selects) hat nichts zurückzunehmen — dort gilt das globale
            // Rückgängig; vorher wurde es dort stumm ignoriert.
            const t = e.target as HTMLElement | null;
            if (t) {
                if (t.tagName === 'TEXTAREA' || t.isContentEditable) return;
                if (t.tagName === 'INPUT') {
                    const input = t as HTMLInputElement;
                    const textLike = ['text', 'search', 'number', 'email', 'url', 'tel', 'password', ''].includes(input.type);
                    if (textLike && !input.readOnly && input.value !== '') return;
                }
            }
            e.preventDefault();
            if (isUndo) undo();
            else redo();
        }
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [undo, redo]);

    // Was wurde wo zurückgenommen (2026-10-08; sichtbar auch, wenn man
    // inzwischen in einem anderen Bereich ist):
    // Meldung mit Klartext; stammt der Schritt aus einem anderen Bereich,
    // nennt sie ihn und bietet den Sprung dorthin an.
    useEffect(() => subscribeUndoEvents(ev => {
        const here = window.location.pathname;
        const [path] = ev.info.path.split('?');
        const area = features.find(f => f.path === path)?.nav?.label;
        const elsewhere = !!path && path !== here;
        const id = `undo-${Date.now()}`;
        notifications.show({
            id,
            color: ev.kind === 'undo' ? 'blue' : 'teal',
            title: ev.kind === 'undo' ? t('shell.undone') : t('shell.redone'),
            autoClose: elsewhere ? 8000 : 3500,
            message: (
                <Stack gap={4}>
                    <Text size="sm">
                        {ev.info.label}
                        {elsewhere && area ? t('shell.inArea', { area }) : ''}
                    </Text>
                    {elsewhere && (
                        <Button
                            size="compact-xs"
                            variant="default"
                            w="fit-content"
                            onClick={() => {
                                notifications.hide(id);
                                navigate(ev.info.path);
                            }}
                        >
                            {area ? t('shell.goToArea', { area }) : t('shell.goToAreaGeneric')}
                        </Button>
                    )}
                </Stack>
            ),
        });
    }), [navigate, t]);

    // Layout-Hinweise (useLayoutAdvisoryNotifier) sind aus
    // dem UI genommen — der Code in state/hooks/useLayoutAdvisories bleibt
    // für eine spätere Reaktivierung erhalten.

    function handleLeaveProject() {
        dispatch(clearActiveProject());
        navigate('/app/dashboard');
    }

    function handleSaveProject() {
        const ok = dispatch(saveActiveProject());
        // Der Knopf schreibt zusätzlich SOFORT auf die Festplatte, statt auf
        // das gebündelte Autosave zu warten (2026-09-26) — wer „Speichern"
        // drückt, will es erledigt haben.
        if (ok) flushAutosave();
        notifications.show({
            color: ok ? 'teal' : 'red',
            title: ok ? t('shell.savedTitle') : t('common:error'),
            message: ok
                ? t('shell.savedMessage', { name: activeProject?.name })
                : t('shell.noActiveProject'),
        });
    }

    // Knopfreihe der Editoren (2026-12-01): zweite Kopfzeile, nur im geöffneten Projekt.
    const showEditors = scope === 'project' && !!activeProject;

    return (
        <AppShell
            header={{ height: showEditors ? 56 + EDITOR_ROW_H : 56 }}
            navbar={showNavbar ? { width: 260, breakpoint: 'sm', collapsed: { mobile: !opened } } : undefined}
            padding="md"
        >
            <CommandPalette opened={paletteOpen} onClose={() => setPaletteOpen(false)} />
            <AppShell.Header>
                <Group h={56} px="md" justify="space-between">
                    <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
                        {showNavbar && <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" />}
                        {/* Kopf im Projekt (2026-11-19): Titel · Projektname mit
                            „Projekt verlassen" (Tür statt Pfeil — der Pfeil wurde als
                            „zurück" gelesen und versehentlich geklickt) · Leiste aus
                            „Übersicht" und den zuletzt besuchten Seiten. */}
                        {/* „Projekt verlassen" ganz links in der Zeile (2026-12-01). */}
                        {!showNavbar && activeProject && (
                            <Tooltip label={t('shell.leaveProject')} withArrow>
                                {/* WEICHER (2026-12-03): dünnerer Strich, gedimmt statt Vollton. */}
                                <ActionIcon variant="subtle" color="gray" c="dimmed" onClick={handleLeaveProject} aria-label={t('shell.leaveProject')}>
                                    <IconDoorExit size={18} stroke={1.4} />
                                </ActionIcon>
                            </Tooltip>
                        )}
                        <Title order={4} visibleFrom="md" style={{ whiteSpace: 'nowrap' }}>Harris Matrix</Title>
                        {!showNavbar && activeProject && (
                            <>
                                <Divider orientation="vertical" my={14} visibleFrom="md" />
                                <Group gap={2} wrap="nowrap" style={{ minWidth: 0 }}>
                                    {/* PROJEKTNAME DEUTLICH (2026-12-03; niemand soll versehentlich im
                                        falschen Projekt arbeiten): gefülltes Feld in der Primärfarbe, größer als der
                                        App-Titel; derselbe Name steht im Browser-Tab (Effekt oben). */}
                                    <Group
                                        gap={6}
                                        wrap="nowrap"
                                        px={10}
                                        h={32}
                                        title={activeProject.name}
                                        style={{
                                            minWidth: 0,
                                            maxWidth: 420,
                                            background: 'var(--mantine-primary-color-filled)',
                                            color: 'var(--mantine-primary-color-contrast)',
                                            borderRadius: 'var(--mantine-radius-default)',
                                        }}
                                    >
                                        <IconFolderOpen size={18} style={{ flexShrink: 0 }} />
                                        <Text size="md" fw={700} truncate>
                                            {activeProject.name}
                                        </Text>
                                    </Group>
                                </Group>
                                <Group
                                    gap={2}
                                    wrap="nowrap"
                                    style={{
                                        flexShrink: 0,
                                        padding: 2,
                                        borderRadius: 'var(--mantine-radius-default)',
                                        border: '1px solid var(--mantine-color-default-border)',
                                    }}
                                >
                                    <Button
                                        variant={location.pathname === OVERVIEW_PATH ? 'light' : 'subtle'}
                                        leftSection={<IconLayoutDashboard size={14} />}
                                        onClick={() => navigate(OVERVIEW_PATH)}
                                    >
                                        {t('shell.overview')}
                                    </Button>
                                    {recentPages.length > 0 && <Divider orientation="vertical" my={4} visibleFrom="md" />}
                                    {recentPages.map(f => {
                                        const Icon = f.nav!.Icon;
                                        return (
                                            <Tooltip key={f.path} label={t('shell.recentPage', { page: f.nav!.label })} withArrow>
                                                <Button
                                                    variant="subtle"
                                                    color="gray"
                                                    visibleFrom="md"
                                                    px={6}
                                                    onClick={() => navigate(f.path)}
                                                    aria-label={t('shell.recentPage', { page: f.nav!.label })}
                                                >
                                                    <Icon size={15} stroke={1.5} />
                                                    <Text span size="sm" ml={6} visibleFrom="xl">{f.nav!.label}</Text>
                                                </Button>
                                            </Tooltip>
                                        );
                                    })}
                                </Group>
                            </>
                        )}
                    </Group>
                    <UnstyledButton
                        onClick={() => setPaletteOpen(true)}
                        visibleFrom="sm"
                        aria-label={t('common:palette.placeholder')}
                        style={{ flex: '1 1 260px', maxWidth: 440, border: '1px solid var(--mantine-color-default-border)', borderRadius: 'var(--mantine-radius-default)', padding: '6px 10px', background: 'var(--mantine-color-default)' }}
                    >
                        <Group gap={8} wrap="nowrap">
                            <IconSearch size={16} color="var(--mantine-color-dimmed)" />
                            <Text size="sm" c="dimmed" style={{ flex: 1 }} truncate>{t('common:palette.placeholder')}</Text>
                            <Kbd size="xs">{t('common:palette.shortcut')}</Kbd>
                        </Group>
                    </UnstyledButton>
                    <Group gap="xs">
                        {/* Arbeitsordner + Speicher-Status (2026-09-26) — muss
                            dauerhaft sichtbar sein, damit ein stilles
                            Scheitern des Autosave auffällt. */}
                        <WorkspaceMenu />
                        <Tooltip label={t('shell.undoTooltip')} withArrow>
                            <ActionIcon
                                variant="subtle"
                                disabled={!canUndo}
                                onClick={undo}
                                aria-label={t('common:undo')}
                            >
                                <IconArrowBackUp size={18} />
                            </ActionIcon>
                        </Tooltip>
                        <Tooltip label={t('shell.redoTooltip')} withArrow>
                            <ActionIcon
                                variant="subtle"
                                disabled={!canRedo}
                                onClick={redo}
                                aria-label={t('common:redo')}
                            >
                                <IconArrowForwardUp size={18} />
                            </ActionIcon>
                        </Tooltip>
                        {scope === 'project' && activeProject && (
                            <Button.Group>
                                <Button
                                    variant="default"
                                    leftSection={<IconDeviceFloppy size={14} />}
                                    onClick={handleSaveProject}
                                >
                                    {t('common:save')}
                                </Button>
                                {/* Speichern unter (2026-11-12). */}
                                <Menu position="bottom-end" withArrow>
                                    <Menu.Target>
                                        <Button variant="default" px={6} aria-label={t('saveAs.more')}>
                                            <IconChevronDown size={14} />
                                        </Button>
                                    </Menu.Target>
                                    <Menu.Dropdown>
                                        <Menu.Item leftSection={<IconCopy size={14} />} onClick={() => setSaveAsOpen(true)}>
                                            {t('saveAs.menu')}
                                        </Menu.Item>
                                    </Menu.Dropdown>
                                </Menu>
                            </Button.Group>
                        )}
                        <ActionIcon
                            variant="subtle"
                            aria-label={t('shell.toggleColorScheme')}
                            onClick={() => toggleColorScheme()}
                        >
                            {colorScheme === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
                        </ActionIcon>
                        {/* Einstellungen (2026-12-13: das Nutzermenü ist mit dem Konto entfallen). */}
                        <Tooltip label={t('shell.settings')} withArrow>
                            <ActionIcon
                                variant="subtle"
                                aria-label={t('shell.settings')}
                                onClick={() => navigate('/app/settings')}
                            >
                                <IconSettings size={18} />
                            </ActionIcon>
                        </Tooltip>
                    </Group>
                </Group>
                {showEditors && <EditorButtonRow />}
            </AppShell.Header>

            {showNavbar && <AppShell.Navbar p="xs">
                {/* Projekt-Kopf der Seitenleiste entfällt mit ihr im Projekt (2026-11-18). */}

                <ScrollArea>
                    {/* Gruppierte Sidebar (2026-07-31; ähnliche
                        Menüpunkte gruppiert): Einträge mit `nav.section`
                        bekommen beim Abschnittswechsel einen gedimmten
                        Zwischentitel — die Liste ist nach `order` sortiert,
                        Abschnitte liegen dort zusammenhängend. */}
                    {navItems.map((f, i) => {
                        const Icon = f.nav!.Icon;
                        const active =
                            location.pathname === f.path || location.pathname.startsWith(f.path + '/');
                        const section = f.nav!.section;
                        const prevSection = i > 0 ? navItems[i - 1].nav!.section : undefined;
                        return (
                            <Box key={f.id}>
                                {section && section !== prevSection && (
                                    <Text
                                        size="xs"
                                        c="dimmed"
                                        tt="uppercase"
                                        fw={600}
                                        lts={0.4}
                                        px="sm"
                                        pt="sm"
                                        pb={4}
                                    >
                                        {section}
                                    </Text>
                                )}
                                <NavLink
                                    component={RouterNavLink}
                                    to={f.path}
                                    label={f.nav!.label}
                                    leftSection={<Icon size={18} stroke={1.5} />}
                                    active={active}
                                />
                            </Box>
                        );
                    })}
                </ScrollArea>
            </AppShell.Navbar>}

            <AppShell.Main>
                <Outlet />
            </AppShell.Main>
            {showEditors && <EditorModalHost />}
            <SaveAsModal opened={saveAsOpen} onClose={() => setSaveAsOpen(false)} />
        </AppShell>
    );
}
