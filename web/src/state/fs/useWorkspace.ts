import { useSyncExternalStore } from 'react';

import { getWorkspace, subscribeWorkspace, type WorkspaceState } from './workspaceStore';

/**
 * Ordner-Zustand für die Oberfläche (2026-09-26). Der Zustand liegt modulweit
 * (`workspaceStore`), damit er Seitenwechsel und Unmounts überlebt — der Hook
 * hängt sich nur daran.
 */
export function useWorkspace(): WorkspaceState {
    return useSyncExternalStore(subscribeWorkspace, getWorkspace);
}
