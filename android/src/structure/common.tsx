/**
 * Bausteine des Strukturieren-Screens (2026-11-02): Mitglieder-Editor
 * (Chips + Raster-Picker), Farbpunkt, Farbwahl aus der Web-Palette, Zeilen
 * mit ⋮-Menü. Alle Tabs teilen sie — Gruppen, Perioden, Gruppenphasen.
 */
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { IconButton, List, Menu, Text } from 'react-native-paper';
import { TagChip } from '../components/TagChip';

import { GROUP_COLORS } from '@hma/state/config/groupColors';
import { useAppSelector } from '@hma/state/hooks/redux';
import type { ID } from '@hma/state/types/domain';
import { ChoicePicker, SuPicker, type Choice } from '../components/Pickers';
import { tm } from '../core/i18n';
import { selectSuIndex } from '../relations/suIndex';

/** Farbnamen zur Web-Palette (gleiche Reihenfolge wie `GROUP_COLORS`). */
const COLOR_NAMES_DE = ['Rot', 'Blau', 'Grün', 'Orange', 'Lila', 'Türkis', 'Dunkelorange', 'Braun'];
export const COLOR_CHOICES: Choice[] = GROUP_COLORS.map((hex, i) => ({ id: hex, label: COLOR_NAMES_DE[i] ?? hex, description: hex }));

export function ColorDot({ color, size = 14 }: { color?: string; size?: number }) {
    return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color || '#b0b8c1', marginRight: 10 }} />;
}

export interface MenuAction {
    label: string;
    icon?: string;
    onPress: () => void;
    disabled?: boolean;
    destructive?: boolean;
}

/** Listenzeile mit Farbpunkt, Titel/Untertitel, Einrückung und ⋮-Menü; Tipp klappt `children` auf. */
export function StructureRow({
    title,
    description,
    color,
    depth = 0,
    actions,
    expanded,
    onToggle,
    children,
    leftIcon,
}: {
    title: string;
    description?: string;
    color?: string;
    depth?: number;
    actions: MenuAction[];
    expanded?: boolean;
    onToggle?: () => void;
    children?: ReactNode;
    leftIcon?: string;
}) {
    const [menu, setMenu] = useState(false);
    return (
        <View>
            <List.Item
                title={title}
                description={description}
                titleNumberOfLines={2}
                style={{ paddingLeft: 8 + depth * 18 }}
                onPress={onToggle}
                left={() => (
                    <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 8 }}>
                        {leftIcon ? <List.Icon icon={leftIcon} /> : <ColorDot color={color} />}
                    </View>
                )}
                right={() => (
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        {onToggle ? <List.Icon icon={expanded ? 'chevron-up' : 'chevron-down'} /> : null}
                        <Menu
                            visible={menu}
                            onDismiss={() => setMenu(false)}
                            anchor={<IconButton icon="dots-vertical" onPress={() => setMenu(true)} />}
                        >
                            {actions.map(a => (
                                <Menu.Item
                                    key={a.label}
                                    title={a.label}
                                    leadingIcon={a.icon}
                                    disabled={a.disabled}
                                    titleStyle={a.destructive ? { color: '#c62828' } : undefined}
                                    onPress={() => {
                                        setMenu(false);
                                        a.onPress();
                                    }}
                                />
                            ))}
                        </Menu>
                    </View>
                )}
            />
            {expanded ? <View style={{ paddingLeft: 24 + depth * 18, paddingRight: 12, paddingBottom: 8 }}>{children}</View> : null}
        </View>
    );
}

/**
 * Mitglieder als Chips (× = entfernen) plus „+“ = SU-Raster. `candidates`
 * schränkt das Raster ein (Gruppenphasen: nur SUs der Gruppe); ohne = alle.
 */
export function MembersEditor({
    memberIds,
    onAdd,
    onRemove,
    candidates,
    title,
    chipColor,
}: {
    memberIds: ID[];
    onAdd: (id: ID) => void;
    onRemove?: (id: ID) => void;
    candidates?: ID[];
    title?: string;
    chipColor?: string;
}) {
    const { sorted, byId } = useAppSelector(selectSuIndex);
    const [open, setOpen] = useState(false);
    const exclude = new Set(memberIds);
    const pool = candidates ? sorted.filter(s => candidates.includes(s.id)) : sorted;
    const members = memberIds.map(id => byId.get(id)).filter((s): s is NonNullable<typeof s> => !!s);
    return (
        <View>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text variant="labelLarge" style={{ flex: 1 }}>{title ?? tm('members')} · {members.length}</Text>
                <IconButton icon="plus" size={20} onPress={() => setOpen(true)} accessibilityLabel={tm('addMembers')} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {members.length === 0 ? <Text style={{ opacity: 0.6 }}>{tm('noMembers')}</Text> : null}
                {members.map(m => (
                    <TagChip key={m.id} label={m.name} color={chipColor} onClose={onRemove ? () => onRemove(m.id) : undefined} />
                ))}
            </View>
            {open ? (
                <SuPicker
                    visible
                    title={tm('addMembers')}
                    sus={pool}
                    exclude={exclude}
                    onDismiss={() => setOpen(false)}
                    onPick={id => {
                        setOpen(false);
                        onAdd(id);
                    }}
                />
            ) : null}
        </View>
    );
}

/** Farbwahl als Liste der Web-Palette (nur gemountet, wenn offen). */
export function ColorPicker({ visible, onPick, onDismiss }: { visible: boolean; onPick: (hex: string) => void; onDismiss: () => void }) {
    if (!visible) return null;
    return <ChoicePicker visible title={tm('pickColor')} choices={COLOR_CHOICES} onPick={onPick} onDismiss={onDismiss} />;
}

export function EmptyHint({ text }: { text: string }) {
    return <Text style={{ padding: 16, opacity: 0.6 }}>{text}</Text>;
}
