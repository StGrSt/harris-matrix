import { ScrollView, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Appbar, Divider, List, SegmentedButtons, Text } from 'react-native-paper';

import { LANGUAGES } from '@hma/i18n';
import { getLanguage, setLanguage, tm, type Language } from '../core/i18n';
import { RulesModuleCheck } from '../components/RulesModuleCheck';
import type { RootStackParamList } from '../navigation/AppNavigator';
import pkg from '../../package.json';

type Props = NativeStackScreenProps<RootStackParamList, 'Settings'>;

export function SettingsScreen({ navigation }: Props) {
    return (
        <View style={{ flex: 1 }}>
            <Appbar.Header>
                <Appbar.BackAction onPress={() => navigation.goBack()} />
                <Appbar.Content title={tm('settings')} />
            </Appbar.Header>
            <ScrollView contentContainerStyle={{ padding: 16, maxWidth: 640, width: '100%', alignSelf: 'center' }}>
                <List.Subheader>{tm('language')}</List.Subheader>
                <SegmentedButtons
                    value={getLanguage()}
                    onValueChange={v => void setLanguage(v as Language)}
                    buttons={LANGUAGES.map(l => ({ value: l.id, label: l.label }))}
                />

                <Divider style={{ marginVertical: 20 }} />
                <List.Subheader>{tm('dataTitle')}</List.Subheader>
                <Text>{tm('dataHint')}</Text>

                <Divider style={{ marginVertical: 20 }} />
                <RulesModuleCheck />

                <Divider style={{ marginVertical: 20 }} />
                <Text style={{ opacity: 0.6, fontSize: 12 }}>{tm('appName')} · {tm('version')} {pkg.version}</Text>
            </ScrollView>
        </View>
    );
}
