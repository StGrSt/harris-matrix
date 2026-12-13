import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Text, useTheme } from 'react-native-paper';

import { tm } from '../core/i18n';

interface Props {
    label: string;
    icon?: keyof typeof MaterialCommunityIcons.glyphMap;
    /** Rahmenfarbe (Gleichsetzung cyan, Zeitgleich teal, Gruppe/Periode ihre Farbe). */
    color?: string;
    dashed?: boolean;
    textColor?: string;
    onPress?: () => void;
    onClose?: () => void;
    style?: StyleProp<ViewStyle>;
}

/**
 * Chip mit ×-Knopf IM Fluss (2026-11-02; das × stand teilweise
 * außerhalb der Chips): Papers `Chip` setzt das × absolut an den rechten
 * Rand und misst den Text separat — in umbrechenden Zeilen ragte es heraus.
 * Hier liegen Symbol, Text und × in einer Flex-Zeile, der Text schrumpft.
 */
export function TagChip({ label, icon, color, dashed, textColor, onPress, onClose, style }: Props) {
    const theme = useTheme();
    const fg = textColor ?? theme.colors.onSurface;
    return (
        <View
            style={[
                {
                    flexDirection: 'row',
                    alignItems: 'center',
                    height: 32,
                    maxWidth: '100%',
                    borderRadius: 8,
                    borderWidth: 1,
                    borderStyle: dashed ? 'dashed' : 'solid',
                    borderColor: color ?? theme.colors.outline,
                    backgroundColor: theme.colors.surface,
                    paddingLeft: icon ? 8 : 12,
                    paddingRight: onClose ? 2 : 12,
                },
                style,
            ]}
        >
            <Pressable onPress={onPress} disabled={!onPress} style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1 }}>
                {icon ? <MaterialCommunityIcons name={icon} size={18} color={color ?? fg} style={{ marginRight: 6 }} /> : null}
                <Text variant="labelLarge" numberOfLines={1} style={{ color: fg, flexShrink: 1 }}>
                    {label}
                </Text>
            </Pressable>
            {onClose ? (
                <Pressable onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel={tm('delete')} style={{ paddingHorizontal: 6, height: '100%', justifyContent: 'center' }}>
                    <MaterialCommunityIcons name="close-circle" size={18} color={fg} />
                </Pressable>
            ) : null}
        </View>
    );
}
