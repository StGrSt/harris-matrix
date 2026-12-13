/**
 * SPRACHSTEUERUNG im Relationen-Screen (2026-11-14). Spracherkennung des
 * Geräts über `expo-speech-recognition` (natives Modul — läuft NICHT in Expo
 * Go, nur im eigenen App-Build `npx expo run:android`; in Expo Go meldet der
 * Mikrofon-Knopf das). Erkannt wird laufend auf Deutsch (de-DE); jeder fertige
 * Satz geht durch `parseVoiceCommand`:
 *   SU-Name → `onNavigate`; Kette → Relationen VORMERKEN (Vorschau mit
 *   Prüfung im Overlay); „stopp"/„fertig" oder Knopf → vorgemerkte übernehmen
 *   und beenden; „abbrechen" → verwerfen und beenden.
 * Übernehmen legt jeden Eintrag einzeln an — Relation `addEdgeIfValid`,
 * Gleichsetzung `safeAddSameAsPair`, Zeitgleich `safeAddContemporaryPair` (frische
 * Prüfung gegen den Store) und schreibt sofort (`flushAutosave`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAppDispatch, useAppSelector } from '@hma/state/hooks/redux';
import { addGroup, addSubgroup, canAddSubgroup, removeGroupPhaseMember, removeMember, removeSubgroup, selectAllGroupPhases, selectAllGroups } from '@hma/state/slices/groupSlice';
import { selectAllPeriods } from '@hma/state/slices/periodSlice';
import { selectAllSuTypes } from '@hma/state/slices/suTypeSlice';
import { safeAddGroupPhaseMembers } from '@hma/state/thunks/groupPhaseThunks';
import { safeAddPeriodMember, safeRemovePeriodMember } from '@hma/state/thunks/periodThunks';
import { assignSuSubtype, setSuTypeForClass } from '@hma/state/thunks/suTypeThunks';
import { selectActiveProjectId } from '@hma/state/slices/projectsSlice';
import { addSu, removeSu, selectAllSus } from '@hma/state/slices/suSlice';
import { GROUP_COLORS } from '@hma/state/config/groupColors';
import { safeAddGroupMembers } from '@hma/state/thunks/groupThunks';
import { safeAddContemporaryPair } from '@hma/state/thunks/contemporaryThunks';
import { addEdgeIfValid } from '@hma/state/thunks/relationThunks';
import { safeAddSameAsPair } from '@hma/state/thunks/sameAsThunks';
import type { ID } from '@hma/state/types/domain';

import { tm } from '../core/i18n';
import { notify } from '../core/notify';
import { flushAutosave } from '../core/projects';
import { store, type RootState } from '../core/store';
import { loadGroupAliases, saveGroupAliases, withAlias } from './groupAliases';
import { buildVoiceIndex, isNewSuId, newSuName, NO_ALIASES, parseVoiceCommand, type GroupAliases, type GroupSuggestion, type PairKind, type VoiceCommand, type VoiceIndex } from './voiceParser';

/** Ziel-Gruppe eines Eintrags: vorhanden (id) oder beim Übernehmen neu anzulegen (Name). */
export type GroupRef = { id: ID } | { newName: string };

/** Vorgemerkter Eintrag: Relation (from = jünger), Paar (Gleichsetzung / Zeitgleich), Gruppen-Mitglied oder Untergruppe. */
export type PendingItem =
    | { kind: 'edge'; from: ID; to: ID }
    | { kind: PairKind; a: ID; b: ID }
    | { kind: 'member'; group: GroupRef; suId: ID }
    | { kind: 'subgroup'; group: GroupRef; childId: ID }
    /** Entfernen aus einer Gruppe (2026-11-14). */
    | { kind: 'unmember'; groupId: ID; suId: ID }
    | { kind: 'unsubgroup'; groupId: ID; childId: ID }
    /** Periode/Phase/Subphase bzw. Gruppenphase zuordnen oder lösen. */
    | { kind: 'period'; op: 'add' | 'remove'; periodId: ID; suId: ID }
    | { kind: 'gphase'; op: 'add' | 'remove'; phaseId: ID; suId: ID }
    /** Typ (subtype leer) bzw. Subtyp setzen oder leeren — für die ganze Gleichsetzungs-Klasse. */
    | { kind: 'type'; op: 'add' | 'remove'; typeName: string; subtype?: string; suId: ID; /** Subtyp im Typen-Menü anlegen, falls neu. */ create?: boolean };

