import { combineReducers, configureStore, nanoid } from "@reduxjs/toolkit";
import {
    persistStore,
    persistReducer,
    createMigrate,
    createTransform,
    FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER,
} from "redux-persist";
import type { PersistConfig, Storage } from "redux-persist";
import type { Group, SU } from "./types/domain";
import suReducer from "./slices/suSlice";
import graphReducer from "./slices/graphSlice";
import groupReducer, { withoutZeitlos } from "./slices/groupSlice";
import periodReducer from "./slices/periodSlice";
import projectsReducer from "./slices/projectsSlice";
import sameAsReducer from "./slices/sameAsSlice";
import contemporaryReducer from "./slices/contemporarySlice";
import attributeReducer from "./slices/attributeSlice";
import suTypeReducer from "./slices/suTypeSlice";
import { UNDO_APPLY, undoMiddleware, withUndo } from "./undo/undoHistory";
import { closePairsTransitively } from "./utils/pairClosure";
import { withSameAsUnits } from "./sameAsUnits";

// ─── Persistence config ────────────────────────────────────────────────────
// Migrationen NUR über `createMigrate` mit versionierten Schritten (läuft
// genau einmal beim Versions-Sprung) — ein freies `migrate` liefe bei jedem
// Rehydrate und würde Daten wiederholt anfassen.
//
// v9 (2026-07-24, Typen-Menü): Bestands-SUs auf den Typ 'Deposit' heben —
// im Arbeitsstand UND in allen gespeicherten Projekten. 'other' (alter
// Anlege-Default) und leer → 'Deposit'; freie Alttexte („Schicht") aus der
// Übergangsversion wandern in die Ansprache `depositKind` (zum Zeitpunkt
// der Migration existieren nur die festen Typen Deposit/Interface, alles
// andere IST Alttext).
// (`depositKind` ist seit v10 kein SU-Feld mehr — hier nur noch als Alt-Form.)
type LegacySu = SU & { depositKind?: string };
const migrateSuToDeposit = (su: LegacySu | undefined): LegacySu | undefined => {
    if (!su) return su;
    const t = su.type;
    if (t === "Deposit" || t === "Interface") return su;
    if (!t || t === "other") return { ...su, type: "Deposit" };
    return { ...su, type: "Deposit", depositKind: su.depositKind ?? t };
};

/* eslint-disable @typescript-eslint/no-explicit-any -- redux-persist-
   Migrationen arbeiten naturgemäß auf untypisiertem Alt-Zustand */
