import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import { ProjectsScreen } from '../screens/ProjectsScreen';
import { RelationsScreen } from '../screens/RelationsScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { StructureScreen } from '../screens/StructureScreen';

export type RootStackParamList = {
    Projects: undefined;
    Relations: { suId?: string } | undefined;
    /** Strukturieren: Gruppen, Perioden, Typen, Attribute, Gleichsetzungen, Zeitgleich (Tabs). */
    Structure: undefined;
    Settings: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

/** Projekte (Start) → Relationen/Strukturieren; Einstellungen von überall. Einen Graph-Screen hat die App nicht. */
export function AppNavigator() {
    return (
        <NavigationContainer>
            <Stack.Navigator screenOptions={{ headerShown: false }}>
                <Stack.Screen name="Projects" component={ProjectsScreen} />
                <Stack.Screen name="Relations" component={RelationsScreen} />
                <Stack.Screen name="Structure" component={StructureScreen} />
                <Stack.Screen name="Settings" component={SettingsScreen} />
            </Stack.Navigator>
        </NavigationContainer>
    );
}
