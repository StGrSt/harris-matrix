/**
 * VERBINDUNG Ordner ↔ Redux (2026-09-26; seit 2026-12-13 der EINZIGE Speicher —
 * Server, Konto und Datenbank sind entfallen).
 *
 * Aufgabenteilung:
 *   fileSystemAccess.ts  Schnittstellen-Aufrufe
 *   workspaceStore.ts    Ordner-Zustand, Datei-Operationen (kennt kein Redux)
 *   workspaceSync.ts     hier: Start, Einlesen, AUTOSAVE, Einstellungs-Datei
 *
 * Der ARBEITSORDNER ist die Wahrheit für Projekte: je Projekt eine Datei.
 *
 * Richtung 1 (Start, „Ordner neu einlesen"): Ordner → Projekt-Liste. JEDE
 * Projektdatei wird ein Listeneintrag — zunächst nur mit Kopfdaten (Lazy-
 * Eintrag, `projectsSlice`); der Inhalt wird beim Öffnen aus der Datei gelesen
 * und läuft dabei durch `validateProjectSnapshot` (`ensureProjectSnapshot`).
 * Auch unsere eigenen Dateien sind „von außen kommend": sie können von Hand
 * bearbeitet oder aus einer alten Fassung sein.
 *
 * Richtung 2 (laufend): Arbeitsstand → Datei. Gebündeltes Autosave auf die
 * Datei des offenen Projekts, für JEDES Projekt. Beim Verlassen/Wechseln eines
 * Projekts wandert sein Stand in den Listeneintrag und — falls noch etwas offen
 * ist — sofort in die Datei.
 *
 * OHNE ORDNER (keiner gewählt, Zugriff nicht bestätigt) ist redux-persist die
 * Arbeitskopie: das zuletzt offene Projekt wird beim Start daraus wieder in die
 * Liste gestellt, weitere Projekte der Sitzung leben nur im Speicher, bis ein
 * Ordner steht (dann werden sie hineingeschrieben).
 */

import { notifications } from '@mantine/notifications';
import { nanoid } from '@reduxjs/toolkit';

import { store, type RootState } from '../store';
import type { ProjectSnapshot } from '../types/domain';
import {
    indexProjects,
    isLazyProject,
    keepProjects,
    lazyProject,
    saveProject,
    touchProject,
} from '../slices/projectsSlice';
import { validateProjectSnapshot } from '../utils/importValidation';
import { rememberLegacySuTypes } from '../utils/legacySuTypes';
import { buildProjectSnapshot, loadProject, saveActiveProject } from '../thunks/projectThunks';
import { requestPersistentStorage } from './fileSystemAccess';
import {
    getWorkspace,
    initWorkspace,
    markDirty,
    readProjectFile,
    readSettingsText,
    scanFolder,
    subscribeWorkspace,
    writeProject,
    writeSettingsText,
    type WorkspaceStatus,
} from './workspaceStore';
import {
    emptySettings,
    sanitizeSettings,
    serializeSettings,
    type AppSettingsFile,
    type StoredLayoutPreset,
    type StoredTemplate,
    type UiSettings,
} from './settingsFile';
import { getAllTemplates, mergeTemplates, onTemplatesChanged } from './templateStore';
import { getLayoutPresets, mergeLayoutPresets, onLayoutPresetsChanged } from './presetStore';
import { THEME_STORAGE_KEY } from '../../app/themes';
import { applyLanguage, getLanguage, i18n, LANGUAGE_STORAGE_KEY, type Language } from '../../i18n';

/** Wartezeit nach der letzten Änderung, bevor geschrieben wird. */
const AUTOSAVE_DELAY_MS = 1200;

// ─── Einstellungs-Datei ────────────────────────────────────────────────────

let settings: AppSettingsFile = emptySettings();
let settingsTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSettingsWrite(): void {
    if (settingsTimer) clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => {
        settingsTimer = null;
        void writeSettingsText(serializeSettings(settings));
    }, 400);
}

