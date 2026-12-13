import { useEffect, useMemo, useState } from 'react';
import { Animated, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Icon, IconButton, Surface, Text } from 'react-native-paper';

import { useEdgeValidation } from '@hma/state/hooks/useEdgeValidation';
import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import { canAddSubgroup, selectAllGroupPhases, selectAllGroups } from '@hma/state/slices/groupSlice';
import { selectAllPeriods } from '@hma/state/slices/periodSlice';
import { selectAllSuTypes } from '@hma/state/slices/suTypeSlice';
import { checkGroupPhaseMember } from '@hma/state/thunks/groupPhaseThunks';
import { checkPeriodAssignments } from '@hma/state/thunks/periodThunks';
import type { Group } from '@hma/state/types/domain';
import { checkContemporaryPair } from '@hma/state/thunks/contemporaryThunks';
import { checkSameAsPair, previewSameAsTakeoverConflict } from '@hma/state/thunks/sameAsThunks';
import type { ValidationResult } from '@hma/state/utils/graphValidation';

import { tm } from '../core/i18n';
import { contemporaryFailureText, edgeFailureText, periodAssignFailureText, sameAsFailureText } from '../relations/messages';
import { selectSuIndex } from '../relations/suIndex';
import { isNewSuId, newSuName, type VoiceCommand } from './voiceParser';
import type { GroupRef, PendingItem, VoiceControl } from './useVoiceControl';

export const VOICE_RED = '#d32f2f';
const OK_GREEN = '#2e7d32';
const MUTED = '#8a94a0';

/** Prüfergebnis eines vorgemerkten Eintrags für die Anzeige. */
/** Namen für die Anzeige der Einträge. */
interface Labels {
    name: (id: string) => string;
    group: (g: GroupRef) => string;
    groupId: (id: string) => string;
    period: (id: string) => string;
    phase: (id: string) => string;
}

interface ItemCheck {
    /** 'skip' = nichts zu tun (z. B. „ist nicht in …"). */
    state: 'ok' | 'exists' | 'error' | 'skip';
    /** Zusatz unter dem Eintrag (Grund bzw. Hinweis). */
    note?: string;
}

/**
 * Anzeige der aktiven Sprachsteuerung (2026-11-14; der Modus muss am
 * Bildschirm deutlich erkennbar sein): roter Rahmen um den ganzen
 * Screen (`VoiceFrame`) + Leiste oben mit pulsierendem Mikrofon, dem gerade
 * Gehörten, dem letzten Befehl und den VORGEMERKTEN Einträgen samt Prüfung:
 * Relationen als Ganzes (`validateMany`, wie sie übernommen würden),
 * Gleichsetzungen (`checkSameAsPair` + Datierungs-Vorschau) und Zeitgleich
 * (`checkContemporaryPair`) je Paar gegen den Bestand.
 */
