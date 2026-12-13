import { memo, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Chip, Divider, IconButton, Text, TextInput } from 'react-native-paper';
import { TagChip } from '../components/TagChip';

import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import { useEdgeValidation } from '@hma/state/hooks/useEdgeValidation';
import { removeContemporaryMember } from '@hma/state/slices/contemporarySlice';
import { removeEdge } from '@hma/state/slices/graphSlice';
import { removeMember, selectAllGroups } from '@hma/state/slices/groupSlice';
import { selectPeriodChronology } from '@hma/state/slices/periodSlice';
import { removeSameAsMember } from '@hma/state/slices/sameAsSlice';
import { nodeFillHex, readableTextColor } from '@hma/state/config/groupColors';
import { resolveSuStyle, selectAllSuTypes } from '@hma/state/slices/suTypeSlice';
import { selectAttributeDefs, selectSuAttributeValues } from '@hma/state/slices/attributeSlice';
import { setSuAttributeForClass } from '@hma/state/thunks/attributeThunks';
import { assignSuSubtype, setSuTypeForClass } from '@hma/state/thunks/suTypeThunks';
import { safeAddContemporaryPair } from '@hma/state/thunks/contemporaryThunks';
import { safeAddGroupMembers } from '@hma/state/thunks/groupThunks';
import { safeAddPeriodMember, safeRemovePeriodMember } from '@hma/state/thunks/periodThunks';
import { addEdgeIfValid } from '@hma/state/thunks/relationThunks';
import { safeAddSameAsPair } from '@hma/state/thunks/sameAsThunks';
import type { AttributeDef, AttributeValue, ID } from '@hma/state/types/domain';
import { tm, tw } from '../core/i18n';
import { notify } from '../core/notify';
import { CHIP } from '../core/theme';
import { ChoicePicker, SuPicker, type Choice } from '../components/Pickers';
import type { SuTone } from '../components/SuGrid';
import { contemporaryFailureText, edgeFailureText, periodAssignFailureText, periodRemoveFailureText, sameAsFailureText } from './messages';
import { selectSuIndex } from './suIndex';
import { useSuDetail, type RelationItem } from './useSuDetail';

type Picker = 'younger' | 'older' | 'sameAs' | 'contemporary' | 'period' | 'group' | 'type' | `attr:${string}` | null;

interface Props {
    suId: ID;
    /** Zu einer anderen SU springen (Tablet: Auswahl wechseln, Telefon: neuer Screen). */
    onOpenSu: (id: ID) => void;
}

/**
 * Das SU-Detail — Gegenstück zum SU-Panel des Relationen-Screens der Web-App
 * (gleiche Thunks, gleiche Prüfungen). `memo`: im Pager sind mehrere Details
 * gemountet, ein Render des Screens soll sie nicht alle mitziehen. Die Picker-
 * Dialoge werden erst gemountet, wenn sie offen sind (je Seite drei Portale
 * weniger beim Wischen).
 */