/**
 * Oberflächen-Einstellung ändern: localStorage bleibt der schnelle Wert (die
 * App liest ihn beim Start, bevor der Ordner bereit ist), die Datei ist die
 * haltbare Fassung.
 */
export function saveUiSetting(patch: UiSettings): void {
    settings = { ...settings, ui: { ...settings.ui, ...patch } };
    scheduleSettingsWrite();
}

/** Vorlagen (2026-12-13, `templateStore.ts`): jede Änderung auch in die Einstellungs-Datei. */
function setStoredTemplates(all: StoredTemplate[]): void {
    settings = { ...settings, vorlagen: { ...settings.vorlagen, gespeichert: all } };
}
onTemplatesChanged(all => {
    setStoredTemplates(all);
    scheduleSettingsWrite();
});

/** Parametermasken des Graph-Screens (`presetStore.ts`): jede Änderung auch in die Einstellungs-Datei. */
function setStoredPresets(all: StoredLayoutPreset[]): void {
    settings = { ...settings, vorlagen: { ...settings.vorlagen, parameter: all } };
}
onLayoutPresetsChanged(all => {
    setStoredPresets(all);
    scheduleSettingsWrite();
});

// ─── Design-Preset als Modul-Zustand ───────────────────────────────────────
// Das Theme braucht einen eigenen kleinen Zustand, weil es SOFORT beim ersten
// Render gebraucht wird und sich später noch ändern kann — nämlich wenn der
// Ordner erst im Laufe der Sitzung bereit wird (Erstbenutzung: Ordner wählen,
// Zugriff erlauben) und die Einstellungs-Datei ein anderes Preset nennt. Ein
// direkter localStorage-Schreibvorgang würde React nicht erreichen.

let themeId: string = readLocalStorage(THEME_STORAGE_KEY) ?? 'standard';
const themeListeners = new Set<() => void>();

export function subscribeUiPrefs(listener: () => void): () => void {
    themeListeners.add(listener);
    return () => themeListeners.delete(listener);
}

export function getThemePreference(): string {
    return themeId;
}

function setThemeInternal(id: string): void {
    if (id === themeId) return;
    themeId = id;
    writeLocalStorage(THEME_STORAGE_KEY, id);
    for (const l of themeListeners) l();
}

/** Design-Preset wählen (Einstellungen-Seite). */
export function setThemePreference(id: string): void {
    setThemeInternal(id);
    saveUiSetting({ theme: id });
}

/** Sprache der Oberfläche wählen (Einstellungen-Seite). */
export function setLanguagePreference(lang: Language): void {
    applyLanguage(lang);
    writeLocalStorage(LANGUAGE_STORAGE_KEY, lang);
    saveUiSetting({ language: lang });
}

export function setColorSchemePreference(scheme: 'light' | 'dark'): void {
    saveUiSetting({ colorScheme: scheme });
}

export function setProjectsViewPreference(view: 'cards' | 'list'): void {
    saveUiSetting({ projectsView: view });
}

export function setProjectsSortPreference(sort: string): void {
    saveUiSetting({ projectsSort: sort });
}

/**
 * Einstellungen aus dem Ordner übernehmen. Die DATEI GEWINNT — sie ist der
 * haltbare Stand; localStorage kann von einem anderen Browser-Profil stammen
 * oder gelöscht worden sein. Ausnahme Vorlagen und Parametermasken: beide
 * Bestände werden vereint (was ohne Ordner gespeichert wurde, soll nicht
 * verschwinden).
 */
