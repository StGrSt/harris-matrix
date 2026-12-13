import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Divider, FAB, IconButton, SegmentedButtons } from 'react-native-paper';

import { getLocale } from '@hma/i18n';

import { SU_TYPE_SHAPE_OPTIONS, shapeLabel } from '@hma/state/config/suTypeShapes';
import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import { addSuSubtype, addSuType, removeSuSubtype, removeSuType, selectAllSuTypes, setSuTypeColor, setSuTypeShape } from '@hma/state/slices/suTypeSlice';
import { renameSuSubtypeEverywhere, renameSuTypeEverywhere } from '@hma/state/thunks/suTypeThunks';
import type { SuSubtypeDef, SuTypeDef, SuTypeShape } from '@hma/state/types/domain';
import { ConfirmDialog, TextDialog } from '../components/Dialogs';
import { ChoicePicker } from '../components/Pickers';
import { tm, tw } from '../core/i18n';
import { notify } from '../core/notify';
import { selectSuIndex } from '../relations/suIndex';
import { ColorPicker, EmptyHint, StructureRow } from './common';

type Dialog =
    | { kind: 'new' }
    | { kind: 'rename'; def: SuTypeDef }
    | { kind: 'shape'; def: SuTypeDef }
    | { kind: 'color'; def: SuTypeDef }
    | { kind: 'delete'; def: SuTypeDef }
    | { kind: 'newSub'; def: SuTypeDef }
    | { kind: 'renameSub'; def: SuTypeDef; sub: SuSubtypeDef }
    | { kind: 'deleteSub'; def: SuTypeDef; sub: SuSubtypeDef }
    | null;

type SortKey = 'name' | 'count';
/** Sortierung bleibt beim Tab-Wechsel erhalten (Modul-Zustand, nicht gespeichert). */
let lastSort: { key: SortKey; desc: boolean } = { key: 'name', desc: false };

const SHAPE_CHOICES = SU_TYPE_SHAPE_OPTIONS.map(o => ({ id: o.value, label: shapeLabel(o.value) }));

/**
 * Typen (Tab): SU-Typen mit Form/Farbe und Untertypen wie das Typen-Menü der
 * Web-App. Umbenennen zieht die SUs mit (`renameSuTypeEverywhere`), Löschen
 * lässt den Namen an den SUs als freien Typ stehen (wie im Web).
 */
