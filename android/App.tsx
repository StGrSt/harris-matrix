/**
 * Einstieg der Android-App. Store, Persist, Theme, Sprache und die
 * lokalen Projekte; die Screens hängen am Navigator. Der STATE ist der der
 * Web-App (`../web/src/state`, s. metro.config.js). Die App arbeitet ohne
 * Netz: Projekte liegen auf dem Gerät (`src/core/projects.ts`) und wandern
 * über die Austauschdatei (`src/core/exchangeFile.ts`).
 */
import { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Provider as ReduxProvider } from 'react-redux';
import { PersistGate } from 'redux-persist/integration/react';
import { PaperProvider } from 'react-native-paper';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { subscribeLanguage } from '@hma/i18n';
import { AppNavigator } from './src/navigation/AppNavigator';
import { NotificationHost } from './src/components/NotificationHost';
import { initLanguage } from './src/core/i18n';
import { bootstrapProjects } from './src/core/projects';
import { registerNativeRules } from './src/core/rulesNative';
import { persistor, store } from './src/core/store';
import { theme } from './src/core/theme';

// Regelmodul (native Bibliothek) vor dem ersten Rechnen anmelden;
// fehlt es in der installierten App, rechnet die TypeScript-Fassung.
registerNativeRules();

export default function App() {
    // Sprachwechsel baut den Baum neu auf (wie der Router-`key` der Web-App).
    const [langKey, setLangKey] = useState(0);
    useEffect(() => subscribeLanguage(() => setLangKey(k => k + 1)), []);
    useEffect(() => {
        void initLanguage().then(() => bootstrapProjects());
    }, []);

    return (
        <ReduxProvider store={store}>
            <PersistGate persistor={persistor} loading={null}>
                <SafeAreaProvider>
                    <PaperProvider theme={theme}>
                        <AppNavigator key={langKey} />
                        <NotificationHost />
                        <StatusBar style="dark" />
                    </PaperProvider>
                </SafeAreaProvider>
            </PersistGate>
        </ReduxProvider>
    );
}
