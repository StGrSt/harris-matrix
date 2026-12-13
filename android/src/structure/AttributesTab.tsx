import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, Dialog, Divider, FAB, HelperText, Portal, SegmentedButtons, TextInput } from 'react-native-paper';

import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import { addAttributeDef, moveAttributeDef, removeAttributeDef, selectAttributeDefs, selectAttributeValues, updateAttributeDef } from '@hma/state/slices/attributeSlice';
import { ATTRIBUTE_LIMITS, type AttributeDef, type AttributeValueType } from '@hma/state/types/domain';
import { ConfirmDialog } from '../components/Dialogs';
import { tm, tw } from '../core/i18n';
import { EmptyHint, StructureRow } from './common';

type DialogState = { kind: 'edit'; def: AttributeDef | null } | { kind: 'delete'; def: AttributeDef } | null;

export const ATTR_TYPES: { value: AttributeValueType; label: () => string }[] = [
    { value: 'boolean', label: () => tm('attrBoolean') },
    { value: 'string', label: () => tm('attrString') },
    { value: 'number', label: () => tm('attrNumber') },
    { value: 'enum', label: () => tm('attrEnum') },
];
export const attrTypeLabel = (t: AttributeValueType) => ATTR_TYPES.find(x => x.value === t)?.label() ?? t;

/**
 * Attribute (Tab): freie Attribut-Definitionen wie „Strukturieren › Attribute"
 * der Web-App — Name, Datentyp, Optionen (Auswahl), Reihenfolge. Werte setzt
 * das SU-Detail (`setSuAttributeForClass`, Gleichsetzungs-Klasse teilt Werte).
 */
export function AttributesTab() {
    const dispatch = useAppDispatch();
    const defs = useAppSelector(selectAttributeDefs);
    const values = useAppSelector(selectAttributeValues);
    const [dialog, setDialog] = useState<DialogState>(null);

    const usedBy = (defId: string) => Object.values(values).filter(v => v[defId] !== undefined).length;

    return (
        <View style={{ flex: 1 }}>
            <ScrollView contentContainerStyle={{ paddingBottom: 96 }}>
                {defs.length === 0 ? <EmptyHint text={tw('common:none')} /> : null}
                {defs.map((d, i) => (
                    <View key={d.id}>
                        <StructureRow
                            title={d.name}
                            description={`${attrTypeLabel(d.type)}${d.type === 'enum' && d.options?.length ? ` (${d.options.join(', ')})` : ''} · ${tm('typeInUse', { count: usedBy(d.id) })}${d.description ? ` · ${d.description}` : ''}`}
                            leftIcon="tag-outline"
                            actions={[
                                { label: tw('common:edit'), icon: 'pencil-outline', onPress: () => setDialog({ kind: 'edit', def: d }) },
                                { label: tm('moveUp'), icon: 'arrow-up', onPress: () => dispatch(moveAttributeDef({ id: d.id, delta: -1 })), disabled: i === 0 },
                                { label: tm('moveDown'), icon: 'arrow-down', onPress: () => dispatch(moveAttributeDef({ id: d.id, delta: 1 })), disabled: i === defs.length - 1 },
                                { label: tm('delete'), icon: 'delete-outline', onPress: () => setDialog({ kind: 'delete', def: d }), destructive: true },
                            ]}
                        />
                        <Divider />
                    </View>
                ))}
            </ScrollView>
            <FAB icon="plus" label={tm('newAttribute')} style={{ position: 'absolute', right: 16, bottom: 16 }} disabled={defs.length >= ATTRIBUTE_LIMITS.defs} onPress={() => setDialog({ kind: 'edit', def: null })} />
            {dialog?.kind === 'edit' ? (
                <AttributeDialog
                    def={dialog.def}
                    taken={defs.filter(d => d.id !== dialog.def?.id).map(d => d.name.toLowerCase())}
                    onDismiss={() => setDialog(null)}
                    onSubmit={payload => {
                        if (dialog.def) dispatch(updateAttributeDef({ id: dialog.def.id, changes: payload }));
                        else dispatch(addAttributeDef(payload));
                        setDialog(null);
                    }}
                />
            ) : null}
            {dialog?.kind === 'delete' ? (
                <ConfirmDialog visible destructive title={tm('confirmDelete')} text={tm('deleteAttributeText', { name: dialog.def.name })} onDismiss={() => setDialog(null)} onConfirm={() => { dispatch(removeAttributeDef(dialog.def.id)); setDialog(null); }} />
            ) : null}
        </View>
    );
}

function AttributeDialog({ def, taken, onDismiss, onSubmit }: { def: AttributeDef | null; taken: string[]; onDismiss: () => void; onSubmit: (p: Omit<AttributeDef, 'id'>) => void }) {
    const [name, setName] = useState(def?.name ?? '');
    const [type, setType] = useState<AttributeValueType>(def?.type ?? 'string');
    const [options, setOptions] = useState((def?.options ?? []).join(', '));
    const [description, setDescription] = useState(def?.description ?? '');
    const trimmed = name.trim().slice(0, ATTRIBUTE_LIMITS.nameLen);
    const opts = [...new Set(options.split(',').map(o => o.trim().slice(0, ATTRIBUTE_LIMITS.optionLen)).filter(Boolean))].slice(0, ATTRIBUTE_LIMITS.options);
    const nameError = trimmed && taken.includes(trimmed.toLowerCase()) ? tm('typeNameTaken') : null;
    const ok = !!trimmed && !nameError && (type !== 'enum' || opts.length > 0);
    return (
        <Portal>
            <Dialog visible onDismiss={onDismiss}>
                <Dialog.Title>{def ? tw('common:edit') : tm('newAttribute')}</Dialog.Title>
                <Dialog.Content style={{ gap: 8 }}>
                    <TextInput mode="outlined" dense label={tm('name')} value={name} onChangeText={setName} autoFocus={!def} />
                    <HelperText type="error" visible={!!nameError}>{nameError ?? ''}</HelperText>
                    <SegmentedButtons value={type} onValueChange={v => setType(v as AttributeValueType)} density="small" buttons={ATTR_TYPES.map(t => ({ value: t.value, label: t.label() }))} />
                    {type === 'enum' ? <TextInput mode="outlined" dense label={tm('attrOptions')} value={options} onChangeText={setOptions} /> : null}
                    <TextInput mode="outlined" dense label={tm('description')} value={description} onChangeText={setDescription} />
                </Dialog.Content>
                <Dialog.Actions>
                    <Button onPress={onDismiss}>{tw('common:cancel')}</Button>
                    <Button disabled={!ok} onPress={() => onSubmit({ name: trimmed, type, options: type === 'enum' ? opts : undefined, description: description.trim().slice(0, ATTRIBUTE_LIMITS.descriptionLen) || undefined, graph: def?.graph })}>
                        {tw('common:save')}
                    </Button>
                </Dialog.Actions>
            </Dialog>
        </Portal>
    );
}
