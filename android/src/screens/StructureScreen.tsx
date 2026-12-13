import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Appbar, Chip } from 'react-native-paper';

import { ProjectBar } from '../components/ProjectBar';
import { tm } from '../core/i18n';
import type { RootStackParamList } from '../navigation/AppNavigator';
import { AttributesTab } from '../structure/AttributesTab';
import { ClassesTab } from '../structure/ClassesTab';
import { GroupsTab } from '../structure/GroupsTab';
import { PeriodsTab } from '../structure/PeriodsTab';
import { TypesTab } from '../structure/TypesTab';

type Props = NativeStackScreenProps<RootStackParamList, 'Structure'>;
type Tab = 'groups' | 'periods' | 'types' | 'attributes' | 'sameAs' | 'contemporary';

const TABS: { id: Tab; label: () => string; icon: string }[] = [
    { id: 'groups', label: () => tm('tabGroups'), icon: 'select-group' },
    { id: 'periods', label: () => tm('tabPeriods'), icon: 'calendar-range' },
    { id: 'types', label: () => tm('tabTypes'), icon: 'shape-outline' },
    { id: 'attributes', label: () => tm('tabAttributes'), icon: 'tag-outline' },
    { id: 'sameAs', label: () => tm('tabSameAs'), icon: 'equal' },
    { id: 'contemporary', label: () => tm('tabContemporary'), icon: 'approximately-equal' },
];

/**
 * Strukturieren — die Sidebar-Gruppe STRUKTURIEREN der Web-App als Tabs:
 * Gruppen (mit Gruppenphasen), Perioden, Typen, Attribute, Gleichsetzungen,
 * Zeitgleichheiten, mit denselben Prüfungen. Einen Graph-Screen hat die App nicht.
 */
export function StructureScreen({ navigation }: Props) {
    const [tab, setTab] = useState<Tab>('groups');
    return (
        <View style={{ flex: 1 }}>
            <Appbar.Header>
                <Appbar.BackAction onPress={() => navigation.goBack()} />
                <Appbar.Content title={tm('structure')} />
            </Appbar.Header>
            <ProjectBar />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8, gap: 6 }} style={{ flexGrow: 0 }}>
                {TABS.map(t => (
                    <Chip key={t.id} icon={t.icon} selected={tab === t.id} showSelectedOverlay onPress={() => setTab(t.id)}>
                        {t.label()}
                    </Chip>
                ))}
            </ScrollView>
            {tab === 'groups' ? <GroupsTab /> : null}
            {tab === 'periods' ? <PeriodsTab /> : null}
            {tab === 'types' ? <TypesTab /> : null}
            {tab === 'attributes' ? <AttributesTab /> : null}
            {tab === 'sameAs' ? <ClassesTab kind="sameAs" /> : null}
            {tab === 'contemporary' ? <ClassesTab kind="contemporary" /> : null}
        </View>
    );
}
