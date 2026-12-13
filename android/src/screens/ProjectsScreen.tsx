import { useMemo, useState } from 'react';
import { FlatList, Platform, ScrollView, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ActivityIndicator, Appbar, Button, Dialog, FAB, HelperText, Icon, IconButton, List, Menu, Portal, Text, TextInput } from 'react-native-paper';

import { getLocale } from '@hma/i18n';
import { ConfirmDialog, TextDialog } from '../components/Dialogs';
import { pickProjectFile, projectToImport, saveProjectToFolder, shareProject, type PickedProject } from '../core/exchangeFile';
import { tm, tw } from '../core/i18n';
import { useLocalProjects, type LocalProject } from '../core/localCache';
import { notify } from '../core/notify';
import { createProject, deleteProject, findLocalProject, FIRST_SU_NUMBER_MAX, importProject, INITIAL_SU_COUNT, openProject, renameProject, useProjectsStatus } from '../core/projects';
import type { RootStackParamList } from '../navigation/AppNavigator';
import { bySuName } from '../relations/suIndex';
import type { MenuAction } from '../structure/common';

type Props = NativeStackScreenProps<RootStackParamList, 'Projects'>;

type DialogState =
    | { kind: 'new' }
    | { kind: 'rename'; project: LocalProject }
    | { kind: 'delete'; project: LocalProject }
    /** Die Prüfung der gewählten Datei hat etwas gemeldet — der Nutzer bestätigt. */
    | { kind: 'findings'; picked: PickedProject }
    /** Die Projekt-Id der Datei gibt es schon auf dem Gerät. */
    | { kind: 'clash'; picked: PickedProject; existing: LocalProject }
    | null;

const when = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' });
};

/**
 * Projekte auf diesem Gerät (Kopfdaten aus der lokalen Ablage, jüngstes
 * zuerst). Tippen öffnet; das ⋮-Menü je Zeile teilt bzw. speichert die
 * Austauschdatei, benennt um oder löscht. Oben: Austauschdatei importieren;
 * unten: neues Projekt.
 */
