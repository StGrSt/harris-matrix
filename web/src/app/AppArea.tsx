import { Navigate, Route, Routes } from 'react-router-dom';

import { EditorRoute } from './components/EditorModalHost';
import { features } from './featureRegistry';
import { AppShellLayout } from './layouts/AppShell';
import { RequireActiveProject } from './RequireActiveProject';

/**
 * DIE APP unter `/app/*`: AppShell und alle Features aus `featureRegistry.ts`.
 *
 * Die Routen stehen als Kind-Routen unter dem Splat `/app/*`; die Pfade der
 * Features bleiben absolut (`/app/project/graph`) und werden hier relativ gemacht.
 */
const rel = (path: string) => path.replace(/^\/app\/?/, '');

const userScope = features.filter(f => f.scope !== 'project');
const projectScope = features.filter(f => f.scope === 'project');

export default function AppArea() {
    return (
        <Routes>
            <Route element={<AppShellLayout />}>
                <Route index element={<Navigate to="/app/dashboard" replace />} />
                {userScope.map(f => (
                    <Route key={f.id} path={rel(f.path)} element={f.element} />
                ))}
                <Route element={<RequireActiveProject />}>
                    <Route path="project" element={<Navigate to="/app/project/dashboard" replace />} />
                    {projectScope.map(f => (
                        <Route key={f.id} path={rel(f.path)} element={f.modal ? <EditorRoute id={f.id} /> : f.element} />
                    ))}
                </Route>
            </Route>
            <Route path="*" element={<Navigate to="/app/dashboard" replace />} />
        </Routes>
    );
}
