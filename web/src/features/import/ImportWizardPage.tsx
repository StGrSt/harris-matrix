import {
    ActionIcon,
    Alert,
    Badge,
    Box,
    Button,
    Card,
    Checkbox,
    Collapse,
    Code,
    Divider,
    FileButton,
    Group,
    Loader,
    Modal,
    MultiSelect,
    Radio,
    Select,
    Stack,
    Stepper,
    Table,
    Text,
    TextInput,
    Title,
    Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
    IconArrowDown,
    IconArrowUp,
    IconCalendar,
    IconCalendarOff,
    IconLink,
    IconLinkOff,
    IconDownload,
    IconFileSpreadsheet,
    IconInfoCircle,
    IconRobot,
    IconSwitchVertical,
    IconUpload,
    IconTable,
    IconAlertTriangle,
} from '@tabler/icons-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { PageHeader } from '../../app/components/PageHeader';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectContemporaryPairs } from '../../state/slices/contemporarySlice';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAllGroups } from '../../state/slices/groupSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { appendProjectImportLog, saveProject, selectActiveProjectId } from '../../state/slices/projectsSlice';
import { importLogEntryFrom, withImportLog } from '../../state/utils/importLog';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { selectAllSuTypes } from '../../state/slices/suTypeSlice';
import { applyEntityMergePlan, applyGraphMergePlan } from '../../state/thunks/mergeThunks';
import { loadProject } from '../../state/thunks/projectThunks';
import { writeSnapshotToDisk } from '../../state/fs/workspaceSync';
import { ensureSuTypeDefs } from '../../state/thunks/suTypeThunks';
import { ATTRIBUTE_LIMITS, type AttributeValueType, type ID, type ProjectSnapshot } from '../../state/types/domain';
import { applyImportedAttributes } from '../../state/thunks/attributeThunks';
import { ATTRIBUTE_VALUE_TYPES, isAttributeValueType } from '../../state/utils/attributes';
import type { EntityResolution } from '../../state/utils/entityMerge';
import { planEntityMerge } from '../../state/utils/entityMerge';
import type { GraphCandidate, NameNormalization } from '../../state/utils/graphMerge';
import { candidateNameKey, planMerge } from '../../state/utils/graphMerge';
import type { ImportFinding } from '../../state/utils/importValidation';
import { validateProjectSnapshot } from '../../state/utils/importValidation';
import { runBusy } from '../../app/busyStore';
import { FindingsList } from './FindingsList';
import { FilterStep } from './FilterStep';
import { MergeResolutionTable } from './MergeResolutionTable';
import { applyTableFilter, describeFilter, filterFeatureRows, isActive, type TableFilter } from './pipeline/rowFilter';
import { applyImportFixes, describeFix, sameFix, type ImportFix } from './pipeline/manualFixes';
import { validationReportBaseName, validationReportJson, validationReportMarkdown } from './pipeline/validationReport';
import { downloadText } from '../graph/svgExport';
import { GraphPreview } from './GraphPreview';
import { TableInspectButton } from './TableInspectModal';
import { CSV_LIMITS, distinctCounts, distinctValues, parseCsv, type ImportTable } from './pipeline/csv';

/** Spalten als Select-Optionen „Spalte · n Werte" (verschiedene, nicht leere Werte). */
function columnOptions(table: ImportTable): { value: string; label: string }[] {
    const counts = distinctCounts(table);
    return table.headers.map(h => ({ value: h, label: i18n.t('import:columnDistinct', { name: h, count: counts.get(h) ?? 0 }) }));
}
import { looksLikeGeoJson, parseGeoJson } from '../geo/geojsonRead';
import { attributeTables, featureLayers, GPKG_LIMITS, isSqliteBytes, type GpkgFeatureLayer } from '../geo/geopackageRead';
import { addGeoLayer, guessJoinColumn } from '../geo/geoStore';
import { openSqlite } from '../geo/sqlJs';
import {
    collectGroupPhaseNames,
    collectPeriodRegistry,
    orderGroupColumns,
    orderedPreorder,
    type ImportedSuType,
    type OrderedEntity,
} from './pipeline/entities';
import { GROUP_NAME_MAX_LEN } from '../../state/types/domain';
import { executeMapping, type MappingResult } from './pipeline/executeMapping';
import {
    MAX_GROUP_COLUMNS,
    DEFAULT_GROUP_DISPLAY_SEPARATOR,
    GROUP_DISPLAY_RULES,
    GROUP_DISPLAY_SEPARATOR_MAX,
    MAX_SUBPHASE_COLUMNS,
    PROFILE_FILE_SUFFIX,
    groupColumnsOf,
    type GroupDisplayRule,
    validateMappingProfile,
    type AttributeColumnMapping,
    type EntityTableMapping,
    type MappingProfile,
    type PeriodTableMapping,
    type ProfileTables,
    type RelationColumnMapping,
    type RelationKind,
    type RelationRef,
    type SuTypeTableMapping,
} from './pipeline/mappingProfile';
import {
    loadOllamaConfig,
    listOllamaModels,
    saveOllamaConfig,
    suggestProfileWithOllama,
    type OllamaConfig,
} from './pipeline/ollama';
import {
    connectedNodeCount,
    pickSampleSubgraphs,
    SMALL_GRAPH_LIMIT,
} from './pipeline/sampleSubgraphs';
import { tablesFromJson, tablesFromXml } from './pipeline/structured';
import { suggestProfile, suggestTypeMap, type SuggestTables } from './pipeline/suggestProfile';

/**
 * Rolle einer geladenen Tabelle. Seit 2026-09-14 auch Entitäten-Tabellen:
 * Gruppen/Untergruppen, Perioden/Phasen, SU-Typen/Subtypen — je eine
 * Tabelle (eine Zeile je Entität ODER je SU↔Entität, s. mappingProfile.ts).
 */
type TableRole = 'sus' | 'relations' | 'both' | 'groups' | 'periods' | 'types' | 'ignore';

interface WizardFile {
    key: string;
    table: ImportTable;
}

/**
 * KATEGORIEN STATT TABELLEN-ROLLEN (2026-11-04: unklar war, was mit einer
 * oder mehreren Tabellen gemeint ist; eine Tabelle kann Typ-Informationen
 * UND Datierung haben, im Dropdown ging nur eines). Schritt 1
 * fragt je Kategorie, WELCHE Tabelle sie enthält; dieselbe Tabelle darf für
 * mehrere Kategorien stehen. Pflicht ist nur `sus` (oder Relationen, aus denen
 * die SUs abgeleitet werden). Steht eine Kategorie auf der SU-Tabelle, liefern
 * deren Spalten die Information (SU-Karte); steht sie auf einer anderen
 * Tabelle, gibt es eine eigene Zuordnungs-Karte (Entitäten-Tabelle); steht sie
 * auf „nicht vorhanden", verschwinden die Felder aus der Zuordnung
 * (`restrictProfile`). Attribute kommen nur aus Spalten der SU-Tabelle.
 */
type Category = 'sus' | 'relations' | 'groups' | 'periods' | 'types' | 'attributes';
const CATEGORIES: Category[] = ['sus', 'relations', 'groups', 'periods', 'types', 'attributes'];
type Assignment = Record<Category, string | null>;
const EMPTY_ASSIGNMENT: Assignment = { sus: null, relations: null, groups: null, periods: null, types: null, attributes: null };
/** Ohne Relations-Tabelle: leere Tabelle, damit Heuristik und Executor unverändert laufen. */
const EMPTY_RELATIONS: ImportTable = { name: '', headers: ['from', 'to'], rows: [], notes: [] };

/** Vorbelegung der Kategorien aus der Tabellen-Heuristik (`guessRole`) und den SU-Spalten. */
function guessAssignment(files: WizardFile[]): Assignment {
    const roles = files.map(f => ({ key: f.key, table: f.table, role: guessRole(f.table, files.length === 1) }));
    const first = (pred: (r: TableRole) => boolean) => roles.find(r => pred(r.role))?.key ?? null;
    const sus = first(r => r === 'sus' || r === 'both');
    const suHeads = roles.find(r => r.key === sus)?.table.headers.map(h => h.toLowerCase()) ?? [];
    const suHas = (re: RegExp) => suHeads.some(h => re.test(h));
    return {
        sus,
        relations: first(r => r === 'relations' || r === 'both'),
        groups: first(r => r === 'groups') ?? (sus && suHas(/grupp|group|komplex/) ? sus : null),
        periods: first(r => r === 'periods') ?? (sus && suHas(/period|periode|phase|datierung|dating/) ? sus : null),
        types: first(r => r === 'types') ?? (sus && suHas(/typ|type|ansprache|^art$/) ? sus : null),
        attributes: sus,
    };
}

/**
 * Profil auf die Zuordnung beschneiden: Felder nicht zugeordneter Kategorien
 * fliegen (die Zuordnungs-Karte zeigt sie dann auch nicht); Entitäten-
 * Abschnitte nur für Kategorien auf einer EIGENEN Tabelle; ohne Relationen
 * zeigt das Profil auf die leere Tabelle.
 */
function restrictProfile(p: MappingProfile, a: Assignment): MappingProfile {
    const su = { ...p.su };
    const next: MappingProfile = { ...p, su };
    if (!a.periods) { delete su.periodColumn; delete su.phaseColumn; delete su.subphaseColumns; delete su.periodColorColumn; }
    if (!a.groups) { delete su.groupColumns; delete su.groupColumn; delete su.subgroupColumn; delete su.groupPhaseColumn; delete su.groupPhaseLevel; delete su.hierarchySeparator; delete next.groupPhaseOrder; }
    if (!a.types) { delete su.typeColumn; delete su.subtypeColumn; }
    if (!a.attributes) delete su.attributeColumns;
    if (!a.groups || a.groups === a.sus) delete next.groups;
    if (!a.periods || a.periods === a.sus) delete next.periods;
    if (!a.types || a.types === a.sus) delete next.suTypes;
    if (!a.relations) {
        su.source = 'table';
        next.relations = { fromColumn: 'from', toColumn: 'to', direction: p.relations.direction || 'from-younger' };
    }
    return next;
}

interface PipelineResult {
    findings: ImportFinding[];
    cleaned: ProjectSnapshot | null;
    /** Typ-Definitionen, die der Commit anlegt (app-weit, nicht im Snapshot). */
    suTypes: ImportedSuType[];
    /** Manuelle Korrekturen, die in diesem Lauf nichts getroffen haben. */
    staleFixes?: ImportFix[];
}

// Optionslisten mit Beschriftung: als Funktionen, damit die Texte beim
// Rendern in der aktuellen Sprache entstehen (nie auf Modul-Ebene).
function kindOptions(): { value: RelationKind; label: string }[] {
    return [
        { value: 'edge', label: i18n.t('import:kinds.edge') },
        { value: 'edge-inverted', label: i18n.t('import:kinds.edgeInverted') },
        { value: 'same-as', label: i18n.t('import:kinds.sameAs') },
        { value: 'contemporary', label: i18n.t('import:kinds.contemporary') },
        { value: 'ignore', label: i18n.t('import:kinds.ignore') },
    ];
}

/** Bedeutung einer weiteren Relations-Spalte (ohne „Ignorieren" — dann Spalte entfernen). */
function columnKindOptions(): { value: RelationKind; label: string }[] {
    return kindOptions().filter(o => o.value !== 'ignore');
}

function refOptions(): { value: RelationRef; label: string }[] {
    return [
        { value: 'auto', label: i18n.t('import:refs.auto') },
        { value: 'id', label: i18n.t('import:refs.id') },
        { value: 'name', label: i18n.t('import:refs.name') },
    ];
}

/** Kandidat für die Tabellen-Rolle anhand von Tabellenname und Headern raten. */
function guessRole(table: ImportTable, isOnly: boolean): TableRole {
    if (isOnly) return 'both';
    const name = table.name.toLowerCase();
    // Tabellen des eigenen GeoPackage-Exports („datei.gpkg:su" …, geopackageWriter.ts):
    // die Heuristik unten läse `su` wegen younger_bound/older_bound als Relationen.
    const gpkgTable = name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : null;
    if (gpkgTable === 'su') return 'sus';
    if (gpkgTable === 'relation') return 'relations';
    if (gpkgTable === 'period') return 'periods';
    if (gpkgTable === 'su_group') return 'groups';
    const heads = table.headers.map(h => h.toLowerCase());
    const has = (re: RegExp) => heads.some(h => re.test(h));
    const relish = has(/from|von|to|nach|über|ueber|unter|above|below|relation|younger|older/);
    const descish = has(/beschreib|description|typ|type|periode|phase/);
    // Entitäten-Tabellen: erst der Dateiname (periods.csv, gruppen.csv …),
    // dann Struktur-Spalten — aber nicht bei Tabellen, die wie eine
    // Kontextliste aussehen (Kennung + Typ/Beschreibung).
    if (!relish) {
        if (/period|periode|phase/.test(name)) return 'periods';
        if (/grupp|group|komplex/.test(name)) return 'groups';
        if (/typ|type/.test(name)) return 'types';
    }
    const contextish = has(/kontext|context|befund|^su$|^label$/) && has(/typ|type|position|beschreib|description/);
    if (!relish && !contextish) {
        if (has(/shape|form/)) return 'types';
        const structural = has(/parent|eltern|mutter|übergeordnet|uebergeordnet|member|mitglied/);
        if (structural && has(/period|periode|phase/)) return 'periods';
        if (structural && has(/grupp|group/)) return 'groups';
    }
    if (relish && !descish) return 'relations';
    if (descish && !relish) return 'sus';
    return relish ? 'relations' : 'sus';
}

/**
 * Feld-Label mit Hilfe-Tooltip (Info-Icon). Für Select/TextInput/Radio.Group
 * als `label` verwenden — hover/focus/touch öffnen den Tooltip.
 */
function FieldLabel({ text, help }: { text: string; help: string }) {
    return (
        <Group gap={4} wrap="nowrap" component="span" display="inline-flex">
            <span>{text}</span>
            <Tooltip
                label={help}
                multiline
                w={320}
                withArrow
                position="top-start"
                events={{ hover: true, focus: true, touch: true }}
            >
                <Box
                    component="span"
                    style={{ display: 'inline-flex', cursor: 'help', color: 'var(--mantine-color-dimmed)' }}
                    // Im <label> eines Felds: ein Klick aufs Info-Symbol darf das Feld nicht öffnen.
                    onClick={(e: { preventDefault: () => void }) => e.preventDefault()}
                >
                    <IconInfoCircle size={14} />
                </Box>
            </Tooltip>
        </Group>
    );
}

/**
 * Fehlende Profil-Abschnitte für zugewiesene Entitäten-Tabellen mit dem
 * Heuristik-Vorschlag auffüllen (Zuordnungs-Karte und Pipeline sehen so
 * dieselbe Vorbelegung).
 */
function withEntityFallbacks(
    profile: MappingProfile,
    suTable: ImportTable | undefined,
    relationTable: ImportTable,
    tables: SuggestTables,
): MappingProfile {
    const needGroups = tables.groupTable && !profile.groups;
    const needPeriods = tables.periodTable && !profile.periods;
    const needTypes = tables.typeTable && !profile.suTypes;
    if (!needGroups && !needPeriods && !needTypes) return profile;
    const s = suggestProfile(suTable, relationTable, tables);
    return {
        ...profile,
        groups: needGroups ? s.groups : profile.groups,
        periods: needPeriods ? s.periods : profile.periods,
        suTypes: needTypes ? s.suTypes : profile.suTypes,
    };
}

