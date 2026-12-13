/**
 * ARBEITSORDNER — Modul-Zustand über dem Ordner auf der Festplatte
 * (2026-09-26). Hält den Handle, den Zustand der Erlaubnis, den Index der
 * Projektdateien und den Speicher-Status; kennt Redux NICHT (die Verbindung
 * zum Store macht `workspaceSync.ts`).
 *
 * Muster wie `renderedLayoutStore`/`layoutProgressStore`: Modul-Singleton mit
 * `subscribe`/`getSnapshot` für `useSyncExternalStore`, damit der Zustand
 * Seitenwechsel und Unmounts überlebt.
 *
 * Zustände:
 *   unsupported  Browser kann keinen Ordner (Firefox/Safari) → BrowserGate
 *   none         kein Ordner gewählt (Erstbenutzung, oder vergessen)
 *   permission   Ordner gemerkt, Erlaubnis muss per Klick erneuert werden
 *                (Normalfall nach jedem Browser-Neustart)
 *   ready        schreibbar
 *   error        Ordner weg, umbenannt, Zugriff verweigert
 */

import type { ProjectSnapshot } from '../types/domain';
import { i18n } from '../../i18n';
import {
    isFolderAccessSupported,
    listProjectFiles,
    loadStoredDirectory,
    pickDirectory,
    projectFileName,
    queryDirectoryPermission,
    readTextByName,
    readTextFile,
    removeFile,
    renameFile,
    requestDirectoryPermission,
    storeDirectory,
    uniqueFileName,
    writeTextFile,
    BACKUP_MIN_INTERVAL_MS,
    SETTINGS_FILENAME,
} from './fileSystemAccess';

export type WorkspaceStatus = 'unsupported' | 'none' | 'permission' | 'ready' | 'error';
export type SaveStatus = 'clean' | 'dirty' | 'saving' | 'error';

/** Was im Ordner über ein Projekt bekannt ist (ohne die Daten selbst). */
export interface WorkspaceFileInfo {
    projectId: string;
    projectName: string;
    fileName: string;
    size: number;
    lastModified: number;
}

export interface WorkspaceState {
    supported: boolean;
    status: WorkspaceStatus;
    folderName: string | null;
    /** Projekte im Ordner, nach Dateinamen sortiert. */
    files: WorkspaceFileInfo[];
    /** true, solange gescannt/gelesen wird (Start, „Ordner neu lesen"). */
    scanning: boolean;
    saveStatus: SaveStatus;
    /** ISO-Zeit des letzten erfolgreichen Schreibvorgangs. */
    lastSavedAt: string | null;
    /** Klartext-Fehler für die Oberfläche; `null` = alles in Ordnung. */
    error: string | null;
}

const INITIAL: WorkspaceState = {
    supported: isFolderAccessSupported(),
    status: isFolderAccessSupported() ? 'none' : 'unsupported',
    folderName: null,
    files: [],
    scanning: false,
    saveStatus: 'clean',
    lastSavedAt: null,
    error: null,
};

let state: WorkspaceState = INITIAL;
let dir: FileSystemDirectoryHandle | null = null;
const listeners = new Set<() => void>();

