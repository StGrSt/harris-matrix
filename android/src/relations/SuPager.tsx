import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FlatList, useWindowDimensions, View } from 'react-native';
import { Text } from 'react-native-paper';

import type { ID } from '@hma/state/types/domain';

interface Props {
    /** Reihenfolge der Seiten (SUs nach Name sortiert). */
    ids: ID[];
    currentId: ID;
    /** Nach einem Wisch: die nun sichtbare SU. */
    onChange: (id: ID) => void;
    renderPage: (id: ID) => ReactNode;
    /** Leichter Platzhalter, bis eine Nachbarseite gerendert ist (Name der SU). */
    titleOf: (id: ID) => string;
}

/**
 * Wischen zwischen SUs (2026-11-02):
 * horizontale Seiten in Namensreihenfolge, eine Seite = ein
 * SU-Detail. Nur die Nachbarseiten sind gemountet (`windowSize` 3), und sie
 * rendern ihr Detail erst einen Frame nach der aktuellen Seite — der Wisch
 * bezahlt so nur EIN Detail sofort.
 * Auswahl von außen (Suche, Chip, Sprung aus dem Graphen) springt ohne Animation.
 */
export function SuPager({ ids, currentId, onChange, renderPage, titleOf }: Props) {
    const { width } = useWindowDimensions();
    const list = useRef<FlatList<ID>>(null);
    const index = Math.max(0, ids.indexOf(currentId));
    const shown = useRef(index);

    useEffect(() => {
        if (shown.current === index) return;
        shown.current = index;
        list.current?.scrollToIndex({ index, animated: false });
    }, [index]);

    return (
        <FlatList
            key={width}
            ref={list}
            data={ids}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            keyExtractor={id => id}
            initialScrollIndex={index}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            renderItem={({ item }) => (
                <View style={{ width }}>
                    <DeferredPage immediate={item === currentId} title={titleOf(item)}>
                        {renderPage(item)}
                    </DeferredPage>
                </View>
            )}
            windowSize={3}
            initialNumToRender={1}
            maxToRenderPerBatch={1}
            removeClippedSubviews
            keyboardShouldPersistTaps="handled"
            onMomentumScrollEnd={e => {
                const i = Math.round(e.nativeEvent.contentOffset.x / width);
                shown.current = i;
                const id = ids[i];
                if (id && id !== currentId) onChange(id);
            }}
        />
    );
}

/** Rendert den Inhalt sofort (aktuelle Seite) oder erst im nächsten Frame (Nachbarn). */
function DeferredPage({ immediate, title, children }: { immediate: boolean; title: string; children: ReactNode }) {
    const [ready, setReady] = useState(immediate);
    useEffect(() => {
        if (ready) return;
        const frame = requestAnimationFrame(() => setReady(true));
        return () => cancelAnimationFrame(frame);
    }, [ready]);
    if (ready) return <>{children}</>;
    return (
        <View style={{ padding: 16 }}>
            <Text variant="headlineSmall">{title}</Text>
        </View>
    );
}