export const SuDetail = memo(function SuDetail({ suId, onOpenSu }: Props) {
    const dispatch = useAppDispatch();
    const data = useSuDetail(suId);
    const { sorted: sus } = useAppSelector(selectSuIndex);
    const groups = useAppSelector(selectAllGroups);
    const chrono = useAppSelector(selectPeriodChronology);
    const typeDefs = useAppSelector(selectAllSuTypes);
    const attrDefs = useAppSelector(selectAttributeDefs);
    const attrValues = useAppSelector(useMemo(() => selectSuAttributeValues(suId), [suId]));
    const [picker, setPicker] = useState<Picker>(null);
    const { classifyCandidates } = useEdgeValidation();

    /**
     * Farb-Validierung im Älter/Jünger-Raster wie in der Web-App
     * (2026-11-02): schon verknüpft blau (Tippen löst), Kreis/Gruppenphase rot,
     * redundant gelb. Zwei Breitensuchen je Öffnen, nur wenn der Picker offen ist.
     */
    const edgeTones = useMemo<Map<ID, { tone: SuTone; edgeId?: ID }> | null>(() => {
        if (!data || (picker !== 'younger' && picker !== 'older')) return null;
        const unit = new Set(data.unitIds);
        const related = picker === 'younger' ? data.younger : data.older;
        const out = new Map<ID, { tone: SuTone; edgeId?: ID }>();
        for (const r of related) for (const l of r.links) out.set(l.otherId, { tone: 'related', edgeId: l.edgeId });
        const candidates = sus.filter(s => !unit.has(s.id) && !out.has(s.id)).map(s => s.id);
        const status = classifyCandidates(suId, picker === 'younger' ? 'incoming' : 'outgoing', candidates);
        for (const [id, st] of status) {
            if (st === 'cycle' || st === 'group-phase') out.set(id, { tone: 'blocked' });
            else if (st === 'redundant') out.set(id, { tone: 'redundant' });
            else if (st === 'duplicate') out.set(id, { tone: 'related' });
        }
        return out;
    }, [data, picker, sus, suId, classifyCandidates]);

    const periodChoices = useMemo<Choice[]>(() => {
        if (!data) return [];
        return chrono.flat.map(n => ({ id: n.id, label: data.periodPathOf(n.id).split(' › ').pop() ?? n.id, depth: n.depth, disabled: chrono.undated.has(n.id) }));
    }, [chrono, data]);
    const groupChoices = useMemo<Choice[]>(() => groups.map(g => ({ id: g.id, label: g.fullName ?? g.name, description: g.description })), [groups]);
    /** Typ-Auswahl: Typen (Tiefe 0) mit Untertypen (Tiefe 1); „kein Typ“ zuoberst. Ids tragen die Namen — `SU.type` referenziert den Namen. */
    const typeChoices = useMemo<Choice[]>(() => [
        { id: 'none', label: tm('noType') },
        ...typeDefs.flatMap(d => [
            { id: `t:${d.name}`, label: d.name },
            ...(d.subtypes ?? []).map(sub => ({ id: `s:${d.name}:${sub.name}`, label: sub.name, depth: 1 })),
        ]),
    ], [typeDefs]);

    if (!data) return <Text style={{ padding: 16, opacity: 0.6 }}>{tm('noSelection')}</Text>;
    const { su, byId, unitIds } = data;
    const unitSet = new Set(unitIds);
    const nameOf = (id: ID) => byId.get(id)?.name ?? id;
    const names = (ids: ID[]) => ids.map(nameOf).join(', ');

    // ── Aktionen (alle über die gemeinsamen Thunks; Prüfung + Kaskaden dort) ──
    const addEdge = (from: ID, to: ID) => {
        const { result } = dispatch(addEdgeIfValid(from, to));
        if (!result.valid) notify(tm('notAdded'), edgeFailureText(result), 'error');
        else if (result.redundant) notify(tw('relations:notify.redundantTitle'), tw('relations:notify.redundantMessage', { path: names(result.redundancyPath ?? []) }), 'warning');
    };
    const addSameAs = (other: ID) => {
        const r = dispatch(safeAddSameAsPair(suId, other));
        if (!r.valid) notify(tm('notAdded'), sameAsFailureText(r, byId), 'error');
    };
    const addContemporary = (other: ID) => {
        const r = dispatch(safeAddContemporaryPair(suId, other));
        if (!r.valid) notify(tw('relations:notify.contemporaryFailedTitle'), contemporaryFailureText(r, byId), 'error');
        else if (r.propagate) notify(tw('relations:notify.periodTakenOverTitle'), tw('relations:notify.contemporaryPropagated', { list: names(r.propagate.suIds) }), 'info');
    };
    const assignPeriod = (periodId: ID) => {
        const r = dispatch(safeAddPeriodMember(periodId, suId));
        if (!r.valid) notify(tw('relations:notify.periodFailedTitle'), periodAssignFailureText(r, byId), 'error');
        else if (r.propagated?.length) notify(tm('dating'), tm('propagated', { list: names(r.propagated) }), 'info');
    };
    const removePeriod = (periodId: ID) => {
        const r = dispatch(safeRemovePeriodMember(periodId, suId));
        if (!r.valid) notify(tw('relations:notify.periodRemoveFailedTitle'), periodRemoveFailureText(r), 'error');
        else if (r.propagated?.length) notify(tw('relations:notify.periodRemovedTitle'), tw('relations:notify.periodPartnersRemoved', { list: names(r.propagated) }), 'info');
    };
    const addGroup = (groupId: ID) => {
        const cascaded = dispatch(safeAddGroupMembers(groupId, [suId]));
        if (cascaded.length) notify(tm('groups'), tm('cascaded', { list: names(cascaded) }), 'info');
    };
    const pickType = (choice: string) => {
        if (choice === 'none') dispatch(setSuTypeForClass(unitIds, undefined, undefined));
        else if (choice.startsWith('t:')) dispatch(setSuTypeForClass(unitIds, choice.slice(2), undefined));
        else {
            const [, typeName, subName] = choice.split(':');
            dispatch(assignSuSubtype(unitIds, typeName, subName));
        }
    };
    const setAttr = (def: AttributeDef, value: AttributeValue | undefined) => dispatch(setSuAttributeForClass(suId, def.id, value));

    const relationChips = (items: RelationItem[]) =>
        items.map(it => (
            <TagChip
                key={it.edgeId}
                label={it.label}
                onPress={() => onOpenSu(it.otherId)}
                onClose={() => { for (const l of it.links) dispatch(removeEdge(l.edgeId)); }}
                color={it.redundant ? CHIP.redundant : undefined}
                dashed={it.redundant}
                textColor={it.redundant ? '#8a6500' : undefined}
            />
        ));

    return (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
            <SuTitle label={data.unitLabel} style={resolveSuStyle(typeDefs, su.type, su.subtype)} />
            <View style={{ flexDirection: 'row', justifyContent: 'center', marginTop: 8 }}>
                <Chip mode="outlined" icon="shape-outline" compact onPress={() => setPicker('type')}>
                    {su.type ? `${su.type}${su.subtype ? ` · ${su.subtype}` : ''}` : tm('noType')}
                </Chip>
            </View>

            <Section title={tm('younger')} onAdd={() => setPicker('younger')}>{relationChips(data.younger)}</Section>
            <Section title={tm('older')} onAdd={() => setPicker('older')}>{relationChips(data.older)}</Section>

            <Section title={tm('sameAs')} onAdd={() => setPicker('sameAs')}>
                {data.sameAsMembers.map(m => (
                    <TagChip key={m.id} label={m.name} icon="equal" color={CHIP.sameAs} onPress={() => onOpenSu(m.id)} onClose={() => dispatch(removeSameAsMember(m.id))} />
                ))}
            </Section>

            <Section title={tm('contemporary')} onAdd={() => setPicker('contemporary')}>
                {data.contemporaryMembers.map(m => (
                    <TagChip key={m.id} label={m.name} icon="approximately-equal" color={CHIP.contemporary} onPress={() => onOpenSu(m.id)} onClose={() => dispatch(removeContemporaryMember(m.id))} />
                ))}
            </Section>

            <Section
                title={tm('dating')}
                onAdd={data.period ? () => notify(tm('dating'), tm('periodReplaceHint'), 'info') : () => setPicker('period')}
            >
                {data.period ? (
                    <TagChip label={data.periodPath} icon="calendar-range" color={data.period.color || CHIP.period} onClose={() => removePeriod(data.period!.id)} />
                ) : (
                    <Text style={{ opacity: 0.6 }}>{tm('unassigned')}</Text>
                )}
            </Section>

            <Section title={tm('groups')} onAdd={() => setPicker('group')}>
                {data.groups.map(g => (
                    <TagChip
                        key={g.id}
                        label={g.fullName ?? g.name}
                        icon="select-group"
                        color={g.color || CHIP.group}
                        onClose={g.members.includes(su.id) ? () => dispatch(removeMember({ groupId: g.id, suId: su.id })) : undefined}
                    />
                ))}
            </Section>

            {attrDefs.length > 0 ? (
                <View style={{ marginTop: 16 }}>
                    <Divider />
                    <Text variant="labelLarge" style={{ marginTop: 6 }}>{tm('attributes')}</Text>
                    {attrDefs.map(def => (
                        <AttributeField key={def.id} def={def} value={attrValues[def.id]} onChange={v => setAttr(def, v)} onPickEnum={() => setPicker(`attr:${def.id}`)} />
                    ))}
                </View>
            ) : null}

            {picker === 'type' && (
            <ChoicePicker
                visible
                title={tm('pickType')}
                choices={typeChoices}
                onDismiss={() => setPicker(null)}
                onPick={id => {
                    setPicker(null);
                    pickType(id);
                }}
            />
            )}
            {picker?.startsWith('attr:') && (() => {
                const def = attrDefs.find(d => `attr:${d.id}` === picker);
                if (!def) return null;
                return (
                    <ChoicePicker
                        visible
                        title={def.name}
                        choices={[{ id: '\u0000', label: tm('clearValue') }, ...(def.options ?? []).map(o => ({ id: o, label: o }))]}
                        onDismiss={() => setPicker(null)}
                        onPick={id => {
                            setPicker(null);
                            setAttr(def, id === '\u0000' ? undefined : id);
                        }}
                    />
                );
            })()}
            {(picker === 'younger' || picker === 'older' || picker === 'sameAs' || picker === 'contemporary') && (
            <SuPicker
                visible
                title={tm('pickSu')}
                sus={sus}
                exclude={unitSet}
                toneOf={edgeTones ? id => edgeTones.get(id)?.tone : undefined}
                onDismiss={() => setPicker(null)}
                onPick={id => {
                    const kind = picker;
                    setPicker(null);
                    const hit = edgeTones?.get(id);
                    // Schon verknüpft: Tippen löst die Relation (Toggle wie der Web-Picker).
                    if (hit?.tone === 'related' && hit.edgeId) dispatch(removeEdge(hit.edgeId));
                    else if (kind === 'younger') addEdge(id, suId);
                    else if (kind === 'older') addEdge(suId, id);
                    else if (kind === 'sameAs') addSameAs(id);
                    else if (kind === 'contemporary') addContemporary(id);
                }}
            />
            )}
            {picker === 'period' && (
            <ChoicePicker
                visible
                title={tm('pickPeriod')}
                choices={periodChoices}
                onDismiss={() => setPicker(null)}
                onPick={id => {
                    setPicker(null);
                    assignPeriod(id);
                }}
            />
            )}
            {picker === 'group' && (
            <ChoicePicker
                visible
                title={tm('pickGroup')}
                choices={groupChoices}
                onDismiss={() => setPicker(null)}
                onPick={id => {
                    setPicker(null);
                    addGroup(id);
                }}
            />
            )}
        </ScrollView>
    );
});

