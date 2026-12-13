import { useMemo, useState, type ReactNode } from 'react';
import { Keyboard, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { IconButton, Searchbar, Surface } from 'react-native-paper';

import { useAppSelector } from '@hma/state/hooks/redux';
import type { ID } from '@hma/state/types/domain';
import { tm } from '../core/i18n';
import { SuGrid } from '../components/SuGrid';
import { NewSuDialog, useSuSearch } from './SuList';
import { selectSuIndex } from './suIndex';

interface Props {
    selectedId: ID | null;
    onSelect: (id: ID) => void;
    /** Der Inhalt unter der Leiste (SU-Detail bzw. Pager); das Raster klappt darüber auf. */
    children: ReactNode;
}

/**
 * Telefon-Layout: schmale Suchleiste oben, darunter das SU-Detail. Die Treffer
 * klappen als RASTER über das Detail (höchstens ~45 % der Höhe) und schließen
 * sich mit der Auswahl oder einem Tipp daneben — die Suche nimmt nie den
 * ganzen Screen ein.
 */
export function SuSelectBar({ selectedId, onSelect, children }: Props) {
    const { byId } = useAppSelector(selectSuIndex);
    const { height } = useWindowDimensions();
    const [q, setQ] = useState('');
    const [open, setOpen] = useState(false);
    const [creating, setCreating] = useState(false);
    const rows = useSuSearch(q);
    const selectedName = useMemo(() => (selectedId ? byId.get(selectedId)?.name : undefined), [byId, selectedId]);

    const close = () => {
        setOpen(false);
        setQ('');
        Keyboard.dismiss();
    };
    const pick = (id: ID) => {
        onSelect(id);
        close();
    };

    return (
        <View style={{ flex: 1 }}>
            <View style={styles.bar}>
                <Searchbar
                    value={q}
                    onChangeText={t => {
                        setQ(t);
                        setOpen(true);
                    }}
                    onFocus={() => setOpen(true)}
                    placeholder={selectedName ?? tm('searchSu')}
                    icon={open ? 'chevron-up' : 'magnify'}
                    onIconPress={open ? close : undefined}
                    style={{ flex: 1 }}
                    inputStyle={{ minHeight: 0 }}
                />
                <IconButton icon="plus" mode="contained-tonal" onPress={() => setCreating(true)} accessibilityLabel={tm('newSu')} />
            </View>
            <View style={{ flex: 1 }}>
                {children}
                {open && (
                    <>
                        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel={tm('back')} />
                        <Surface elevation={4} style={[styles.dropdown, { maxHeight: Math.max(180, height * 0.45) }]}>
                            <SuGrid sus={rows} selectedId={selectedId} onPick={pick} emptyText={q ? tm('noMatch') : tm('noSus')} />
                        </Surface>
                    </>
                )}
            </View>
            <NewSuDialog visible={creating} onDismiss={() => setCreating(false)} onCreated={pick} />
        </View>
    );
}

const styles = StyleSheet.create({
    bar: { flexDirection: 'row', alignItems: 'center', paddingLeft: 8, paddingRight: 4, paddingVertical: 6 },
    dropdown: { position: 'absolute', top: 0, left: 8, right: 8, borderRadius: 12, overflow: 'hidden' },
});