export function VoicePanel({ voice }: { voice: VoiceControl }) {
    const dispatch = useAppDispatch();
    const { byId } = useAppSelector(selectSuIndex);
    const { validateMany } = useEdgeValidation();
    const groups = useAppSelector(selectAllGroups);
    const groupById = useMemo(() => new Map(groups.map(g => [g.id, g])), [groups]);
    // Noch nicht angelegte SU aus einer Kette (2026-12-03): Nummer + „(neu)".
    const name = (id: string) => (isNewSuId(id) ? `${newSuName(id)} (${tm('voiceNewGroup')})` : (byId.get(id)?.name ?? groupById.get(id)?.name ?? id));
    const groupName = (ref: GroupRef) => ('id' in ref ? (groupById.get(ref.id)?.name ?? ref.id) : `${ref.newName} (${tm('voiceNewGroup')})`);
    const periods = useAppSelector(selectAllPeriods);
    const groupPhases = useAppSelector(selectAllGroupPhases);
    const phaseById = useMemo(() => new Map(groupPhases.map(p => [p.id, p])), [groupPhases]);
    const suTypes = useAppSelector(selectAllSuTypes);
    const labels: Labels = {
        name,
        group: groupName,
        groupId: id => groupById.get(id)?.name ?? id,
        period: id => periods.find(p => p.id === id)?.name ?? id,
        phase: id => phaseById.get(id)?.name ?? id,
    };

    const checks = useMemo<ItemCheck[]>(() => {
        const edges = voice.pending.filter((p): p is Extract<PendingItem, { kind: 'edge' }> => p.kind === 'edge');
        const edgeResults = validateMany(edges);
        let ei = 0;
        return voice.pending.map(it => {
            if (it.kind === 'edge') return edgeCheck(edgeResults[ei++]);
            if (it.kind === 'member') return memberCheck(it.group, it.suId, groups, groupById);
            if (it.kind === 'subgroup') return subgroupCheck(it.group, it.childId, groups, groupById);
            if (it.kind === 'unmember') return groupById.get(it.groupId)?.members.includes(it.suId) ? { state: 'ok' } : { state: 'skip', note: tm('voiceNotIn') };
            if (it.kind === 'unsubgroup') return groupById.get(it.groupId)?.subgroupIds?.includes(it.childId) ? { state: 'ok' } : { state: 'skip', note: tm('voiceNotIn') };
            if (it.kind === 'period') {
                const member = periods.find(p => p.id === it.periodId)?.members.includes(it.suId) ?? false;
                if (it.op === 'remove') return member ? { state: 'ok' } : { state: 'skip', note: tm('voiceNotIn') };
                if (member) return { state: 'exists' };
                const r = dispatch(checkPeriodAssignments(it.periodId, [it.suId])).get(it.suId);
                if (r && !r.valid) return { state: 'error', note: periodAssignFailureText(r, byId) };
                return r?.propagated?.length ? { state: 'ok', note: tm('voicePropagated', { count: r.propagated.length }) } : { state: 'ok' };
            }
            if (it.kind === 'gphase') {
                const member = phaseById.get(it.phaseId)?.members.includes(it.suId) ?? false;
                if (it.op === 'remove') return member ? { state: 'ok' } : { state: 'skip', note: tm('voiceNotIn') };
                if (member) return { state: 'exists' };
                const msg = dispatch(checkGroupPhaseMember(it.phaseId, it.suId));
                return msg ? { state: 'error', note: msg } : { state: 'ok' };
            }
            if (it.kind === 'type') {
                const su = byId.get(it.suId);
                const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
                if (it.create) {
                    if (!it.typeName) return { state: 'error', note: tm('voiceNoTypeForSubtype') };
                    const def = suTypes.find(d => same(d.name, it.typeName));
                    if (!def) return { state: 'error', note: tm('voiceErrUnknownTarget', { name: it.typeName }) };
                    const known = (def.subtypes ?? []).some(x => same(x.name, it.subtype));
                    if (known && same(su?.type, it.typeName) && same(su?.subtype, it.subtype)) return { state: 'exists' };
                    return known ? { state: 'ok' } : { state: 'ok', note: tm('voiceNewSubtype') };
                }
                const has = it.subtype ? same(su?.type, it.typeName) && same(su?.subtype, it.subtype) : same(su?.type, it.typeName);
                if (it.op === 'remove') return has || (it.subtype && same(su?.subtype, it.subtype)) ? { state: 'ok' } : { state: 'skip', note: tm('voiceNotIn') };
                if (has && (it.subtype || !su?.subtype)) return { state: 'exists' };
                return su?.type && !same(su.type, it.typeName) ? { state: 'ok', note: tm('voiceReplacesType', { name: su.type }) } : { state: 'ok' };
            }
            if (it.kind === 'sameAs') {
                const r = dispatch(checkSameAsPair(it.a, it.b));
                if (!r.valid) return r.reason === 'duplicate' ? { state: 'exists' } : { state: 'error', note: sameAsFailureText(r, byId) };
                const conflict = dispatch(previewSameAsTakeoverConflict(it.a, it.b, 'merge'));
                return conflict ? { state: 'error', note: conflict } : { state: 'ok' };
            }
            const r = dispatch(checkContemporaryPair(it.a, it.b));
            if (!r.valid) {
                return r.reason === 'duplicate' || r.reason === 'same-class' ? { state: 'exists' } : { state: 'error', note: contemporaryFailureText(r, byId) };
            }
            return r.propagate ? { state: 'ok', note: tm('voicePeriodTakenOver') } : { state: 'ok' };
        });
    }, [voice.pending, validateMany, dispatch, byId, groups, groupById, periods, phaseById, suTypes]);

    const okCount = checks.filter(c => c.state === 'ok').length;
    const last = voice.log[0];

    return (
        <Surface style={styles.panel} elevation={3}>
            <View style={styles.head}>
                <PulsingMic />
                <View style={{ flex: 1 }}>
                    <Text variant="titleSmall" style={{ color: VOICE_RED }}>{tm('voiceActive')}</Text>
                    <Text style={{ fontStyle: 'italic', opacity: voice.partial ? 1 : 0.6 }} numberOfLines={2}>
                        {voice.partial || tm('voiceListening')}
                    </Text>
                </View>
            </View>
            {last ? <Text variant="bodySmall" style={{ color: commandColor(last.command) }}>{`„${last.text}" — ${commandText(last.command, name, voice.question !== null)}`}</Text> : null}
            {voice.lastError ? <Text variant="bodySmall" style={{ color: VOICE_RED }}>{voice.lastError}</Text> : null}
            {voice.question ? (
                <Surface style={styles.question} elevation={0}>
                    <Text>
                        {tm('voiceAliasQuestion', {
                            spoken: voice.question.spoken,
                            group: groupById.get(voice.question.suggestion.groupId)?.name ?? '?',
                        })}
                    </Text>
                    <View style={styles.actions}>
                        <Button compact mode="contained-tonal" onPress={() => voice.answerQuestion('single')}>
                            {tm('voiceAliasSingle', { group: groupById.get(voice.question.suggestion.groupId)?.name ?? '?' })}
                        </Button>
                        <Button compact mode="contained-tonal" onPress={() => voice.answerQuestion('all')}>
                            {tm('voiceAliasAll', { spoken: voice.question.suggestion.spokenPrefix, written: voice.question.suggestion.writtenPrefix })}
                        </Button>
                        <Button compact onPress={() => voice.answerQuestion('no')}>{tm('no')}</Button>
                    </View>
                    <Text variant="bodySmall" style={{ opacity: 0.6 }}>{tm('voiceAliasVoiceHint')}</Text>
                </Surface>
            ) : null}
            {voice.pending.length > 0 ? (
                <ScrollView style={{ maxHeight: 180 }}>
                    {voice.pending.map((it, i) => {
                        const c = checks[i];
                        return (
                            <View key={itemKey(it)} style={styles.edgeRow}>
                                <Icon source={statusIcon(c)} size={18} color={statusColor(c)} />
                                <View style={{ flex: 1 }}>
                                    <Text>{itemText(it, labels)}</Text>
                                    {c?.state === 'exists' ? (
                                        <Text variant="bodySmall" style={{ color: MUTED }}>{tm('voiceExists')}</Text>
                                    ) : c?.note ? (
                                        <Text variant="bodySmall" style={{ color: c.state === 'error' ? VOICE_RED : MUTED }}>{c.note}</Text>
                                    ) : null}
                                </View>
                                <IconButton icon="close" size={16} onPress={() => voice.removePending(i)} accessibilityLabel={tm('cancel')} />
                            </View>
                        );
                    })}
                </ScrollView>
            ) : (
                <Text variant="bodySmall" style={{ opacity: 0.6 }}>{tm('voiceHelp')}</Text>
            )}
            <View style={styles.actions}>
                <Button mode="contained" icon="check" buttonColor={OK_GREEN} onPress={voice.confirm}>
                    {voice.pending.length ? tm('voiceApply', { count: okCount }) : tm('voiceEnd')}
                </Button>
                <Button mode="outlined" textColor={VOICE_RED} onPress={voice.cancel}>{tm('cancel')}</Button>
            </View>
        </Surface>
    );
}