/**
 * SU-Titel wie im SU-Panel der Web-App (`TypeStyledSuTitle`, 2026-11-02):
 * mittig, größer, fett, in einem Kasten in der
 * Typ-Farbe (Schrift nach Kontrast); Ellipse/Pille rund, sonst eckig gerundet.
 */
function SuTitle({ label, style }: { label: string; style: { shape: string; color?: string } }) {
    const fill = nodeFillHex(style.color);
    const round = style.shape === 'ELLIPSE' || style.shape === 'PILL' || style.shape === 'LENS';
    return (
        <View style={{ alignItems: 'center' }}>
            <View
                style={{
                    minWidth: 120,
                    maxWidth: '100%',
                    paddingHorizontal: 22,
                    paddingVertical: 8,
                    borderRadius: round ? 999 : 10,
                    borderWidth: 1.5,
                    borderColor: '#c9d0d8',
                    backgroundColor: fill ?? '#ffffff',
                }}
            >
                <Text variant="headlineMedium" numberOfLines={1} adjustsFontSizeToFit style={{ textAlign: 'center', fontWeight: '700', color: fill ? readableTextColor(fill) : '#212529' }}>
                    {label}
                </Text>
            </View>
        </View>
    );
}

/** Ein Attribut-Wert: Ja/Nein als Chips, Auswahl über Dialog, Text/Zahl als Feld (Übernahme beim Verlassen). */
function AttributeField({ def, value, onChange, onPickEnum }: { def: AttributeDef; value: AttributeValue | undefined; onChange: (v: AttributeValue | undefined) => void; onPickEnum: () => void }) {
    const [draft, setDraft] = useState<string | null>(null);
    const [bad, setBad] = useState(false);
    const commit = () => {
        if (draft === null) return;
        const t = draft.trim();
        if (def.type === 'number') {
            const n = t === '' ? undefined : Number(t.replace(',', '.'));
            if (n !== undefined && !Number.isFinite(n)) {
                setBad(true);
                return;
            }
            onChange(n);
        } else onChange(t || undefined);
        setBad(false);
        setDraft(null);
    };
    if (def.type === 'boolean') {
        return (
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6, gap: 6 }}>
                <Text style={{ flex: 1 }}>{def.name}</Text>
                <Chip compact selected={value === true} showSelectedOverlay onPress={() => onChange(value === true ? undefined : true)}>{tm('yes')}</Chip>
                <Chip compact selected={value === false} showSelectedOverlay onPress={() => onChange(value === false ? undefined : false)}>{tm('no')}</Chip>
            </View>
        );
    }
    if (def.type === 'enum') {
        return (
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6 }}>
                <Text style={{ flex: 1 }}>{def.name}</Text>
                <Chip compact mode="outlined" icon="menu-down" onPress={onPickEnum}>{value === undefined ? '—' : String(value)}</Chip>
            </View>
        );
    }
    return (
        <TextInput
            mode="outlined"
            dense
            label={def.name}
            error={bad}
            keyboardType={def.type === 'number' ? 'numeric' : 'default'}
            value={draft ?? (value === undefined ? '' : String(value))}
            onChangeText={setDraft}
            onBlur={commit}
            onSubmitEditing={commit}
            style={{ marginTop: 6 }}
        />
    );
}

function Section({ title, onAdd, children }: { title: string; onAdd: () => void; children: React.ReactNode }) {
    const empty = Array.isArray(children) ? children.length === 0 : !children;
    return (
        <View style={{ marginTop: 16 }}>
            <Divider />
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6 }}>
                <Text variant="labelLarge" style={{ flex: 1 }}>{title}</Text>
                <IconButton icon="plus" size={20} onPress={onAdd} accessibilityLabel={tm('add')} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {empty ? <Text style={{ opacity: 0.6 }}>{tm('none')}</Text> : children}
            </View>
        </View>
    );
}
