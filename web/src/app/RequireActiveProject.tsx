import { useEffect } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAppDispatch, useAppSelector } from '../state/hooks/redux';
import {
    clearActiveProject,
    selectActiveProject,
    selectActiveProjectId,
} from '../state/slices/projectsSlice';

/**
 * Route guard for `/app/project/*`.
 *
 * Two failure modes:
 *  - `activeId` is null → no project chosen → redirect to user dashboard.
 *  - `activeId` is set but the project is no longer in `saved` (orphan after
 *    a stale localStorage state) → clear the orphan and redirect.
 */
export function RequireActiveProject() {
    const activeId = useAppSelector(selectActiveProjectId);
    const project = useAppSelector(selectActiveProject);
    const dispatch = useAppDispatch();

    useEffect(() => {
        if (activeId && !project) {
            dispatch(clearActiveProject());
        }
    }, [activeId, project, dispatch]);

    if (!activeId || !project) {
        return <Navigate to="/app/dashboard" replace />;
    }
    return <Outlet />;
}
