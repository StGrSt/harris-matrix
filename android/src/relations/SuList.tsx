import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Button, Dialog, FAB, HelperText, Portal, Searchbar, TextInput } from 'react-native-paper';

import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import { addSu, selectAllSus } from '@hma/state/slices/suSlice';
import type { ID } from '@hma/state/types/domain';
import { tm, tw } from '../core/i18n';
import { SuGrid } from '../components/SuGrid';
import { selectSuIndex } from './suIndex';

interface NewSuDialogProps {
    visible: boolean;
    onDismiss: () => void;
    /** Nach dem Anlegen: die neue SU öffnen. */
    onCreated: (id: ID) => void;
}

/** Dialog „Neue SU" — Name muss im Projekt frei sein (gleiche Regel wie im Web). */
export function NewSuDialog({ visible, onDismiss, onCreated }: NewSuDialogProps) {
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);
    const [name, setName] = useState('');
    const taken = useMemo(() => new Set(sus.map(s => s.name.toLowerCase())), [sus]);
    const nameOk = name.trim().length > 0 && !taken.has(name.trim().toLowerCase());

    const create = () => {
        if (!nameOk) return;
        const action = dispatch(addSu({ label: name.trim() }));
        setName('');
        onDismiss();
        onCreated(action.payload.id);
    };

    return (
        <Portal>
            <Dialog visible={visible} onDismiss={onDismiss}>
                <Dialog.Title>{tm('newSu')}</Dialog.Title>
                <Dialog.Content>
                    <TextInput label={tm('newSuName')} value={name} onChangeText={setName} autoFocus mode="outlined" onSubmitEditing={create} />
                    <HelperText type="error" visible={name.trim().length > 0 && !nameOk}>{tm('nameTaken')}</HelperText>
                </Dialog.Content>
                <Dialog.Actions>
                    <Button onPress={onDismiss}>{tw('common:cancel')}</Button>
                    <Button mode="contained" disabled={!nameOk} onPress={create}>{tw('common:create')}</Button>
                </Dialog.Actions>
            </Dialog>
        </Portal>
    );
}

/** Suche über den sortierten Index; genauer Treffer zuerst. */
export function useSuSearch(q: string) {
    const { sorted } = useAppSelector(selectSuIndex);
    return useMemo(() => {
        const needle = q.trim().toLowerCase();
        if (!needle) return sorted;
        const list = sorted.filter(s => s.name.toLowerCase().includes(needle));
        const exact = list.findIndex(s => s.name.toLowerCase() === needle);
        if (exact > 0) list.unshift(...list.splice(exact, 1));
        return list;
    }, [sorted, q]);
}

interface Props {
    selectedId: ID | null;
    onSelect: (id: ID) => void;
}

/** SU-Raster mit Suche und „Neue SU" — die linke Spalte des Tablet-Layouts. */
export function SuList({ selectedId, onSelect }: Props) {
    const [q, setQ] = useState('');
    const [creating, setCreating] = useState(false);
    const rows = useSuSearch(q);

    return (
        <View style={{ flex: 1 }}>
            <Searchbar value={q} onChangeText={setQ} placeholder={tm('searchSu')} style={{ margin: 8 }} />
            <SuGrid sus={rows} selectedId={selectedId} onPick={onSelect} emptyText={q ? tm('noMatch') : tm('noSus')} style={{ paddingBottom: 80 }} />
            <FAB icon="plus" label={tm('newSu')} style={{ position: 'absolute', right: 16, bottom: 16 }} onPress={() => setCreating(true)} />
            <NewSuDialog visible={creating} onDismiss={() => setCreating(false)} onCreated={onSelect} />
        </View>
    );
}