function downloadJson(data: unknown, filename: string): void {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

/** Abgleich-Badges der Merge-Zuordnung (gleiches Vokabular wie der Foto-Import). */
const VIA_META: Record<string, { labelKey: 'via.exact' | 'via.fuzzy' | 'via.override' | 'via.new' | 'via.ambiguous'; color: string }> = {
    exact: { labelKey: 'via.exact', color: 'teal' },
    fuzzy: { labelKey: 'via.fuzzy', color: 'blue' },
    override: { labelKey: 'via.override', color: 'grape' },
    new: { labelKey: 'via.new', color: 'gray' },
    ambiguous: { labelKey: 'via.ambiguous', color: 'orange' },
};

/**
 * Der komplette Import-Wizard. `intoProject` schaltet das Ziel um
 * (2026-07-26): false = eigenständiger Import, legt IMMER ein
 * neues Projekt an (wie bisher, `/app/import`); true = Import IN das
 * aktive Projekt — nach der Stichproben-Vorschau folgt ein Übernahme-
 * Schritt mit Namens-Abgleich gegen die vorhandenen SUs (dieselbe
 * planMerge-Maschinerie wie der Foto-Import: Kanten gegen den gemergten
 * Graphen validiert, Zyklen verworfen, ein Undo-Schritt). Seit 2026-09-14
 * wandern dabei auch Gruppen/Untergruppen, Perioden/Phasen und Typen mit
 * (`planEntityMerge`, Abgleich per Name, Overrides je Entität).
 */
export function ImportWizard({ intoProject = false }: { intoProject?: boolean }) {
    const { t } = useTranslation(['import', 'common']);
    const dispatch = useAppDispatch();
    const navigate = useNavigate();

    const [step, setStep] = useState(0);
    const [files, setFilesRaw] = useState<WizardFile[]>([]);
    /** Kategorie → Schlüssel der Tabelle (2026-11-04); null = nicht vorhanden. */
    const [assignment, setAssignmentRaw] = useState<Assignment>(EMPTY_ASSIGNMENT);
    /**
     * GEODATEN BEIM IMPORT (2026-11-04, Geodaten wurden nicht erkannt und
     * ließen sich erst im bestehenden Projekt laden): Feature-Tabellen aus
     * GeoPackage und GeoJSON werden hier gemerkt und beim Übernehmen als
     * Karten-Ebenen des Projekts abgelegt (`geoStore`), Schlüssel = die SU-
     * Namensspalte, wenn die Ebene zugleich die SU-Tabelle ist.
     */
    const [geoLayers, setGeoLayers] = useState<{ fileName: string; tableName: string; layer: GpkgFeatureLayer }[]>([]);
    const [takeGeo, setTakeGeo] = useState(true);
    const [projectName, setProjectName] = useState('');
    const [profile, setProfile] = useState<MappingProfile | null>(null);
    const [chronoConfirmed, setChronoConfirmed] = useState(false);
    const [previewConfirmed, setPreviewConfirmed] = useState(false);
    /**
     * Schritt 3 in ZWEI Stufen (2026-11-06): zuerst die Konflikte mit
     * Vorschlägen zum manuellen Beheben; erst nach „Rest automatisch
     * bereinigen" die Zusammenfassung, getrennt nach „von dir behoben" und
     * „automatisch bereinigt". Jeder Pipeline-Lauf setzt die Stufe zurück.
     */
    const [cleanupConfirmed, setCleanupConfirmed] = useState(false);
    const [result, setResult] = useState<PipelineResult | null>(null);
    const [committed, setCommitted] = useState(false);
    /**
     * Manuelle Korrekturen aus der Validierung (2026-10-06): Relationen und
     * Perioden-Zuweisungen, die der Nutzer per Klick gestrichen hat. Gelten
     * für jeden Pipeline-Lauf, bis er sie verwirft (Rückfrage beim Zurück
     * zur Zuordnung) oder die Dateien wechselt.
     */
    const [fixes, setFixes] = useState<ImportFix[]>([]);
    /**
     * Zeilen-Filter je Tabelle (Schritt „Filtern", 2026-11-11): Tabellen-
     * Schlüssel → Spalten-Filter. Alles ab der Zuordnung sieht nur die
     * gefilterten Zeilen (`filteredFiles`).
     */
    const [filters, setFilters] = useState<Record<string, TableFilter>>({});
    /** Rückfrage „Korrekturen behalten?" — Zielschritt, oder null. */
    const [keepFixesTarget, setKeepFixesTarget] = useState<number | null>(null);

    /**
     * Tabellen ändern → Zuordnung neu vorbelegen (bestehende Wahl bleibt, solange
     * ihre Tabelle noch da ist) und der Profil-Vorschlag wird neu gerechnet.
     */
    const setFiles = (next: WizardFile[]) => {
        setFilesRaw(next);
        setGeoLayers(prev => prev.filter(g => next.some(f => f.table.name === g.tableName)));
        const guessed = guessAssignment(next);
        const keys = new Set(next.map(f => f.key));
        setAssignmentRaw(prev => Object.fromEntries(
            CATEGORIES.map(c => [c, prev[c] && keys.has(prev[c]) ? prev[c] : guessed[c]]),
        ) as Assignment);
        setFilters(prev => Object.fromEntries(Object.entries(prev).filter(([k]) => keys.has(k))));
        setProfile(null);
        setFixes([]);
    };
    const setAssignment = (next: Assignment) => {
        setAssignmentRaw(next);
        setProfile(null);
        setFixes([]);
    };
    /** Zurück zur Zuordnung — mit Rückfrage, wenn Korrekturen anliegen. */
    const goBack = (target: number) => {
        if (fixes.length > 0 && target <= 2 && step >= 3) setKeepFixesTarget(target);
        else setStep(target);
    };

    // ── Merge-Zustand (nur intoProject): Namens-Abgleich wie im Foto-Import ─
    const allSus = useAppSelector(selectAllSus);
    const storeEdges = useAppSelector(selectEdges);
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);
    const storeGroups = useAppSelector(selectAllGroups);
    const storePeriods = useAppSelector(selectAllPeriods);
    const storeSuTypes = useAppSelector(selectAllSuTypes);
    const activeProjectId = useAppSelector(selectActiveProjectId);
    const [normalization, setNormalization] = useState<NameNormalization>('exact');
    const [overrides, setOverrides] = useState<Map<string, ID | 'new'>>(new Map());
    const [groupOverrides, setGroupOverrides] = useState<Map<ID, ID | 'new'>>(new Map());
    const [periodOverrides, setPeriodOverrides] = useState<Map<ID, ID | 'new'>>(new Map());

    // Kandidat aus dem bereinigten Snapshot: ids → Namen (planMerge arbeitet
    // auf Namen; die frischen Import-ids sind für den Merge bedeutungslos).
    // Beschreibung/Typ/Subtyp gehen mit — sie landen nur auf NEUEN SUs.
    const mergeCandidate = useMemo<GraphCandidate | null>(() => {
        if (!intoProject || !result?.cleaned) return null;
        const nameOf = new Map(result.cleaned.sus.map(s => [s.id, s.name]));
        return {
            nodes: result.cleaned.sus.map(s => ({
                name: s.name, description: s.description, type: s.type, subtype: s.subtype, meta: s.meta,
            })),
            edges: result.cleaned.edges
                .map(e => ({ from: nameOf.get(e.from) ?? '', to: nameOf.get(e.to) ?? '' }))
                .filter(e => e.from && e.to),
            sameAs: (result.cleaned.sameAs ?? [])
                .map(p => [nameOf.get(p.a) ?? '', nameOf.get(p.b) ?? ''] as [string, string])
                .filter(([a, b]) => a && b),
            contemporary: (result.cleaned.contemporary ?? [])
                .map(p => [nameOf.get(p.a) ?? '', nameOf.get(p.b) ?? ''] as [string, string])
                .filter(([a, b]) => a && b),
        };
    }, [intoProject, result]);
    // Zeitgleich-Paare zählen für die Merge-Validierung wie Gleichsetzungen
    // (gleiche Konvention wie der planGraphMerge-Thunk).
    const mergePlan = useMemo(() => {
        if (!mergeCandidate) return null;
        return planMerge(
            {
                sus: allSus, edges: storeEdges, sameAs: [...sameAsPairs, ...contemporaryPairs],
                contemporary: contemporaryPairs, periods: storePeriods,
            },
            mergeCandidate,
            { normalization, overrides },
        );
    }, [mergeCandidate, allSus, storeEdges, sameAsPairs, contemporaryPairs, storePeriods, normalization, overrides]);

    // Gruppen/Perioden/Typen des Kandidaten gegen das Projekt einplanen.
    const entityPlan = useMemo(() => {
        if (!mergePlan || !result?.cleaned) return null;
        const storeIdOfName = new Map<string, ID>();
        for (const r of mergePlan.resolutions) if (r.suId) storeIdOfName.set(r.name, r.suId);
        for (const s of mergePlan.newSus) storeIdOfName.set(s.name, s.id);
        const suIdOf = new Map<ID, ID>();
        for (const s of result.cleaned.sus) {
            const sid = storeIdOfName.get(candidateNameKey(s.name));
            if (sid) suIdOf.set(s.id, sid);
        }
        const suGroup = new Map<ID, ID>();
        for (const g of storeGroups) for (const m of g.members) if (!suGroup.has(m)) suGroup.set(m, g.id);
        const suPeriod = new Map<ID, ID>();
        for (const p of storePeriods) for (const m of p.members) if (!suPeriod.has(m)) suPeriod.set(m, p.id);
        return planEntityMerge(
            { groups: storeGroups, periods: storePeriods, suGroup, suPeriod, suTypes: storeSuTypes },
            result.cleaned,
            result.suTypes,
            suIdOf,
            { groupOverrides, periodOverrides },
        );
    }, [mergePlan, result, storeGroups, storePeriods, storeSuTypes, groupOverrides, periodOverrides]);

    // ── abgeleitete Tabellen ─────────────────────────────────────────────────
    /** Tabellen nach dem Filter-Schritt — Quelle für Zuordnung, Heuristik und Executor. */
    const filteredFiles = useMemo(
        () => files.map(f => { const table = applyTableFilter(f.table, filters[f.key]); return table === f.table ? f : { ...f, table }; }),
        [files, filters],
    );
    const tableOf = (key: string | null) => (key ? filteredFiles.find(f => f.key === key)?.table : undefined);
    const suTable = useMemo(() => tableOf(assignment.sus), [filteredFiles, assignment.sus]); // eslint-disable-line react-hooks/exhaustive-deps
    /** Vom Filter entfernte SU-Zeilen — Relationen dorthin verwirft der Executor. */
    const filteredOutSuRows = useMemo(() => {
        const raw = files.find(f => f.key === assignment.sus)?.table;
        if (!raw || !suTable || raw === suTable) return undefined;
        const kept = new Set(suTable.rows);
        return raw.rows.filter(r => !kept.has(r));
    }, [files, assignment.sus, suTable]);
    /** Ohne Relations-Tabelle die leere Tabelle — Heuristik und Executor laufen unverändert. */
    const relationTable = useMemo(() => tableOf(assignment.relations) ?? EMPTY_RELATIONS, [filteredFiles, assignment.relations]); // eslint-disable-line react-hooks/exhaustive-deps
    // Entitäten-Tabellen nur, wenn die Kategorie auf einer EIGENEN Tabelle steht (sonst SU-Spalten).
    const separate = (c: 'groups' | 'periods' | 'types') => (assignment[c] && assignment[c] !== assignment.sus ? tableOf(assignment[c]) : undefined);
    const groupTable = useMemo(() => separate('groups'), [filteredFiles, assignment]); // eslint-disable-line react-hooks/exhaustive-deps
    const periodTable = useMemo(() => separate('periods'), [filteredFiles, assignment]); // eslint-disable-line react-hooks/exhaustive-deps
    const typeTable = useMemo(() => separate('types'), [filteredFiles, assignment]); // eslint-disable-line react-hooks/exhaustive-deps
    /** Profil setzen — immer auf die Zuordnung beschnitten. */
    const applyProfile = (p: MappingProfile) => setProfile(restrictProfile(p, assignment));
    const profileTables: ProfileTables = { suTable, relationTable, groupTable, periodTable, typeTable };
    const suggestTables: SuggestTables = { groupTable, periodTable, typeTable };

    /**
     * Perioden-Baum, wie ihn der Executor anlegen wird (Preorder mit Tiefe)
     * — Quelle der Chronologie-UI. Geschwister-Reihenfolge folgt
     * `profile.periodOrder` (Pfad-Labels); ohne sie kommt die Ausgangs-Folge
     * vom Executor, der sie aus den Relationen ableitet (sonst Sortier-
     * Spalte/Auftreten). Der erste Handgriff schreibt `periodOrder` fest.
     */
    /**
     * Probelauf des Executors mit dem aktuellen Profil (ohne Validierung des
     * Ergebnisses) — liefert die aus den Relationen abgeleitete Chronologie
     * und die gekürzten Anzeigenamen der Gruppen für die Vorschau.
     */
    const previewResult = useMemo<MappingResult | null>(() => {
        if (!profile) return null;
        const tables = { groupTable, periodTable, typeTable };
        const active = withEntityFallbacks(restrictProfile(profile, assignment), suTable, relationTable, tables);
        const check = validateMappingProfile(active, { suTable, relationTable, ...tables });
        if (!check.ok) return null;
        return executeMapping({
            suTable: check.profile.su.source === 'table' ? suTable : undefined,
            filteredOutSuRows,
            relationTable,
            groupTable: check.profile.groups ? groupTable : undefined,
            periodTable: check.profile.periods ? periodTable : undefined,
            typeTable: check.profile.suTypes ? typeTable : undefined,
            profile: check.profile,
            projectName: '',
        });
    }, [profile, assignment, suTable, relationTable, groupTable, periodTable, typeTable, filteredOutSuRows]);
    const periodTree = useMemo<OrderedEntity[]>(() => {
        if (!profile) return [];
        const reg = collectPeriodRegistry(profile, suTable, periodTable);
        const order = profile.periodOrder && profile.periodOrder.length > 0 ? profile.periodOrder : previewResult?.periodOrder;
        return orderedPreorder(reg, order, profile.periods?.orderDirection);
    }, [profile, suTable, periodTable, previewResult]);
    /** Gruppen, deren Anzeigename gekürzt wird: voller Name → Anzeigename. */
    const groupNamePreview = useMemo(
        () => (previewResult?.snapshot.groups ?? [])
            .filter(g => g.fullName)
            .map(g => ({ full: g.fullName!, display: g.name })),
        [previewResult],
    );
    /** Attribute aus Spalten, wie der Probelauf sie anlegt (Name = Spalte, erkannter Typ). */
    const attributePreview = useMemo(
        () => (previewResult?.snapshot.attributes ?? []).map(a => ({ name: a.name, type: a.type })),
        [previewResult],
    );
    const periodOrder = useMemo(() => periodTree.map(e => e.label), [periodTree]);

    // ── Schritt 1: Dateien ───────────────────────────────────────────────────
    /** Dateien lesen + parsen, mit Beschäftigt-Overlay (2026-10-22; große CSVs blockierten die Oberfläche ohne Rückmeldung). */
    function handleFiles(picked: File[]) {
        return runBusy(t('wizard.busyFiles'), () => readFiles(picked));
    }
    async function readFiles(picked: File[]) {
        const next: WizardFile[] = [...files];
        for (const file of picked) {
            const lower = file.name.toLowerCase();
            // GeoPackage/SQLite (2026-11-03): binär, eigenes Limit — sql.js hält die Datei im Speicher.
            const isGpkg = /\.(gpkg|sqlite|db)$/.test(lower);
            const limit = isGpkg ? GPKG_LIMITS.fileBytes : CSV_LIMITS.fileBytes;
            if (file.size > limit) {
                notifications.show({
                    color: 'red', title: t('notify.fileTooLargeTitle'),
                    message: t('notify.fileTooLarge', { name: file.name, mb: Math.round(limit / 1024 / 1024) }),
                });
                continue;
            }
            let tables: ImportTable[];
            const geo: typeof geoLayers = [];
            try {
                if (isGpkg) {
                    const bytes = new Uint8Array(await file.arrayBuffer());
                    if (!isSqliteBytes(bytes)) throw new Error(t('notify.notSqlite'));
                    const db = await openSqlite(bytes);
                    try {
                        tables = attributeTables(db, file.name);
                        for (const layer of featureLayers(db)) geo.push({ fileName: file.name, tableName: `${file.name}:${layer.tableName}`, layer });
                    } finally { db.close(); }
                } else {
                    const text = await file.text();
                    if (lower.endsWith('.geojson') || (lower.endsWith('.json') && looksLikeGeoJson(text))) {
                        const r = parseGeoJson(text, file.name);
                        tables = [r.table];
                        geo.push({ fileName: file.name, tableName: r.table.name, layer: r.layer });
                    } else if (lower.endsWith('.json')) tables = tablesFromJson(text, file.name);
                    else if (lower.endsWith('.xml')) tables = tablesFromXml(text, file.name);
                    else tables = [parseCsv(text, file.name)];
                }
            } catch (err) {
                notifications.show({
                    color: 'red', title: t('notify.fileUnreadableTitle', { name: file.name }),
                    message: err instanceof Error ? err.message : t('notify.unknownError'),
                });
                continue;
            }
            for (const table of tables) {
                if (table.headers.length === 0) continue;
                next.push({ key: `${table.name}-${next.length}`, table });
            }
            if (geo.some(g => g.layer.rows.some(r => r.wkb))) setGeoLayers(prev => [...prev, ...geo.filter(g => g.layer.rows.some(r => r.wkb))]);
            if (tables.every(t => t.headers.length === 0)) {
                notifications.show({ color: 'red', title: t('notify.emptyFileTitle'), message: t('notify.emptyFile', { name: file.name }) });
            }
        }
        setFiles(next);
        if (!projectName && picked[0]) setProjectName(picked[0].name.replace(/\.[^.]+$/, ''));
    }

    function goToMapping() {
        if (!suTable && !assignment.relations) return;
        void runBusy(t('wizard.busySuggest'), () => {
            if (!profile) applyProfile(suggestProfile(suTable, relationTable, suggestTables));
            setStep(2);
        });
    }

    // ── Schritt 2 → 3: Pipeline laufen lassen ────────────────────────────────
    /** Pipeline (Executor → Korrekturen → Validierung) mit Beschäftigt-Overlay. */
    function runPipeline(profileOverride?: MappingProfile, fixesOverride?: ImportFix[]) {
        void runBusy(t('wizard.busyPipeline'), () => runPipelineNow(profileOverride, fixesOverride));
    }
    function runPipelineNow(profileOverride?: MappingProfile, fixesOverride?: ImportFix[]) {
        const activeFixes = fixesOverride ?? fixes;
        let active = profileOverride ?? profile;
        if (!active) return;
        // Tabelle zugewiesen, aber kein Profil-Abschnitt (z. B. Profil aus
        // Datei ohne Gruppen-Teil): der Heuristik-Vorschlag füllt die Lücke —
        // derselbe, den die Zuordnungs-Karte anzeigt.
        active = withEntityFallbacks(restrictProfile(active, assignment), suTable, relationTable, suggestTables);
        const check = validateMappingProfile(active, profileTables);
        if (!check.ok) {
            notifications.show({ color: 'red', title: t('notify.mappingIncomplete'), message: check.error });
            return;
        }
        // Ohne Reihenfolge im Profil leitet der Executor sie selbst ab (dieselbe,
        // die die Chronologie-Karte zeigt) und meldet Widersprüche der Relationen.
        const manualOrder = !!check.profile.periodOrder && check.profile.periodOrder.length > 0;
        const effective: MappingProfile = manualOrder && periodOrder.length > 0
            ? { ...check.profile, periodOrder }
            : check.profile;
        const mapping = executeMapping({
            suTable: effective.su.source === 'table' ? suTable : undefined,
            filteredOutSuRows,
            relationTable,
            groupTable: effective.groups ? groupTable : undefined,
            periodTable: effective.periods ? periodTable : undefined,
            typeTable: effective.suTypes ? typeTable : undefined,
            profile: effective,
            projectName: projectName.trim() || t('wizard.defaultProjectName'),
        });
        // Manuelle Korrekturen VOR der Validierung — sie sollen die Befunde
        // auflösen, die der Nutzer gerade bearbeitet hat.
        const fixed = applyImportFixes(mapping.snapshot, activeFixes);
        const validation = validateProjectSnapshot(fixed.snapshot);
        setResult({
            findings: [...mapping.findings, ...(fixed.finding ? [fixed.finding] : []), ...validation.findings],
            cleaned: validation.cleaned,
            suTypes: mapping.suTypes,
            staleFixes: fixed.stale,
        });
        setPreviewConfirmed(false);
        setCleanupConfirmed(false);
        setStep(3);
    }

    /** Korrektur per Klick aus der Validierung — sofort neu rechnen. */
    function applyFix(fix: ImportFix) {
        if (fixes.some(f => sameFix(f, fix))) return;
        const next = [...fixes, fix];
        setFixes(next);
        runPipeline(undefined, next);
    }
    /** Validierungs-Bericht als Datei (Markdown zum Lesen, JSON zum Weiterverarbeiten). */
    function saveValidationReport(format: 'md' | 'json') {
        if (!result) return;
        const createdAt = new Date().toISOString();
        const input = {
            projectName: projectName.trim() || t('wizard.defaultProjectName'),
            sources: files
                .map(f => ({ name: f.table.name, role: CATEGORIES.filter(c => assignment[c] === f.key).join('+') }))
                .filter(x => x.role),
            findings: result.findings,
            cleaned: result.cleaned,
            fixes,
            createdAt,
        };
        const base = validationReportBaseName(input.projectName, createdAt);
        if (format === 'md') downloadText(validationReportMarkdown(input), `${base}.md`, 'text/markdown');
        else downloadText(validationReportJson(input), `${base}.json`, 'application/json');
    }
    function removeFix(index: number) {
        const next = fixes.filter((_, i) => i !== index);
        setFixes(next);
        runPipeline(undefined, next);
    }

    /**
     * Notausgang aus der Stichproben-Prüfung: Chronologie-Richtung im Profil
     * drehen und die Pipeline sofort neu laufen lassen (zurück zur
     * Validierung — deren Findings ändern sich mit der Richtung).
     */
    function flipDirection() {
        if (!profile) return;
        const flipped: MappingProfile = {
            ...profile,
            relations: {
                ...profile.relations,
                direction: profile.relations.direction === 'from-younger' ? 'from-older' : 'from-younger',
            },
        };
        setProfile(flipped);
        notifications.show({
            color: 'blue', title: t('notify.flippedTitle'),
            message: t('notify.flipped'),
        });
        runPipeline(flipped);
    }

    /** Quellen dieses Imports im Klartext (Import-Protokoll). */
    function importSources(): string {
        return files.filter(f => CATEGORIES.some(c => assignment[c] === f.key)).map(f => {
            const active = Object.entries(filters[f.key] ?? {}).filter(([, cf]) => isActive(cf));
            if (active.length === 0) return f.table.name;
            const rows = filteredFiles.find(x => x.key === f.key)?.table.rows.length ?? 0;
            const desc = active.map(([col, cf]) => `${col} ${describeFilter(cf, t('filter.empty'))}`).join('; ');
            return t('filter.logSource', { name: f.table.name, shown: rows, total: f.table.rows.length, filters: desc });
        }).join(', ');
    }

    function commit() {
        if (!result?.cleaned) return;
        void runBusy(t('wizard.busyCommit'), () => commitNow());
    }
    /**
     * Erkannte Geodaten als Karten-Ebenen des Projekts ablegen (IndexedDB).
     * Ist die Ebene zugleich die SU-Tabelle, ist der Schlüssel die SU-Namens-
     * spalte (bzw. Kennung) und der Vergleich läuft über den SU-Namen.
     */
    async function attachGeoLayers(projectId: ID): Promise<number> {
        if (!takeGeo || geoLayers.length === 0) return 0;
        let n = 0;
        // Vom Filter-Schritt entfernte SUs (Kennung + Name, klein), ohne Namen, die eine behaltene SU trägt.
        const suKeyCols = [profile?.su.idColumn, profile?.su.nameColumn].filter((c): c is string => !!c);
        const keptSuKeys = new Set<string>();
        const droppedSuKeys = new Set<string>();
        if (suTable && filteredOutSuRows?.length) {
            const idxs = suKeyCols.map(c => suTable.headers.indexOf(c)).filter(i => i >= 0);
            for (const row of suTable.rows) for (const i of idxs) keptSuKeys.add((row[i] ?? '').trim().toLowerCase());
            for (const row of filteredOutSuRows) for (const i of idxs) {
                const k = (row[i] ?? '').trim().toLowerCase();
                if (k && !keptSuKeys.has(k)) droppedSuKeys.add(k);
            }
        }
        for (const g of geoLayers) {
            const isSuTable = !!suTable && g.tableName === suTable.name;
            const suKey = profile?.su.nameColumn ?? profile?.su.idColumn;
            const join = isSuTable && suKey && g.layer.columns.includes(suKey)
                ? { joinColumn: suKey, joinTarget: 'name' as const }
                : { joinColumn: guessJoinColumn(g.layer.columns), joinTarget: 'name' as const };
            // Nur Features des gefilterten Imports (2026-11-11): (1) Filter der eigenen Tabelle,
            // (2) bei fremder Ebene Features, deren Verknüpfungs-Wert eine weggefilterte SU ist.
            const ownKey = files.find(f => f.table.name === g.tableName)?.key;
            let rows = filterFeatureRows(g.layer.columns, g.layer.rows, ownKey ? filters[ownKey] : undefined);
            if (!isSuTable && join.joinColumn && droppedSuKeys.size > 0) {
                const jc = join.joinColumn;
                rows = rows.filter(r => !droppedSuKeys.has((r.props[jc] ?? '').trim().toLowerCase()));
            }
            if (!rows.some(r => r.wkb)) continue;
            const layer = rows === g.layer.rows ? g.layer : { ...g.layer, rows };
            try {
                await addGeoLayer(projectId, g.fileName, layer, join);
                n++;
            } catch (err) {
                notifications.show({ color: 'red', title: t('geo.failedTitle'), message: err instanceof Error ? err.message : String(err) });
            }
        }
        if (n > 0) notifications.show({ color: 'teal', title: t('geo.attachedTitle'), message: t('geo.attached', { count: n }) });
        return n;
    }

    function commitNow() {
        if (!result?.cleaned) return;
        // Was die Prüfung verworfen/geändert hat, wandert ins Projekt (Präsentations-HTML, 2026-10-21).
        const project = withImportLog(result.cleaned, importLogEntryFrom(result.findings, 'import', importSources()));
        dispatch(saveProject(project));
        dispatch(loadProject(project.id));
        void attachGeoLayers(project.id);
        // Sofort in den Arbeitsordner (2026-09-26), nicht erst mit der ersten
        // Änderung — ein Import ist der Moment, in dem Daten entstehen.
        void writeSnapshotToDisk(project);
        // Typen sind app-weit: fehlende Definitionen anlegen, sonst sind die
        // importierten Typen im Typen-Menü unsichtbar.
        const created = dispatch(ensureSuTypeDefs(result.suTypes));
        setCommitted(true);
        notifications.show({
            color: 'teal', title: t('notify.importDoneTitle'),
            message: t('notify.importDone', { name: result.cleaned.name })
                + (created.typesCreated + created.subtypesCreated > 0
                    ? t('notify.importDoneTypes', { types: created.typesCreated, subtypes: created.subtypesCreated })
                    : t('notify.importDoneEnd')),
        });
        navigate('/app/project/dashboard');
    }

    /** intoProject: bestätigte Merge-Pläne in den Store übernehmen (EIN Undo-Schritt). */
    function commitMerge() {
        if (!mergePlan || !entityPlan || !result?.cleaned) return;
        void runBusy(t('wizard.busyMerge'), () => commitMergeNow());
    }
    function commitMergeNow() {
        if (!mergePlan || !entityPlan || !result?.cleaned) return;
        const g = dispatch(applyGraphMergePlan(mergePlan));
        const s = dispatch(applyEntityMergePlan(entityPlan, { groups: result.cleaned.groups, periods: result.cleaned.periods }));
        // Prüfung der Quelldaten + Übernahme-Plan (dort verworfene Relationen/Zuordnungen).
        const logEntry = importLogEntryFrom(
            [...result.findings, ...mergePlan.findings, ...entityPlan.findings], 'merge', importSources(),
        );
        if (logEntry && activeProjectId) dispatch(appendProjectImportLog({ id: activeProjectId, entry: logEntry }));
        if (activeProjectId) void attachGeoLayers(activeProjectId);
        setCommitted(true);
        const parts = [
            t('notify.mergeNewSus', { n: mergePlan.newSus.length }),
            t('notify.mergeRelations', { n: mergePlan.newEdges.length }),
            t('notify.mergeSameAs', { n: mergePlan.newSameAs.length }),
        ];
        if (g.contemporaryAdded + g.contemporaryRejected > 0) {
            parts.push(t('notify.mergeContemporary', { n: g.contemporaryAdded })
                + (g.contemporaryRejected > 0 ? t('notify.mergeContemporaryRejected', { n: g.contemporaryRejected }) : ''));
        }
        if (s.groupsCreated > 0 || s.groupMembers > 0) parts.push(t('notify.mergeGroups', { created: s.groupsCreated, members: s.groupMembers + s.groupCascaded }));
        if (s.periodsCreated > 0 || s.periodMembers > 0) {
            parts.push(t('notify.mergePeriods', { created: s.periodsCreated, members: s.periodMembers })
                + (s.periodRejected > 0 ? t('notify.mergePeriodsRejected', { n: s.periodRejected }) : ''));
        }
        if (s.typesCreated + s.subtypesCreated > 0) parts.push(t('notify.mergeTypes', { types: s.typesCreated, subtypes: s.subtypesCreated }));
        // Attribute aus Spalten (2026-10-31): Definitionen per Name abgleichen, Werte nur auf NEUE SUs.
        if (result.cleaned.attributes?.length && result.cleaned.suAttributes) {
            const newIdOfName = new Map(mergePlan.newSus.map(su => [su.name, su.id]));
            const suIdOf = new Map<ID, ID>();
            for (const su of result.cleaned.sus) {
                const sid = newIdOfName.get(candidateNameKey(su.name));
                if (sid) suIdOf.set(su.id, sid);
            }
            const a = dispatch(applyImportedAttributes(result.cleaned.attributes, result.cleaned.suAttributes, suIdOf));
            if (a.defsCreated + a.valuesSet > 0) parts.push(t('notify.mergeAttributes', { defs: a.defsCreated, values: a.valuesSet }));
            if (a.skipped.length > 0) parts.push(t('notify.mergeAttributesSkipped', { names: a.skipped.join(', ') }));
        }
        notifications.show({
            color: s.periodRejected + g.contemporaryRejected > 0 ? 'yellow' : 'teal', title: t('notify.mergeDoneTitle'),
            message: t('notify.mergeDone', { parts: parts.join(' · ') }),
            autoClose: 8000,
        });
        if (s.periodLinkNotes.length > 0) {
            notifications.show({
                color: 'orange', title: t('notify.linkedSubphases'),
                message: s.periodLinkNotes.join(' · '),
                autoClose: false,
            });
        }
        navigate('/app/project/graph');
    }

    // ── Profil-Helfer ────────────────────────────────────────────────────────
    const patchSu = (patch: Partial<MappingProfile['su']>) =>
        setProfile(p => (p ? { ...p, su: { ...p.su, ...patch } } : p));
    const patchRel = (patch: Partial<MappingProfile['relations']>) =>
        setProfile(p => (p ? { ...p, relations: { ...p.relations, ...patch } } : p));

    function loadProfileFile(file: File | null) {
        if (!file) return;
        file.text().then(text => {
            let raw: unknown;
            try {
                raw = JSON.parse(text);
            } catch {
                notifications.show({ color: 'red', title: t('notify.profileInvalidTitle'), message: t('notify.profileNotJson') });
                return;
            }
            const check = validateMappingProfile(raw, profileTables);
            if (!check.ok) {
                notifications.show({ color: 'red', title: t('notify.profileMismatchTitle'), message: check.error });
                return;
            }
            applyProfile(check.profile);
            notifications.show({ color: 'teal', title: t('notify.profileLoadedTitle'), message: t('notify.profileLoaded', { name: check.profile.name }) });
        });
    }

    const errorCount = result?.findings.filter(f => f.severity === 'error').length ?? 0;
    // Konflikte = Befunde mit Analyse (Zyklen, Perioden-, Zeitgleich-Konflikte):
    // die kann der Nutzer gezielt lösen. Alles andere bereinigt die Pipeline
    // strukturell (Dubletten, fehlende Endpunkte …) — ohne Wahlmöglichkeit.
    const conflicts = result?.findings.filter(f => f.analysis) ?? [];
    const autoResolved = result?.findings.filter(f => f.code !== 'manual-fix' && (f.resolution === 'dropped' || f.resolution === 'cleared')) ?? [];
    const notes = result?.findings.filter(f => f.code !== 'manual-fix' && f.resolution !== 'dropped' && f.resolution !== 'cleared') ?? [];
    const inConflictStage = !cleanupConfirmed && conflicts.length > 0;
    // Zahl der PROBLEME, nicht der Befunde (2026-11-06, „2 Konflikte" bei
    // 18 Fehlern war missverständlich): je Befund seine Einträge (Zuweisungen,
    // Relationen, Paare), mindestens eins.
    const conflictProblems = conflicts.reduce((n, f) => n + Math.max(1, f.details?.length ?? 0), 0);

    /** Liste der manuellen Korrekturen (beide Stufen). */
    const fixesRows = (
        <Stack gap={2}>
            {fixes.map((f, i) => {
                const stale = (result?.staleFixes ?? []).some(s => sameFix(s, f));
                return (
                    <Group key={i} gap="xs" wrap="nowrap">
                        <Text size="xs" style={{ flex: 1 }} c={stale ? 'dimmed' : undefined}>
                            {describeFix(f)}{stale ? t('validation.fixStale') : ''}
                        </Text>
                        <Button size="compact-xs" variant="subtle" onClick={() => removeFix(i)}>{t('validation.undoFix')}</Button>
                    </Group>
                );
            })}
        </Stack>
    );

    return (
        <Stack gap="lg">
            <PageHeader
                title={intoProject ? t('wizard.titleInto') : t('wizard.titleNew')}
                subtitle={intoProject ? t('wizard.subtitleInto') : t('wizard.subtitleNew')}
            />
            <Modal opened={keepFixesTarget !== null} onClose={() => setKeepFixesTarget(null)} title={t('wizard.keepFixesTitle')} centered>
                <Stack gap="sm">
                    <Text size="sm">
                        {t('wizard.keepFixesText', { count: fixes.length })}
                    </Text>
                    <Stack gap={2}>
                        {fixes.map((f, i) => <Text key={i} size="xs" c="dimmed">• {describeFix(f)}</Text>)}
                    </Stack>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setKeepFixesTarget(null)}>{t('common:cancel')}</Button>
                        <Button variant="subtle" color="red" onClick={() => { setFixes([]); setStep(keepFixesTarget ?? 2); setKeepFixesTarget(null); }}>
                            {t('wizard.discard')}
                        </Button>
                        <Button onClick={() => { setStep(keepFixesTarget ?? 2); setKeepFixesTarget(null); }}>{t('wizard.keep')}</Button>
                    </Group>
                </Stack>
            </Modal>
            <Stepper active={step} onStepClick={i => { if (i < step && !committed) goBack(i); }} size="sm">
                <Stepper.Step label={t('steps.files')} description={t('steps.filesDesc')}>
                    <FilesStep
                        files={files}
                        setFiles={setFiles}
                        assignment={assignment}
                        setAssignment={setAssignment}
                        geoLayers={geoLayers.map(g => ({ name: g.layer.identifier, file: g.fileName, count: g.layer.rows.filter(r => r.wkb).length }))}
                        takeGeo={takeGeo}
                        setTakeGeo={setTakeGeo}
                        onPick={handleFiles}
                        projectName={projectName}
                        setProjectName={setProjectName}
                        intoProject={intoProject}
                        canContinue={(!!suTable || !!assignment.relations) && (intoProject || projectName.trim().length > 0)}
                        onContinue={() => setStep(1)}
                    />
                </Stepper.Step>
                <Stepper.Step label={t('steps.filter')} description={t('steps.filterDesc')}>
                    <FilterStep
                        tables={files
                            .map(f => ({ key: f.key, table: f.table, categories: CATEGORIES.filter(c => c !== 'attributes' && assignment[c] === f.key).map(c => t(`assign.${c}`)) }))
                            .filter(x => x.categories.length > 0)}
                        filters={filters}
                        setFilters={setFilters}
                        onBack={() => setStep(0)}
                        onContinue={goToMapping}
                    />
                </Stepper.Step>
                <Stepper.Step label={t('steps.mapping')} description={t('steps.mappingDesc')}>
                    {profile && (
                        <MappingStep
                            profile={profile}
                            setProfile={applyProfile}
                            assignment={assignment}
                            patchSu={patchSu}
                            patchRel={patchRel}
                            suTable={suTable}
                            relationTable={relationTable}
                            groupTable={groupTable}
                            periodTable={periodTable}
                            typeTable={typeTable}
                            periodTree={periodTree}
                            groupNamePreview={groupNamePreview}
                            attributePreview={attributePreview}
                            chronoConfirmed={chronoConfirmed}
                            setChronoConfirmed={setChronoConfirmed}
                            onLoadProfile={loadProfileFile}
                            onBack={() => setStep(1)}
                            onContinue={() => runPipeline()}
                        />
                    )}
                </Stepper.Step>
                <Stepper.Step label={t('steps.validation')} description={t('steps.validationDesc')}>
                    {result && inConflictStage && (
                        /* Stufe 1: Konflikte zuerst manuell beheben. */
                        <Stack gap="md">
                            {/* Ein Rot je Ansicht (2026-11-28): Hinweis und Knopf rot wie die Befunde, nicht orange. */}
                            <Alert color="red" icon={<IconAlertTriangle size={18} />} title={t('validation.conflictsTitle', { count: conflictProblems, findings: conflicts.length })}>
                                {t('validation.conflictsIntro')}
                            </Alert>
                            <FindingsList findings={conflicts} onFix={applyFix} hideCounts />
                            {fixes.length > 0 && (
                                <Card padding="sm" withBorder>
                                    <Text size="sm" fw={600} mb={4}>{t('validation.fixesTitle', { count: fixes.length })}</Text>
                                    <Text size="xs" c="dimmed" mb={6}>{t('validation.fixesHelp')}</Text>
                                    {fixesRows}
                                </Card>
                            )}
                            <Group justify="space-between">
                                <Button variant="default" onClick={() => goBack(2)}>{t('validation.backToMapping')}</Button>
                                <Button color="red" variant="subtle" onClick={() => setCleanupConfirmed(true)}>
                                    {t('validation.autoCleanup', { count: conflictProblems })}
                                </Button>
                            </Group>
                        </Stack>
                    )}
                    {result && !inConflictStage && (
                        /* Stufe 2: Dokumentation — von dir behoben / automatisch bereinigt / Hinweise. */
                        <Stack gap="md">
                            <Card padding="sm" withBorder>
                                <Text size="sm" fw={600} mb={4}>{t('validation.byUserTitle', { count: fixes.length })}</Text>
                                {fixes.length === 0 ? (
                                    <Text size="xs" c="dimmed">{t('validation.byUserNone')}</Text>
                                ) : (
                                    <>
                                        <Text size="xs" c="dimmed" mb={6}>{t('validation.fixesHelp')}</Text>
                                        {fixesRows}
                                    </>
                                )}
                            </Card>
                            <Card padding="sm" withBorder>
                                <Text size="sm" fw={600} mb={4}>{t('validation.autoTitle', { count: autoResolved.length })}</Text>
                                <Text size="xs" c="dimmed" mb={6}>{t('validation.autoIntro')}</Text>
                                {autoResolved.length === 0
                                    ? <Text size="xs" c="dimmed">{t('validation.autoNone')}</Text>
                                    : <FindingsList findings={autoResolved} />}
                            </Card>
                            {notes.length > 0 && (
                                <Card padding="sm" withBorder>
                                    <Text size="sm" fw={600} mb={4}>{t('validation.notesTitle', { count: notes.length })}</Text>
                                    <FindingsList findings={notes} />
                                </Card>
                            )}
                            {!result.cleaned && (
                                <Alert color="red">
                                    {t('validation.unusable')}
                                </Alert>
                            )}
                            {result.cleaned && (
                                <Text size="sm" c="dimmed">
                                    {t('validation.result', {
                                        sus: result.cleaned.sus.length,
                                        edges: result.cleaned.edges.length,
                                        sameAs: result.cleaned.sameAs?.length ?? 0,
                                        contemporary: result.cleaned.contemporary?.length ?? 0,
                                        groups: result.cleaned.groups.length,
                                        groupPhases: result.cleaned.groupPhases?.length ?? 0,
                                        periods: result.cleaned.periods.length,
                                        types: result.suTypes.length,
                                        subtypes: result.suTypes.reduce((n, st) => n + st.subtypes.length, 0),
                                        attributes: result.cleaned.attributes?.length ?? 0,
                                    })}
                                    {errorCount > 0 && t('validation.resultCleaned')}
                                </Text>
                            )}
                            <Group justify="space-between">
                                <Group gap="xs">
                                    <Button variant="default" onClick={() => goBack(2)}>{t('validation.backToMapping')}</Button>
                                    {conflicts.length > 0 && (
                                        <Button variant="default" onClick={() => setCleanupConfirmed(false)}>{t('validation.backToConflicts')}</Button>
                                    )}
                                    <Tooltip label={t('validation.reportMdTooltip')} withArrow>
                                        <Button variant="default" leftSection={<IconDownload size={16} />} onClick={() => saveValidationReport('md')}>
                                            {t('validation.reportMd')}
                                        </Button>
                                    </Tooltip>
                                    <Tooltip label={t('validation.reportJsonTooltip')} withArrow>
                                        <Button variant="default" leftSection={<IconDownload size={16} />} onClick={() => saveValidationReport('json')}>
                                            .json
                                        </Button>
                                    </Tooltip>
                                </Group>
                                <Button disabled={!result.cleaned} onClick={() => setStep(4)}>
                                    {t('validation.toPreview')}
                                </Button>
                            </Group>
                        </Stack>
                    )}
                </Stepper.Step>
                <Stepper.Step label={t('steps.preview')} description={t('steps.previewDesc')}>
                    {result?.cleaned && (
                        <Stack gap="md">
                            <PreviewStep
                                cleaned={result.cleaned}
                                confirmed={previewConfirmed}
                                setConfirmed={setPreviewConfirmed}
                                onFlipDirection={flipDirection}
                            />
                            <Group justify="space-between">
                                <Group gap="xs">
                                    <Button variant="default" onClick={() => goBack(2)}>{t('validation.backToMapping')}</Button>
                                    {profile && (
                                        <Button
                                            variant="default"
                                            leftSection={<IconDownload size={16} />}
                                            onClick={() => downloadJson(
                                                { ...profile, periodOrder: periodOrder.length > 0 ? periodOrder : undefined },
                                                `${profile.name.replace(/[^a-z0-9-_]/gi, '_').toLowerCase()}${PROFILE_FILE_SUFFIX}`,
                                            )}
                                        >
                                            {t('previewNav.saveProfile')}
                                        </Button>
                                    )}
                                </Group>
                                <Tooltip
                                    label={t('previewNav.lockedTooltip')}
                                    disabled={previewConfirmed}
                                    withArrow
                                >
                                    {intoProject ? (
                                        <Button onClick={() => setStep(5)} disabled={committed || !previewConfirmed}>
                                            {t('previewNav.toMerge')}
                                        </Button>
                                    ) : (
                                        <Button onClick={commit} disabled={committed || !previewConfirmed}>
                                            {errorCount > 0 ? t('previewNav.importCleaned') : t('previewNav.createProject')}
                                        </Button>
                                    )}
                                </Tooltip>
                            </Group>
                        </Stack>
                    )}
                </Stepper.Step>
                {intoProject && (
                    <Stepper.Step label={t('steps.merge')} description={t('steps.mergeDesc')}>
                        {mergePlan && entityPlan && result?.cleaned && (
                            <Stack gap="md" mt="md">
                                <Group align="flex-end">
                                    <Select
                                        label={t('merge.normalization')}
                                        description={t('merge.normalizationDesc')}
                                        data={[
                                            { value: 'exact', label: t('merge.exactOnly') },
                                            { value: 'fuzzy', label: t('merge.fuzzy') },
                                        ]}
                                        value={normalization}
                                        onChange={v => v && setNormalization(v as NameNormalization)}
                                        w={420}
                                    />
                                </Group>
                                <MergeResolutionTable
                                    resolutions={mergePlan.resolutions}
                                    sus={allSus}
                                    onOverride={(name, v) => {
                                        const next = new Map(overrides);
                                        next.set(name, v);
                                        setOverrides(next);
                                    }}
                                />

                                {entityPlan.groups.length > 0 && (
                                    <EntityMergeTable
                                        title={t('common:groups')}
                                        help={t('merge.groupsHelp')}
                                        resolutions={entityPlan.groups}
                                        options={storeGroups.map(g => ({ value: g.id, label: g.name }))}
                                        onOverride={(candId, v) => {
                                            const next = new Map(groupOverrides);
                                            next.set(candId, v);
                                            setGroupOverrides(next);
                                        }}
                                    />
                                )}
                                {entityPlan.periods.length > 0 && (
                                    <EntityMergeTable
                                        title={t('assign.periods')}
                                        help={t('merge.periodsHelp')}
                                        resolutions={entityPlan.periods}
                                        options={(() => {
                                            const parentName = new Map<ID, string>();
                                            for (const p of storePeriods) for (const c of p.subPeriodIds ?? []) parentName.set(c, p.name);
                                            return storePeriods.map(p => ({
                                                value: p.id,
                                                label: parentName.has(p.id) ? `${parentName.get(p.id)} / ${p.name}` : p.name,
                                            }));
                                        })()}
                                        onOverride={(candId, v) => {
                                            const next = new Map(periodOverrides);
                                            next.set(candId, v);
                                            setPeriodOverrides(next);
                                        }}
                                    />
                                )}
                                {(entityPlan.newTypes.length > 0 || entityPlan.newSubtypes.length > 0) && (
                                    <Text size="sm">
                                        {t('merge.typesMenu', {
                                            types: entityPlan.newTypes.length,
                                            typeList: entityPlan.newTypes.length > 0 ? ` (${entityPlan.newTypes.map(nt => nt.name).join(', ')})` : '',
                                            subtypes: entityPlan.newSubtypes.length,
                                            subtypeList: entityPlan.newSubtypes.length > 0 ? ` (${entityPlan.newSubtypes.map(s => `${s.typeName}: ${s.name}`).join(', ')})` : '',
                                        })}
                                    </Text>
                                )}

                                <FindingsList findings={[...mergePlan.findings, ...entityPlan.findings]} />
                                <Text size="sm" c="dimmed">
                                    {t('merge.summary', {
                                        sus: mergePlan.newSus.length,
                                        edges: mergePlan.newEdges.length,
                                        sameAs: mergePlan.newSameAs.length,
                                        contemporary: mergePlan.newContemporary.length,
                                        skipped: mergePlan.skippedEdges.length,
                                        groups: entityPlan.groups.filter(g => g.targetId === null).length,
                                        periods: entityPlan.periods.filter(p => p.targetId === null).length,
                                    })}
                                </Text>
                                <Group justify="space-between">
                                    <Button variant="default" onClick={() => setStep(4)} disabled={committed}>
                                        {t('merge.backToPreview')}
                                    </Button>
                                    <Button onClick={commitMerge} disabled={committed}>
                                        {t('merge.apply')}
                                    </Button>
                                </Group>
                            </Stack>
                        )}
                    </Stepper.Step>
                )}
            </Stepper>
        </Stack>
    );
}

