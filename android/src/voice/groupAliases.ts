/**
 * Gruppen-Aliase der Sprachsteuerung (2026-11-14), je Projekt auf DIESEM
 * Gerät (AsyncStorage) — nicht im Projekt-Schnappschuss, weil es nur um die
 * Aussprache geht („Objekt 4" für „obj.4"), nicht um Projektdaten.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { ID } from '@hma/state/types/domain';

import { NO_ALIASES, type GroupAliases } from './voiceParser';

const keyOf = (projectId: string) => `hma-voice-group-aliases:${projectId}`;

export async function loadGroupAliases(projectId: string): Promise<GroupAliases> {
    try {
        const raw = await AsyncStorage.getItem(keyOf(projectId));
        if (!raw) return NO_ALIASES;
        const v = JSON.parse(raw) as Partial<GroupAliases>;
        return {
            prefixes: Array.isArray(v.prefixes) ? v.prefixes.filter(p => typeof p?.spoken === 'string' && typeof p?.written === 'string') : [],
            single: v.single && typeof v.single === 'object' ? (v.single as Record<string, ID>) : {},
        };
    } catch {
        return NO_ALIASES;
    }
}

export async function saveGroupAliases(projectId: string, aliases: GroupAliases): Promise<void> {
    try {
        await AsyncStorage.setItem(keyOf(projectId), JSON.stringify(aliases));
    } catch {
        /* nicht gespeichert — gilt für diese Sitzung */
    }
}

/** Alias ergänzen: nur diese Gruppe (`single`) oder Anfang für alle (`prefix`). */
export function withAlias(aliases: GroupAliases, add: { single: { key: string; groupId: ID } } | { prefix: { spoken: string; written: string } }): GroupAliases {
    if ('single' in add) return { ...aliases, single: { ...aliases.single, [add.single.key]: add.single.groupId } };
    const prefixes = aliases.prefixes.filter(p => p.spoken !== add.prefix.spoken);
    // Längere Anfänge zuerst prüfen („objekte" vor „objekt").
    return { ...aliases, prefixes: [...prefixes, add.prefix].sort((a, b) => b.spoken.length - a.spoken.length) };
}
