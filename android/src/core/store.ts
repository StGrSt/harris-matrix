/**
 * Redux-Store der Android-App — DERSELBE Store wie in der Web-App
 * (`web/src/state/storeCore.ts`: Reducer, Undo, Migrationen, Persist-
 * Konfiguration), nur mit AsyncStorage statt localStorage. Persistiert wird
 * hier nur `projects` (ohne die Liste, s. storeCore — also das zuletzt offene
 * Projekt und die Bedien-Spur): die Projekte selbst liegen als Dateien in der
 * Ablage der App (`localCache.ts`), der Arbeitsstand wird beim Öffnen daraus
 * geladen — so bleibt die App unter dem Größendeckel von AsyncStorage (6 MB).
 * `devChecks: false`: RTKs Dev-Prüfungen (immutable/serializable) liefen in
 * Expo Go bei jeder Action über den ganzen Zustand und bremsten jede Eingabe.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAppStore } from '@hma/state/storeCore';

export const { store, persistor } = createAppStore(AsyncStorage, { whitelist: ['projects'], devChecks: false });

export type { AppDispatch, RootState } from '@hma/state/storeCore';