async function applySettingsFromFolder(): Promise<void> {
    const text = await readSettingsText();
    if (text === null) {
        // Noch keine Datei: aktuellen Zustand hineinschreiben, damit der
        // Ordner ab jetzt vollständig ist.
        settings = emptySettings();
        settings.ui = readUiFromLocalStorage();
        setStoredTemplates(getAllTemplates());
        setStoredPresets(getLayoutPresets());
        scheduleSettingsWrite();
        return;
    }
    try {
        settings = sanitizeSettings(JSON.parse(text));
    } catch {
        settings = emptySettings();
        setStoredTemplates(getAllTemplates());
        setStoredPresets(getLayoutPresets());
        notifications.show({
            color: 'yellow',
            title: i18n.t('app:fs.settingsUnreadableTitle'),
            message: i18n.t('app:fs.settingsUnreadableMessage'),
        });
        return;
    }
    if (settings.ui.theme) setThemeInternal(settings.ui.theme);
    if (settings.ui.language) {
        applyLanguage(settings.ui.language);
        writeLocalStorage(LANGUAGE_STORAGE_KEY, settings.ui.language);
    }
    if (settings.ui.projectsView) writeLocalStorage('hma-projects-view', settings.ui.projectsView);
    if (settings.ui.projectsSort) writeLocalStorage('hma-projects-sort', settings.ui.projectsSort);
    if (settings.ui.colorScheme) writeLocalStorage('mantine-color-scheme-value', settings.ui.colorScheme);
    // `vorlagen.suTypes` wird seit 2026-11-14 NICHT mehr ins Menü übernommen: das
    // Typen-Menü gehört zum Projekt (Snapshot `suTypes`). Der Eintrag in alten
    // Dateien dient nur noch als Altbestand für Projekte ohne `suTypes`.
    if (settings.vorlagen.suTypes?.length) rememberLegacySuTypes(settings.vorlagen.suTypes);
    const fromFile = settings.vorlagen.gespeichert ?? [];
    const merged = mergeTemplates(fromFile);
    if (JSON.stringify(merged) !== JSON.stringify(fromFile)) {
        setStoredTemplates(merged);
        scheduleSettingsWrite();
    }
    const presetsFromFile = settings.vorlagen.parameter ?? [];
    const mergedPresets = mergeLayoutPresets(presetsFromFile);
    if (mergedPresets.length !== presetsFromFile.length) {
        setStoredPresets(mergedPresets);
        scheduleSettingsWrite();
    }
}

/** Mantine legt seine localStorage-Werte als JSON-String ab (`"dark"`). */
function writeLocalStorage(key: string, value: string): void {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Privates Fenster / Speicher verweigert — die Datei bleibt die Wahrheit.
    }
}

function readLocalStorage(key: string): string | undefined {
    try {
        const raw = localStorage.getItem(key);
        if (raw === null) return undefined;
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === 'string' ? parsed : undefined;
    } catch {
        return undefined;
    }
}

function readUiFromLocalStorage(): UiSettings {
    const ui: UiSettings = {};
    const theme = readLocalStorage(THEME_STORAGE_KEY);
    if (theme) ui.theme = theme;
    const scheme = readLocalStorage('mantine-color-scheme-value');
    if (scheme === 'light' || scheme === 'dark') ui.colorScheme = scheme;
    const view = readLocalStorage('hma-projects-view');
    if (view === 'cards' || view === 'list') ui.projectsView = view;
    const sort = readLocalStorage('hma-projects-sort');
    if (sort) ui.projectsSort = sort;
    ui.language = getLanguage();
    return ui;
}

// ─── Ordner → Store ────────────────────────────────────────────────────────

function hasFile(id: string): boolean {
    return getWorkspace().files.some(f => f.projectId === id);
}

function savedEntry(id: string) {
    return store.getState().projects.saved.find(p => p.id === id);
}

/**
 * Projekte, deren Listeneintrag NEUER ist als ihre Datei: beim Verlassen war
 * noch etwas offen und der Ordner nicht bereit, oder das Schreiben läuft noch
 * bzw. ist gescheitert. Solche Einträge bleiben voll geladen und werden
 * geschrieben, sobald der Ordner (wieder) bereit ist.
 */
const pendingIds = new Set<string>();

/** Beim Start aus dem Arbeitsstand wiederhergestelltes Projekt (s. `restoreActiveFromWorkingCopy`). */
let restoredId: string | null = null;

