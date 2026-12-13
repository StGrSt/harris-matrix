import { notifications } from '@mantine/notifications';

import { i18n } from '../../i18n';
import { chooseFolder, grantFolderAccess } from '../../state/fs/workspaceStore';
import { activateFolder } from '../../state/fs/workspaceSync';

/** Ordner wählen, einlesen und bisher nur im Speicher liegende Projekte hineinschreiben — gemeinsamer Weg für Kopfzeile, Karte und Hinweis. */
export async function pickAndActivate(): Promise<void> {
    const ok = await chooseFolder();
    if (!ok) return;
    await activateFolder();
    notifications.show({
        color: 'teal',
        title: i18n.t('app:workspace.folderSetUpTitle'),
        message: i18n.t('app:workspace.folderSetUpMessage'),
    });
}

/** Zugriff auf den gemerkten Ordner bestätigen und einlesen. */
export async function grantAndActivate(): Promise<void> {
    const ok = await grantFolderAccess();
    if (!ok) {
        notifications.show({
            color: 'red',
            title: i18n.t('app:workspace.noAccessTitle'),
            message: i18n.t('app:workspace.noAccessMessage'),
        });
        return;
    }
    await activateFolder();
}
