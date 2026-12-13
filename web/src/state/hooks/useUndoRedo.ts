/**
 * React-Anbindung des globalen Undo (state/undo/undoHistory.ts):
 * Status (canUndo/canRedo) + dispatch-fertige Undo/Redo-Callbacks.
 */
import { useCallback, useSyncExternalStore } from 'react';

import {
    getUndoStatus,
    REDO_ACTION,
    subscribeUndoStatus,
    UNDO_ACTION,
} from '../undo/undoHistory';
import { useAppDispatch } from './redux';

export function useUndoRedo() {
    const dispatch = useAppDispatch();
    const { canUndo, canRedo } = useSyncExternalStore(subscribeUndoStatus, getUndoStatus);
    const undo = useCallback(() => dispatch(UNDO_ACTION), [dispatch]);
    const redo = useCallback(() => dispatch(REDO_ACTION), [dispatch]);
    return { canUndo, canRedo, undo, redo };
}