export default function ImportWizardPage() {
    return <ImportWizard />;
}

// ─── Übernahme: Entitäten-Abgleich ───────────────────────────────────────────

function EntityMergeTable({
    title, help, resolutions, options, onOverride,
}: {
    title: string;
    help: string;
    resolutions: EntityResolution[];
    options: { value: ID; label: string }[];
    onOverride: (candidateId: ID, target: ID | 'new') => void;
}) {
    const { t } = useTranslation('import');
    return (
        <Card padding="md">
            <Title order={6} mb="xs"><FieldLabel text={title} help={help} /></Title>
            <Box style={{ overflowX: 'auto' }}>
                <Table withTableBorder striped>
                    <Table.Thead>
                        <Table.Tr>
                            <Table.Th>{t('merge.importCol')}</Table.Th>
                            <Table.Th>{t('merge.matching')}</Table.Th>
                            <Table.Th>{t('merge.becomes')}</Table.Th>
                        </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                        {resolutions.map(r => {
                            const meta = VIA_META[r.via];
                            return (
                                <Table.Tr key={r.candidateId}>
                                    <Table.Td fw={600}>{r.label}</Table.Td>
                                    <Table.Td><Badge variant="light" color={meta.color}>{t(meta.labelKey)}</Badge></Table.Td>
                                    <Table.Td>
                                        <Select
                                            searchable
                                            data={[{ value: 'new', label: t('merge.createNew') }, ...options.map(o => ({ value: o.value, label: `= ${o.label}` }))]}
                                            value={r.targetId ?? 'new'}
                                            onChange={v => { if (v) onOverride(r.candidateId, v === 'new' ? 'new' : v); }}
                                        />
                                    </Table.Td>
                                </Table.Tr>
                            );
                        })}
                    </Table.Tbody>
                </Table>
            </Box>
        </Card>
    );
}