export function subscribeWorkspace(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function getWorkspace(): WorkspaceState {
    return state;
}

function set(patch: Partial<WorkspaceState>): void {
    state = { ...state, ...patch };
    for (const l of listeners) l();
}

export function getWorkspaceDirectory(): FileSystemDirectoryHandle | null {
    return state.status === 'ready' ? dir : null;
}

function describeError(err: unknown): string {
    if (err instanceof DOMException) {
        if (err.name === 'NotFoundError') return i18n.t('app:fs.notFound');
        if (err.name === 'NotAllowedError') return i18n.t('app:fs.notAllowed');
        if (err.name === 'QuotaExceededError') return i18n.t('app:fs.quotaExceeded');
        if (err.name === 'NoModificationAllowedError') return i18n.t('app:fs.locked');
    }
    if (err instanceof Error && err.message) return err.message;
    return i18n.t('app:fs.unknownError');
}

// ─── Einrichten ────────────────────────────────────────────────────────────

/**
 * Beim App-Start: gemerkten Ordner suchen und den Erlaubnis-Zustand
 * feststellen. Scannt NICHT — das macht `scanFolder()`, sobald die Erlaubnis
 * steht (`workspaceSync` hängt daran das Einlesen der Projekte).
 */
export async function initWorkspace(): Promise<WorkspaceStatus> {
    if (!state.supported) {
        set({ status: 'unsupported' });
        return 'unsupported';
    }
    const handle = await loadStoredDirectory();
    if (!handle) {
        set({ status: 'none', folderName: null });
        return 'none';
    }
    dir = handle;
    const permission = await queryDirectoryPermission(handle);
    if (permission === 'granted') {
        set({ status: 'ready', folderName: handle.name, error: null });
        return 'ready';
    }
    if (permission === 'prompt') {
        set({ status: 'permission', folderName: handle.name, error: null });
        return 'permission';
    }
    set({ status: 'error', folderName: handle.name, error: i18n.t('app:fs.rememberedDenied') });
    return 'error';
}

/** Ordner auswählen (Nutzer-Aktion). `false` = abgebrochen. */
export async function chooseFolder(): Promise<boolean> {
    if (!state.supported) return false;
    try {
        const handle = await pickDirectory();
        if (!handle) return false;
        dir = handle;
        set({ status: 'ready', folderName: handle.name, error: null, files: [] });
        return true;
    } catch (err) {
        set({ status: 'error', error: describeError(err) });
        return false;
    }
}

/**
 * Erlaubnis erneuern (Nutzer-Aktion — Chrome verlangt dafür einen Klick).
 * Das ist der einmalige Schritt nach jedem Browser-Neustart.
 */
export async function grantFolderAccess(): Promise<boolean> {
    if (!dir) return false;
    const permission = await requestDirectoryPermission(dir);
    if (permission === 'granted') {
        set({ status: 'ready', error: null });
        return true;
    }
    set({ status: 'permission', error: i18n.t('app:workspace.noAccessMessage') });
    return false;
}

/** Ordner-Bindung lösen. Die Dateien bleiben liegen, nur wir vergessen sie. */
export async function forgetFolder(): Promise<void> {
    dir = null;
    await storeDirectory(null);
    set({ status: 'none', folderName: null, files: [], saveStatus: 'clean', error: null });
}

// ─── Lesen ─────────────────────────────────────────────────────────────────

/** Kopfdaten einer Projektdatei (2026-11-09: der Inhalt wird beim Scan NICHT mehr behalten — `readProjectFile` holt ihn beim Öffnen). */
export interface ScannedProject {
    fileName: string;
    id: string;
    name: string;
    suCount: number;
    edgeCount: number;
    size: number;
    lastModified: number;
}

export interface ScanResult {
    projects: ScannedProject[];
    /** Dateien, die nicht lesbar oder kein Projekt waren (Dateiname → Grund). */
    skipped: Array<{ fileName: string; reason: string }>;
}

/**
 * Ordner einlesen. Liefert nur Kopfdaten; die Prüfung des Inhalts läuft beim
 * Öffnen (`readProjectFile` → `validateProjectSnapshot`) — hier wird nur
 * erkannt, ob überhaupt ein Projekt in der Datei steht.
 */
export async function scanFolder(): Promise<ScanResult> {
    const result: ScanResult = { projects: [], skipped: [] };
    if (!dir || state.status !== 'ready') return result;
    set({ scanning: true });
    try {
        const entries = await listProjectFiles(dir);
        for (const entry of entries) {
            try {
                const text = await readTextFile(entry.handle);
                const parsed: unknown = JSON.parse(text);
                const project = extractProject(parsed);
                if (!project) {
                    result.skipped.push({ fileName: entry.name, reason: i18n.t('app:fs.notAProject') });
                    continue;
                }
                result.projects.push({
                    fileName: entry.name,
                    id: project.id,
                    name: project.name,
                    suCount: project.sus.length,
                    edgeCount: project.edges.length,
                    size: entry.size,
                    lastModified: entry.lastModified,
                });
            } catch {
                result.skipped.push({ fileName: entry.name, reason: i18n.t('app:fs.unreadable') });
            }
        }
        set({
            files: result.projects.map(p => ({
                projectId: p.id,
                projectName: p.name,
                fileName: p.fileName,
                size: p.size,
                lastModified: p.lastModified,
            })),
            error: null,
        });
    } catch (err) {
        set({ status: 'error', error: describeError(err) });
    } finally {
        set({ scanning: false });
    }
    return result;
}

/**
 * Eine Projektdatei des Ordners lesen (Lazy-Eintrag öffnen). UNGEPRÜFT — der
 * Aufrufer schickt das durch `validateProjectSnapshot`. null = keine Datei zu
 * dieser Id, nicht lesbar oder kein Projekt. Läuft in der Schreib-Reihe: ein
 * noch offener Schreibvorgang derselben Datei ist vorher fertig.
 */
export function readProjectFile(projectId: string): Promise<ProjectSnapshot | null> {
    return queueWrite(async () => {
        if (!dir || state.status !== 'ready') return null;
        const info = state.files.find(f => f.projectId === projectId);
        if (!info) return null;
        try {
            const handle = await dir.getFileHandle(info.fileName);
            const parsed: unknown = JSON.parse(await readTextFile(handle));
            return extractProject(parsed);
        } catch {
            return null;
        }
    });
}

/**
 * Projekt aus dem Dateiinhalt holen. Akzeptiert die Wrapper-Form von
 * `projectIO.ts` (`{ magic, project }`) UND einen nackten Snapshot, damit
 * von Hand abgelegte Dateien nicht scheitern.
 */
function extractProject(parsed: unknown): ProjectSnapshot | null {
    if (!parsed || typeof parsed !== 'object') return null;
    const p = parsed as Record<string, unknown>;
    const candidate = (p.project && typeof p.project === 'object' ? p.project : p) as Record<string, unknown>;
    if (
        typeof candidate.id === 'string' &&
        typeof candidate.name === 'string' &&
        Array.isArray(candidate.sus) &&
        Array.isArray(candidate.edges)
    ) {
        return candidate as unknown as ProjectSnapshot;
    }
    return null;
}

export async function readSettingsText(): Promise<string | null> {
    if (!dir || state.status !== 'ready') return null;
    return readTextByName(dir, SETTINGS_FILENAME);
}

// ─── Schreiben ─────────────────────────────────────────────────────────────

/**
 * Schreibvorgänge laufen streng hintereinander. Zwei gleichzeitige Autosaves
 * auf dieselbe Datei wären sonst ein Rennen, dessen Verlierer die neuere
 * Fassung überschreibt.
 */
let writeChain: Promise<unknown> = Promise.resolve();
function queueWrite<T>(job: () => Promise<T>): Promise<T> {
    const next = writeChain.then(job, job);
    writeChain = next.catch(() => undefined);
    return next;
}

/** Zeitpunkt der letzten Sicherungskopie je Datei (nicht bei jedem Autosave). */
const lastBackupAt = new Map<string, number>();

/** Dateiname des Projekts im Ordner — vorhandener Eintrag oder neuer Name. */
function fileNameFor(project: ProjectSnapshot): string {
    const known = state.files.find(f => f.projectId === project.id);
    const desired = projectFileName(project.name);
    if (known) {
        // Name unverändert → alte Datei behalten. Umbenennen macht
        // `renameProjectFile`, damit ein Schreibvorgang nie zwei Dinge tut.
        return known.fileName;
    }
    const taken = new Set(state.files.map(f => f.fileName));
    return uniqueFileName(desired, taken);
}

/**
 * Projekt in den Ordner schreiben. Das ist der EINE Weg, auf dem Projektdaten
 * dauerhaft werden; alles andere (redux-persist, IndexedDB) ist Arbeitskopie.
 */
export function writeProject(project: ProjectSnapshot): Promise<boolean> {
    return queueWrite(async () => {
        const handle = dir;
        if (!handle || state.status !== 'ready') return false;
        const fileName = fileNameFor(project);
        const now = Date.now();
        const backup = (now - (lastBackupAt.get(fileName) ?? 0)) > BACKUP_MIN_INTERVAL_MS;
        set({ saveStatus: 'saving' });
        try {
            const payload = {
                magic: 'hma-project',
                version: 1,
                exportedAt: new Date().toISOString(),
                project,
            };
            await writeTextFile(handle, fileName, JSON.stringify(payload, null, 2), { backup });
            if (backup) lastBackupAt.set(fileName, now);
            const info: WorkspaceFileInfo = {
                projectId: project.id,
                projectName: project.name,
                fileName,
                size: 0,
                lastModified: now,
            };
            const files = state.files.some(f => f.projectId === project.id)
                ? state.files.map(f => (f.projectId === project.id ? { ...f, ...info } : f))
                : [...state.files, info];
            set({
                files,
                saveStatus: 'clean',
                lastSavedAt: new Date().toISOString(),
                error: null,
            });
            return true;
        } catch (err) {
            set({ saveStatus: 'error', error: describeError(err) });
            return false;
        }
    });
}

/**
 * Datei an einen neuen Projektnamen anpassen (nach `renameProject`): der Name
 * IM Dateiinhalt und der Dateiname. Der Inhalt gehört dazu (2026-12-13) — der
 * Scan liest den Projektnamen aus der Datei, und ein nicht geöffnetes Projekt
 * schreibt sonst niemand neu.
 */
export function renameProjectFile(projectId: string, newName: string): Promise<void> {
    return queueWrite(async () => {
        const handle = dir;
        if (!handle || state.status !== 'ready') return;
        const known = state.files.find(f => f.projectId === projectId);
        if (!known) return;
        // Unlesbare Datei: nur der Dateiname wird angepasst.
        let parsed: unknown;
        try {
            parsed = JSON.parse(await readTextByName(handle, known.fileName) ?? 'null');
        } catch {
            parsed = null;
        }
        const project = extractProject(parsed);
        if (project && project.name !== newName) {
            project.name = newName;
            try {
                await writeTextFile(handle, known.fileName, JSON.stringify(parsed, null, 2));
            } catch (err) {
                set({ error: describeError(err) });
                return;
            }
        }
        const taken = new Set(state.files.filter(f => f.projectId !== projectId).map(f => f.fileName));
        const target = uniqueFileName(projectFileName(newName), taken);
        if (target === known.fileName) {
            set({ files: state.files.map(f => (f.projectId === projectId ? { ...f, projectName: newName } : f)) });
            return;
        }
        try {
            await renameFile(handle, known.fileName, target);
            set({
                files: state.files.map(f =>
                    f.projectId === projectId ? { ...f, fileName: target, projectName: newName } : f,
                ),
                error: null,
            });
            lastBackupAt.delete(known.fileName);
        } catch (err) {
            set({ error: describeError(err) });
        }
    });
}

/**
 * Projektdatei löschen. Die Sicherungskopien bleiben ABSICHTLICH liegen — ein
 * versehentliches Löschen soll nicht die letzte Fassung mitnehmen; der Nutzer
 * sieht sie im Ordner und kann sie selbst entfernen.
 */
export function deleteProjectFile(projectId: string): Promise<void> {
    return queueWrite(async () => {
        const handle = dir;
        if (!handle || state.status !== 'ready') return;
        const known = state.files.find(f => f.projectId === projectId);
        if (!known) return;
        try {
            await removeFile(handle, known.fileName);
            set({ files: state.files.filter(f => f.projectId !== projectId), error: null });
        } catch (err) {
            set({ error: describeError(err) });
        }
    });
}

export function writeSettingsText(text: string): Promise<boolean> {
    return queueWrite(async () => {
        const handle = dir;
        if (!handle || state.status !== 'ready') return false;
        try {
            // Ohne Sicherungskopie: die Datei ist klein, wird oft geschrieben
            // und ist im Verlustfall aus den Standardwerten wiederherstellbar.
            // Fünf `.bak`-Dateien neben den Projekten wären nur Unordnung.
            await writeTextFile(handle, SETTINGS_FILENAME, text);
            return true;
        } catch (err) {
            set({ error: describeError(err) });
            return false;
        }
    });
}

/** Markiert offene Änderungen (Autosave-Timer läuft). */
export function markDirty(): void {
    if (state.status !== 'ready') return;
    if (state.saveStatus === 'saving') return;
    if (state.saveStatus !== 'dirty') set({ saveStatus: 'dirty' });
}

/** Nur für Tests/Node: Modulzustand zurücksetzen. */
export function resetWorkspaceForTests(): void {
    state = { ...INITIAL };
    dir = null;
    lastBackupAt.clear();
}