const migrations = {
    9: (state: any) => {
        if (!state) return state;
        const next = { ...state };
        if (next.su?.byId) {
            const byId: Record<string, SU> = {};
            for (const [id, su] of Object.entries(next.su.byId)) {
                byId[id] = migrateSuToDeposit(su as SU)!;
            }
            next.su = { ...next.su, byId };
        }
        if (Array.isArray(next.projects?.saved)) {
            next.projects = {
                ...next.projects,
                saved: next.projects.saved.map((p: any) =>
                    Array.isArray(p?.sus)
                        ? { ...p, sus: p.sus.map((su: SU) => migrateSuToDeposit(su)) }
                        : p,
                ),
            };
        }
        return next;
    },
    // v10 (2026-09-05, Subtypen): die freie Deposit-Ansprache `depositKind`
    // wird zu `SU.subtype`, und jeder vorkommende Wert wird als SPEICHERBARER
    // Subtyp des jeweiligen Typs angelegt (ohne eigenes Design — erbt vom
    // Typ). Arbeitsstand UND gespeicherte Projekte; das App-weite Typen-Menü
    // bekommt die Subtypen einmalig.
    10: (state: any) => {
        if (!state) return state;
        const next = { ...state };
        const kindsByType = new Map<string, Set<string>>();
        const mig = (su: any) => {
            if (!su || typeof su !== "object") return su;
            const { depositKind, ...rest } = su;
            if (typeof depositKind === "string" && depositKind.trim() && !rest.subtype) {
                const typeName = typeof rest.type === "string" && rest.type ? rest.type : "Deposit";
                let set = kindsByType.get(typeName);
                if (!set) kindsByType.set(typeName, (set = new Set()));
                set.add(depositKind.trim());
                return { ...rest, subtype: depositKind.trim() };
            }
            return rest;
        };
        if (next.su?.byId) {
            const byId: Record<string, SU> = {};
            for (const [id, su] of Object.entries(next.su.byId)) byId[id] = mig(su);
            next.su = { ...next.su, byId };
        }
        if (Array.isArray(next.projects?.saved)) {
            next.projects = {
                ...next.projects,
                saved: next.projects.saved.map((p: any) =>
                    Array.isArray(p?.sus) ? { ...p, sus: p.sus.map(mig) } : p,
                ),
            };
        }
        if (kindsByType.size > 0 && next.suType?.byId) {
            const byId: Record<string, any> = { ...next.suType.byId };
            const defs = Object.values(byId) as any[];
            const findDef = (name: string) => defs.find(d => d?.name?.toLowerCase() === name.toLowerCase());
            for (const [typeName, kinds] of kindsByType) {
                const def = findDef(typeName) ?? findDef("Deposit");
                if (!def) continue;
                const subtypes = Array.isArray(def.subtypes) ? [...def.subtypes] : [];
                for (const kind of kinds) {
                    if (subtypes.some(s => s?.name?.toLowerCase() === kind.toLowerCase())) continue;
                    subtypes.push({ id: nanoid(), name: kind });
                }
                byId[def.id] = { ...def, subtypes };
            }
            next.suType = { ...next.suType, byId };
        }
        return next;
    },
    // v11 (2026-09-15, Transitivität): Gleichsetzungen und Zeitgleichheiten
    // liegen als transitiv ABGESCHLOSSENE Paarlisten vor (A~B, B~C ⇒ A~C).
    // Bestands-Arbeitsstand einmalig schließen; gespeicherte Projekte
    // laufen beim Laden durch replaceAll* und werden dort geschlossen.
    11: (state: any) => {
        if (!state) return state;
        const next = { ...state };
        const close = (pairs: any) =>
            Array.isArray(pairs)
                ? closePairsTransitively(pairs, (a, b) => ({ id: nanoid(), a, b }))
                : pairs;
        if (next.sameAs?.pairs) next.sameAs = { ...next.sameAs, pairs: close(next.sameAs.pairs) };
        if (next.contemporary?.pairs) next.contemporary = { ...next.contemporary, pairs: close(next.contemporary.pairs) };
        return next;
    },
    // v12 (2026-10-02, Gruppenphasen): der Gruppen-Slice trägt drei neue
    // Felder. redux-persist ersetzt beim Rehydrate den ganzen Slice durch den
    // gespeicherten Stand — ohne diesen Schritt fehlten sie im Bestand.
    12: (state: any) => {
        if (!state?.group) return state;
        return {
            ...state,
            group: {
                ...state.group,
                phasesById: state.group.phasesById ?? {},
                phaseIds: state.group.phaseIds ?? [],
                phaseContemporary: state.group.phaseContemporary ?? [],
            },
        };
    },
    // v13 (2026-10-31; die voreingestellten Typen Deposit und Interface
    // entfallen): die beiden festen Einträge verschwinden aus dem Typen-Menü,
    // sofern sie UNVERÄNDERT sind (keine Subtypen, keine Farbe, Standard-Form);
    // sonst bleiben sie als normale, lösch-/umbenennbare Typen (ohne `builtin`).
    // SUs mit `type: 'Deposit'` behalten den Namen und zeichnen weiter als Rechteck.
    13: (state: any) => {
        if (!state?.suType?.byId) return state;
        const byId: Record<string, any> = {};
        const allIds: string[] = [];
        for (const id of state.suType.allIds ?? []) {
            const def = state.suType.byId[id];
            if (!def) continue;
            const untouched = def.builtin === true
                && !(def.subtypes?.length > 0)
                && !def.color
                && ((def.name === 'Deposit' && def.shape === 'RECT') || (def.name === 'Interface' && def.shape === 'ELLIPSE'));
            if (untouched) continue;
            const { builtin: _b, ...rest } = def;
            void _b;
            byId[id] = rest;
            allIds.push(id);
        }
        return { ...state, suType: { ...state.suType, byId, allIds } };
    },
    // v14 (2026-12-13, App ohne Server und Konto): der Slice `user` entfällt.
    14: (state: any) => {
        if (!state || !('user' in state)) return state;
        const { user: _u, ...rest } = state;
        void _u;
        return rest;
    },
    // v15 (Merkmal „Zeitlosgruppe" entfällt): redux-persist setzt den
    // gespeicherten Gruppen-Slice beim Rehydrate ohne Reducer ein — die
    // beiden Felder werden deshalb einmalig aus dem Arbeitsstand entfernt.
    // Gespeicherte Projekte laufen beim Laden durch `replaceAllGroups`.
    15: (state: any) => {
        if (!state?.group?.byId) return state;
        const byId: Record<string, Group> = {};
        for (const [id, g] of Object.entries(state.group.byId)) {
            byId[id] = g && typeof g === 'object' ? withoutZeitlos(g as Group) : (g as Group);
        }
        return { ...state, group: { ...state.group, byId } };
    },
};
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * DIE PROJEKT-LISTE WIRD NICHT MEHR PERSISTIERT (2026-09-26).
 *
 * Seit die Projekte als Dateien im Arbeitsordner liegen (`state/fs/`), ist der
 * Ordner die Wahrheit; `projects.saved` wird beim Start von dort gefüllt
 * (`workspaceSync.syncFromFolder`). Sie zusätzlich in localStorage zu halten
 * war nicht nur doppelt, sondern gefährlich: localStorage fasst ≈ 5 MB, und
 * mehrere große Projekte sprengen das — der Schreibvorgang scheitert dann
 * STILL, womit auch alles andere im `root`-Eintrag nicht mehr aktualisiert wird.
 *
 * `activeId` und `meta` (Bedien-Spur „zuletzt verwendet") bleiben persistiert:
 * beide sind winzig, und `activeId` lässt die App nach einem Neuladen im
 * richtigen Projekt weitermachen, sobald der Ordner gelesen ist.
 *
 * PREIS: Ohne eingerichteten Arbeitsordner überlebt die Projekt-Liste kein
 * Neuladen. Das ist gewollt — genau diesen Zustand soll der Hinweis in der
 * Projekt-Übersicht (`WorkspaceSetupAlert`) beenden. Der ARBEITSSTAND (su,
 * graph, group, period, …) wird weiterhin persistiert; das zuletzt offene
 * Projekt stellt `workspaceSync.bootstrapWorkspace` daraus wieder in die Liste
 * (2026-12-13), es geht also keine begonnene Arbeit verloren.
 */
const stripSavedProjects = createTransform(
    (inbound: unknown) =>
        inbound && typeof inbound === 'object'
            ? { ...(inbound as Record<string, unknown>), saved: [] }
            : inbound,
    (outbound: unknown) =>
        outbound && typeof outbound === 'object'
            ? { ...(outbound as Record<string, unknown>), saved: [] }
            : outbound,
    { whitelist: ['projects'] },
);

const rootReducer = combineReducers({
    su: suReducer,
    graph: graphReducer,
    group: groupReducer,
    period: periodReducer,
    projects: projectsReducer,
    sameAs: sameAsReducer,
    contemporary: contemporaryReducer,
    attribute: attributeReducer,
    suType: suTypeReducer,
});

export type RootState = ReturnType<typeof rootReducer>;

/**
 * STORE ALS FABRIK (2026-11-01, Android-App): Reducer, Undo, Migrationen und
 * Persist-Konfiguration sind plattformneutral und werden von der Web-App
 * (`store.ts`, localStorage) UND der Android-App (`android/src/app/store.ts`,
 * AsyncStorage) benutzt — nur der `storage`-Adapter kommt von außen. Ein
 * Modul-Singleton stünde dem entgegen: Metro würde beim Import von
 * `redux-persist/es/storage` einen zweiten, nutzlosen Store anlegen.
 */
export function createAppStore(
    storage: Storage,
    /**
     * `whitelist`: nur diese Slices persistieren (Android: projects); fehlt = alle wie im Browser.
     * `devChecks`: die Dev-Middlewares von RTK (immutableCheck/serializableCheck) laufen lassen — Default true
     * (Browser). Die Android-App setzt false (2026-11-02): beide laufen in Expo Go bei JEDER Action über den
     * ganzen Zustand (Tausende SUs/Kanten) und machten jede Eingabe spürbar zäh; in Production-Builds sind sie ohnehin aus.
     */
    opts: { whitelist?: (keyof RootState)[]; devChecks?: boolean } = {},
) {
    const devChecks = opts.devChecks ?? true;
    // Die Annotation ist nötig, nicht Zierde: mit `transforms` im Objektliteral
    // würde TypeScript den Zustands-Typ von `PersistConfig` aus dem Transform
    // ableiten statt aus dem Reducer — der Store verlöre dabei seine
    // Thunk-Signatur, und jedes `dispatch(thunk())` in der App wäre ein Typfehler.
    const persistConfig: PersistConfig<RootState> = {
        key: "root",
        storage,
        version: 15,
        migrate: createMigrate(migrations as never),
        transforms: [stripSavedProjects],
        ...(opts.whitelist ? { whitelist: opts.whitelist } : {}),
    };

    // Undo-Wrapper INNERHALB von persistReducer: der wiederhergestellte Stand
    // wird ganz normal persistiert (undo/undoHistory.ts).
    const persistedReducer = persistReducer(
        persistConfig,
        withUndo(withSameAsUnits(rootReducer)) as typeof rootReducer,
    );

    const store = configureStore({
        reducer: persistedReducer,
        middleware: (getDefaultMiddleware) =>
            getDefaultMiddleware({
                serializableCheck: devChecks && {
                    // UNDO_APPLY trägt ganze Slice-Schnappschüsse — serialisierbar,
                    // aber zu groß für den Dev-Check.
                    ignoredActions: [FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER, UNDO_APPLY],
                    // projects.saved = ALLE Projekt-Schnappschüsse des Ordners (2026-11-09: 49
                    // Dateien, 26 MB JSON) — beide Dev-Checks liefen bei JEDER Action darüber,
                    // Tab bei 100 % CPU / 550 MB schon ohne geöffnetes Projekt. Die Snapshots
                    // werden nur am Stück ersetzt, nie gemutiert; Prüfung dort entbehrlich.
                    ignoredPaths: ['projects.saved'],
                    warnAfter: 100,
                },
                immutableCheck: devChecks && { warnAfter: 200, ignoredPaths: ['projects.saved'] },
            }).concat(undoMiddleware),
    });

    const persistor = persistStore(store);
    return { store, persistor };
}

/**
 * WEGWERF-STORE FÜR PROBELÄUFE (2026-11-29, `features/graph/dropTrial.ts`):
 * derselbe Reducer samt Klassen-Hülle (`withSameAsUnits`), geladen mit dem
 * übergebenen Stand — ohne Persist, ohne Undo, ohne Dev-Prüfungen. Thunks
 * laufen darauf wie im echten Store, der echte bleibt unberührt.
 */
export function createTrialStore(state: RootState) {
    const { su, graph, group, period, projects, sameAs, contemporary, attribute, suType } = state;
    return configureStore({
        reducer: withSameAsUnits(rootReducer) as typeof rootReducer,
        preloadedState: { su, graph, group, period, projects, sameAs, contemporary, attribute, suType },
        middleware: (getDefaultMiddleware) => getDefaultMiddleware({ serializableCheck: false, immutableCheck: false }),
    });
}

export type AppStore = ReturnType<typeof createAppStore>["store"];
export type AppDispatch = AppStore["dispatch"];
