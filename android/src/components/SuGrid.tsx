import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Text, useTheme } from 'react-native-paper';

import type { ID, SU } from '@hma/state/types/domain';
import { CHIP } from '../core/theme';

/**
 * Einfärbung einer Kachel wie die Picker-Buttons im SU-Panel der Web-App:
 * related = schon direkt verknüpft (blau, Tippen löst), blocked = schlösse
 * einen Kreis / widerspräche den Gruppenphasen (rot), redundant = indirekt
 * schon verbunden (gelb, erlaubt).
 */
export type SuTone = 'related' | 'blocked' | 'redundant';

/** Mindestbreite einer Kachel (dp) — daraus ergibt sich die Spaltenzahl. */
const TILE_MIN = 80;
const TILE_HEIGHT = 44;
const GAP = 6;

interface Props {
    /** Bereits gefiltert und sortiert. */
    sus: SU[];
    selectedId?: ID | null;
    onPick: (id: ID) => void;
    emptyText: string;
    style?: StyleProp<ViewStyle>;
    /** Validierungs-Farbe je SU (nur Älter/Jünger-Picker); undefined = neutral. */
    toneOf?: (id: ID) => SuTone | undefined;
}

/**
 * SU-Auswahl als RASTER aus Namens-Kacheln (2026-11-02): SUs werden überall
 * im Raster gewählt, zum Anzeigen wie zum Setzen von Relationen, nie in einer
 * eindimensionalen Liste. Spaltenzahl aus der
 * gemessenen Breite; gemeinsam für Suchleiste, Tablet-Liste und Picker.
 */
export function SuGrid({ sus, selectedId, onPick, emptyText, style, toneOf }: Props) {
    const theme = useTheme();
    const [width, setWidth] = useState(0);
    const columns = Math.max(2, Math.floor((width - GAP) / (TILE_MIN + GAP)));
    const tileWidth = width > 0 ? (width - GAP * (columns + 1)) / columns : TILE_MIN;

    return (
        <View style={[styles.wrap, style]} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
            {width > 0 && (
                <FlatList
                    key={columns}
                    data={sus}
                    numColumns={columns}
                    keyExtractor={s => s.id}
                    keyboardShouldPersistTaps="handled"
                    initialNumToRender={columns * 10}
                    maxToRenderPerBatch={columns * 6}
                    windowSize={5}
                    removeClippedSubviews
                    contentContainerStyle={{ padding: GAP / 2 }}
                    ListEmptyComponent={<Text style={styles.empty}>{emptyText}</Text>}
                    renderItem={({ item }) => {
                        const selected = item.id === selectedId;
                        const tone = toneOf?.(item.id);
                        const bg = selected ? theme.colors.primaryContainer : tone ? TONE_BG[tone] : theme.colors.surfaceVariant;
                        const fg = selected ? theme.colors.onPrimaryContainer : tone ? TONE_FG[tone] : theme.colors.onSurfaceVariant;
                        return (
                            <Pressable
                                onPress={() => onPick(item.id)}
                                accessibilityRole="button"
                                accessibilityState={{ selected }}
                                style={({ pressed }) => [
                                    styles.tile,
                                    { width: tileWidth, backgroundColor: bg },
                                    pressed && { opacity: 0.6 },
                                ]}
                            >
                                <Text
                                    variant="labelLarge"
                                    numberOfLines={1}
                                    adjustsFontSizeToFit
                                    minimumFontScale={0.7}
                                    style={{ color: fg, textDecorationLine: tone === 'blocked' ? 'line-through' : 'none' }}
                                >
                                    {item.name}
                                </Text>
                            </Pressable>
                        );
                    }}
                />
            )}
        </View>
    );
}

/** Hintergrund/Schrift je Ton — filled blau, light rot, light gelb (wie Mantine `filled`/`light`). */
const TONE_BG: Record<SuTone, string> = { related: CHIP.younger, blocked: '#fde8e8', redundant: '#fff4cc' };
const TONE_FG: Record<SuTone, string> = { related: '#ffffff', blocked: '#b42318', redundant: '#8a6400' };

const styles = StyleSheet.create({
    wrap: { flexGrow: 1, flexShrink: 1, minHeight: TILE_HEIGHT + GAP * 2 },
    tile: { height: TILE_HEIGHT, margin: GAP / 2, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
    empty: { padding: 16, opacity: 0.6 },
});