/**
 * Projekte des Ordners in die Projekt-Liste übernehmen — ALLE Dateien, als
 * Lazy-Einträge (nur Kopfdaten; der Inhalt bleibt in der Datei, bis das Projekt
 * geöffnet wird). Damit bleibt die Liste EINE Liste (`projects.saved`).
 *
 * Schon voll geladene Einträge NICHT offener Projekte werden wieder zu Lazy-
 * Einträgen: die Datei ist die Wahrheit, das nächste Öffnen liest sie neu (eine
 * von außen ersetzte Datei wird so mit „Ordner neu einlesen" wirksam).
 *
 * Der ARBEITSSTAND wird dabei NICHT angefasst: die Arbeits-Slices hydriert
 * allein `loadProject`. Ein Projekt, an dem gerade gearbeitet wird, verliert
 * hier also nichts.
 */
export async function syncFromFolder(): Promise<void> {
    const { projects, skipped } = await scanFolder();
    // Ordner beim Lesen verloren (Fehler-Zustand): Liste und Einstellungen bleiben, wie sie sind.
    if (getWorkspace().status !== 'ready') return;
    await applySettingsFromFolder();
    const stubs = projects.map(entry =>
        lazyProject({ id: entry.id, name: entry.name, suCount: entry.suCount, edgeCount: entry.edgeCount }));
    const state = store.getState();
    for (const stub of stubs) {
        const cur = state.projects.saved.find(p => p.id === stub.id);
        if (cur && !isLazyProject(cur) && stub.id !== state.projects.activeId && !pendingIds.has(stub.id)) {
            store.dispatch(saveProject(stub));
        }
    }
    if (stubs.length) store.dispatch(indexProjects(stubs));
    pruneLazyWithoutFile();
    await adoptActiveEntry();

    if (skipped.length) {
        notifications.show({
            color: 'yellow',
            title: i18n.t('app:fs.skippedTitle'),
            message: i18n.t('app:fs.unreadableFiles', { count: skipped.length }),
        });
    }
}

/**
 * Lazy-Einträge ohne Datei aus der Liste nehmen (anderer Ordner gewählt, Datei
 * von außen gelöscht, Ordner vergessen) — sie ließen sich nicht mehr öffnen.
 * Voll geladene Einträge und das offene Projekt bleiben.
 */
function pruneLazyWithoutFile(): void {
    const { saved, activeId } = store.getState().projects;
    const keep = saved.filter(p => !isLazyProject(p) || p.id === activeId || hasFile(p.id)).map(p => p.id);
    if (keep.length !== saved.length) store.dispatch(keepProjects(keep));
}

/**
 * Listeneintrag des OFFENEN Projekts nach dem Einlesen: `buildProjectSnapshot`
 * nimmt Name und Import-Protokoll aus dem Eintrag — ein Lazy-Eintrag trüge
 * keines, und das nächste Autosave schriebe die Datei ohne Protokoll. Darum den
 * Eintrag aus der Datei füllen (der Arbeitsstand bleibt, wie er ist).
 */
async function adoptActiveEntry(): Promise<void> {
    const id = store.getState().projects.activeId;
    if (!id) return;
    const entry = savedEntry(id);
    if (!entry) return;
    if (isLazyProject(entry)) {
        await ensureProjectSnapshot(id);
        return;
    }
    // Aus dem Arbeitsstand wiederhergestellt, die Datei wird erst jetzt lesbar
    // (Zugriff nach dem Start bestätigt): das Import-Protokoll aus der Datei holen.
    if (restoredId !== id || !hasFile(id)) return;
    restoredId = null;
    const raw = await readProjectFile(id);
    const importLog = raw ? validateProjectSnapshot(raw).cleaned?.importLog : undefined;
    const now = savedEntry(id);
    if (importLog?.length && now && !isLazyProject(now) && !now.importLog?.length) {
        store.dispatch(saveProject({ ...now, importLog }));
    }
}

