/**
 * BEISPIELPROJEKT (2026-11-18, UX Punkt 6„Leere Zustände und erste
 * Schritte: neue Projekte führen zum ersten Graphen, Beispielprojekt zum
 * Ausprobieren"). Kleine, in sich stimmige Grabung: 15 SUs mit Relationen,
 * eine Gleichsetzung, ein Zeitgleich-Paar, drei Perioden (jung → alt) und
 * eine Gruppe. Jeder Aufruf legt ein NEUES Projekt an (eigene Ids) und
 * speichert es wie ein neu angelegtes Projekt (Liste, Arbeitsordner).
 * Texte (Projektname, Beschreibungen, Perioden, Gruppe) in der Sprache der
 * Oberfläche beim Anlegen — danach sind es Nutzerdaten.
 */
import { nanoid } from '@reduxjs/toolkit';

import { i18n } from '../i18n';
import { writeSnapshotToDisk } from '../state/fs/workspaceSync';
import { saveProject } from '../state/slices/projectsSlice';
import type { AppDispatch } from '../state/store';
import { loadProject } from '../state/thunks/projectThunks';
import type { Edge, Group, Period, ProjectSnapshot, SU } from '../state/types/domain';

/** SU-Nummern; Beschreibung aus `app:example.su.<nr>`. */
const SU_NUMBERS = ['100', '101', '102', '103', '104', '105', '106', '107', '108', '109', '110', '111', '112', '113', '114'] as const;

/** jünger → älter (from liegt über to). */
const RELATIONS: Array<[string, string]> = [
    ['100', '101'],
    ['101', '102'], ['101', '103'],
    ['102', '104'], ['103', '104'],
    ['104', '105'],
    ['105', '106'], ['106', '107'], ['107', '108'], ['108', '109'],
    ['105', '110'], ['110', '111'], ['111', '109'],
    ['109', '112'], ['112', '113'],
];

export function buildExampleProject(): ProjectSnapshot {
    // Schlüssel zusammengesetzt (su.s100 …) — darum hier ohne Schlüssel-Typprüfung.
    const t = (key: string): string => String(i18n.t(`app:example.${key}` as 'app:example.name'));
    const idOf = new Map<string, string>(SU_NUMBERS.map(n => [n, nanoid()]));
    const id = (n: string) => idOf.get(n)!;
    const sus: SU[] = SU_NUMBERS.map(n => ({ id: id(n), name: n, description: t(`su.s${n}`) }));
    const edges: Edge[] = RELATIONS.map(([a, b]) => ({ id: nanoid(), from: id(a), to: id(b) }));
    const periods: Period[] = [
        { id: nanoid(), name: t('periodModern'), color: '#4c6ef5', members: ['100', '101'].map(id) },
        { id: nanoid(), name: t('periodMedieval'), color: '#f59f00', members: ['102', '103', '104', '105', '106', '107', '108', '110', '111'].map(id) },
        { id: nanoid(), name: t('periodRoman'), color: '#e8590c', members: ['109', '112'].map(id) },
    ];
    const groups: Group[] = [
        { id: nanoid(), name: t('groupBuilding'), color: '#2f9e44', category: 'group', members: ['102', '103', '104'].map(id) },
    ];
    return {
        id: nanoid(),
        name: t('name'),
        sus,
        edges,
        groups,
        periods,
        // 114 = Brandschicht im zweiten Profil, gleichgesetzt mit 108.
        sameAs: [{ id: nanoid(), a: id('108'), b: id('114') }],
        // Die beiden Verfüllungen sind gleichzeitig entstanden.
        contemporary: [{ id: nanoid(), a: id('106'), b: id('110') }],
    };
}

/** Beispielprojekt anlegen, speichern und öffnen; liefert die Projekt-Id. */
export function openExampleProject(dispatch: AppDispatch): string {
    const project = buildExampleProject();
    dispatch(saveProject(project));
    void writeSnapshotToDisk(project);
    dispatch(loadProject(project.id));
    return project.id;
}