// ─── Schritt 1: Dateien ──────────────────────────────────────────────────────

function FilesStep({
    files, setFiles, assignment, setAssignment, geoLayers, takeGeo, setTakeGeo, onPick, projectName, setProjectName, intoProject, canContinue, onContinue,
}: {
    files: WizardFile[];
    setFiles: (f: WizardFile[]) => void;
    assignment: Assignment;
    setAssignment: (a: Assignment) => void;
    /** Erkannte Karten-Ebenen (GeoPackage/GeoJSON) mit Feature-Zahl. */
    geoLayers: { name: string; file: string; count: number }[];
    takeGeo: boolean;
    setTakeGeo: (v: boolean) => void;
    onPick: (files: File[]) => void;
    projectName: string;
    setProjectName: (n: string) => void;
    /** true = Import in das aktive Projekt (kein Projektname nötig). */
    intoProject: boolean;
    canContinue: boolean;
    onContinue: () => void;
}) {
    const { t } = useTranslation(['import', 'common']);
    const tableOptions = files.map(f => ({ value: f.key, label: f.table.name }));
    return (
        <Stack gap="md" mt="md">
            <Group>
                <FileButton
                    onChange={onPick}
                    accept=".csv,.json,.geojson,.xml,.gpkg,.sqlite,.db,text/csv,application/geo+json,application/json,text/xml,application/xml,text/plain,application/geopackage+sqlite3,application/x-sqlite3"
                    multiple
                >
                    {props => (
                        <Button {...props} leftSection={<IconUpload size={16} />}>
                            {t('files.pick')}
                        </Button>
                    )}
                </FileButton>
                <Text size="sm" c="dimmed" style={{ flex: 1, minWidth: 260 }}>
                    {t('files.help')}
                </Text>
            </Group>

            {files.length > 0 && (
                <Stack gap="sm">
                    {files.map((f, idx) => (
                        <Card key={f.key} padding="md">
                            <Group justify="space-between" wrap="nowrap" align="flex-start">
                                <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
                                    <Group gap="xs">
                                        <IconFileSpreadsheet size={18} stroke={1.6} />
                                        <Text fw={500} truncate>{f.table.name}</Text>
                                        <Badge variant="light" color="gray">
                                            {t('table.size', { rows: f.table.rows.length, cols: f.table.headers.length })}
                                        </Badge>
                                    </Group>
                                    <Text size="xs" c="dimmed" truncate>
                                        {t('files.columns', { list: f.table.headers.join(', ') })}
                                    </Text>
                                    {f.table.notes.map((n, i) => (
                                        <Text key={i} size="xs" c="orange">{n}</Text>
                                    ))}
                                </Stack>
                                <Group gap="xs" wrap="nowrap">
                                    <TableInspectButton table={f.table} />
                                    <Button
                                        variant="subtle" color="red"
                                        onClick={() => setFiles(files.filter((_, i) => i !== idx))}
                                    >
                                        {t('common:remove')}
                                    </Button>
                                </Group>
                            </Group>
                            {f.table.rows.length > 0 && (
                                <Box style={{ overflowX: 'auto' }} mt="sm">
                                    <Table withTableBorder withColumnBorders striped>
                                        <Table.Thead>
                                            <Table.Tr>
                                                {f.table.headers.map(h => <Table.Th key={h}>{h}</Table.Th>)}
                                            </Table.Tr>
                                        </Table.Thead>
                                        <Table.Tbody>
                                            {f.table.rows.slice(0, 3).map((r, i) => (
                                                <Table.Tr key={i}>
                                                    {r.map((c, j) => <Table.Td key={j}>{c}</Table.Td>)}
                                                </Table.Tr>
                                            ))}
                                        </Table.Tbody>
                                    </Table>
                                </Box>
                            )}
                        </Card>
                    ))}
                </Stack>
            )}

            {files.length > 0 && (
                <Card padding="md">
                    <Title order={5}>{t('assign.title')}</Title>
                    <Text size="sm" c="dimmed" mb="sm">{t('assign.help')}</Text>
                    <Stack gap="sm" maw={560}>
                        {CATEGORIES.map(c => (
                            <Select
                                key={c}
                                label={<FieldLabel text={t(`assign.${c}`)} help={t(`assign.${c}Help`)} />}
                                description={c === 'sus' ? t('assign.susRequired') : undefined}
                                data={c === 'attributes' ? tableOptions.filter(o => o.value === assignment.sus) : tableOptions}
                                value={assignment[c]}
                                onChange={v => setAssignment({ ...assignment, [c]: v })}
                                placeholder={t('assign.none')}
                                clearable
                            />
                        ))}
                    </Stack>
                </Card>
            )}

            {geoLayers.length > 0 && (
                <Card padding="md">
                    <Title order={5}>{t('geo.detectedTitle')}</Title>
                    <Text size="sm" c="dimmed" mb="sm">{t('geo.detectedHelp')}</Text>
                    <Stack gap={4} mb="sm">
                        {geoLayers.map((g, i) => (
                            <Text key={i} size="sm">{t('geo.layer', { name: g.name, file: g.file, count: g.count })}</Text>
                        ))}
                    </Stack>
                    <Checkbox checked={takeGeo} onChange={e => setTakeGeo(e.currentTarget.checked)} label={t('geo.take')} />
                </Card>
            )}

            {!intoProject && (
                <TextInput
                    label={t('files.projectName')}
                    description={t('files.projectNameDesc')}
                    value={projectName}
                    onChange={e => setProjectName(e.currentTarget.value)}
                    maw={420}
                />
            )}
            <Group justify="flex-end">
                <Button onClick={onContinue} disabled={!canContinue}>{t('files.toMapping')}</Button>
            </Group>
        </Stack>
    );
}