/** Roter Rahmen über dem ganzen Screen (lässt Berührungen durch). */
export function VoiceFrame() {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderWidth: 4, borderColor: VOICE_RED }]} />;
}

function PulsingMic() {
    const [pulse] = useState(() => new Animated.Value(1));
    useEffect(() => {
        const loop = Animated.loop(
            Animated.sequence([
                Animated.timing(pulse, { toValue: 0.35, duration: 650, useNativeDriver: true }),
                Animated.timing(pulse, { toValue: 1, duration: 650, useNativeDriver: true }),
            ]),
        );
        loop.start();
        return () => loop.stop();
    }, [pulse]);
    return (
        <Animated.View style={[styles.mic, { opacity: pulse }]}>
            <Icon source="microphone" size={26} color="#fff" />
        </Animated.View>
    );
}

function edgeCheck(r: ValidationResult | undefined): ItemCheck {
    if (!r) return { state: 'error' };
    if (!r.valid) return r.reason === 'duplicate' ? { state: 'exists' } : { state: 'error', note: edgeFailureText(r) };
    return r.redundant ? { state: 'ok', note: tm('voiceRedundant') } : { state: 'ok' };
}

const refKey = (g: GroupRef) => ('id' in g ? g.id : `new:${g.newName}`);

function itemKey(it: PendingItem): string {
    switch (it.kind) {
        case 'edge': return `e:${it.from}>${it.to}`;
        case 'member': return `m:${refKey(it.group)}:${it.suId}`;
        case 'subgroup': return `g:${refKey(it.group)}:${it.childId}`;
        case 'sameAs':
        case 'contemporary': return `${it.kind}:${it.a}:${it.b}`;
        default: return JSON.stringify(it);
    }
}

