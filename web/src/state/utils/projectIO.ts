import { i18n } from '../../i18n';
import type { ProjectSnapshot } from '../types/domain';

const FILE_VERSION = 1;
const FILE_MAGIC = 'hma-project';

export interface ProjectExportFile {
    magic: typeof FILE_MAGIC;
    version: number;
    exportedAt: string;
    project: ProjectSnapshot;
    /**
     * Herkunfts-Vermerk eines TEIL-Exports (Export-Bereich, 2026-09-05):
     * welche Auswahl aus welchem Projekt. Nur informativ — der Import liest
     * ausschließlich `project`.
     */
    selection?: {
        kind: string;
        label: string;
        sourceProjectId: string;
        sourceProjectName: string;
        seeds: string[];
    };
}

function sanitizeFilename(name: string): string {
    const cleaned = name
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '') // strip combining diacritics
        .replace(/[^a-z0-9-_]/gi, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .toLowerCase();
    return cleaned || 'project';
}

/** Trigger a browser download with the given project serialised as JSON. */
export function downloadProject(project: ProjectSnapshot, selection?: ProjectExportFile['selection']): void {
    const data: ProjectExportFile = {
        magic: FILE_MAGIC,
        version: FILE_VERSION,
        exportedAt: new Date().toISOString(),
        project,
    };
    if (selection) data.selection = selection;
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sanitizeFilename(project.name)}.hma.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

/**
 * Read a project export file. Throws an Error with a user-friendly message on
 * any parsing/validation failure.
 */
const MAX_FILE_BYTES = 25 * 1024 * 1024;

export async function readProjectFile(file: File): Promise<ProjectSnapshot> {
    if (file.size > MAX_FILE_BYTES) {
        throw new Error(i18n.t('validation:file.tooLarge'));
    }
    let text: string;
    try {
        text = await file.text();
    } catch {
        throw new Error(i18n.t('validation:file.readFailed'));
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error(i18n.t('validation:file.invalidJson'));
    }
    if (!isValidExportFile(parsed)) {
        throw new Error(i18n.t('validation:file.wrongFormat'));
    }
    return parsed.project;
}

function isValidExportFile(data: unknown): data is ProjectExportFile {
    if (!data || typeof data !== 'object') return false;
    const d = data as Record<string, unknown>;
    const p = d.project as Record<string, unknown> | undefined;
    if (!p || typeof p !== 'object') return false;
    return (
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        Array.isArray(p.sus) &&
        Array.isArray(p.edges) &&
        Array.isArray(p.groups) &&
        Array.isArray(p.periods)
    );
}
