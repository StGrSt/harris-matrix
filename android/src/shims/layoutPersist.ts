/** Ersetzt `web/src/features/graph/layout/layoutPersist.ts` (IndexedDB): die App zeichnet keinen Graphen (Screen 2026-11-02 entfernt), persistiert also auch keine Layouts. */
export function dropPersistedLayout(_projectId: string): Promise<void> {
    return Promise.resolve();
}
