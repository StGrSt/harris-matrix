/**
 * Externe Kennungen (2026-10-29): Übernahme eines Plans aus
 * `utils/externalIds.ts › planExternalIdImport` in den Store — eine Task,
 * damit das Undo-System alle Änderungen zu EINEM Schritt bündelt.
 */

import { updateSu } from '../slices/suSlice';
import type { AppDispatch } from '../store';
import type { ExternalIdPlan } from '../utils/externalIds';

export const applyExternalIdPlan =
    (plan: ExternalIdPlan) =>
    (dispatch: AppDispatch): number => {
        for (const u of plan.updates) dispatch(updateSu({ id: u.id, changes: { externalId: u.externalId } }));
        return plan.updates.length;
    };
