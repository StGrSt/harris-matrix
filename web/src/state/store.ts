// Web-Store: Reducer, Undo, Migrationen und Persist-Konfiguration liegen seit
// 2026-11-01 plattformneutral in `storeCore.ts` (die Android-App baut daraus
// ihren eigenen Store mit AsyncStorage). Hier nur noch der Browser-Adapter.
import storage from "redux-persist/es/storage"; // localStorage for web (ESM build — CJS path is wrapped by Vite and breaks at runtime)
import { createAppStore } from "./storeCore";

export const { store, persistor } = createAppStore(storage);

export type { AppDispatch, AppStore, RootState } from "./storeCore";
