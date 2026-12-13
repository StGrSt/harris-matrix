/**
 * AUSTAUSCHDATEI `<Name>.hma.json` — der Weg der Daten zwischen Handy und
 * Desktop, in beide Richtungen. Es ist dieselbe Datei, die die Web-/Desktop-
 * Anwendung in ihren Arbeitsordner schreibt und über „Öffnen" liest
 * (`web/src/state/fs/workspaceStore.ts › writeProject`,
 * `web/src/state/utils/projectIO.ts`):
 *
 *     { "magic": "hma-project", "version": 1, "exportedAt": "<ISO>", "project": <ProjectSnapshot> }
 *
 * als JSON mit zwei Leerzeichen Einzug; der Dateiname kommt aus
 * `projectFileName` der Web-App. Gelesen wird wie dort der Inhalt von
 * `project` (ersatzweise ein Snapshot ohne Hülle) — und IMMER über
 * `validateProjectSnapshot`.
 *
 * Module (Expo SDK 58): `expo-sharing` (Teilen-Dialog des Systems),
 * `expo-document-picker` (Datei wählen; die Auswahl wird in den Zwischen-
 * speicher der App kopiert und von dort gelesen), `expo-file-system/legacy`
 * (Dateien der App; `StorageAccessFramework` für „In Ordner speichern").
 */
import * as DocumentPicker from 'expo-document-picker';
import * as FS from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { projectFileName } from '@hma/state/fs/fileSystemAccess';
import type { ProjectSnapshot } from '@hma/state/types/domain';
import { importLogEntryFrom, withImportLog } from '@hma/state/utils/importLog';
import { validateProjectSnapshot, type ImportFinding } from '@hma/state/utils/importValidation';

import { tm, tw } from './i18n';
import { snapshotForExport } from './projects';

const MIME = 'application/json';
const EXPORT_DIR = `${FS.cacheDirectory ?? ''}hma-export/`;
/** Größte Datei, die eingelesen wird — wie in der Web-App (`projectIO.ts`). */
const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Fehler mit einem Text, der dem Nutzer so gezeigt werden kann. */
export class ExchangeError extends Error {}

// ─── Exportieren ───────────────────────────────────────────────────────────

async function buildFile(projectId: string): Promise<{ fileName: string; json: string }> {
    const project = await snapshotForExport(projectId);
    if (!project) throw new ExchangeError(tm('projectUnreadable'));
    const payload = { magic: 'hma-project', version: 1, exportedAt: new Date().toISOString(), project };
    return { fileName: projectFileName(project.name), json: JSON.stringify(payload, null, 2) };
}

/** Austauschdatei erzeugen und dem Teilen-Dialog des Systems übergeben. */
export async function shareProject(projectId: string): Promise<void> {
    const { fileName, json } = await buildFile(projectId);
    if (!FS.cacheDirectory || !(await Sharing.isAvailableAsync())) throw new ExchangeError(tm('shareUnavailable'));
    // Frühere Austauschdateien wegräumen — erst jetzt, die empfangende App kann sie nach dem Dialog noch lesen.
    await FS.deleteAsync(EXPORT_DIR, { idempotent: true });
    await FS.makeDirectoryAsync(EXPORT_DIR, { intermediates: true });
    const uri = `${EXPORT_DIR}${fileName}`;
    await FS.writeAsStringAsync(uri, json);
    await Sharing.shareAsync(uri, { mimeType: MIME, dialogTitle: fileName });
}

/**
 * Austauschdatei in einen Ordner des Geräts schreiben, den der Nutzer wählt
 * (Android, Storage Access Framework). false = Auswahl abgebrochen.
 * Der Dateiname geht ohne die Endung `.json` an das System — es hängt sie
 * anhand des Typs selbst an.
 */
export async function saveProjectToFolder(projectId: string): Promise<boolean> {
    const { fileName, json } = await buildFile(projectId);
    const permission = await FS.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!permission.granted) return false;
    const uri = await FS.StorageAccessFramework.createFileAsync(permission.directoryUri, fileName.replace(/\.json$/, ''), MIME);
    await FS.writeAsStringAsync(uri, json);
    return true;
}

// ─── Importieren ───────────────────────────────────────────────────────────

export interface PickedProject {
    fileName: string;
    /** Geprüfter, bereinigter Stand. */
    project: ProjectSnapshot;
    /** Befunde der Prüfung; leer = die Datei wurde unverändert übernommen. */
    findings: ImportFinding[];
}

/**
 * Austauschdatei wählen, lesen und prüfen. null = Auswahl abgebrochen; wirft
 * `ExchangeError`, wenn die Datei nicht brauchbar ist. Die Auswahl ist nicht
 * auf einen Dateityp eingeschränkt: je nach Herkunft meldet das System für
 * `.hma.json` verschiedene Typen, und eine ausgegraute Datei ließe sich nicht
 * wählen — geprüft wird der Inhalt.
 */
export async function pickProjectFile(): Promise<PickedProject | null> {
    const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
    if (result.canceled) return null;
    const asset = result.assets[0];
    if (!asset) return null;
    try {
        if ((asset.size ?? 0) > MAX_FILE_BYTES) throw new ExchangeError(tw('validation:file.tooLarge'));
        let text: string;
        try {
            text = await FS.readAsStringAsync(asset.uri);
        } catch {
            throw new ExchangeError(tw('validation:file.readFailed'));
        }
        let parsed: unknown;
        try {
            // Ein führendes Byte-Order-Mark stört nur `JSON.parse`.
            parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
        } catch {
            throw new ExchangeError(tw('validation:file.invalidJson'));
        }
        const inner = parsed && typeof parsed === 'object' ? (parsed as { project?: unknown }).project : undefined;
        const { cleaned, findings } = validateProjectSnapshot(inner && typeof inner === 'object' ? inner : parsed);
        if (!cleaned) throw new ExchangeError(findings[0]?.message ?? tw('validation:file.wrongFormat'));
        return { fileName: asset.name, project: cleaned, findings };
    } finally {
        // Die Kopie im Zwischenspeicher wird nicht mehr gebraucht.
        void FS.deleteAsync(asset.uri, { idempotent: true }).catch(() => undefined);
    }
}

/** Stand zum Ablegen: was die Prüfung verworfen oder gelöst hat, steht im Import-Protokoll des Projekts (wie „Öffnen" der Web-App). */
export function projectToImport(picked: PickedProject): ProjectSnapshot {
    return withImportLog(picked.project, importLogEntryFrom(picked.findings, 'open', picked.fileName));
}