const refKey = (g: GroupRef) => ('id' in g ? `id:${g.id}` : `new:${g.newName.toLowerCase()}`);

/** SUs des Stands, die in einer Relation, einem Paar oder einer Zuordnung (Gruppe, Gruppenphase, Periode) vorkommen. */
function usedSuIds(state: RootState): Set<ID> {
    const ids = new Set<ID>();
    for (const id of state.graph.edgeIds) {
        const e = state.graph.edgesById[id];
        if (e) {
            ids.add(e.from);
            ids.add(e.to);
        }
    }
    for (const p of [...state.sameAs.pairs, ...state.contemporary.pairs]) {
        ids.add(p.a);
        ids.add(p.b);
    }
    for (const id of state.group.allIds) for (const m of state.group.byId[id]?.members ?? []) ids.add(m);
    for (const id of state.group.phaseIds) for (const m of state.group.phasesById[id]?.members ?? []) ids.add(m);
    for (const id of state.period.allIds) for (const m of state.period.byId[id]?.members ?? []) ids.add(m);
    return ids;
}

function sameItem(x: PendingItem, y: PendingItem): boolean {
    if (x.kind !== y.kind) return false;
    if (x.kind === 'unmember' || x.kind === 'unsubgroup' || x.kind === 'period' || x.kind === 'gphase' || x.kind === 'type') return JSON.stringify(x) === JSON.stringify(y);
    if (x.kind === 'edge' && y.kind === 'edge') return x.from === y.from && x.to === y.to;
    if (x.kind === 'member' && y.kind === 'member') return x.suId === y.suId && refKey(x.group) === refKey(y.group);
    if (x.kind === 'subgroup' && y.kind === 'subgroup') return x.childId === y.childId && refKey(x.group) === refKey(y.group);
    if ((x.kind === 'sameAs' || x.kind === 'contemporary') && (y.kind === 'sameAs' || y.kind === 'contemporary')) {
        return (x.a === y.a && x.b === y.b) || (x.a === y.b && x.b === y.a);
    }
    return false;
}

/** Offene Rückfrage zu einem unbekannten Gruppennamen („Objekt 4" → „obj.4"?). */
export interface GroupQuestion {
    /** Gesagter Satz — wird nach der Antwort neu gedeutet. */
    text: string;
    spoken: string;
    suggestion: GroupSuggestion;
}

type SpeechModule = typeof import('expo-speech-recognition');
let speech: SpeechModule | null = null;
try {
    // In Expo Go fehlt das native Modul — der Import wirft dort.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    speech = require('expo-speech-recognition') as SpeechModule;
} catch {
    speech = null;
}

export const voiceSupported = speech !== null;

export interface VoiceLogEntry {
    id: number;
    text: string;
    command: VoiceCommand;
}

export interface VoiceControl {
    active: boolean;
    /** Was gerade gehört wird (Zwischenergebnis). */
    partial: string;
    log: VoiceLogEntry[];
    pending: PendingItem[];
    lastError: string | null;
    question: GroupQuestion | null;
    /** 'single' = Alias nur für diese Gruppe, 'all' = Anfang für alle Gruppen, 'no' = verwerfen. */
    answerQuestion: (answer: 'single' | 'all' | 'no') => void;
    start: () => Promise<void>;
    confirm: () => void;
    cancel: () => void;
    removePending: (index: number) => void;
}

