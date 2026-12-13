import { i18n } from '../../i18n';

/**
 * Zugriff auf einen ORDNER AUF DER FESTPLATTE (2026-09-26: die Daten
 * sollen dauerhaft auf der Festplatte liegen).
 *
 * Grundlage ist die File System Access API. Sie kann NUR Chrome/Edge —
 * Firefox gar nicht, Safari ohne Ordner-Zugriff; Chrome/Edge sind deshalb
 * Voraussetzung der App. Diese Datei ist die
 * EINZIGE Stelle mit Schnittstellen-Aufrufen; alles darüber arbeitet mit den
 * Funktionen hier.
 *
 * ⚠ NICHT das Origin Private File System (`navigator.storage.getDirectory()`)
 * verwenden. Es sieht im Code identisch aus, liegt aber wieder im verwalteten
 * Browser-Speicher: es wird mit den Websitedaten gelöscht, ist für den Nutzer
 * unsichtbar und von seinem Backup nicht erfasst. Der Ordner kommt
 * ausschließlich aus `showDirectoryPicker()` (KONZEPT-DEPLOYMENT.md 4.3).
 *
 * ATOMARES SCHREIBEN: `createWritable()` schreibt in Chromium in eine
 * Zwischendatei und übernimmt sie erst bei `close()` — ein abgebrochener
 * Schreibvorgang lässt die alte Fassung stehen. Zusätzlich rollieren wir
 * Sicherungskopien (`.1.bak` …), aber nicht bei jedem Autosave, sondern
 * höchstens alle `BACKUP_MIN_INTERVAL_MS`.
 */

declare global {
    interface Window {
        showDirectoryPicker?: (options?: {
            id?: string;
            mode?: 'read' | 'readwrite';
            startIn?: string | FileSystemHandle;
        }) => Promise<FileSystemDirectoryHandle>;
        showOpenFilePicker?: (options?: {
            id?: string;
            multiple?: boolean;
            excludeAcceptAllOption?: boolean;
            startIn?: string | FileSystemHandle;
            types?: { description?: string; accept: Record<string, string[]> }[];
        }) => Promise<FileSystemFileHandle[]>;
    }
}

/** Erlaubnis-Aufrufe; in lib.dom (noch) nicht typisiert. */
type PermissionMode = { mode?: 'read' | 'readwrite' };
interface PermissionCapableHandle {
    queryPermission?: (d?: PermissionMode) => Promise<PermissionState>;
    requestPermission?: (d?: PermissionMode) => Promise<PermissionState>;
}
/** `move()` ist Chromium-eigen und in lib.dom (noch) nicht typisiert. */
interface MovableFileHandle {
    move?: (nameOrDir: string | FileSystemDirectoryHandle, name?: string) => Promise<void>;
}

export const PROJECT_SUFFIX = '.hma.json';
export const SETTINGS_FILENAME = 'hma-einstellungen.json';
const BACKUP_KEEP = 5;
export const BACKUP_MIN_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Kann dieser Browser in einen echten Ordner schreiben? Das ist die
 * Bedingung, an der die Browser-Voraussetzung der App hängt (BrowserGate).
 */