/**
 * Vollen Schnappschuss eines Listeneintrags sicherstellen (Öffnen, „Typen aus
 * anderem Projekt"): ein Lazy-Eintrag wird aus der Datei des Arbeitsordners
 * gelesen, über `validateProjectSnapshot` geprüft und per `saveProject` in die
 * Liste gestellt. null = unbekannt, Datei nicht lesbar oder unbrauchbar.
 */
export async function ensureProjectSnapshot(id: string): Promise<ProjectSnapshot | null> {
    const cur = savedEntry(id);
    if (!cur) return null;
    if (!isLazyProject(cur)) return cur;
    const raw = await readProjectFile(id);
    if (raw === null) return null;
    const { cleaned } = validateProjectSnapshot(raw);
    if (!cleaned) return null;
    // Inzwischen gelöscht oder schon voll geladen? Dann gilt der Stand der Liste.
    const now = savedEntry(id);
    if (!now) return null;
    if (!isLazyProject(now)) return now;
    store.dispatch(saveProject(cleaned));
    return cleaned;
}

/**
 * OHNE DATEI IST REDUX-PERSIST DIE ARBEITSKOPIE (2026-12-13): die Projekt-Liste
 * wird nicht persistiert (`storeCore.ts`), der Arbeitsstand und `activeId`
 * schon. Steht das zuletzt offene Projekt nach dem Einlesen nicht in der Liste
 * (kein Ordner, Zugriff noch nicht bestätigt, keine Datei), wird es aus dem
 * Arbeitsstand wieder eingetragen — sonst räumte `RequireActiveProject` die
 * `activeId` ab und die begonnene Arbeit wäre nicht mehr erreichbar.
 */
function restoreActiveFromWorkingCopy(): void {
    const state = store.getState();
    const id = state.projects.activeId;
    if (!id || state.projects.saved.some(p => p.id === id)) return;
    const name = state.graph.name?.trim();
    // Leerer Arbeitsstand ohne Namen: nichts wiederherzustellen.
    if (!name && state.su.allIds.length === 0) return;
    // Erst der Eintrag (Name), dann der Inhalt: `buildProjectSnapshot` braucht den Eintrag.
    store.dispatch(saveProject({ id, name: name || i18n.t('app:fs.restoredName'), sus: [], edges: [], groups: [], periods: [] }));
    const snapshot = buildProjectSnapshot(store.getState());
    if (snapshot) store.dispatch(saveProject(snapshot));
    restoredId = id;
}

/**
 * App-Start: Ordner suchen, ggf. einlesen, Autosave anhängen. Idempotent —
 * StrictMode ruft Effekte doppelt auf, und der Ordner darf nicht zweimal
 * eingelesen werden.
 */
let bootstrapPromise: Promise<WorkspaceStatus> | null = null;

export function bootstrapWorkspace(): Promise<WorkspaceStatus> {
    bootstrapPromise ??= (async () => {
        void requestPersistentStorage();
        const status = await initWorkspace();
        if (status === 'ready') await syncFromFolder();
        restoreActiveFromWorkingCopy();
        startAutosave();
        // Offenes Projekt ohne Datei (aus dem Arbeitsstand wiederhergestellt): gleich anlegen.
        const activeId = store.getState().projects.activeId;
        if (getWorkspace().status === 'ready' && activeId && !hasFile(activeId)) void saveActiveProjectToDisk();
        return status;
    })();
    return bootstrapPromise;
}

/**
 * Nach „Ordner wählen" bzw. „Zugriff erlauben": Ordner einlesen und alles in
 * den Ordner schreiben, was bisher nur im Speicher lag.
 */
export async function activateFolder(): Promise<void> {
    if (getWorkspace().status !== 'ready') return;
    await syncFromFolder();
    await writeUnsavedProjects();
}

/**
 * Voll geladene Projekte ohne Datei bzw. mit neuerem Listeneintrag in den
 * Ordner schreiben. Das offene Projekt schreibt das Autosave.
 */
