import { Navigate, createBrowserRouter } from 'react-router-dom';

import AppArea from './AppArea';

/**
 * EIN BEREICH, KEINE ANMELDUNG (2026-12-13: Server, Konto und Abo sind
 * entfallen). Die App liegt unter `/app/*` und ist ohne Anmeldung erreichbar;
 * `/` und alles Unbekannte (auch alte Links auf `/login`) leiten dorthin.
 */
export const router = createBrowserRouter([
    { path: '/app/*', element: <AppArea /> },
    { path: '*', element: <Navigate to="/app" replace /> },
]);