export function ProjectsScreen({ navigation }: Props) {
    const projects = useLocalProjects();
    const status = useProjectsStatus();
    /** Projekt-Id, an der gerade gearbeitet wird, bzw. 'import' / 'new'. */
    const [busy, setBusy] = useState<string | null>(null);
    const [dialog, setDialog] = useState<DialogState>(null);

    const sorted = useMemo(() => [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || bySuName(a, b)), [projects]);

    const fail = (title: string, err: unknown) => notify(title, err instanceof Error ? err.message : String(err), 'error');

    /** Eine Aktion zur Zeit; Fehler als Meldung. */
    const run = async (key: string, failTitle: string, task: () => Promise<void>) => {
        if (busy) return;
        setBusy(key);
        try {
            await task();
        } catch (err) {
            fail(failTitle, err);
        } finally {
            setBusy(null);
        }
    };

    const open = (id: string) =>
        run(id, tm('openFailed'), async () => {
            const result = await openProject(id);
            if (result.ok) navigation.navigate('Relations');
            else notify(tm('openFailed'), result.message, 'error');
        });

    const create = (name: string, firstSuNumber: number) => {
        setDialog(null);
        return run('new', tm('createFailed'), async () => {
            const result = await createProject(name, firstSuNumber);
            if (result.ok) navigation.navigate('Relations');
            else notify(tm('createFailed'), result.message, 'error');
        });
    };

    const share = (p: LocalProject) => run(p.id, tm('exportFailed'), () => shareProject(p.id));

    const saveToFolder = (p: LocalProject) =>
        run(p.id, tm('exportFailed'), async () => {
            if (await saveProjectToFolder(p.id)) notify(tm('exportedTitle'), tm('exportedMessage', { name: p.name }), 'success');
        });

    const rename = (p: LocalProject, name: string) => {
        setDialog(null);
        return run(p.id, tm('renameFailed'), async () => {
            if (!(await renameProject(p.id, name))) notify(tm('renameFailed'), tm('projectUnreadable'), 'error');
        });
    };

    const remove = (p: LocalProject) => {
        setDialog(null);
        return run(p.id, tm('deleteFailed'), () => deleteProject(p.id));
    };

    /** Geprüften Stand ablegen: unter seiner Id (neu oder ersetzend) oder als Kopie. */
    const place = (picked: PickedProject, mode: 'keep' | 'copy', replaces: boolean) => {
        setDialog(null);
        return run('import', tm('importFailed'), async () => {
            const project = await importProject(projectToImport(picked), mode);
            const message = mode === 'copy' ? 'importedCopyMessage' : replaces ? 'importedReplacedMessage' : 'importedMessage';
            notify(tm('importedTitle'), tm(message, { name: project.name }), 'success');
        });
    };

    /** Nach Wahl und Prüfung: gibt es die Projekt-Id schon, entscheidet der Nutzer. */
    const afterCheck = (picked: PickedProject) => {
        const existing = findLocalProject(picked.project.id);
        if (existing) setDialog({ kind: 'clash', picked, existing });
        else void place(picked, 'keep', false);
    };

    const startImport = async () => {
        if (busy) return;
        setBusy('import');
        let picked: PickedProject | null = null;
        try {
            picked = await pickProjectFile();
        } catch (err) {
            fail(tm('importFailed'), err);
        } finally {
            setBusy(null);
        }
        if (!picked) return;
        if (picked.findings.length > 0) setDialog({ kind: 'findings', picked });
        else afterCheck(picked);
    };

    const description = (p: LocalProject) => {
        const parts: string[] = [];
        if (p.suCount !== undefined && p.edgeCount !== undefined) parts.push(tw('app:dashboard.countsLine', { sus: p.suCount, edges: p.edgeCount }));
        const saved = when(p.updatedAt);
        if (saved) parts.push(tm('lastSaved', { when: saved }));
        return parts.join(' · ');
    };

    const actionsOf = (p: LocalProject): MenuAction[] => [
        { label: tm('shareFile'), icon: 'share-variant-outline', onPress: () => void share(p) },
        // Ordner-Auswahl des Systems gibt es nur auf Android.
        ...(Platform.OS === 'android' ? [{ label: tm('saveToFolder'), icon: 'folder-download-outline', onPress: () => void saveToFolder(p) }] : []),
        { label: tm('rename'), icon: 'pencil-outline', onPress: () => setDialog({ kind: 'rename', project: p }) },
        { label: tm('delete'), icon: 'delete-outline', destructive: true, onPress: () => setDialog({ kind: 'delete', project: p }) },
    ];

    return (
        <View style={{ flex: 1 }}>
            <Appbar.Header>
                <Appbar.Content title={tm('projects')} />
                {busy === 'import' ? (
                    <ActivityIndicator style={{ marginHorizontal: 12 }} />
                ) : (
                    <Appbar.Action icon="file-import-outline" onPress={() => void startImport()} disabled={busy !== null} accessibilityLabel={tm('importFile')} />
                )}
                <Appbar.Action icon="cog-outline" onPress={() => navigation.navigate('Settings')} accessibilityLabel={tm('settings')} />
            </Appbar.Header>
            <FlatList
                data={sorted}
                keyExtractor={p => p.id}
                contentContainerStyle={{ paddingBottom: 96 }}
                renderItem={({ item }) => (
                    <ProjectRow
                        project={item}
                        description={description(item)}
                        working={busy === item.id}
                        disabled={busy !== null}
                        actions={actionsOf(item)}
                        onOpen={() => void open(item.id)}
                    />
                )}
                ListEmptyComponent={status.ready ? <Text style={{ padding: 24, opacity: 0.6 }}>{tm('noProjects')}</Text> : <ActivityIndicator style={{ margin: 24 }} />}
            />
            <FAB
                icon="plus"
                label={tm('newProject')}
                loading={busy === 'new'}
                disabled={busy !== null}
                style={{ position: 'absolute', right: 16, bottom: 16 }}
                onPress={() => setDialog({ kind: 'new' })}
            />

            {dialog?.kind === 'new' ? <NewProjectDialog onDismiss={() => setDialog(null)} onSubmit={(name, first) => void create(name, first)} /> : null}
            {dialog?.kind === 'rename' ? (
                <TextDialog visible title={tm('renameProject')} initial={dialog.project.name} onDismiss={() => setDialog(null)} onSubmit={name => void rename(dialog.project, name)} />
            ) : null}
            {dialog?.kind === 'delete' ? (
                <ConfirmDialog
                    visible
                    destructive
                    title={tm('deleteProject')}
                    text={tm('deleteProjectText', { name: dialog.project.name })}
                    onDismiss={() => setDialog(null)}
                    onConfirm={() => void remove(dialog.project)}
                />
            ) : null}
            {dialog?.kind === 'findings' ? <FindingsDialog picked={dialog.picked} onDismiss={() => setDialog(null)} onConfirm={() => afterCheck(dialog.picked)} /> : null}
            {dialog?.kind === 'clash' ? (
                <Portal>
                    <Dialog visible onDismiss={() => setDialog(null)}>
                        <Dialog.Title>{tm('clashTitle')}</Dialog.Title>
                        <Dialog.Content>
                            <Text>{tm('clashText', { name: dialog.existing.name, when: when(dialog.existing.updatedAt) || '—' })}</Text>
                        </Dialog.Content>
                        <Dialog.Actions style={{ flexWrap: 'wrap' }}>
                            <Button onPress={() => setDialog(null)}>{tw('common:cancel')}</Button>
                            <Button onPress={() => void place(dialog.picked, 'copy', false)}>{tm('clashCopy')}</Button>
                            <Button textColor="#c62828" onPress={() => void place(dialog.picked, 'keep', true)}>{tm('clashReplace')}</Button>
                        </Dialog.Actions>
                    </Dialog>
                </Portal>
            ) : null}
        </View>
    );
}

