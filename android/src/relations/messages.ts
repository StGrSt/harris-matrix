/** Klartext zu den Ergebnis-Typen der gemeinsamen Thunks — Schlüssel aus `relations:notify.*` der Web-App, Ergänzungen in `mobile`. */
import type { SafeContemporaryResult } from '@hma/state/thunks/contemporaryThunks';
import type { PeriodAssignmentOutcome, PeriodRemovalOutcome } from '@hma/state/thunks/periodThunks';
import type { ID, SU } from '@hma/state/types/domain';
import type { ValidationResult } from '@hma/state/utils/graphValidation';
import { tm, tw } from '../core/i18n';

type Names = Map<ID, Pick<SU, 'name'>>;
const pathText = (path: ID[] | undefined, byId: Names) => (path ?? []).map(id => byId.get(id)?.name ?? id).join(' → ');

export function edgeFailureText(r: Extract<ValidationResult, { valid: false }>): string {
    switch (r.reason) {
        case 'self-loop': return tw('relations:notify.selfLoop');
        case 'duplicate': return tw('relations:notify.duplicate');
        case 'would-create-cycle': return `${tw('relations:notify.cycle')}${r.message ? ` ${r.message}` : ''}`;
        case 'group-phase-order': return r.message ?? tw('relations:status.groupPhase');
        case 'same-as-period': return r.message ?? tw('relations:status.sameAsPeriod');
        case 'period': return r.message ?? tw('relations:status.period');
        case 'contemporary': return r.message ?? tw('relations:status.contemporary');
    }
}

export function periodAssignFailureText(r: Extract<PeriodAssignmentOutcome, { valid: false }>, byId: Names): string {
    const who = r.failedSuId ? `${byId.get(r.failedSuId)?.name ?? r.failedSuId}: ` : '';
    switch (r.reason) {
        case 'younger-su-has-older-period': return who + tw('relations:notify.periodYoungerHasOlder');
        case 'older-su-has-younger-period': return who + tw('relations:notify.periodOlderHasYounger');
        case 'group-phase-order': return who + tw('relations:notify.periodGroupPhase');
        case 'same-as-period': return who + (r.message ?? tw('relations:notify.periodSameAs'));
        case 'unknown-period': return who + tw('common:error');
    }
}

/** Der Text nennt die betroffene SU, beide Nachbarn und die Periode selbst (kommt fertig aus dem Thunk). */
export function periodRemoveFailureText(r: Extract<PeriodRemovalOutcome, { valid: false }>): string {
    return r.message;
}

export function contemporaryFailureText(r: Extract<SafeContemporaryResult, { valid: false }>, byId: Names): string {
    switch (r.reason) {
        case 'self': return tw('relations:notify.contemporarySelf');
        case 'duplicate': return tw('relations:notify.contemporaryDuplicate');
        case 'same-class': return tw('relations:notify.contemporarySameClass');
        case 'chronological-path': return tw('relations:notify.contemporaryPath', { path: pathText(r.path, byId) });
        case 'period-conflict': return tw('relations:notify.contemporaryPeriodConflict');
        case 'group-phase': return r.message;
    }
}

export function sameAsFailureText(
    r: { valid: false; reason: 'self' | 'duplicate' | 'chronological-path' | 'group-phase' | 'same-as-period'; path?: ID[]; message?: string },
    byId: Names,
): string {
    switch (r.reason) {
        case 'self': return tm('sameAsSelf');
        case 'duplicate': return tm('sameAsDuplicate');
        case 'chronological-path': return tm('sameAsPath', { path: pathText(r.path, byId) });
        case 'group-phase':
        case 'same-as-period': return r.message ?? tw('common:error');
    }
}