// ─── Schritt 2: Mapping ──────────────────────────────────────────────────────

/** Spalten-Zuordnung einer Gruppen- oder Perioden-Tabelle. */
function EntityMappingCard({
    title, kind, table, mapping, onChange, embedded = false,
}: {
    title: string;
    kind: 'group' | 'period';
    table: ImportTable;
    mapping: EntityTableMapping | PeriodTableMapping;
    onChange: (m: EntityTableMapping | PeriodTableMapping) => void;
    /** Innerhalb einer Kategorie-Karte (2026-11-04): ohne eigene Karte und Titel. */
    embedded?: boolean;
}) {
    const h = columnOptions(table);
    const patch = (p: Partial<PeriodTableMapping>) => onChange({ ...mapping, ...p });
    const isPeriod = kind === 'period';
    const pm = mapping as PeriodTableMapping;
    const { t } = useTranslation('import');
    const body = (
        <>
            <Text size="xs" c="dimmed" mb="sm">
                {isPeriod ? t('entity.introPeriod') : t('entity.introGroup')}
            </Text>
            <Stack gap="sm" maw={560}>
                <Select
                    label={<FieldLabel text={t('entity.nameRequired')} help={isPeriod ? t('entity.nameHelpPeriod') : t('entity.nameHelpGroup')} />}
                    data={h} value={mapping.nameColumn || null}
                    onChange={v => patch({ nameColumn: v ?? '' })} searchable />
                <Select
                    label={<FieldLabel text={t('entity.key')} help={t('entity.keyHelp')} />}
                    data={h} value={mapping.idColumn ?? null}
                    onChange={v => patch({ idColumn: v ?? undefined })} clearable searchable />
                <Select
                    label={<FieldLabel text={isPeriod ? t('entity.parentPeriod') : t('entity.parentGroup')}
                        help={isPeriod ? t('entity.parentHelpPeriod') : t('entity.parentHelpGroup')} />}
                    data={h} value={mapping.parentColumn ?? null}
                    onChange={v => patch({ parentColumn: v ?? undefined })} clearable searchable />
                <Group gap="xs" wrap="nowrap" align="flex-end">
                    <Select
                        style={{ flex: 1 }}
                        label={<FieldLabel text={t('entity.members')} help={t('entity.membersHelp')} />}
                        data={h} value={mapping.membersColumn ?? null}
                        onChange={v => patch({ membersColumn: v ?? undefined })} clearable searchable />
                    <TextInput
                        w={150}
                        label={<FieldLabel text={t('entity.listSeparator')} help={t('entity.listSeparatorHelp')} />}
                        placeholder={t('entity.separatorPlaceholder')}
                        value={mapping.listSeparator ?? ''}
                        onChange={e => patch({ listSeparator: e.currentTarget.value || undefined })}
                        maxLength={5}
                    />
                </Group>
                {!isPeriod && (
                    <Select
                        label={<FieldLabel text={t('entity.displayName')} help={t('entity.displayNameHelp', { max: GROUP_NAME_MAX_LEN })} />}
                        data={h} value={mapping.displayNameColumn ?? null}
                        onChange={v => patch({ displayNameColumn: v ?? undefined })} clearable searchable />
                )}
                <Select
                    label={t('entity.description')}
                    data={h} value={mapping.descriptionColumn ?? null}
                    onChange={v => patch({ descriptionColumn: v ?? undefined })} clearable searchable />
                <Select
                    label={<FieldLabel text={t('entity.color')} help={t('entity.colorHelp')} />}
                    data={h} value={mapping.colorColumn ?? null}
                    onChange={v => patch({ colorColumn: v ?? undefined })} clearable searchable />
                {isPeriod && (
                    <>
                        <Select
                            label={<FieldLabel text={t('entity.orderColumn')} help={t('entity.orderColumnHelp')} />}
                            data={h} value={pm.orderColumn ?? null}
                            onChange={v => patch({ orderColumn: v ?? undefined })} clearable searchable />
                        <Select
                            label={<FieldLabel text={t('entity.linked')} help={t('entity.linkedHelp')} />}
                            data={h} value={pm.linkedColumn ?? null}
                            onChange={v => patch({ linkedColumn: v ?? undefined })} clearable searchable />
                        {pm.orderColumn && (
                            <Radio.Group
                                label={t('entity.orderMeaning')}
                                value={pm.orderDirection ?? 'youngest-first'}
                                onChange={v => patch({ orderDirection: v as PeriodTableMapping['orderDirection'] })}
                            >
                                <Stack gap={4} mt={4}>
                                    <Radio value="youngest-first" label={t('entity.youngestFirst')} />
                                    <Radio value="oldest-first" label={t('entity.oldestFirst')} />
                                </Stack>
                            </Radio.Group>
                        )}
                    </>
                )}
            </Stack>
        </>
    );
    if (embedded) return body;
    return (
        <Card padding="md">
            <Group justify="space-between" mb="sm">
                <Title order={5}>{t('entity.cardTitle', { title, table: table.name })}</Title>
                <TableInspectButton table={table} />
            </Group>
            {body}
        </Card>
    );
}