function itemText(it: PendingItem, l: Labels): string {
    const to = (op: 'add' | 'remove', target: string) => (op === 'add' ? `→  ${target}` : `⨯  ${tm('voiceFromLabel', { name: target })}`);
    switch (it.kind) {
        case 'edge': return `${l.name(it.from)}  ↓  ${l.name(it.to)}`;
        case 'sameAs': return `${l.name(it.a)}  =  ${l.name(it.b)}`;
        case 'contemporary': return `${l.name(it.a)}  ≈  ${l.name(it.b)}`;
        case 'member': return `${l.name(it.suId)}  →  ${tm('voiceGroupLabel', { name: l.group(it.group) })}`;
        case 'subgroup': return `${tm('voiceGroupLabel', { name: l.name(it.childId) })}  ⊂  ${l.group(it.group)}`;
        case 'unmember': return `${l.name(it.suId)}  ${to('remove', tm('voiceGroupLabel', { name: l.groupId(it.groupId) }))}`;
        case 'unsubgroup': return `${tm('voiceGroupLabel', { name: l.groupId(it.childId) })}  ${to('remove', l.groupId(it.groupId))}`;
        case 'period': return `${l.name(it.suId)}  ${to(it.op, tm('voicePeriodLabel', { name: l.period(it.periodId) }))}`;
        case 'gphase': return `${l.name(it.suId)}  ${to(it.op, tm('voiceGroupPhaseLabel', { name: l.phase(it.phaseId) }))}`;
        case 'type': return `${l.name(it.suId)}  ${to(it.op, it.subtype ? tm('voiceSubtypeLabel', { type: it.typeName, name: it.subtype }) : tm('voiceTypeLabel', { name: it.typeName }))}`;
    }
}

/** SU in Gruppe: schon Mitglied → besteht; in anderer Gruppe → Wechsel-Hinweis (eine SU hat höchstens eine Gruppe). */
function memberCheck(ref: GroupRef, suId: string, groups: Group[], byId: Map<string, Group>): ItemCheck {
    const target = 'id' in ref ? byId.get(ref.id) : undefined;
    if ('id' in ref && !target) return { state: 'error' };
    if (target?.members.includes(suId)) return { state: 'exists' };
    const other = groups.find(g => g.id !== target?.id && g.members.includes(suId));
    return other ? { state: 'ok', note: tm('voiceMovesFrom', { name: other.name }) } : { state: 'ok' };
}

/** Untergruppe: schon drin → besteht; Zyklus → Fehler; andere Mutter → Wechsel-Hinweis. */
function subgroupCheck(ref: GroupRef, childId: string, groups: Group[], byId: Map<string, Group>): ItemCheck {
    const parentOf = groups.find(g => (g.subgroupIds ?? []).includes(childId));
    if ('id' in ref) {
        const parent = byId.get(ref.id);
        if (!parent) return { state: 'error' };
        if ((parent.subgroupIds ?? []).includes(childId)) return { state: 'exists' };
        if (!canAddSubgroup(groups, ref.id, childId)) return { state: 'error', note: tm('voiceSubgroupCycle') };
        if (parentOf && parentOf.id !== ref.id) return { state: 'ok', note: tm('voiceMovesFrom', { name: parentOf.name }) };
        return { state: 'ok' };
    }
    return parentOf ? { state: 'ok', note: tm('voiceMovesFrom', { name: parentOf.name }) } : { state: 'ok' };
}

