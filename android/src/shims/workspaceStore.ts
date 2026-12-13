/**
 * Ersetzt `web/src/state/fs/workspaceStore.ts` (Metro, s. metro.config.js): auf
 * Android gibt es keinen Arbeitsordner (File System Access API) — die Projekte
 * liegen in der Ablage der App (`core/localCache.ts`). `projectThunks` der
 * Web-App braucht daraus nur diese zwei Funktionen (`renameProjectEverywhere`,
 * `deleteProjectEverywhere`); sie wirken hier auf die Ablage. Die Oberfläche
 * der App geht über `core/projects.ts` (dort mit Fehlermeldung an den Nutzer).
 */
import * as cache from '../core/localCache';

export function deleteProjectFile(projectId: string): Promise<void> {
    return cache.removeProject(projectId).catch(err => console.warn('[hma] Projekt nicht gelöscht:', err));
}

export function renameProjectFile(projectId: string, newName: string): Promise<void> {
    return cache.renameProject(projectId, newName).then(
        () => undefined,
        err => console.warn('[hma] Projekt nicht umbenannt:', err),
    );
}