/** Spalten-Zuordnung einer Typen-Tabelle. */
function SuTypeMappingCard({
    table, mapping, onChange, embedded = false,
}: {
    table: ImportTable;
    mapping: SuTypeTableMapping;
    onChange: (m: SuTypeTableMapping) => void;
    embedded?: boolean;
}) {
    const h = columnOptions(table);
    const patch = (p: Partial<SuTypeTableMapping>) => onChange({ ...mapping, ...p });
    const { t } = useTranslation('import');
    const body = (
        <>
            <Text size="xs" c="dimmed" mb="sm">
                {t('types.intro')}
            </Text>
            <Stack gap="sm" maw={560}>
                <Select
                    label={t('entity.nameRequired')}
                    data={h} value={mapping.nameColumn || null}
                    onChange={v => patch({ nameColumn: v ?? '' })} searchable />
                <Select
                    label={<FieldLabel text={t('types.parent')} help={t('types.parentHelp')} />}
                    data={h} value={mapping.parentColumn ?? null}
                    onChange={v => patch({ parentColumn: v ?? undefined })} clearable searchable />
                <Select
                    label={<FieldLabel text={t('types.shape')} help={t('types.shapeHelp')} />}
                    data={h} value={mapping.shapeColumn ?? null}
                    onChange={v => patch({ shapeColumn: v ?? undefined })} clearable searchable />
                <Select
                    label={t('entity.color')}
                    data={h} value={mapping.colorColumn ?? null}
                    onChange={v => patch({ colorColumn: v ?? undefined })} clearable searchable />
            </Stack>
        </>
    );
    if (embedded) return body;
    return (
        <Card padding="md">
            <Group justify="space-between" mb="sm">
                <Title order={5}>{t('types.cardTitle', { table: table.name })}</Title>
                <TableInspectButton table={table} />
            </Group>
            {body}
        </Card>
    );
}

function groupDisplayOptions(): { value: string; label: string }[] {
    return [
        { value: 'start', label: i18n.t('import:groupDisplay.start') },
        { value: 'end', label: i18n.t('import:groupDisplay.end') },
        { value: 'strip-common', label: i18n.t('import:groupDisplay.stripCommon') },
        { value: 'after-first', label: i18n.t('import:groupDisplay.afterFirst') },
        { value: 'after-last', label: i18n.t('import:groupDisplay.afterLast') },
    ];
}

/**
 * Zuordnungs-Karte je Kategorie (2026-11-04, der gesamte Import wirkte zu
 * kompliziert): Titel, Erklärung in einem Satz, Datensatz-Vorschau zum
 * Aufklappen (auswendig ist nicht klar, ob der Schlüssel die id oder der
 * Name ist) und „Weitere Einstellungen" für Selteneres.
 */
function MappingCard({ title, table, intro, children }: { title: string; table: ImportTable; intro: string; children: ReactNode }) {
    const { t } = useTranslation('import');
    const [peek, setPeek] = useState(false);
    return (
        <Card padding="md">
            <Group justify="space-between" mb={4} wrap="nowrap" align="flex-start">
                <Title order={5}>{title} <Text span size="sm" c="dimmed" fw={400}>{t('mapping.fromTable', { table: table.name })}</Text></Title>
                <Group gap="xs" wrap="nowrap">
                    {/* „Datensatz ansehen" hier entfernt (2026-11-11: doppelt neben „Daten ansehen") */}
                    <Button variant="default" leftSection={<IconTable size={14} />} onClick={() => setPeek(p => !p)}>
                        {peek ? t('mapping.peekHide') : t('mapping.peek')}
                    </Button>
                </Group>
            </Group>
            <Text size="sm" c="dimmed" mb="sm">{intro}</Text>
            {peek && (
                <Box style={{ overflowX: 'auto' }} mb="md">
                    <Table withTableBorder withColumnBorders striped fz="xs">
                        <Table.Thead>
                            <Table.Tr>{table.headers.map(h => <Table.Th key={h}>{h} <Text span size="xs" c="dimmed">({distinctCounts(table).get(h) ?? 0})</Text></Table.Th>)}</Table.Tr>
                        </Table.Thead>
                        <Table.Tbody>
                            {table.rows.slice(0, 5).map((r, i) => (
                                <Table.Tr key={i}>{r.map((c, j) => <Table.Td key={j}>{c}</Table.Td>)}</Table.Tr>
                            ))}
                        </Table.Tbody>
                    </Table>
                </Box>
            )}
            {children}
        </Card>
    );
}

/** Aufklappbarer Block für selten gebrauchte Felder. */
function MoreSettings({ children, defaultOpen = false }: { children: ReactNode; defaultOpen?: boolean }) {
    const { t } = useTranslation('import');
    const [open, setOpen] = useState(defaultOpen);
    return (
        <Box mt="sm">
            <Button variant="subtle" size="compact-xs" px={0} onClick={() => setOpen(o => !o)}>
                {open ? t('mapping.lessSettings') : t('mapping.moreSettings')}
            </Button>
            <Collapse expanded={open}>
                <Box mt="xs">{children}</Box>
            </Collapse>
        </Box>
    );
}

