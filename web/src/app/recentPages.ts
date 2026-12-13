/**
 * ZULETZT BESUCHTE SEITEN im Projekt (2026-11-19: ein Stapel der
 * zuletzt besuchten Seiten, um wieder dorthin zu gelangen).
 *
 * Kleiner Speicher außerhalb von React (gelesen über `useSyncExternalStore`
 * im Kopf der App): jüngste Seite zuerst, jede Seite höchstens einmal. Gilt
 * je Projekt — ein Projektwechsel leert die Liste. Nur für die laufende
 * Sitzung, nichts wird gespeichert.
 */

const MAX_RECENT = 6;

let projectId: string | null = null;
let paths: readonly string[] = [];
const listeners = new Set<() => void>();

function emit() {
    for (const l of listeners) l();
}

/** Seitenbesuch melden (Pfad der Seite ohne Abfrage-Teil). */
export function visitPage(project: string | null, path: string): void {
    if (project !== projectId) {
        projectId = project;
        paths = [];
    }
    if (paths[0] === path) return;
    paths = [path, ...paths.filter(p => p !== path)].slice(0, MAX_RECENT);
    emit();
}

export function subscribeRecentPages(cb: () => void): () => void {
    listeners.add(cb);
    return () => { listeners.delete(cb); };
}

/** Jüngste zuerst; die Referenz ändert sich nur bei einer Änderung. */
export function getRecentPages(): readonly string[] {
    return paths;
}