export function isFolderAccessSupported(): boolean {
    return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

// ─── Gemerkter Ordner (IndexedDB) ──────────────────────────────────────────
// Handles sind strukturiert klonbar und überleben damit in IndexedDB — in
// localStorage NICHT (dort landet nur JSON). Die Erlaubnis überlebt den
// Browser-Neustart aber nicht von selbst, s. `verifyPermission`.

const DB_NAME = 'hma-workspace';
const STORE = 'handles';
const HANDLE_KEY = 'root';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
    dbPromise ??= new Promise(resolve => {
        try {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains(STORE)) {
                    req.result.createObjectStore(STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
    return dbPromise;
}

export async function loadStoredDirectory(): Promise<FileSystemDirectoryHandle | null> {
    const db = await openDb();
    if (!db) return null;
    return new Promise(resolve => {
        try {
            const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(HANDLE_KEY);
            req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle | undefined) ?? null);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

export async function storeDirectory(handle: FileSystemDirectoryHandle | null): Promise<void> {
    const db = await openDb();
    if (!db) return;
    await new Promise<void>(resolve => {
        try {
            const os = db.transaction(STORE, 'readwrite').objectStore(STORE);
            const req = handle ? os.put(handle, HANDLE_KEY) : os.delete(HANDLE_KEY);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
        } catch {
            resolve();
        }
    });
}

// ─── Auswahl und Erlaubnis ─────────────────────────────────────────────────

/** Ordner-Auswahl. Gibt `null` zurück, wenn der Nutzer abbricht. */
export async function pickDirectory(): Promise<FileSystemDirectoryHandle | null> {
    if (!isFolderAccessSupported()) return null;
    try {
        const handle = await window.showDirectoryPicker!({ id: 'hma-projects', mode: 'readwrite' });
        await storeDirectory(handle);
        return handle;
    } catch (err) {
        // AbortError = Nutzer hat den Dialog geschlossen; alles andere melden.
        if (err instanceof DOMException && err.name === 'AbortError') return null;
        throw err;
    }
}

/**
 * Datei-Auswahl für „Öffnen" — beginnt IM ARBEITSORDNER, wenn einer
 * eingerichtet ist (2026-09-26: „Öffnen" zeigt auf den
 * eingerichteten Ordner). Darum `showOpenFilePicker`
 * statt eines `<input type="file">`: nur die Schnittstelle kennt `startIn`.
 *
 * Bewusst OHNE `id`: Mit einer Id merkt sich der Browser den zuletzt benutzten
 * Ordner und ignoriert `startIn` — der Dialog würde dann irgendwann woanders
 * aufgehen. `null` = der Nutzer hat abgebrochen.
 */
export async function pickProjectFile(
    startIn: FileSystemDirectoryHandle | null,
): Promise<File | null> {
    if (typeof window.showOpenFilePicker !== 'function') return null;
    try {
        const [handle] = await window.showOpenFilePicker({
            multiple: false,
            startIn: startIn ?? undefined,
            types: [{
                description: i18n.t('app:fs.pickerDescription'),
                accept: { 'application/json': ['.json'] },
            }],
        });
        return handle ? await handle.getFile() : null;
    } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return null;
        throw err;
    }
}

/**
 * Steht die Schreib-Erlaubnis für den gemerkten Ordner? `'prompt'` heißt:
 * vorhanden, aber erst nach einer Nutzer-Aktion (`requestDirectoryPermission`)
 * benutzbar — das ist nach jedem Browser-Neustart der Normalfall.
 */
export async function queryDirectoryPermission(
    handle: FileSystemDirectoryHandle,
): Promise<PermissionState> {
    const h = handle as PermissionCapableHandle;
    if (!h.queryPermission) return 'granted';
    try {
        return await h.queryPermission({ mode: 'readwrite' });
    } catch {
        return 'denied';
    }
}

/** MUSS aus einer Nutzer-Aktion heraus laufen (Klick), sonst lehnt Chrome ab. */
export async function requestDirectoryPermission(
    handle: FileSystemDirectoryHandle,
): Promise<PermissionState> {
    const h = handle as PermissionCapableHandle;
    if (!h.requestPermission) return 'granted';
    try {
        return await h.requestPermission({ mode: 'readwrite' });
    } catch {
        return 'denied';
    }
}

// ─── Lesen ─────────────────────────────────────────────────────────────────

export interface FolderEntry {
    name: string;
    handle: FileSystemFileHandle;
    size: number;
    lastModified: number;
}

/** Alle Projektdateien des Ordners — ohne Sicherungskopien und Einstellungen. */
export async function listProjectFiles(
    dir: FileSystemDirectoryHandle,
): Promise<FolderEntry[]> {
    const out: FolderEntry[] = [];
    for await (const [name, handle] of dir.entries()) {
        if (handle.kind !== 'file') continue;
        if (!name.endsWith(PROJECT_SUFFIX)) continue;
        if (name === SETTINGS_FILENAME) continue;
        const fileHandle = handle as FileSystemFileHandle;
        let size = 0;
        let lastModified = 0;
        try {
            const file = await fileHandle.getFile();
            size = file.size;
            lastModified = file.lastModified;
        } catch {
            // Datei gerade nicht lesbar — mit Nullwerten aufnehmen, das
            // Öffnen meldet den Fehler dann an der richtigen Stelle.
        }
        out.push({ name, handle: fileHandle, size, lastModified });
    }
    out.sort((a, b) => a.name.localeCompare(b.name, 'de'));
    return out;
}

export async function readTextFile(handle: FileSystemFileHandle): Promise<string> {
    const file = await handle.getFile();
    return file.text();
}

export async function readTextByName(
    dir: FileSystemDirectoryHandle,
    name: string,
): Promise<string | null> {
    try {
        const handle = await dir.getFileHandle(name);
        return await readTextFile(handle);
    } catch {
        return null;
    }
}

// ─── Schreiben ─────────────────────────────────────────────────────────────

/**
 * Text in eine Datei des Ordners schreiben. `backup: true` rolliert vorher die
 * Sicherungskopien (`name.1.bak` … `name.5.bak`) — der Aufrufer entscheidet,
 * wie oft das passiert (Autosave: höchstens alle 10 Minuten).
 */
export async function writeTextFile(
    dir: FileSystemDirectoryHandle,
    name: string,
    text: string,
    opts: { backup?: boolean } = {},
): Promise<void> {
    if (opts.backup) await rotateBackups(dir, name);
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable({ keepExistingData: false });
    try {
        await writable.write(text);
    } catch (err) {
        try { await writable.abort(); } catch { /* egal */ }
        throw err;
    }
    // Erst `close()` übernimmt den Inhalt — vorher steht die alte Fassung.
    await writable.close();
}

export async function removeFile(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
    try {
        await dir.removeEntry(name);
    } catch {
        // Nicht vorhanden ist kein Fehler.
    }
}

/**
 * Datei umbenennen. Ohne `move()` (nicht-Chromium) wird kopiert und die alte
 * Datei gelöscht — dann ist der Vorgang nicht atomar, aber der Inhalt liegt
 * vorher vollständig in der neuen Datei.
 */
export async function renameFile(
    dir: FileSystemDirectoryHandle,
    from: string,
    to: string,
): Promise<void> {
    if (from === to) return;
    let handle: FileSystemFileHandle;
    try {
        handle = await dir.getFileHandle(from);
    } catch {
        return;
    }
    const movable = handle as MovableFileHandle;
    if (movable.move) {
        await removeFile(dir, to);
        await movable.move(to);
        return;
    }
    const text = await readTextFile(handle);
    await writeTextFile(dir, to, text);
    await removeFile(dir, from);
}

/**
 * `name` → `name.1.bak`, `.1.bak` → `.2.bak`, … Die älteste Kopie fällt
 * heraus. Umbenennen statt kopieren: das kostet keine Datenmenge, auch bei
 * großen Projekten. Die Hauptdatei existiert danach kurz nicht — den neuen
 * Inhalt schreibt der Aufrufer unmittelbar danach, und schlägt das fehl,
 * steht der letzte Stand in `.1.bak`.
 */
async function rotateBackups(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
    const bak = (n: number) => `${name}.${n}.bak`;
    try {
        if (!(await fileExists(dir, name))) return;
        await removeFile(dir, bak(BACKUP_KEEP));
        for (let n = BACKUP_KEEP - 1; n >= 1; n--) {
            if (await fileExists(dir, bak(n))) await renameFile(dir, bak(n), bak(n + 1));
        }
        await renameFile(dir, name, bak(1));
    } catch {
        // Eine gescheiterte Sicherung darf das Speichern nicht verhindern.
    }
}

export async function fileExists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
    try {
        await dir.getFileHandle(name);
        return true;
    } catch {
        return false;
    }
}

// ─── Dateinamen ────────────────────────────────────────────────────────────

/**
 * Projektname → Dateiname. Der Nutzer sieht diese Dateien im Explorer, darum
 * lesbar halten und nicht auf eine Id reduzieren.
 */
export function projectFileName(projectName: string): string {
    const cleaned = projectName
        // Umlaute ZUERST ausschreiben — nach dem Zerlegen (NFD) wäre aus „ä"
        // schon „a" geworden und „Kärnten" hieße „Karnten".
        .replace(/ä/g, 'ae').replace(/Ä/g, 'Ae')
        .replace(/ö/g, 'oe').replace(/Ö/g, 'Oe')
        .replace(/ü/g, 'ue').replace(/Ü/g, 'Ue')
        .replace(/ß/g, 'ss')
        // Übrige Akzente auf den Grundbuchstaben (é → e).
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/[-_]{2,}/g, '-')
        .replace(/^[-_]+|[-_]+$/g, '');
    return `${cleaned || 'projekt'}${PROJECT_SUFFIX}`;
}

/** Freien Dateinamen finden, wenn der Wunschname schon einem ANDEREN Projekt gehört. */
export function uniqueFileName(desired: string, taken: Set<string>): string {
    if (!taken.has(desired)) return desired;
    const stem = desired.slice(0, -PROJECT_SUFFIX.length);
    for (let n = 2; n < 1000; n++) {
        const candidate = `${stem}-${n}${PROJECT_SUFFIX}`;
        if (!taken.has(candidate)) return candidate;
    }
    return `${stem}-${Date.now()}${PROJECT_SUFFIX}`;
}

/**
 * Dauerhaften Speicher für die ARBEITSKOPIE erbitten (redux-persist,
 * Layout-Cache). Die Projektdaten liegen im Ordner; hier geht es nur darum,
 * dass eine laufende Sitzung nicht unter Platzdruck ausgeräumt wird.
 */
export async function requestPersistentStorage(): Promise<boolean> {
    try {
        if (!navigator.storage?.persist) return false;
        if (await navigator.storage.persisted()) return true;
        return await navigator.storage.persist();
    } catch {
        return false;
    }
}