function statusIcon(c: ItemCheck | undefined): string {
    if (!c) return 'help-circle-outline';
    return c.state === 'ok' ? 'check-circle' : c.state === 'exists' ? 'check-all' : c.state === 'skip' ? 'minus-circle-outline' : 'close-circle';
}

function statusColor(c: ItemCheck | undefined): string {
    if (!c) return MUTED;
    return c.state === 'ok' ? OK_GREEN : c.state === 'exists' || c.state === 'skip' ? MUTED : VOICE_RED;
}

function commandColor(c: VoiceCommand): string {
    return c.kind === 'error' ? VOICE_RED : OK_GREEN;
}

function commandText(c: VoiceCommand, name: (id: string) => string, asking: boolean): string {
    switch (c.kind) {
        case 'navigate':
            return tm('voiceCmdNavigate', { name: name(c.suId) });
        case 'chain':
            return tm('voiceCmdChain', { count: c.edges.length });
        case 'pairs':
            return tm(c.pairKind === 'sameAs' ? 'voiceCmdSameAs' : 'voiceCmdContemporary', { name: name(c.subject), count: c.others.length });
        case 'group':
            if (c.target.kind === 'unknown') return asking ? tm('voiceCmdAsking') : tm('voiceErrUnknownGroup', { name: c.target.spoken });
            if (c.op === 'remove') return tm('voiceCmdRemove', { count: c.items.length, name: c.target.kind === 'existing' ? name(c.target.groupId) : '' });
            return tm(c.target.kind === 'new' ? 'voiceCmdNewGroup' : 'voiceCmdGroup', {
                count: c.items.length,
                name: c.target.kind === 'new' ? c.target.name : name(c.target.groupId),
            });
        case 'assign':
            if (!c.target) return tm(c.category === 'subtype' ? 'voiceErrUnknownSubtype' : 'voiceErrUnknownTarget', { name: c.spoken });
            return tm(c.op === 'add' ? 'voiceCmdAssign' : 'voiceCmdRemove', { count: c.suIds.length, name: c.target.name });
        case 'stop':
            return tm('voiceCmdStop');
        case 'cancel':
            return tm('voiceCmdCancel');
        case 'empty':
            return '';
        case 'error':
            switch (c.reason) {
                case 'unknown-names': return tm('voiceErrUnknown', { words: c.words.join(', ') });
                case 'missing-sus': return tm('voiceErrMissingSus', { words: c.words.join(', ') });
                case 'ambiguous': return tm('voiceErrAmbiguous', { words: c.words.join(', ') });
                case 'no-relation': return tm('voiceErrNoRelation');
                case 'empty-level': return tm('voiceErrEmptyLevel');
                case 'no-current': return tm('voiceErrNoCurrent');
                case 'mixed': return tm('voiceErrMixed');
                case 'one-subject': return tm('voiceErrOneSubject');
                case 'group-exists': return tm('voiceErrGroupExists', { name: c.words.join(' ') });
                case 'no-new': return tm('voiceErrNoNew');
                case 'only-sus': return tm('voiceErrOnlySus');
                case 'ambiguous-target': return tm('voiceErrAmbiguousTarget', { name: c.words.join(' ') });
            }
    }
    return '';
}

const styles = StyleSheet.create({
    panel: { margin: 8, padding: 12, borderRadius: 12, gap: 8, borderWidth: 2, borderColor: VOICE_RED, backgroundColor: '#fff5f5' },
    head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    mic: { width: 44, height: 44, borderRadius: 22, backgroundColor: VOICE_RED, alignItems: 'center', justifyContent: 'center' },
    edgeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    question: { padding: 10, borderRadius: 10, gap: 6, borderWidth: 1, borderColor: '#e6a700', backgroundColor: '#fff8e1' },
    actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
});