function MappingStep({
    profile, setProfile, assignment, patchSu, patchRel, suTable, relationTable, groupTable, periodTable, typeTable,
    periodTree, groupNamePreview, attributePreview, chronoConfirmed, setChronoConfirmed, onLoadProfile, onBack, onContinue,
}: {
    profile: MappingProfile;
    setProfile: (p: MappingProfile) => void;
    assignment: Assignment;
    patchSu: (p: Partial<MappingProfile['su']>) => void;
    patchRel: (p: Partial<MappingProfile['relations']>) => void;
    suTable?: ImportTable;
    relationTable: ImportTable;
    groupTable?: ImportTable;
    periodTable?: ImportTable;
    typeTable?: ImportTable;
    periodTree: OrderedEntity[];
    groupNamePreview: { full: string; display: string }[];
    attributePreview: { name: string; type: AttributeValueType }[];
    chronoConfirmed: boolean;
    setChronoConfirmed: (v: boolean) => void;
    onLoadProfile: (f: File | null) => void;
    onBack: () => void;
    onContinue: () => void;
}) {
    const { t } = useTranslation(['import', 'common']);
    const suHeaders = suTable ? columnOptions(suTable) : [];
    const relHeaders = relationTable.headers;
    const relHeaderOptions = columnOptions(relationTable);
    /** Welche Abschnitte die SU-Karte zeigt (2026-11-04): nur zugeordnete Kategorien. */
    const show = { types: !!assignment.types, periods: !!assignment.periods, groups: !!assignment.groups, attributes: !!assignment.attributes };
    const typeValues = useMemo(
        () => (profile.relations.typeColumn ? distinctValues(relationTable, profile.relations.typeColumn, 30) : []),
        [relationTable, profile.relations.typeColumn],
    );
    /**
     * Bedeutungen eines Eintrags der Beziehungs-Spalte im Klartext (2026-11-28,
     * die alten Begriffe waren unverständlich): statt „chronologisch"/„gedreht" steht
     * da, welche Spalte über welcher liegt — abhängig von der gewählten Richtung.
     */
    const typeKindOptions = useMemo((): { value: RelationKind; label: string }[] => {
        const names = { from: profile.relations.fromColumn || 'from', to: profile.relations.toColumn || 'to' };
        const fromYounger = profile.relations.direction === 'from-younger';
        return [
            { value: 'edge', label: t(fromYounger ? 'mapping.kindAbove' : 'mapping.kindBelow', names) },
            { value: 'edge-inverted', label: t(fromYounger ? 'mapping.kindBelow' : 'mapping.kindAbove', names) },
            { value: 'same-as', label: t('mapping.kindSameAs') },
            { value: 'contemporary', label: t('mapping.kindContemporary') },
            { value: 'ignore', label: t('mapping.kindIgnore') },
        ];
    }, [profile.relations.fromColumn, profile.relations.toColumn, profile.relations.direction, t]);
    const suggestTables: SuggestTables = { groupTable, periodTable, typeTable };
    const periodOrder = periodTree.map(e => e.label);
    const groupPhaseNames = useMemo(() => collectGroupPhaseNames(profile, suTable), [profile, suTable]);
    const groupColumns = groupColumnsOf(profile.su);
    const extraColumns = profile.relations.extraColumns ?? [];
    const setExtraColumns = (next: RelationColumnMapping[]) =>
        patchRel({ extraColumns: next.length > 0 ? next : undefined });
    const patchExtra = (i: number, p: Partial<RelationColumnMapping>) =>
        setExtraColumns(extraColumns.map((x, j) => (j === i ? { ...x, ...p } : x)));
    const moveGroupPhase = (i: number, delta: -1 | 1) => {
        const j = i + delta;
        if (j < 0 || j >= groupPhaseNames.length) return;
        const next = [...groupPhaseNames];
        [next[i], next[j]] = [next[j], next[i]];
        setProfile({ ...profile, groupPhaseOrder: next });
    };
    const shown = useMemo(
        () => withEntityFallbacks(profile, suTable, relationTable, suggestTables),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [profile, suTable, relationTable, groupTable, periodTable, typeTable],
    );

    /**
     * Geschwister tauschen: der Eintrag `i` wandert um `delta` unter seinen
     * Geschwistern (gleiche Mutter). Die Chronologie-Liste ist ein Preorder;
     * `orderedPreorder` sortiert Geschwister nach ihrem Rang in der Label-
     * Liste — also genügt es, die beiden Labels in der Liste zu tauschen.
     */
    const undatedLabels = useMemo(() => new Set(profile.periodUndated ?? []), [profile.periodUndated]);
    function toggleUndated(label: string) {
        const next = new Set(undatedLabels);
        if (next.has(label)) next.delete(label); else next.add(label);
        setProfile({ ...profile, periodUndated: next.size > 0 ? [...next] : undefined });
    }
    // Verknüpfte Subphasen (2026-10-08): Umschalter je Phase, Partner wie in
    // der App abgeleitet (nächste Phase gleicher Tiefe derselben Periode).
    const linkedLabels = useMemo(() => new Set(profile.periodLinked ?? []), [profile.periodLinked]);
    function toggleLinked(label: string) {
        const next = new Set(linkedLabels);
        if (next.has(label)) next.delete(label); else next.add(label);
        setProfile({ ...profile, periodLinked: next.size > 0 ? [...next] : undefined });
    }
    function linkPartnerIndex(i: number): number {
        const me = periodTree[i];
        if (!me || me.depth < 1) return -1;
        let j = i + 1;
        while (j < periodTree.length && periodTree[j].depth > me.depth) j++;
        const between: string[] = [];
        for (; j < periodTree.length; j++) {
            const n = periodTree[j];
            if (n.depth === 0 || n.depth > me.depth) return -1;
            if (n.depth === me.depth) {
                const anc = new Set<string>();
                for (let k = n.node.parentKey; k !== undefined;) {
                    anc.add(k);
                    k = periodTree.find(x => x.node.key === k)?.node.parentKey;
                    if (k !== undefined && anc.has(k)) break;
                }
                return between.every(x => anc.has(x)) ? j : -1;
            }
            between.push(n.node.key);
        }
        return -1;
    }

    function moveSibling(i: number, delta: -1 | 1) {
        const me = periodTree[i];
        let j = i + delta;
        while (j >= 0 && j < periodTree.length) {
            const other = periodTree[j];
            if (other.depth < me.depth) return; // Mutter erreicht — kein Geschwister mehr
            if (other.depth === me.depth && other.node.parentKey === me.node.parentKey) break;
            j += delta;
        }
        if (j < 0 || j >= periodTree.length) return;
        const next = [...periodOrder];
        [next[i], next[j]] = [next[j], next[i]];
        setProfile({ ...profile, periodOrder: next });
    }

    return (
        <Stack gap="md" mt="md">
            <Group justify="space-between">
                <Group gap="xs">
                    <Tooltip
                        label={t('mapping.heuristicTooltip')}
                        multiline w={320} withArrow
                    >
                        <Button
                            variant="default"
                            onClick={() => setProfile(suggestProfile(suTable, relationTable, suggestTables))}
                        >
                            {t('mapping.heuristic')}
                        </Button>
                    </Tooltip>
                    <OllamaSuggest suTable={suTable} relationTable={relationTable} extra={suggestTables} onProfile={setProfile} />
                    <FileButton onChange={onLoadProfile} accept="application/json,.json">
                        {props => (
                            <Tooltip
                                label={t('mapping.loadProfileTooltip')}
                                multiline w={320} withArrow
                            >
                                <Button {...props} variant="default">{t('mapping.loadProfile')}</Button>
                            </Tooltip>
                        )}
                    </FileButton>
                </Group>
                <Tooltip label={t('mapping.profileNameTooltip')} withArrow>
                    <Badge variant="light" style={{ cursor: 'help' }}>{profile.name}</Badge>
                </Tooltip>
            </Group>

            {/* 1 · SU-Informationen */}
            {suTable && profile.su.source === 'table' && (
                <MappingCard title={t('mapping.cardSus')} table={suTable} intro={t('mapping.cardSusIntro')}>
                    <Stack gap="sm" maw={560}>
                        <Select
                            label={<FieldLabel text={t('mapping.idColumn')}
                                help={t('mapping.idColumnHelp')} />}
                            data={suHeaders} value={profile.su.idColumn ?? null}
                            onChange={v => patchSu({ idColumn: v ?? undefined })} searchable />
                        <Select
                            label={<FieldLabel text={t('common:name')}
                                help={t('mapping.nameHelp')} />}
                            data={suHeaders} value={profile.su.nameColumn ?? null}
                            onChange={v => patchSu({ nameColumn: v ?? undefined })} clearable searchable
                            placeholder={t('mapping.namePlaceholder')} />
                    </Stack>
                    <MoreSettings>
                        <Stack gap="sm" maw={560}>
                            <Select
                                label={<FieldLabel text={t('common:externalId')}
                                    help={t('mapping.externalIdHelp')} />}
                                data={suHeaders} value={profile.su.externalIdColumn ?? null}
                                onChange={v => patchSu({ externalIdColumn: v ?? undefined })} clearable searchable />
                            <MultiSelect
                                label={<FieldLabel text={t('mapping.metaColumns')}
                                    help={t('mapping.metaColumnsHelp')} />}
                                data={suHeaders}
                                value={profile.su.metaColumns ?? []}
                                onChange={v => patchSu({ metaColumns: v.length > 0 ? v : undefined })}
                                maxValues={40}
                                clearable searchable
                            />
                        </Stack>
                    </MoreSettings>
                </MappingCard>
            )}

            {/* 2 · Relationen */}
            {assignment.relations && (
                <MappingCard title={t('mapping.cardRelations')} table={relationTable} intro={t('mapping.cardRelationsIntro')}>
                <Stack gap="sm" maw={560}>
                    <Select
                        label={<FieldLabel text={t('mapping.fromColumn')}
                            help={t('mapping.fromColumnHelp')} />}
                        data={relHeaderOptions} value={profile.relations.fromColumn || null}
                        onChange={v => patchRel({ fromColumn: v ?? '' })} searchable />
                    <Group gap="xs" wrap="nowrap" align="flex-end">
                        <Select
                            style={{ flex: 1 }}
                            label={<FieldLabel text={t('mapping.toColumn')}
                                help={t('mapping.toColumnHelp')} />}
                            data={relHeaderOptions} value={profile.relations.toColumn || null}
                            onChange={v => patchRel({ toColumn: v ?? '' })} searchable />
                        <TextInput
                            w={150}
                            label={<FieldLabel text={t('entity.listSeparator')}
                                help={t('mapping.relListSeparatorHelp')} />}
                            placeholder={t('entity.separatorPlaceholder')}
                            value={profile.relations.listSeparator ?? ''}
                            onChange={e => patchRel({ listSeparator: e.currentTarget.value || undefined })}
                            maxLength={5}
                        />
                    </Group>
                </Stack>
                    <MoreSettings defaultOpen={!!profile.relations.typeColumn || extraColumns.length > 0}>
                <Radio.Group
                    label={<FieldLabel text={t('mapping.direction')}
                        help={t('mapping.directionHelp')} />}
                    description={t('mapping.directionDesc')}
                    value={profile.relations.direction}
                    onChange={v => patchRel({ direction: v as 'from-younger' | 'from-older' })}
                >
                    <Stack gap={6} mt={6}>
                        <Radio
                            value="from-younger"
                            label={t('mapping.fromYounger', { from: profile.relations.fromColumn || 'from', to: profile.relations.toColumn || 'to' })}
                        />
                        <Radio
                            value="from-older"
                            label={t('mapping.fromOlder', { from: profile.relations.fromColumn || 'from', to: profile.relations.toColumn || 'to' })}
                        />
                    </Stack>
                </Radio.Group>
                <Divider my="md" />
                <Text size="sm" fw={600}>{t('mapping.typeColumnTitle')}</Text>
                <Text size="xs" c="dimmed" mb="sm">{t('mapping.typeColumnText')}</Text>
                <Stack gap="sm" maw={560}>
                    <Select
                        label={t('mapping.typeColumn')}
                        data={relHeaderOptions}
                        value={profile.relations.typeColumn ?? null}
                        onChange={v => {
                            const typeColumn = v ?? undefined;
                            patchRel({
                                typeColumn,
                                typeMap: typeColumn
                                    ? suggestTypeMap(distinctValues(relationTable, typeColumn, 100))
                                    : undefined,
                            });
                        }}
                        clearable searchable />
                </Stack>
                {profile.relations.typeColumn && typeValues.length > 0 && (
                    <>
                        <Text size="sm" fw={500} mt="md" component="div">
                            <FieldLabel text={t('mapping.typeMeaning', { count: typeValues.length, column: profile.relations.typeColumn })}
                                help={t('mapping.typeMeaningHelp')} />
                        </Text>
                        <Text size="xs" c="dimmed" mb="sm">
                            {t('mapping.typeMeaningText')}
                        </Text>
                        <Stack gap="xs" maw={560}>
                            <Group gap="xs" wrap="nowrap">
                                <Text size="xs" fw={600} style={{ width: 140, flexShrink: 0 }}>{t('mapping.typeEntry')}</Text>
                                <Text size="xs" fw={600} style={{ flex: 1 }}>{t('mapping.typeEntryMeaning')}</Text>
                            </Group>
                            {typeValues.map(v => (
                                <Group key={v} gap="xs" wrap="nowrap">
                                    <Box style={{ width: 140, flexShrink: 0 }}><Code>{v}</Code></Box>
                                    <Select
                                        data={typeKindOptions}
                                        value={profile.relations.typeMap?.[v] ?? 'ignore'}
                                        onChange={kind => {
                                            if (!kind) return;
                                            patchRel({
                                                typeMap: {
                                                    ...profile.relations.typeMap,
                                                    [v]: kind as RelationKind,
                                                },
                                            });
                                        }}
                                        style={{ flex: 1 }}
                                    />
                                </Group>
                            ))}
                        </Stack>
                    </>
                )}
                <Divider my="md" />
                <Text size="sm" fw={500} mb={6} component="div">
                    <FieldLabel text={t('mapping.extraColumns')}
                        help={t('mapping.extraColumnsHelp')} />
                </Text>
                <Stack gap="xs">
                    {extraColumns.map((x, i) => (
                        <Group key={i} gap="xs" wrap="nowrap" align="flex-end">
                            <Select
                                label={i === 0 ? t('mapping.column') : undefined}
                                data={relHeaderOptions} value={x.column || null}
                                onChange={v => patchExtra(i, { column: v ?? '' })}
                                searchable style={{ flex: 1 }} />
                            <Select
                                label={i === 0 ? t('mapping.meaning') : undefined}
                                data={columnKindOptions()} value={x.kind}
                                onChange={v => { if (v) patchExtra(i, { kind: v as RelationColumnMapping['kind'] }); }}
                                style={{ flex: 1 }} />
                            <Select
                                label={i === 0 ? <FieldLabel text={t('mapping.refersVia')} help={t('refs.help')} /> : undefined}
                                data={refOptions()} value={x.ref ?? 'auto'}
                                onChange={v => patchExtra(i, { ref: v && v !== 'auto' ? (v as RelationRef) : undefined })}
                                style={{ flex: 1 }} />
                            <Button variant="subtle" color="red"
                                onClick={() => setExtraColumns(extraColumns.filter((_, j) => j !== i))}>
                                {t('common:remove')}
                            </Button>
                        </Group>
                    ))}
                    <Group>
                        <Button
                            variant="default"
                            onClick={() => {
                                const used = new Set([profile.relations.fromColumn, profile.relations.toColumn, ...extraColumns.map(x => x.column)]);
                                const free = relHeaders.find(h => !used.has(h));
                                if (free) setExtraColumns([...extraColumns, { column: free, kind: 'edge' }]);
                            }}
                        >
                            {t('mapping.addColumn')}
                        </Button>
                    </Group>
                </Stack>

                <Divider my="md" />
                        <Stack gap="sm" maw={560}>
                    <Select
                        label={<FieldLabel text={t('mapping.toRef')} help={t('refs.help')} />}
                        data={refOptions()}
                        value={profile.relations.toRef ?? 'auto'}
                        onChange={v => patchRel({ toRef: v && v !== 'auto' ? (v as RelationRef) : undefined })}
                    />
                    <Select
                        label={<FieldLabel text={t('mapping.labelColumn')}
                            help={t('mapping.labelColumnHelp')} />}
                        data={relHeaderOptions}
                        value={profile.relations.labelColumn ?? null}
                        onChange={v => patchRel({ labelColumn: v ?? undefined })} clearable searchable />
                        </Stack>
                    </MoreSettings>
                </MappingCard>
            )}

            {/* 3 · Gruppen */}
            {show.groups && (suTable || groupTable) && (
                <MappingCard title={t('mapping.cardGroups')} table={groupTable ?? suTable!} intro={groupTable ? t('mapping.cardGroupsIntroTable') : t('mapping.cardGroupsIntro')}>
                    {/* Namens-Spalte der Gruppen-Tabelle: automatisch erkannt (suggestEntityMapping),
                        nur noch unter „Weitere Einstellungen" korrigierbar (2026-11-28). */}
                    {suTable && (
                        <Stack gap="sm" maw={560}>
                            {groupTable && (
                                <Box>
                                    <Text size="sm" fw={600}>{t('mapping.groupSuPart', { table: suTable.name })}</Text>
                                    <Text size="sm" c="dimmed">{t('mapping.groupSuPartText')}</Text>
                                </Box>
                            )}
                        <MultiSelect
                            label={<FieldLabel text={t('mapping.groups')}
                                help={t('mapping.groupsHelp')} />}
                            description={groupColumns.length > 1 ? t('mapping.nesting', { path: groupColumns.join(' › ') }) : undefined}
                            data={suHeaders} value={groupColumns}
                            onChange={v => {
                                const next = orderGroupColumns(suTable, v);
                                patchSu({ groupColumns: next.length > 0 ? next : undefined, groupColumn: undefined, subgroupColumn: undefined });
                            }}
                            maxValues={MAX_GROUP_COLUMNS}
                            clearable searchable />
                        </Stack>
                    )}
                    {groupNamePreview.length > 0 && (
                        <Stack gap={2} mt="sm">
                            <Text size="xs" c="dimmed">{t('mapping.shortenedNames')}</Text>
                            {groupNamePreview.slice(0, 40).map(x => (
                                <Text key={x.full} size="xs" ff="monospace">{x.full} → {x.display}</Text>
                            ))}
                            {groupNamePreview.length > 40 && (
                                <Text size="xs" c="dimmed">{t('findings.more', { count: groupNamePreview.length - 40 })}</Text>
                            )}
                        </Stack>
                    )}
                    {(suTable || (groupTable && shown.groups)) && (
                        <MoreSettings>
                            {groupTable && shown.groups && (
                                <>
                                    <Text size="sm" fw={600} mb={4}>{t('mapping.groupTablePart', { table: groupTable.name })}</Text>
                                    <EntityMappingCard
                                        embedded
                                        title={t('assign.groups')}
                                        kind="group"
                                        table={groupTable}
                                        mapping={shown.groups}
                                        onChange={m => setProfile({ ...shown, groups: m })}
                                    />
                                </>
                            )}
                            {groupTable && shown.groups && suTable && (
                                <>
                                    <Divider my="md" />
                                    <Text size="sm" fw={600} mb={4}>{t('mapping.groupSuPart', { table: suTable.name })}</Text>
                                </>
                            )}
                            {suTable && (
                            <Stack gap="sm" maw={560}>
                        <Select
                            label={<FieldLabel text={t('mapping.groupDisplayName')}
                                help={t('mapping.groupDisplayNameHelp', { max: GROUP_NAME_MAX_LEN })} />}
                            description={groupNamePreview.length > 0 ? t('mapping.namesShortened', { count: groupNamePreview.length }) : undefined}
                            data={groupDisplayOptions()}
                            value={profile.groupDisplayName ?? 'start'}
                            onChange={v => setProfile({
                                ...profile,
                                groupDisplayName: v && v !== 'start' && (GROUP_DISPLAY_RULES as readonly string[]).includes(v) ? v as GroupDisplayRule : undefined,
                            })}
                            allowDeselect={false} />
                        {(profile.groupDisplayName === 'after-first' || profile.groupDisplayName === 'after-last') && (
                            <TextInput
                                label={<FieldLabel text={t('mapping.groupDisplaySeparator')}
                                    help={t('mapping.groupDisplaySeparatorHelp')} />}
                                placeholder={DEFAULT_GROUP_DISPLAY_SEPARATOR}
                                value={profile.groupDisplaySeparator ?? ''}
                                onChange={e => setProfile({ ...profile, groupDisplaySeparator: e.currentTarget.value || undefined })}
                                maxLength={GROUP_DISPLAY_SEPARATOR_MAX}
                            />
                        )}
                        <TextInput
                            label={<FieldLabel text={t('mapping.hierarchySeparator')}
                                help={t('mapping.hierarchySeparatorHelp')} />}
                            placeholder={t('mapping.hierarchyPlaceholder')}
                            value={profile.su.hierarchySeparator ?? ''}
                            onChange={e => patchSu({ hierarchySeparator: e.currentTarget.value || undefined })}
                            maxLength={5}
                        />
                        <Select
                            label={<FieldLabel text={t('mapping.groupPhase')}
                                help={t('mapping.groupPhaseHelp')} />}
                            data={suHeaders} value={profile.su.groupPhaseColumn ?? null}
                            onChange={v => patchSu({ groupPhaseColumn: v ?? undefined })} clearable searchable />
                        {profile.su.groupPhaseColumn && (
                            <Select
                                label={<FieldLabel text={t('mapping.groupPhaseLevel')}
                                    help={t('mapping.groupPhaseLevelHelp')} />}
                                data={[
                                    { value: 'top', label: t('mapping.levelTop') },
                                    { value: 'direct', label: t('mapping.levelDirect') },
                                ]}
                                value={profile.su.groupPhaseLevel ?? 'top'}
                                onChange={v => patchSu({ groupPhaseLevel: (v as 'top' | 'direct' | null) ?? undefined })}
                            />
                        )}
                            </Stack>
                            )}
                        </MoreSettings>
                    )}
                    {groupPhaseNames.length > 0 && (
                        <>
                            <Divider my="md" />
                    <Group justify="space-between" mb="sm">
                        <Title order={5}>
                            <FieldLabel text={t('mapping.groupPhaseOrder')}
                                help={t('mapping.groupPhaseOrderHelp')} />
                        </Title>
                        <Group gap="xs">
                            <Button
                                variant="default"
                                onClick={() => setProfile({
                                    ...profile,
                                    groupPhaseOrder: [...groupPhaseNames].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
                                })}
                            >
                                {t('mapping.sortByName')}
                            </Button>
                            <Button
                                variant="default" leftSection={<IconSwitchVertical size={14} />}
                                onClick={() => setProfile({ ...profile, groupPhaseOrder: [...groupPhaseNames].reverse() })}
                            >
                                {t('mapping.reverse')}
                            </Button>
                        </Group>
                    </Group>
                    <Stack gap={4}>
                        {groupPhaseNames.map((name, i) => (
                            <Group key={name} gap="xs">
                                <Badge variant="light" color="gray" w={34}>{i}</Badge>
                                <Text size="sm" style={{ flex: 1 }}>{name}</Text>
                                <ActionIcon variant="subtle" disabled={i === 0} onClick={() => moveGroupPhase(i, -1)}>
                                    <IconArrowUp size={14} />
                                </ActionIcon>
                                <ActionIcon variant="subtle" disabled={i === groupPhaseNames.length - 1}
                                    onClick={() => moveGroupPhase(i, 1)}>
                                    <IconArrowDown size={14} />
                                </ActionIcon>
                            </Group>
                        ))}
                    </Stack>
                        </>
                    )}
                </MappingCard>
            )}

            {/* 4 · Zeitliche Einordnung */}
            {show.periods && (suTable || periodTable) && (
                <MappingCard title={t('mapping.cardPeriods')} table={periodTable ?? suTable!} intro={periodTable ? t('mapping.cardPeriodsIntroTable') : t('mapping.cardPeriodsIntro')}>
                    {periodTable && shown.periods && (
                        <EntityMappingCard
                            embedded
                            title={t('assign.periods')}
                            kind="period"
                            table={periodTable}
                            mapping={shown.periods}
                            onChange={m => setProfile({ ...shown, periods: m })}
                        />
                    )}
                    {suTable && (
                        <Stack gap="sm" maw={560} mt={periodTable ? 'md' : 0}>
                            {periodTable && <Text size="sm" fw={500}>{t('mapping.refInSuTable', { table: suTable.name })}</Text>}
                        <Select
                            label={<FieldLabel text={t('common:period')}
                                help={t('mapping.periodHelp')} />}
                            data={suHeaders} value={profile.su.periodColumn ?? null}
                            onChange={v => patchSu({ periodColumn: v ?? undefined })} clearable searchable />
                        <Select
                            label={<FieldLabel text={t('mapping.phase')}
                                help={t('mapping.phaseHelp')} />}
                            data={suHeaders} value={profile.su.phaseColumn ?? null}
                            onChange={v => patchSu({ phaseColumn: v ?? undefined })} clearable searchable />
                        <MultiSelect
                            label={<FieldLabel text={t('mapping.subphases')}
                                help={t('mapping.subphasesHelp')} />}
                            data={suHeaders} value={profile.su.subphaseColumns ?? []}
                            onChange={v => patchSu({ subphaseColumns: v.length > 0 ? v : undefined })}
                            maxValues={MAX_SUBPHASE_COLUMNS}
                            clearable searchable />
                        </Stack>
                    )}
                    {suTable && (
                        <MoreSettings>
                            <Stack gap="sm" maw={560}>
                        <Select
                            label={<FieldLabel text={t('mapping.periodColor')}
                                help={t('mapping.periodColorHelp')} />}
                            data={suHeaders} value={profile.su.periodColorColumn ?? null}
                            onChange={v => patchSu({ periodColorColumn: v ?? undefined })} clearable searchable />
                            </Stack>
                        </MoreSettings>
                    )}
                    {periodTree.length > 0 && (
                        <>
                            <Divider my="md" />
                    <Group justify="space-between" mb="sm">
                        <Title order={5}>
                            <FieldLabel text={t('mapping.chronoTitle')}
                                help={t('mapping.chronoHelp')} />
                        </Title>
                        <Tooltip label={t('mapping.reverseTooltip')} withArrow>
                            <Button
                                variant="default" leftSection={<IconSwitchVertical size={14} />}
                                onClick={() => setProfile({ ...profile, periodOrder: [...periodOrder].reverse() })}
                            >
                                {t('mapping.reverse')}
                            </Button>
                        </Tooltip>
                    </Group>
                    <Stack gap={4}>
                        {periodTree.map((e, i) => {
                            const siblings = periodTree.filter(x => x.depth === e.depth && x.node.parentKey === e.node.parentKey);
                            const pos = siblings.indexOf(e);
                            const selfUndated = undatedLabels.has(e.label);
                            const undated = selfUndated || [...undatedLabels].some(l => e.label.startsWith(`${l} / `));
                            return (
                                <Group key={e.label} gap="xs" style={{ paddingLeft: e.depth * 20 }}>
                                    <Badge variant="light" color={e.depth === 0 ? 'gray' : 'blue'} w={34}>{pos}</Badge>
                                    <Text size="sm" style={{ flex: 1 }} fw={e.depth === 0 ? 500 : 400} c={undated ? 'dimmed' : undefined} td={undated ? 'line-through' : undefined}>
                                        {e.node.name}
                                        {e.node.members.length > 0 && <Text span size="xs" c="dimmed">{t('mapping.tableMembers', { count: e.node.members.length })}</Text>}
                                        {undated && <Text span size="xs" c="orange">{t('mapping.undated')}{!selfUndated ? t('mapping.undatedViaParent') : ''}</Text>}
                                    </Text>
                                    <Tooltip
                                        label={selfUndated
                                            ? t('mapping.redate')
                                            : t('mapping.markUndated')}
                                        withArrow
                                    >
                                        <ActionIcon variant="subtle" color={selfUndated ? 'orange' : undefined} disabled={undated && !selfUndated}
                                            onClick={() => toggleUndated(e.label)}>
                                            {selfUndated ? <IconCalendarOff size={14} /> : <IconCalendar size={14} />}
                                        </ActionIcon>
                                    </Tooltip>
                                    {(() => {
                                        const partner = linkPartnerIndex(i);
                                        const fromColumn = e.node.linked === true;
                                        const on = fromColumn || linkedLabels.has(e.label);
                                        if (partner < 0 && !on) return null;
                                        return (
                                            <Tooltip
                                                label={fromColumn
                                                    ? t('mapping.linkedByColumn')
                                                    : partner < 0
                                                        ? t('mapping.linkedNoPartner')
                                                        : on
                                                            ? t('mapping.unlink', { name: periodTree[partner].node.name })
                                                            : t('mapping.link', { name: periodTree[partner].node.name })}
                                                withArrow multiline w={280}
                                            >
                                                <ActionIcon variant="subtle" color={on ? (partner < 0 ? 'orange' : 'grape') : undefined}
                                                    disabled={fromColumn} onClick={() => toggleLinked(e.label)}>
                                                    {on ? <IconLink size={14} /> : <IconLinkOff size={14} />}
                                                </ActionIcon>
                                            </Tooltip>
                                        );
                                    })()}
                                    <ActionIcon variant="subtle" disabled={pos === 0} onClick={() => moveSibling(i, -1)}>
                                        <IconArrowUp size={14} />
                                    </ActionIcon>
                                    <ActionIcon variant="subtle" disabled={pos === siblings.length - 1}
                                        onClick={() => moveSibling(i, 1)}>
                                        <IconArrowDown size={14} />
                                    </ActionIcon>
                                </Group>
                            );
                        })}
                    </Stack>
                        </>
                    )}
                </MappingCard>
            )}

            {/* 5 · Typen */}
            {show.types && (suTable || typeTable) && (
                <MappingCard title={t('mapping.cardTypes')} table={typeTable ?? suTable!} intro={typeTable ? t('mapping.cardTypesIntroTable') : t('mapping.cardTypesIntro')}>
                    {typeTable && shown.suTypes && (
                        <SuTypeMappingCard
                            embedded
                            table={typeTable}
                            mapping={shown.suTypes}
                            onChange={m => setProfile({ ...shown, suTypes: m })}
                        />
                    )}
                    {suTable && (
                        <Stack gap="sm" maw={560} mt={typeTable ? 'md' : 0}>
                            {typeTable && <Text size="sm" fw={500}>{t('mapping.refInSuTable', { table: suTable.name })}</Text>}
                        <Select
                            label={<FieldLabel text={t('common:type')}
                                help={t('mapping.typeHelp')} />}
                            data={suHeaders} value={profile.su.typeColumn ?? null}
                            onChange={v => patchSu({ typeColumn: v ?? undefined })} clearable searchable />
                        <Select
                            label={<FieldLabel text={t('common:subtype')}
                                help={t('mapping.subtypeHelp')} />}
                            data={suHeaders} value={profile.su.subtypeColumn ?? null}
                            onChange={v => patchSu({ subtypeColumn: v ?? undefined })} clearable searchable />
                        </Stack>
                    )}
                </MappingCard>
            )}

            {/* 6 · Attribute */}
            {show.attributes && suTable && (
                <MappingCard title={t('mapping.cardAttributes')} table={suTable} intro={t('mapping.cardAttributesIntro')}>
                    <MultiSelect
                        mt="sm"
                        maw={560}
                        label={<FieldLabel text={t('mapping.attributeColumns')}
                            help={t('mapping.attributeColumnsHelp')} />}
                        data={suHeaders}
                        value={(profile.su.attributeColumns ?? []).map(a => a.column)}
                        onChange={v => {
                            // Bekannte Typ-Wahl je Spalte behalten; eine Spalte ist Attribut ODER Metadatum.
                            const prev = new Map((profile.su.attributeColumns ?? []).map(a => [a.column, a]));
                            const next: AttributeColumnMapping[] = v.map(c => prev.get(c) ?? { column: c });
                            const meta = (profile.su.metaColumns ?? []).filter(c => !v.includes(c));
                            patchSu({
                                attributeColumns: next.length > 0 ? next : undefined,
                                metaColumns: meta.length > 0 ? meta : undefined,
                            });
                        }}
                        maxValues={ATTRIBUTE_LIMITS.defs}
                        clearable searchable
                    />
                    {(profile.su.attributeColumns ?? []).length > 0 && (
                        <Stack gap="sm" maw={560} mt="sm">
                            {(profile.su.attributeColumns ?? []).map(a => {
                                const detected = attributePreview.find(p => p.name === a.column)?.type;
                                const typeLabel = (ty: AttributeValueType) => i18n.t(`importPipeline:exec.attributeType.${ty}`);
                                return (
                                    <Select
                                        key={a.column}
                                        label={t('mapping.attributeTypeOf', { column: a.column })}
                                        data={[
                                            {
                                                value: 'auto',
                                                label: detected
                                                    ? t('mapping.attributeTypeDetected', { type: typeLabel(detected) })
                                                    : t('mapping.attributeTypeAuto'),
                                            },
                                            ...ATTRIBUTE_VALUE_TYPES.map(ty => ({ value: ty, label: typeLabel(ty) })),
                                        ]}
                                        value={a.type ?? 'auto'}
                                        onChange={v => patchSu({
                                            attributeColumns: (profile.su.attributeColumns ?? []).map(x => x.column !== a.column
                                                ? x
                                                : (isAttributeValueType(v) ? { column: x.column, type: v } : { column: x.column })),
                                        })}
                                        allowDeselect={false}
                                    />
                                );
                            })}
                        </Stack>
                    )}
                </MappingCard>
            )}

            <Checkbox
                checked={chronoConfirmed}
                onChange={e => setChronoConfirmed(e.currentTarget.checked)}
                label={<FieldLabel text={t('mapping.confirmChrono')}
                    help={t('mapping.confirmChronoHelp')} />}
            />
            <Group justify="space-between">
                <Button variant="default" onClick={onBack}>{t('common:back')}</Button>
                <Button onClick={onContinue} disabled={!chronoConfirmed}>{t('mapping.validate')}</Button>
            </Group>
        </Stack>
    );
}