export function TypesTab() {
    const dispatch = useAppDispatch();
    const defs = useAppSelector(selectAllSuTypes);
    const { sorted: sus } = useAppSelector(selectSuIndex);
    const [dialog, setDialog] = useState<Dialog>(null);
    const [expanded, setExpanded] = useState<string | null>(null);
    // Sortierung (2026-11-14) nach Mitgliederzahl oder alphabetisch: Typen UND Subtypen.
    const [sort, setSortState] = useState(lastSort);
    const setSort = (next: { key: SortKey; desc: boolean }) => {
        lastSort = next;
        setSortState(next);
    };

    const usage = useMemo(() => {
        const m = new Map<string, number>();
        for (const s of sus) {
            const key = `${(s.type ?? '').toLowerCase()}|${(s.subtype ?? '').toLowerCase()}`;
            m.set(key, (m.get(key) ?? 0) + 1);
            const t = `${(s.type ?? '').toLowerCase()}|`;
            if (s.subtype) m.set(t, (m.get(t) ?? 0) + 1);
        }
        return m;
    }, [sus]);
    const typeCount = (d: SuTypeDef) => usage.get(`${d.name.toLowerCase()}|`) ?? 0;
    const subCount = (d: SuTypeDef, s: SuSubtypeDef) => usage.get(`${d.name.toLowerCase()}|${s.name.toLowerCase()}`) ?? 0;
    const countText = (n: number) => (n === 0 ? tm('typeUnused') : tm('typeInUse', { count: n }));
    const byName = (a: string, b: string) => a.localeCompare(b, getLocale(), { numeric: true, sensitivity: 'base' });
    const order = <T,>(list: T[], nameOf: (x: T) => string, countOf: (x: T) => number): T[] => {
        const dir = sort.desc ? -1 : 1;
        return [...list].sort((a, b) =>
            sort.key === 'count'
                ? dir * (countOf(a) - countOf(b)) || byName(nameOf(a), nameOf(b))
                : dir * byName(nameOf(a), nameOf(b)),
        );
    };
    const sortedDefs = order(defs, d => d.name, typeCount);
    const nameTaken = (name: string, except?: string) => (defs.some(d => d.id !== except && d.name.toLowerCase() === name.toLowerCase()) ? tm('typeNameTaken') : null);

    return (
        <View style={{ flex: 1 }}>
            {defs.length > 1 || defs.some(d => (d.subtypes?.length ?? 0) > 1) ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingTop: 8 }}>
                    <SegmentedButtons
                        style={{ flex: 1 }}
                        value={sort.key}
                        onValueChange={v => setSort({ key: v as SortKey, desc: v === 'count' })}
                        buttons={[
                            { value: 'name', label: tm('sortName'), icon: 'sort-alphabetical-variant' },
                            { value: 'count', label: tm('sortCount'), icon: 'sort-numeric-variant' },
                        ]}
                    />
                    <IconButton
                        icon={sort.desc ? 'sort-descending' : 'sort-ascending'}
                        onPress={() => setSort({ ...sort, desc: !sort.desc })}
                        accessibilityLabel={sort.desc ? tm('sortDesc') : tm('sortAsc')}
                    />
                </View>
            ) : null}
            <ScrollView contentContainerStyle={{ paddingBottom: 96 }}>
                {defs.length === 0 ? <EmptyHint text={tw('common:none')} /> : null}
                {sortedDefs.map(d => (
                    <View key={d.id}>
                        <StructureRow
                            title={d.name}
                            description={`${shapeLabel(d.shape)} · ${countText(typeCount(d))}${d.subtypes?.length ? ` · ${d.subtypes.length} ${tm('subtypes')}` : ''}`}
                            color={d.color}
                            expanded={expanded === d.id}
                            onToggle={d.subtypes?.length ? () => setExpanded(expanded === d.id ? null : d.id) : undefined}
                            actions={[
                                { label: tm('rename'), icon: 'pencil-outline', onPress: () => setDialog({ kind: 'rename', def: d }) },
                                { label: tm('shape'), icon: 'shape-outline', onPress: () => setDialog({ kind: 'shape', def: d }) },
                                { label: tm('color'), icon: 'palette-outline', onPress: () => setDialog({ kind: 'color', def: d }) },
                                { label: tm('newSubtype'), icon: 'plus', onPress: () => setDialog({ kind: 'newSub', def: d }) },
                                { label: tm('delete'), icon: 'delete-outline', onPress: () => setDialog({ kind: 'delete', def: d }), destructive: true },
                            ]}
                        >
                            {order(d.subtypes ?? [], s => s.name, s => subCount(d, s)).map(s => (
                                <StructureRow
                                    key={s.id}
                                    title={s.name}
                                    description={`${s.shape ? `${shapeLabel(s.shape)} · ` : ''}${countText(subCount(d, s))}`}
                                    color={s.color ?? d.color}
                                    actions={[
                                        { label: tm('rename'), icon: 'pencil-outline', onPress: () => setDialog({ kind: 'renameSub', def: d, sub: s }) },
                                        { label: tm('delete'), icon: 'delete-outline', onPress: () => setDialog({ kind: 'deleteSub', def: d, sub: s }), destructive: true },
                                    ]}
                                />
                            ))}
                        </StructureRow>
                        <Divider />
                    </View>
                ))}
            </ScrollView>
            <FAB icon="plus" label={tm('newType')} style={{ position: 'absolute', right: 16, bottom: 16 }} onPress={() => setDialog({ kind: 'new' })} />

            {dialog?.kind === 'new' ? (
                <TextDialog visible title={tm('newType')} validate={n => nameTaken(n)} onDismiss={() => setDialog(null)} onSubmit={name => { dispatch(addSuType({ name, shape: 'RECT' })); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'rename' ? (
                <TextDialog
                    visible
                    title={tm('rename')}
                    initial={dialog.def.name}
                    validate={n => nameTaken(n, dialog.def.id)}
                    onDismiss={() => setDialog(null)}
                    onSubmit={name => {
                        const r = dispatch(renameSuTypeEverywhere(dialog.def.id, name));
                        if (!r.ok) notify(tm('notPossible'), tm('typeNameTaken'), 'error');
                        setDialog(null);
                    }}
                />
            ) : null}
            {dialog?.kind === 'shape' ? (
                <ChoicePicker visible title={tm('pickShape')} choices={SHAPE_CHOICES} onDismiss={() => setDialog(null)} onPick={shape => { dispatch(setSuTypeShape({ id: dialog.def.id, shape: shape as SuTypeShape })); setDialog(null); }} />
            ) : null}
            <ColorPicker visible={dialog?.kind === 'color'} onDismiss={() => setDialog(null)} onPick={hex => { if (dialog?.kind === 'color') dispatch(setSuTypeColor({ id: dialog.def.id, color: hex })); setDialog(null); }} />
            {dialog?.kind === 'delete' ? (
                <ConfirmDialog visible destructive title={tm('confirmDelete')} text={tm('deleteTypeText', { name: dialog.def.name, count: typeCount(dialog.def) })} onDismiss={() => setDialog(null)} onConfirm={() => { dispatch(removeSuType(dialog.def.id)); setDialog(null); }} />
            ) : null}
            {dialog?.kind === 'newSub' ? (
                <TextDialog
                    visible
                    title={`${tm('newSubtype')} · ${dialog.def.name}`}
                    validate={n => ((dialog.def.subtypes ?? []).some(s => s.name.toLowerCase() === n.toLowerCase()) ? tm('typeNameTaken') : null)}
                    onDismiss={() => setDialog(null)}
                    onSubmit={name => { dispatch(addSuSubtype({ typeId: dialog.def.id, name })); setExpanded(dialog.def.id); setDialog(null); }}
                />
            ) : null}
            {dialog?.kind === 'renameSub' ? (
                <TextDialog
                    visible
                    title={tm('rename')}
                    initial={dialog.sub.name}
                    validate={n => ((dialog.def.subtypes ?? []).some(s => s.id !== dialog.sub.id && s.name.toLowerCase() === n.toLowerCase()) ? tm('typeNameTaken') : null)}
                    onDismiss={() => setDialog(null)}
                    onSubmit={name => {
                        const r = dispatch(renameSuSubtypeEverywhere(dialog.def.id, dialog.sub.id, name));
                        if (!r.ok) notify(tm('notPossible'), tm('typeNameTaken'), 'error');
                        setDialog(null);
                    }}
                />
            ) : null}
            {dialog?.kind === 'deleteSub' ? (
                <ConfirmDialog visible destructive title={tm('confirmDelete')} text={tm('deleteTypeText', { name: dialog.sub.name, count: subCount(dialog.def, dialog.sub) })} onDismiss={() => setDialog(null)} onConfirm={() => { dispatch(removeSuSubtype({ typeId: dialog.def.id, subtypeId: dialog.sub.id })); setDialog(null); }} />
            ) : null}
        </View>
    );
}
