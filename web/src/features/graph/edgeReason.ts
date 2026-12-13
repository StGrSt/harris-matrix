import { i18n } from '../../i18n';

/**
 * Klartext-Grund für eine verworfene Relation (aus GraphView herausgelöst
 * 2026-11-08; der 3D-Viewer baut denselben Bestätigungsdialog).
 */
export function invalidEdgeReason(res: {
    reason: 'self-loop' | 'would-create-cycle' | 'duplicate' | 'group-phase-order' | 'same-as-period' | 'period' | 'contemporary';
    message?: string;
}): string {
    if (res.reason === 'duplicate') return i18n.t('graph:invalidEdge.duplicate');
    if (res.reason === 'same-as-period' || res.reason === 'period') return res.message ?? i18n.t('graph:invalidEdge.sameAsPeriod');
    if (res.reason === 'group-phase-order') return res.message ?? i18n.t('graph:invalidEdge.groupPhaseOrder');
    if (res.reason === 'self-loop') return i18n.t('graph:invalidEdge.selfLoop');
    if (res.reason === 'contemporary') return i18n.t('graph:invalidEdge.contemporary', { detail: res.message ?? '' });
    return res.message
        ? i18n.t('graph:invalidEdge.cycleWith', { detail: res.message })
        : i18n.t('graph:invalidEdge.cycle');
}