export function useVoiceControl(currentSuId: ID | null, onNavigate: (id: ID) => void): VoiceControl {
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);
    const groups = useAppSelector(selectAllGroups);
    const periods = useAppSelector(selectAllPeriods);
    const groupPhases = useAppSelector(selectAllGroupPhases);
    const suTypes = useAppSelector(selectAllSuTypes);
    const projectId = useAppSelector(selectActiveProjectId);
    const [aliases, setAliases] = useState<GroupAliases>(NO_ALIASES);
    useEffect(() => {
        let alive = true;
        if (projectId) void loadGroupAliases(projectId).then(a => alive && setAliases(a));
        return () => {
            alive = false;
        };
    }, [projectId]);
    const structures = useMemo(() => ({ periods, groupPhases, suTypes }), [periods, groupPhases, suTypes]);
    const index = useMemo(() => buildVoiceIndex(sus, groups, aliases, structures), [sus, groups, aliases, structures]);
    const [question, setQuestion] = useState<GroupQuestion | null>(null);
    const questionRef = useRef<GroupQuestion | null>(null);
    const [active, setActive] = useState(false);
    const [partial, setPartial] = useState('');
    const [log, setLog] = useState<VoiceLogEntry[]>([]);
    const [pending, setPending] = useState<PendingItem[]>([]);
    const [lastError, setLastError] = useState<string | null>(null);

    // Aktuelle Werte für die nativen Ereignisse (Listener hängen einmal).
    const activeRef = useRef(false);
    const pendingRef = useRef(pending);
    const ctx = useRef({ index, currentSuId, onNavigate, sus, groups, aliases, projectId, structures });
    /** Ende der letzten Kette bzw. angesprungene SU — Anfang für Sätze, die mit „über"/„unter" beginnen. */
    const anchorRef = useRef<ID | null>(null);
    // Anzeige = Anfang: wischt der Nutzer selbst zu einer anderen SU, setzt die Kette dort an.
    useEffect(() => {
        if (currentSuId && currentSuId !== anchorRef.current) anchorRef.current = currentSuId;
    }, [currentSuId]);
    useEffect(() => {
        ctx.current = { index, currentSuId, onNavigate, sus, groups, aliases, projectId, structures };
        pendingRef.current = pending;
    });
    const seq = useRef(0);
    /**
     * Abschnitte ohne fertiges Ergebnis (2026-11-14: nach einer Sprechpause
     * war nur die letzte Zahl angekommen, die Relationen davor fehlten). Die
     * Erkennung beendet bzw. beginnt bei einer Pause teils einen neuen
     * Abschnitt, ohne den alten als `isFinal` zu melden — dessen letzter
     * Zwischenstand wird hier gemerkt und dem nächsten fertigen Ergebnis
     * vorangestellt (bzw. beim Bestätigen noch ausgewertet).
     */
    const lastInterimRef = useRef('');
    const orphansRef = useRef<string[]>([]);
    const takeUncommitted = () => {
        const parts = [...orphansRef.current, lastInterimRef.current].filter(Boolean);
        orphansRef.current = [];
        lastInterimRef.current = '';
        return parts.join(' ');
    };

    /** Einträge vormerken (schon vorgemerkte nicht doppelt). */
    const addPending = (items: PendingItem[]): void => {
        const next = [...pendingRef.current];
        for (const it of items) if (!next.some(x => sameItem(x, it))) next.push(it);
        pendingRef.current = next;
        setPending(next);
    };

    /** Fertigen Text deuten und anwenden (springen / vormerken). `lead` = aufgefangener Text davor. */
    const interpret = useCallback((alts: string[], lead: string, indexOverride?: VoiceIndex): VoiceCommand | null => {
        if (alts.length === 0 && !lead) return null;
        const idx = indexOverride ?? ctx.current.index;
        // Satz wegen Sprechpause geteilt („… 82" | „über 83 84"): an der vorigen Kette fortsetzen.
        const cur = anchorRef.current ?? ctx.current.currentSuId;
        const texts = lead ? [...(alts.length ? alts.map(a => `${lead} ${a}`) : [lead]), ...alts] : alts;
        const parsed = texts.map(text => ({ text, command: parseVoiceCommand(text, idx, cur) }));
        // Erste Lesart, die sich deuten lässt (Erkennung liefert mehrere).
        const pick = parsed.find(p => p.command.kind !== 'error' && p.command.kind !== 'empty') ?? parsed[0];
        const command = pick.command;
        const log = (shown: VoiceCommand) => setLog(prev => [{ id: ++seq.current, text: pick.text, command: shown }, ...prev].slice(0, 20));
        /** Vormerken und den Befehl ins Protokoll schreiben. */
        const plan = (items: PendingItem[]): VoiceCommand => {
            addPending(items);
            log(command);
            return command;
        };
        if (command.kind !== 'chain' && command.kind !== 'pairs' && command.kind !== 'group' && command.kind !== 'assign') log(command);
        if (command.kind === 'navigate') {
            anchorRef.current = command.suId;
            ctx.current.onNavigate(command.suId);
        }
        if (command.kind === 'chain') {
            plan(command.edges.map(e => ({ kind: 'edge' as const, from: e.from, to: e.to })));
            const lastLevel = command.levels[command.levels.length - 1];
            anchorRef.current = lastLevel[lastLevel.length - 1] ?? anchorRef.current;
            // Angezeigt wird immer die SU, an der die Kette weitergeht (2026-11-14) —
            // eine NEUE SU (2026-12-03) gibt es erst nach dem Übernehmen, die Anzeige bleibt.
            if (anchorRef.current && !isNewSuId(anchorRef.current)) ctx.current.onNavigate(anchorRef.current);
            return command;
        }
        if (command.kind === 'pairs') {
            plan(command.others.map(o => ({ kind: command.pairKind, a: command.subject, b: o })));
            // Anzeige = die SU, für die gerade Paare entstehen.
            anchorRef.current = command.subject;
            ctx.current.onNavigate(command.subject);
            return command;
        }
        if (command.kind === 'group') {
            const t = command.target;
            if (t.kind === 'unknown') {
                log(command);
                // Ähnliche Gruppe gefunden → nachfragen (Alias); sonst zeigt das Panel den Fehler.
                if (t.suggestion) {
                    const q = { text: pick.text, spoken: t.spoken, suggestion: t.suggestion };
                    questionRef.current = q;
                    setQuestion(q);
                }
                return command;
            }
            if (command.op === 'remove') {
                if (t.kind !== 'existing') {
                    log(command);
                    return command;
                }
                const gid = t.groupId;
                return plan(command.items.map(it => (it.type === 'su' ? { kind: 'unmember' as const, groupId: gid, suId: it.id } : { kind: 'unsubgroup' as const, groupId: gid, childId: it.id })));
            }
            const group: GroupRef = t.kind === 'existing' ? { id: t.groupId } : { newName: t.name };
            return plan(command.items.map(it => (it.type === 'su' ? { kind: 'member' as const, group, suId: it.id } : { kind: 'subgroup' as const, group, childId: it.id })));
        }
        if (command.kind === 'assign' && !command.target) log(command);
        if (command.kind === 'assign' && command.target) {
            const tgt = command.target;
            const op = command.op;
            return plan(
                command.suIds.map((suId): PendingItem => {
                    if (command.category === 'period') return { kind: 'period', op, periodId: tgt.id, suId };
                    if (command.category === 'groupPhase') return { kind: 'gphase', op, phaseId: tgt.id, suId };
                    if (command.category === 'type') return { kind: 'type', op, typeName: tgt.name, suId };
                    // Neuer Subtyp ohne genannten Typ: Typ der SU (2026-11-14).
                    const typeName = tgt.typeName ?? (command.newSubtype ? (store.getState().su.byId[suId]?.type ?? '') : '');
                    return { kind: 'type', op, typeName, subtype: tgt.name, suId, ...(command.newSubtype ? { create: true } : {}) };
                }),
            );
        }
        return command;
    }, []);

    /** Rückfrage beantworten: Alias speichern und den Satz mit dem neuen Index neu deuten. */
    const answerQuestion = useCallback(
        (answer: 'single' | 'all' | 'no') => {
            const q = questionRef.current;
            questionRef.current = null;
            setQuestion(null);
            if (!q || answer === 'no') return;
            const { sus: s, groups: g, aliases: a, projectId: pid } = ctx.current;
            const next =
                answer === 'single'
                    ? withAlias(a, { single: { key: q.suggestion.spokenKey, groupId: q.suggestion.groupId } })
                    : withAlias(a, { prefix: { spoken: q.suggestion.spokenPrefix, written: q.suggestion.writtenPrefix } });
            setAliases(next);
            if (pid) void saveGroupAliases(pid, next);
            interpret([q.text], '', buildVoiceIndex(s, g, next, ctx.current.structures));
        },
        [interpret],
    );
    const answerRef = useRef(answerQuestion);
    useEffect(() => {
        answerRef.current = answerQuestion;
    });

    const stopRecognizer = () => {
        activeRef.current = false;
        try {
            speech?.ExpoSpeechRecognitionModule.abort();
        } catch {
            /* schon gestoppt */
        }
    };

    const finish = useCallback(
        (apply: boolean) => {
            stopRecognizer();
            setActive(false);
            setPartial('');
            // Noch nicht fertig gemeldeter Text (Knopf während des Sprechens) zählt mit.
            const rest = takeUncommitted();
            if (apply && rest) interpret([], rest);
            const planned = pendingRef.current;
            setPending([]);
            pendingRef.current = [];
            if (!apply || planned.length === 0) {
                if (!apply && planned.length) notify(tm('voiceTitle'), tm('voiceDiscarded', { count: planned.length }), 'info');
                return;
            }
            let added = 0;
            let rejected = 0;
            // NEUE SUs (2026-12-03): Platzhalter aus dem Parser werden erst hier angelegt — je
            // Name einmal, eine inzwischen vorhandene SU dieses Namens wird benutzt.
            const createdSus = new Map<ID, ID>();
            const freshSuIds: ID[] = [];
            const realSu = (id: ID): ID => {
                if (!isNewSuId(id)) return id;
                let real = createdSus.get(id);
                if (!real) {
                    const name = newSuName(id);
                    const sus = store.getState().su;
                    real = sus.allIds.find(x => sus.byId[x]?.name === name);
                    if (!real) {
                        real = dispatch(addSu({ label: name })).payload.id;
                        freshSuIds.push(real);
                    }
                    createdSus.set(id, real);
                }
                return real;
            };
            // Neue Gruppen zuerst anlegen (je Name einmal), dann Einträge in Sprechfolge.
            const created = new Map<string, ID>();
            let colorIdx = ctx.current.groups.length;
            const groupIdOf = (g: GroupRef): ID => {
                if ('id' in g) return g.id;
                const k = g.newName.toLowerCase();
                let id = created.get(k);
                if (!id) {
                    id = dispatch(addGroup({ name: g.newName, color: GROUP_COLORS[colorIdx++ % GROUP_COLORS.length] })).payload.id;
                    created.set(k, id);
                }
                return id;
            };
            const members = new Map<ID, ID[]>();
            const phaseAdds = new Map<ID, ID[]>();
            const st = () => store.getState();
            for (const it of planned) {
                if (it.kind === 'gphase' && it.op === 'add') {
                    phaseAdds.set(it.phaseId, [...(phaseAdds.get(it.phaseId) ?? []), it.suId]);
                    continue;
                }
                if (it.kind === 'unmember' || it.kind === 'unsubgroup' || it.kind === 'period' || it.kind === 'gphase' || it.kind === 'type') {
                    let done = false;
                    if (it.kind === 'unmember') {
                        done = !!st().group.byId[it.groupId]?.members.includes(it.suId);
                        if (done) dispatch(removeMember({ groupId: it.groupId, suId: it.suId }));
                    } else if (it.kind === 'unsubgroup') {
                        done = !!st().group.byId[it.groupId]?.subgroupIds?.includes(it.childId);
                        if (done) dispatch(removeSubgroup({ parentId: it.groupId, childId: it.childId }));
                    } else if (it.kind === 'period') {
                        done = it.op === 'add' ? dispatch(safeAddPeriodMember(it.periodId, it.suId)).valid : dispatch(safeRemovePeriodMember(it.periodId, it.suId)).valid;
                    } else if (it.kind === 'gphase') {
                        done = !!st().group.phasesById[it.phaseId]?.members.includes(it.suId);
                        if (done) dispatch(removeGroupPhaseMember({ phaseId: it.phaseId, suId: it.suId }));
                    } else {
                        const su = st().su.byId[it.suId];
                        const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
                        if (it.op === 'add' && it.create && it.subtype) {
                            // Subtyp im Typen-Menü anlegen (falls neu), dann für die Klasse setzen.
                            const def = st().suType.allIds.map(id => st().suType.byId[id]).find(d => same(d.name, it.typeName));
                            if (def) {
                                dispatch(assignSuSubtype([it.suId], def.name, it.subtype));
                                const fresh = st().suType.byId[def.id];
                                const sub = fresh?.subtypes?.find(x => same(x.name, it.subtype)) ?? null;
                                dispatch(setSuTypeForClass([it.suId], def.name, sub?.name ?? it.subtype));
                                done = true;
                            }
                        } else if (it.op === 'add') {
                            dispatch(setSuTypeForClass([it.suId], it.typeName, it.subtype));
                            done = true;
                        } else if (it.subtype ? same(su?.subtype, it.subtype) : same(su?.type, it.typeName)) {
                            dispatch(setSuTypeForClass([it.suId], it.subtype ? su?.type : undefined, undefined));
                            done = true;
                        }
                    }
                    if (done) added++;
                    else rejected++;
                    continue;
                }
                if (it.kind === 'member') {
                    const gid = groupIdOf(it.group);
                    members.set(gid, [...(members.get(gid) ?? []), it.suId]);
                    continue;
                }
                let ok: boolean;
                if (it.kind === 'subgroup') {
                    const gid = groupIdOf(it.group);
                    ok = canAddSubgroup(store.getState().group.allIds.map(id => store.getState().group.byId[id]), gid, it.childId);
                    if (ok) dispatch(addSubgroup({ parentId: gid, childId: it.childId }));
                } else if (it.kind === 'edge') ok = dispatch(addEdgeIfValid(realSu(it.from), realSu(it.to))).edgeId !== null;
                else if (it.kind === 'sameAs') ok = dispatch(safeAddSameAsPair(it.a, it.b)).valid;
                else ok = dispatch(safeAddContemporaryPair(it.a, it.b)).valid;
                if (ok) added++;
                else rejected++;
            }
            // Gruppenphasen je Phase in einem Schritt (Prüfung + Mitnahme wie im Strukturieren-Screen).
            for (const [phaseId, suIds] of phaseAdds) {
                const out = dispatch(safeAddGroupPhaseMembers(phaseId, suIds));
                added += out.added.length;
                rejected += suIds.length - out.added.length;
            }
            // Mitglieder je Gruppe in einem Schritt (Lücken-Kaskade wie im Strukturieren-Screen).
            for (const [gid, suIds] of members) {
                const g = store.getState().group.byId[gid];
                const fresh = suIds.filter(id => !g?.members.includes(id));
                rejected += suIds.length - fresh.length;
                if (fresh.length) {
                    dispatch(safeAddGroupMembers(gid, fresh));
                    added += fresh.length;
                }
            }
            // Neu angelegte SUs, deren Relation dann doch abgelehnt wurde, wieder entfernen.
            const usedNow = usedSuIds(store.getState());
            for (const id of freshSuIds) if (!usedNow.has(id)) dispatch(removeSu(id));
            // Die Kette endete auf einer neuen SU: jetzt gibt es sie — anzeigen.
            const anchor = anchorRef.current;
            if (anchor && isNewSuId(anchor)) {
                const real = createdSus.get(anchor);
                anchorRef.current = real && store.getState().su.byId[real] ? real : null;
                if (anchorRef.current) ctx.current.onNavigate(anchorRef.current);
            }
            // Gleich speichern, nicht erst nach der Autosave-Pause.
            void flushAutosave();
            notify(tm('voiceTitle'), tm('voiceApplied', { added, rejected }), rejected ? 'warning' : 'success');
        },
        [dispatch, interpret],
    );
    const finishRef = useRef(finish);
    useEffect(() => {
        finishRef.current = finish;
    });

    const startRecognizer = () => {
        if (!speech) return;
        speech.ExpoSpeechRecognitionModule.start({
            lang: 'de-DE',
            interimResults: true,
            continuous: true,
            maxAlternatives: 5,
        });
    };

    // Native Ereignisse.
    useEffect(() => {
        if (!speech) return;
        const mod = speech.ExpoSpeechRecognitionModule;
        const subs = [
            mod.addListener('result', ev => {
                if (!activeRef.current) return;
                const alts = ev.results.map(r => r.transcript.trim()).filter(Boolean);
                if (!ev.isFinal) {
                    const text = alts[0] ?? '';
                    const prev = lastInterimRef.current;
                    // Neuer Abschnitt ohne Abschluss des alten: deutlich kürzer und anders beginnend.
                    if (prev && text && text.split(/\s+/)[0] !== prev.split(/\s+/)[0] && text.length < prev.length * 0.6) {
                        orphansRef.current.push(prev);
                    }
                    lastInterimRef.current = text;
                    setPartial(text);
                    return;
                }
                setPartial('');
                lastInterimRef.current = '';
                const lead = orphansRef.current.join(' ');
                orphansRef.current = [];
                // Offene Rückfrage per Sprache beantworten: „ja" / „alle" / „nein".
                if (questionRef.current) {
                    const said = ` ${[lead, ...alts.slice(0, 1)].join(' ').toLowerCase()} `;
                    const answer = /\salle\s/.test(said) ? 'all' : /\sja\s/.test(said) ? 'single' : /\snein\s/.test(said) ? 'no' : null;
                    if (answer) {
                        answerRef.current(answer);
                        return;
                    }
                }
                const command = interpret(alts, lead);
                if (!command) return;
                if (command.kind === 'cancel') finishRef.current(false);
                else if (command.kind === 'stop' || ((command.kind === 'navigate' || command.kind === 'chain') && command.stop)) finishRef.current(true);
            }),
            mod.addListener('error', ev => {
                if (!activeRef.current) return;
                // Stille/kein Treffer ist normal — weiterhören.
                if (ev.error === 'no-speech' || ev.error === 'speech-timeout' || ev.error === 'aborted') return;
                setLastError(`${ev.error}: ${ev.message}`);
            }),
            mod.addListener('end', () => {
                // Manche Geräte beenden nach einer Pause trotz `continuous` — neu starten, solange aktiv.
                // Ein Zwischenstand ohne fertiges Ergebnis wird für das nächste aufgehoben.
                if (activeRef.current && lastInterimRef.current) {
                    orphansRef.current.push(lastInterimRef.current);
                    lastInterimRef.current = '';
                }
                if (activeRef.current) {
                    try {
                        startRecognizer();
                    } catch (err) {
                        setLastError(err instanceof Error ? err.message : String(err));
                    }
                }
            }),
        ];
        return () => {
            for (const s of subs) s.remove();
            stopRecognizer();
        };
    }, [interpret]);

    const start = useCallback(async () => {
        if (!speech) {
            notify(tm('voiceTitle'), tm('voiceNeedsBuild'), 'warning');
            return;
        }
        const perm = await speech.ExpoSpeechRecognitionModule.requestPermissionsAsync();
        if (!perm.granted) {
            notify(tm('voiceTitle'), tm('voiceNoPermission'), 'error');
            return;
        }
        if (!speech.ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
            notify(tm('voiceTitle'), tm('voiceUnavailable'), 'error');
            return;
        }
        setLog([]);
        questionRef.current = null;
        setQuestion(null);
        anchorRef.current = null;
        lastInterimRef.current = '';
        orphansRef.current = [];
        setPending([]);
        pendingRef.current = [];
        setLastError(null);
        setPartial('');
        activeRef.current = true;
        setActive(true);
        startRecognizer();
    }, []);

    const confirm = useCallback(() => finish(true), [finish]);
    const cancel = useCallback(() => finish(false), [finish]);
    const removePending = useCallback((i: number) => {
        setPending(prev => {
            const next = prev.filter((_, j) => j !== i);
            pendingRef.current = next;
            return next;
        });
    }, []);

    return { active, partial, log, pending, lastError, question, answerQuestion, start, confirm, cancel, removePending };
}