async function writeUnsavedProjects(): Promise<void> {
    if (getWorkspace().status !== 'ready') return;
    const { saved, activeId } = store.getState().projects;
    for (const project of saved) {
        if (isLazyProject(project) || project.id === activeId) continue;
        if (hasFile(project.id) && !pendingIds.has(project.id)) continue;
        if (await writeProject(project)) pendingIds.delete(project.id);
    }
    if (activeId) {
        pendingIds.delete(activeId);
        if (!hasFile(activeId)) await saveActiveProjectToDisk();
    }
}

// ─── Store → Ordner (Autosave) ─────────────────────────────────────────────

type Refs = readonly unknown[];

let lastRefs: Refs | null = null;
let lastProjectId: string | null = null;
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
/** Der Arbeitsstand des offenen Projekts ist neuer als seine Datei. */
let dirty = false;
let started = false;

function currentRefs(): Refs {
    const s = store.getState();
    // suType seit 2026-11-14: das Typen-Menü gehört zum Projekt.
    return [s.su, s.graph, s.group, s.period, s.sameAs, s.contemporary, s.attribute, s.suType];
}

function sameRefs(a: Refs | null, b: Refs): boolean {
    if (!a || a.length !== b.length) return false;
    return a.every((v, i) => v === b[i]);
}

/** Aktuellen Stand als „geschrieben" vermerken, ohne zu schreiben. */
function captureCurrentState(): void {
    lastRefs = currentRefs();
    lastProjectId = store.getState().projects.activeId;
    dirty = false;
}

/** Arbeitsstand des offenen Projekts in seine Datei schreiben. false = kein Ordner, kein Projekt oder Schreibfehler. */
export async function saveActiveProjectToDisk(): Promise<boolean> {
    const state = store.getState();
    if (getWorkspace().status !== 'ready') return false;
    const snapshot = buildProjectSnapshot(state);
    if (!snapshot) return false;
    const refs = currentRefs();
    const ok = await writeProject(snapshot);
    if (ok) {
        // Nur „sauber", wenn seither nichts dazukam und noch dasselbe Projekt offen ist.
        if (store.getState().projects.activeId === snapshot.id && sameRefs(refs, currentRefs())) dirty = false;
        store.dispatch(touchProject({ id: snapshot.id, at: new Date().toISOString(), kind: 'saved' }));
    }
    return ok;
}

function scheduleAutosave(): void {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
        autosaveTimer = null;
        void saveActiveProjectToDisk();
    }, AUTOSAVE_DELAY_MS);
}

/** Offene Änderungen sofort schreiben (Tab wird verlassen, „Speichern"). */
export function flushAutosave(): void {
    if (autosaveTimer) {
        clearTimeout(autosaveTimer);
        autosaveTimer = null;
    }
    if (getWorkspace().status !== 'ready') return;
    void saveActiveProjectToDisk();
}

/**
 * Ein Projekt wurde verlassen (anderes geöffnet, „Projekt verlassen"): sein
 * Arbeitsstand wandert in den Listeneintrag — sonst lüde das nächste Öffnen in
 * dieser Sitzung einen veralteten Eintrag — und, falls noch etwas offen war,
 * sofort in die Datei. Die Arbeits-Slices tragen in diesem Moment noch das
 * verlassene Projekt (`setActiveProject`/`clearActiveProject` fassen sie nicht
 * an); ein gelöschtes Projekt hat keinen Listeneintrag mehr und fällt heraus.
 */
function settlePrevious(state: RootState, id: string, wasDirty: boolean): void {
    const snapshot = buildProjectSnapshot({ ...state, projects: { ...state.projects, activeId: id } });
    if (!snapshot) return;
    store.dispatch(saveProject(snapshot));
    if (!wasDirty) return;
    pendingIds.add(id);
    if (getWorkspace().status !== 'ready') return;
    void writeProject(snapshot).then(ok => {
        if (ok) pendingIds.delete(id);
    });
}