// ─── Schritt 4: Stichproben-Vorschau ─────────────────────────────────────────

/**
 * Statt des Gesamtgraphen (bei Realdaten unlesbar und teuer) werden wenige
 * kleine Teilgraphen mit verbalisierten Prüffragen gerendert. Der Nutzer
 * bestätigt die Chronologie fachlich — erst dann ist der Commit möglich.
 * Bei kleinen Graphen (≤ SMALL_GRAPH_LIMIT verbundene SUs) wird direkt der
 * Gesamtgraph gezeigt; der Gesamtgraph ist sonst per Button zuschaltbar.
 */
function PreviewStep({
    cleaned, confirmed, setConfirmed, onFlipDirection,
}: {
    cleaned: ProjectSnapshot;
    confirmed: boolean;
    setConfirmed: (v: boolean) => void;
    onFlipDirection: () => void;
}) {
    const { t } = useTranslation('import');
    const [showFull, setShowFull] = useState(false);
    const nodeCount = useMemo(() => connectedNodeCount(cleaned), [cleaned]);
    const isSmall = nodeCount <= SMALL_GRAPH_LIMIT;
    const samples = useMemo(
        () => (isSmall ? [] : pickSampleSubgraphs(cleaned)),
        [cleaned, isSmall],
    );

    return (
        <Stack gap="md">
            <Alert color="blue" title={t('sample.alertTitle')}>
                {isSmall
                    ? t('sample.small')
                    : t('sample.large', { count: nodeCount })}
            </Alert>

            {isSmall ? (
                <GraphPreview snapshot={cleaned} />
            ) : (
                <>
                    {samples.map(sample => (
                        <Card key={sample.title} padding="md">
                            <Title order={6} mb={4}>{sample.title}</Title>
                            <Stack gap={2} mb="sm">
                                {sample.statements.map((s, i) => (
                                    <Text key={i} size="sm">• {s}</Text>
                                ))}
                            </Stack>
                            <GraphPreview snapshot={sample.snapshot} />
                        </Card>
                    ))}
                    {samples.length === 0 && <GraphPreview snapshot={cleaned} />}
                    {!showFull && samples.length > 0 && (
                        <Button variant="subtle" onClick={() => setShowFull(true)}>
                            {t('sample.renderFull', { count: nodeCount })}
                        </Button>
                    )}
                    {showFull && <GraphPreview snapshot={cleaned} />}
                </>
            )}

            <Group justify="space-between" wrap="wrap">
                <Checkbox
                    checked={confirmed}
                    onChange={e => setConfirmed(e.currentTarget.checked)}
                    label={t('sample.confirm')}
                />
                <Tooltip
                    label={t('sample.flipTooltip')}
                    multiline w={300} withArrow
                >
                    <Button variant="subtle" color="red" leftSection={<IconSwitchVertical size={14} />}
                        onClick={onFlipDirection}>
                        {t('sample.flip')}
                    </Button>
                </Tooltip>
            </Group>
        </Stack>
    );
}

// ─── Lokales LLM (Ollama) ────────────────────────────────────────────────────

function OllamaSuggest({
    suTable, relationTable, extra, onProfile,
}: {
    suTable?: ImportTable;
    relationTable: ImportTable;
    extra: SuggestTables;
    onProfile: (p: MappingProfile) => void;
}) {
    const { t } = useTranslation('import');
    const [config, setConfig] = useState<OllamaConfig>(loadOllamaConfig);
    const [models, setModels] = useState<string[] | null>(null);
    const [checking, setChecking] = useState(false);
    const [running, setRunning] = useState(false);
    const [open, setOpen] = useState(false);

    async function check() {
        setChecking(true);
        const found = await listOllamaModels(config.endpoint);
        setModels(found);
        setChecking(false);
        if (found === null) {
            notifications.show({
                color: 'yellow', title: t('ollama.unreachableTitle'),
                message: t('ollama.unreachable'),
            });
        } else if (found.length > 0 && !config.model) {
            setConfig(c => ({ ...c, model: found[0] }));
        }
    }

    async function run() {
        setRunning(true);
        try {
            saveOllamaConfig(config);
            const profile = await suggestProfileWithOllama(config, suTable, relationTable, extra);
            onProfile(profile);
            notifications.show({
                color: 'teal', title: t('ollama.adoptedTitle'),
                message: t('ollama.adopted'),
            });
        } catch (err) {
            notifications.show({
                color: 'red', title: t('ollama.failedTitle'),
                message: err instanceof Error ? err.message : t('notify.unknownError'),
            });
        } finally {
            setRunning(false);
        }
    }

    if (!open) {
        return (
            <Tooltip
                label={t('ollama.tooltip')}
                multiline w={320} withArrow
            >
                <Button
                    variant="default" leftSection={<IconRobot size={14} />}
                    onClick={() => { setOpen(true); void check(); }}
                >
                    {t('ollama.open')}
                </Button>
            </Tooltip>
        );
    }
    return (
        <Group gap="xs" wrap="nowrap">
            <TextInput w={200} value={config.endpoint}
                onChange={e => setConfig(c => ({ ...c, endpoint: e.currentTarget.value }))}
                placeholder="http://localhost:11434"
            />
            {checking ? (
                <Loader size="xs" />
            ) : models === null ? (
                <Button variant="default" onClick={check}>{t('ollama.recheck')}</Button>
            ) : (
                <Select w={200} data={models} value={config.model || null}
                    onChange={v => setConfig(c => ({ ...c, model: v ?? '' }))}
                    placeholder={t('ollama.pickModel')}
                />
            )}
            <Button loading={running} disabled={!models || !config.model} onClick={run}
                leftSection={<IconRobot size={14} />}>
                {t('ollama.suggest')}
            </Button>
        </Group>
    );
}

export const feature: Feature = {
    id: 'import',
    path: '/app/import',
    layout: 'app',
    scope: 'user',
    element: <ImportWizardPage />,
    // Kein Sidebar-Eintrag mehr (2026-11-04) —
    // erreichbar über „Fremddaten" auf der Projekt-Übersicht und im Projekt.

};