function ProjectRow({ project, description, working, disabled, actions, onOpen }: { project: LocalProject; description: string; working: boolean; disabled: boolean; actions: MenuAction[]; onOpen: () => void }) {
    const [menu, setMenu] = useState(false);
    return (
        <List.Item
            title={project.name}
            titleNumberOfLines={2}
            description={description}
            disabled={disabled}
            onPress={onOpen}
            left={props => <List.Icon {...props} icon="sitemap-outline" />}
            right={() =>
                working ? (
                    <ActivityIndicator style={{ marginHorizontal: 14 }} />
                ) : (
                    <Menu visible={menu} onDismiss={() => setMenu(false)} anchor={<IconButton icon="dots-vertical" disabled={disabled} onPress={() => setMenu(true)} accessibilityLabel={tm('projectMenu')} />}>
                        {actions.map(a => (
                            <Menu.Item
                                key={a.label}
                                title={a.label}
                                leadingIcon={a.icon}
                                titleStyle={a.destructive ? { color: '#c62828' } : undefined}
                                onPress={() => {
                                    setMenu(false);
                                    a.onPress();
                                }}
                            />
                        ))}
                    </Menu>
                )
            }
        />
    );
}

/** Neues Projekt: Name und erste SU-Nummer (der SU-Vorrat wird ab dort durchnummeriert, wie in der Web-App). */
function NewProjectDialog({ onDismiss, onSubmit }: { onDismiss: () => void; onSubmit: (name: string, firstSuNumber: number) => void }) {
    const [name, setName] = useState('');
    const [first, setFirst] = useState('1');
    const n = /^\d{1,9}$/.test(first.trim()) ? Number(first.trim()) : NaN;
    const firstOk = n >= 0 && n <= FIRST_SU_NUMBER_MAX;
    const ok = name.trim().length > 0 && firstOk;
    return (
        <Portal>
            <Dialog visible onDismiss={onDismiss}>
                <Dialog.Title>{tm('newProject')}</Dialog.Title>
                <Dialog.Content>
                    <TextInput mode="outlined" dense label={tm('name')} value={name} onChangeText={setName} autoFocus />
                    <TextInput mode="outlined" dense label={tm('firstSuNumber')} value={first} onChangeText={setFirst} keyboardType="number-pad" style={{ marginTop: 12 }} />
                    <HelperText type={firstOk ? 'info' : 'error'} visible>
                        {firstOk ? tm('firstSuNumberHint', { count: INITIAL_SU_COUNT, from: n, to: n + INITIAL_SU_COUNT - 1 }) : tm('firstSuNumberInvalid', { max: FIRST_SU_NUMBER_MAX })}
                    </HelperText>
                </Dialog.Content>
                <Dialog.Actions>
                    <Button onPress={onDismiss}>{tw('common:cancel')}</Button>
                    <Button disabled={!ok} onPress={() => onSubmit(name.trim(), n)}>{tw('common:create')}</Button>
                </Dialog.Actions>
            </Dialog>
        </Portal>
    );
}

const FINDING_ICON = { error: 'alert-circle-outline', warning: 'alert-outline', info: 'information-outline' } as const;
const FINDING_COLOR = { error: '#c62828', warning: '#9a6b00', info: '#5f6b7a' } as const;
/** So viele Befunde zeigt der Dialog; der Rest wird gezählt. */
const FINDINGS_SHOWN = 30;

/** Befunde der Prüfung einer Austauschdatei — importiert wird erst nach Bestätigung. */
function FindingsDialog({ picked, onDismiss, onConfirm }: { picked: PickedProject; onDismiss: () => void; onConfirm: () => void }) {
    const shown = picked.findings.slice(0, FINDINGS_SHOWN);
    const more = picked.findings.length - shown.length;
    const cleaned = picked.findings.some(f => f.severity === 'error');
    return (
        <Portal>
            <Dialog visible onDismiss={onDismiss} style={{ maxHeight: '85%' }}>
                <Dialog.Title>{tm('importReportTitle')}</Dialog.Title>
                <Dialog.Content>
                    <Text>{tm('importReportIntro', { file: picked.fileName, count: picked.findings.length })}</Text>
                </Dialog.Content>
                <Dialog.ScrollArea>
                    <ScrollView contentContainerStyle={{ paddingVertical: 8, gap: 8 }}>
                        {shown.map((f, i) => (
                            <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
                                <Icon source={FINDING_ICON[f.severity]} size={18} color={FINDING_COLOR[f.severity]} />
                                <Text style={{ flex: 1 }}>{f.message}</Text>
                            </View>
                        ))}
                        {more > 0 ? <Text style={{ opacity: 0.6 }}>{tm('importReportMore', { count: more })}</Text> : null}
                    </ScrollView>
                </Dialog.ScrollArea>
                <Dialog.Actions>
                    <Button onPress={onDismiss}>{tw('common:cancel')}</Button>
                    <Button onPress={onConfirm}>{cleaned ? tm('importCleaned') : tm('importConfirm')}</Button>
                </Dialog.Actions>
            </Dialog>
        </Portal>
    );
}