function startAutosave(): void {
    if (started) return;
    started = true;
    captureCurrentState();

    store.subscribe(() => {
        const state = store.getState();
        const activeId = state.projects.activeId;

        // Projektwechsel ist keine Änderung: Stand übernehmen, das verlassene
        // Projekt abschließen. Ein Projekt, das noch keine Datei hat (gerade
        // angelegt oder importiert), wird sofort angelegt.
        if (activeId !== lastProjectId) {
            const previous = lastProjectId;
            const wasDirty = dirty || autosaveTimer !== null;
            if (autosaveTimer) {
                clearTimeout(autosaveTimer);
                autosaveTimer = null;
            }
            // Sicherheitsnetz: nur abschließen, wenn die Arbeits-Slices noch die
            // zuletzt für das verlassene Projekt gesehenen sind — sonst landete
            // fremder Inhalt unter dessen Id.
            const intact = sameRefs(lastRefs, currentRefs());
            // Vor `settlePrevious`: dessen `saveProject` ruft diesen Listener erneut.
            captureCurrentState();
            if (previous && intact) settlePrevious(state, previous, wasDirty);
            if (activeId && getWorkspace().status === 'ready' && !hasFile(activeId)) scheduleAutosave();
            return;
        }
        if (!activeId) return;

        const refs = currentRefs();
        if (sameRefs(lastRefs, refs)) return;
        lastRefs = refs;
        dirty = true;
        // Ohne Ordner bleibt es beim Vermerk; geschrieben wird, sobald er bereit ist.
        if (getWorkspace().status !== 'ready') return;
        markDirty();
        scheduleAutosave();
    });

    // Der Ordner kann später bereit werden (Zugriff erlaubt) — liegen dann
    // Änderungen dieser Sitzung vor, werden sie geschrieben (ohne Änderung
    // bleibt die Datei, wie sie ist). Wird er vergessen, verlieren die Lazy-
    // Einträge ihre Datei.
    let lastStatus = getWorkspace().status;
    subscribeWorkspace(() => {
        const status = getWorkspace().status;
        if (status === lastStatus) return;
        lastStatus = status;
        if (status === 'ready' && dirty && store.getState().projects.activeId) scheduleAutosave();
        if (status === 'none') pruneLazyWithoutFile();
    });

    if (typeof window !== 'undefined') {
        // `pagehide` ist der zuverlässige Zeitpunkt; `beforeunload` kommt nicht
        // in allen Fällen. Der Schreibvorgang ist asynchron und kann beim
        // Schließen abgeschnitten werden — darum bündeln wir kurz (1,2 s) und
        // schreiben bei jedem Tab-Wechsel mit.
        window.addEventListener('pagehide', flushAutosave);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') flushAutosave();
        });
    }
}

/**
 * Frisch angelegtes oder importiertes Projekt sofort in den Ordner schreiben,
 * ohne auf das Autosave zu warten (Neues Projekt, Import-Assistent, Datei
 * öffnen, Beispielprojekt). Ohne bereiten Ordner: false.
 */
export function writeSnapshotToDisk(snapshot: ProjectSnapshot): Promise<boolean> {
    return writeProject(snapshot);
}

// ─── Speichern unter ───────────────────────────────────────────────────────

/**
 * „Speichern unter…" (2026-11-12): das offene Projekt unter neuem Namen als
 * NEUES Projekt (neue Id) anlegen und darin weiterarbeiten. Vorher wird der
 * Stand des Originals gesichert (Liste und Datei) — sonst gingen die Eingaben
 * der letzten Sekunden (Autosave-Bündelung) im Original verloren.
 */
export function saveProjectAs(rawName: string): ProjectSnapshot | null {
    const name = rawName.trim();
    if (!name) return null;
    if (!store.dispatch(saveActiveProject())) return null;
    flushAutosave();
    const original = buildProjectSnapshot(store.getState());
    if (!original) return null;
    const copy: ProjectSnapshot = { ...original, id: nanoid(), name };
    store.dispatch(saveProject(copy));
    void writeProject(copy);
    store.dispatch(loadProject(copy.id));
    return copy;
}
