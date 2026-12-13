import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Divider, FAB, IconButton, Text } from 'react-native-paper';
import { TagChip } from '../components/TagChip';

import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import { removeContemporaryMember, selectContemporaryPairs } from '@hma/state/slices/contemporarySlice';
import { removeSameAsMember, selectSameAsPairs } from '@hma/state/slices/sameAsSlice';
import { safeAddContemporaryPair } from '@hma/state/thunks/contemporaryThunks';
import { safeAddSameAsPair } from '@hma/state/thunks/sameAsThunks';
import type { ID, SU } from '@hma/state/types/domain';
import { buildSameAsRep, sameAsClassMembers } from '@hma/state/utils/sameAs';
import { SuPicker } from '../components/Pickers';
import { tm, tw } from '../core/i18n';
import { notify } from '../core/notify';
import { CHIP } from '../core/theme';
import { contemporaryFailureText, sameAsFailureText } from '../relations/messages';
import { bySuName, selectSuIndex } from '../relations/suIndex';
import { EmptyHint } from './common';

/**
 * Gleichsetzungen / Zeitgleichheiten (Tab): Klassen als Chip-Zeilen (× löst
 * ein Mitglied, „+“ an der Zeile nimmt eine SU dazu, FAB = neues Paar in
 * zwei Schritten). Prüfung durch `safeAddSameAsPair` bzw.
 * `safeAddContemporaryPair` — dieselben Regeln wie im SU-Detail.
 */
export function ClassesTab({ kind }: { kind: 'sameAs' | 'contemporary' }) {
    const dispatch = useAppDispatch();
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);
    const { sorted, byId } = useAppSelector(selectSuIndex);
    const [picker, setPicker] = useState<{ step: 'first' } | { step: 'second'; first: ID } | { step: 'join'; anchor: ID; exclude: Set<ID> } | null>(null);

    const classes = useMemo(() => {
        const pairs = kind === 'sameAs' ? sameAsPairs : contemporaryPairs;
        const rep = buildSameAsRep(pairs);
        const members = sameAsClassMembers(rep);
        const out: SU[][] = [];
        for (const ids of members.values()) {
            const sus = ids.map(id => byId.get(id)).filter((s): s is SU => !!s).sort(bySuName);
            if (sus.length >= 2) out.push(sus);
        }
        return out.sort((a, b) => bySuName(a[0], b[0]));
    }, [kind, sameAsPairs, contemporaryPairs, byId]);

    const names = (ids: ID[]) => ids.map(id => byId.get(id)?.name ?? id).join(', ');
    const add = (a: ID, b: ID) => {
        if (kind === 'sameAs') {
            const r = dispatch(safeAddSameAsPair(a, b));
            if (!r.valid) notify(tm('notAdded'), sameAsFailureText(r, byId), 'error');
        } else {
            const r = dispatch(safeAddContemporaryPair(a, b));
            if (!r.valid) notify(tw('relations:notify.contemporaryFailedTitle'), contemporaryFailureText(r, byId), 'error');
            else if (r.propagate) notify(tw('relations:notify.periodTakenOverTitle'), tw('relations:notify.contemporaryPropagated', { list: names(r.propagate.suIds) }), 'info');
        }
    };
    const remove = (id: ID) => dispatch(kind === 'sameAs' ? removeSameAsMember(id) : removeContemporaryMember(id));
    const color = kind === 'sameAs' ? CHIP.sameAs : CHIP.contemporary;
    const icon = kind === 'sameAs' ? ('equal' as const) : ('approximately-equal' as const);

    return (
        <View style={{ flex: 1 }}>
            <ScrollView contentContainerStyle={{ paddingBottom: 96 }}>
                {classes.length === 0 ? <EmptyHint text={tm('noClasses')} /> : null}
                {classes.map(cls => (
                    <View key={cls[0].id}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8 }}>
                            <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                                {cls.map((s, i) => (
                                    <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                        {i > 0 ? <Text style={{ opacity: 0.6 }}>{kind === 'sameAs' ? '=' : '≈'}</Text> : null}
                                        <TagChip label={s.name} icon={icon} color={color} onClose={() => remove(s.id)} />
                                    </View>
                                ))}
                            </View>
                            <IconButton icon="plus" size={20} accessibilityLabel={tm('addToClass')} onPress={() => setPicker({ step: 'join', anchor: cls[0].id, exclude: new Set(cls.map(s => s.id)) })} />
                        </View>
                        <Divider />
                    </View>
                ))}
            </ScrollView>
            <FAB icon="plus" label={tm('newPair')} style={{ position: 'absolute', right: 16, bottom: 16 }} onPress={() => setPicker({ step: 'first' })} />
            {picker ? (
                <SuPicker
                    visible
                    title={picker.step === 'first' ? tm('pickFirst') : picker.step === 'second' ? `${tm('pickSecond')} · ${byId.get(picker.first)?.name ?? ''}` : tm('addToClass')}
                    sus={sorted}
                    exclude={picker.step === 'join' ? picker.exclude : picker.step === 'second' ? new Set([picker.first]) : new Set()}
                    onDismiss={() => setPicker(null)}
                    onPick={id => {
                        if (picker.step === 'first') {
                            setPicker({ step: 'second', first: id });
                            return;
                        }
                        add(picker.step === 'second' ? picker.first : picker.anchor, id);
                        setPicker(null);
                    }}
                />
            ) : null}
        </View>
    );
}
