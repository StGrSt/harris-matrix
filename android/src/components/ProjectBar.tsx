import { View } from 'react-native';
import { Icon, Text, useTheme } from 'react-native-paper';

import { useAppSelector } from '@hma/state/hooks/redux';
import { selectActiveProject } from '@hma/state/slices/projectsSlice';
import { tm } from '../core/i18n';
import { useProjectsStatus } from '../core/projects';

/**
 * PROJEKT-LEISTE: eigener Streifen in der Primärfarbe direkt unter der
 * Kopfzeile, volle Breite, Name des offenen Projekts fett und bis zu zwei
 * Zeilen — auf JEDEM Screen, der an einem Projekt arbeitet (Relationen,
 * Strukturieren), damit niemand versehentlich im falschen Projekt arbeitet.
 * Rechts der Speicher-Zustand: „speichert …" bzw. „nicht gespeichert", wenn
 * der letzte Schreibversuch gescheitert ist.
 *
 * Warum nicht in der Kopfzeile: dort bleiben auf dem Telefon neben den
 * Symbolen nur wenige Zeichen, und `Appbar.Content subtitle` zeichnet Paper
 * im Material-3-Thema gar nicht.
 */
export function ProjectBar() {
    const theme = useTheme();
    const active = useAppSelector(selectActiveProject);
    const status = useProjectsStatus();
    if (!active) return null;
    const fg = theme.colors.onPrimary;
    const note = status.saveError ? tm('notSaved') : status.saving ? tm('saving') : undefined;
    return (
        <View
            accessible
            accessibilityRole="header"
            accessibilityLabel={`${tm('project')}: ${active.name}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: theme.colors.primary }}
        >
            <Icon source="folder-open" size={22} color={fg} />
            <Text variant="titleMedium" numberOfLines={2} style={{ flex: 1, color: fg, fontWeight: '700' }}>
                {active.name}
            </Text>
            {note ? <Text variant="labelMedium" style={{ color: fg, opacity: 0.85 }}>{note}</Text> : null}
        </View>
    );
}
