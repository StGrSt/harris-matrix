import { useMemo, useState } from 'react';
import { FlatList } from 'react-native';
import { Button, Dialog, List, Portal, Searchbar } from 'react-native-paper';

import type { ID, SU } from '@hma/state/types/domain';
import { tm, tw } from '../core/i18n';
import { bySuName } from '../relations/suIndex';
import { SuGrid, type SuTone } from './SuGrid';

export { bySuName };

const MAX_ROWS = 400;

interface SuPickerProps {
    visible: boolean;
    title: string;
    /** Bereits nach Name sortiert (`selectSuIndex().sorted`) — hier wird nur gefiltert. */
    sus: SU[];
    /** Nicht anbietbar (die SU selbst, schon verbundene). */
    exclude: ReadonlySet<ID>;
    onPick: (id: ID) => void;
    onDismiss: () => void;
    /** Farb-Validierung je Kachel (Älter/Jünger), s. `SuTone`. */
    toneOf?: (id: ID) => SuTone | undefined;
}

/** Suchbare SU-Auswahl (Dialog) als Raster — für Relationen, Gleichsetzung, Zeitgleich. */
export function SuPicker({ visible, title, sus, exclude, onPick, onDismiss, toneOf }: SuPickerProps) {
    const [q, setQ] = useState('');
    const rows = useMemo(() => {
        const needle = q.trim().toLowerCase();
        const list = sus.filter(s => !exclude.has(s.id) && (!needle || s.name.toLowerCase().includes(needle)));
        // Genauer Treffer zuerst (wie die SU-Suche der Web-App).
        const exact = list.findIndex(s => s.name.toLowerCase() === needle);
        if (exact > 0) list.unshift(...list.splice(exact, 1));
        return list.slice(0, MAX_ROWS);
    }, [sus, exclude, q]);
    return (
        <Portal>
            <Dialog visible={visible} onDismiss={onDismiss} style={{ maxHeight: '85%' }}>
                <Dialog.Title>{title}</Dialog.Title>
                <Dialog.Content>
                    <Searchbar value={q} onChangeText={setQ} placeholder={tm('searchSu')} autoFocus />
                </Dialog.Content>
                <Dialog.ScrollArea style={{ paddingHorizontal: 4 }}>
                    <SuGrid
                        sus={rows}
                        toneOf={toneOf}
                        emptyText={tw('common:none')}
                        onPick={id => {
                            onPick(id);
                            setQ('');
                        }}
                    />
                </Dialog.ScrollArea>
                <Dialog.Actions>
                    <Button onPress={onDismiss}>{tw('common:cancel')}</Button>
                </Dialog.Actions>
            </Dialog>
        </Portal>
    );
}

export interface Choice {
    id: ID;
    label: string;
    description?: string;
    /** Einrückung (Phasen unter Perioden, Untergruppen). */
    depth?: number;
    disabled?: boolean;
}

interface ChoicePickerProps {
    visible: boolean;
    title: string;
    choices: Choice[];
    onPick: (id: ID) => void;
    onDismiss: () => void;
}

/** Auswahl aus einer Liste mit Einrückung — Perioden/Phasen, Gruppen (Hierarchie, darum Liste statt Raster). */
export function ChoicePicker({ visible, title, choices, onPick, onDismiss }: ChoicePickerProps) {
    return (
        <Portal>
            <Dialog visible={visible} onDismiss={onDismiss} style={{ maxHeight: '85%' }}>
                <Dialog.Title>{title}</Dialog.Title>
                <Dialog.ScrollArea style={{ paddingHorizontal: 0 }}>
                    <FlatList
                        data={choices}
                        keyExtractor={c => c.id}
                        renderItem={({ item }) => (
                            <List.Item
                                title={item.label}
                                description={item.description}
                                disabled={item.disabled}
                                style={{ paddingLeft: 16 + (item.depth ?? 0) * 20, opacity: item.disabled ? 0.5 : 1 }}
                                onPress={() => onPick(item.id)}
                            />
                        )}
                        ListEmptyComponent={<List.Item title={tw('common:none')} />}
                    />
                </Dialog.ScrollArea>
                <Dialog.Actions>
                    <Button onPress={onDismiss}>{tw('common:cancel')}</Button>
                </Dialog.Actions>
            </Dialog>
        </Portal>
    );
}
