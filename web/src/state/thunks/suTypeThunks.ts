import type { AppDispatch, RootState } from '../store';
import type { ID } from '../types/domain';
import { addSuSubtype, addSuType, findSuSubtypeDef, findSuTypeDef, renameSuSubtype, renameSuType } from '../slices/suTypeSlice';
import type { CandidateTypes } from '../utils/entityMerge';
import type { TypeTransferMode, TypeTransferPlan } from '../utils/typeTransfer';
import { selectAllSus, updateSu } from '../slices/suSlice';
import { sameAsClassOf } from '../utils/sameAsClass';

/**
 * Benutzerdefinierten SU-Typ umbenennen — MIT Migration aller SUs
 * (2026-07-26).
 *
 * `SU.type` referenziert den Typ-NAMEN, nicht die id: eine reine
 * Slice-Umbenennung würde jede SU des Typs verwaisen lassen (Form fiele
 * auf Rechteck zurück, Typ-Farbe verschwände). Deshalb läuft beides in
 * EINEM Task — die Undo-Middleware bündelt die Actions per Microtask zu
 * einem einzigen Rückgängig-Schritt, ein Teil-Undo kann die Referenzen
 * also nicht zerreißen.
 *
 * `ok: false` heißt: der Reducer hat abgelehnt (fester Typ, leerer Name
 * oder Namens-Dublette) — die UI muss das melden statt Erfolg zu zeigen.
 */
export const renameSuTypeEverywhere =
    (typeId: ID, newName: string) =>
    (dispatch: AppDispatch, getState: () => RootState): { ok: boolean; migrated: number } => {
        const before = getState().suType.byId[typeId];
        const trimmed = newName.trim();
        if (!before || !trimmed) return { ok: false, migrated: 0 };
        if (before.name === trimmed) return { ok: true, migrated: 0 };
        const oldName = before.name;

        dispatch(renameSuType({ id: typeId, name: trimmed }));
        // Der Reducer lehnt ungültige Umbenennungen still ab — nur bei
        // tatsächlich geändertem Namen die SUs mitziehen.
        if (getState().suType.byId[typeId]?.name !== trimmed) return { ok: false, migrated: 0 };

        const affected = selectAllSus(getState()).filter(s => s.type === oldName);
        for (const su of affected) {
            dispatch(updateSu({ id: su.id, changes: { type: trimmed } }));
        }
        return { ok: true, migrated: affected.length };
    };

/**
 * Subtyp umbenennen — MIT Migration aller SUs dieses Typs, die den
 * Subtyp tragen (2026-09-05; dieselbe Begründung wie oben: `SU.subtype`
 * referenziert den NAMEN).
 */
export const renameSuSubtypeEverywhere =
    (typeId: ID, subtypeId: ID, newName: string) =>
    (dispatch: AppDispatch, getState: () => RootState): { ok: boolean; migrated: number } => {
        const def = getState().suType.byId[typeId];
        const before = def?.subtypes?.find(s => s.id === subtypeId);
        const trimmed = newName.trim();
        if (!def || !before || !trimmed) return { ok: false, migrated: 0 };
        if (before.name === trimmed) return { ok: true, migrated: 0 };
        const oldName = before.name;

        dispatch(renameSuSubtype({ typeId, subtypeId, name: trimmed }));
        const after = getState().suType.byId[typeId]?.subtypes?.find(s => s.id === subtypeId);
        if (after?.name !== trimmed) return { ok: false, migrated: 0 };

        const affected = selectAllSus(getState()).filter(
            s => s.type?.toLowerCase() === def.name.toLowerCase() && s.subtype?.toLowerCase() === oldName.toLowerCase(),
        );
        for (const su of affected) {
            dispatch(updateSu({ id: su.id, changes: { subtype: trimmed } }));
        }
        return { ok: true, migrated: affected.length };
    };

/**
 * Subtyp einer SU setzen (Relationen-Screen). Subtypen sind SPEICHERBAR
 * (2026-09-05): ein noch unbekannter Name wird als Subtyp des Typs
 * angelegt (ohne eigenes Design — er erbt Form/Farbe des Typs), damit er
 * im Typen-Menü erscheint und bei der nächsten SU zur Auswahl steht. Ein
 * bekannter Name wird in der gespeicherten Schreibweise übernommen.
 * Leer = Subtyp entfernen. Setzt auch `type`, damit Alt-Freitexte (SU.type
 * außerhalb des Typen-Menüs) sauber auf den Typ landen.
 */
export const assignSuSubtype =
    (suIds: ID[], typeName: string, subtypeName: string) =>
    (dispatch: AppDispatch, getState: () => RootState): { created: boolean } => {
        const trimmed = subtypeName.trim();
        const defs = Object.values(getState().suType.byId);
        const def = findSuTypeDef(defs, typeName);
        let created = false;
        let name: string | undefined = trimmed || undefined;
        if (def && name) {
            const known = findSuSubtypeDef(def, name);
            if (known) {
                name = known.name;
            } else {
                dispatch(addSuSubtype({ typeId: def.id, name }));
                created = true;
            }
        }
        for (const suId of suIds) dispatch(updateSu({ id: suId, changes: { type: def?.name ?? typeName, subtype: name } }));
        return { created };
    };

/**
 * Typ (und ggf. Subtyp) für SUs setzen — IMMER für die ganze Gleichsetzungs-
 * Klasse (2026-10-31: gleichgesetzte SEs haben alles gleich;
 * vorher änderte der Relationen-Screen nur die angeklickte SU). Die Rückfrage
 * dazu stellt die Oberfläche (`useSameAsTypeConfirm`); der Thunk weitet nur
 * aus. `subtype` undefined = Subtyp entfällt (Typwechsel).
 */
export const setSuTypeForClass =
    (suIds: ID[], typeName: string | undefined, subtype: string | undefined) =>
    (dispatch: AppDispatch, getState: () => RootState): ID[] => {
        const targets = sameAsClassOf(getState(), suIds);
        for (const id of targets) dispatch(updateSu({ id, changes: { type: typeName, subtype } }));
        return targets;
    };

/**
 * Typ-Definitionen aus einem Import anlegen, soweit sie im Typen-Menü
 * fehlen (2026-09-14; Typen sind app-weit, nicht Teil des Snapshots —
 * ohne diesen Schritt blieben importierte Typen im Menü unsichtbar und
 * zeichneten als Rechteck). Vorhandene Typen/Subtypen bleiben unangetastet
 * (auch Form/Farbe), Abgleich case-insensitiv.
 */
export const ensureSuTypeDefs =
    (types: CandidateTypes[]) =>
    (dispatch: AppDispatch, getState: () => RootState): { typesCreated: number; subtypesCreated: number } => {
        let typesCreated = 0;
        let subtypesCreated = 0;
        for (const t of types) {
            let def = findSuTypeDef(Object.values(getState().suType.byId), t.name);
            if (!def) {
                dispatch(addSuType({ name: t.name, shape: t.shape ?? 'RECT', color: t.color }));
                typesCreated++;
                def = findSuTypeDef(Object.values(getState().suType.byId), t.name);
                if (!def) continue;
            }
            for (const s of t.subtypes) {
                if (findSuSubtypeDef(def, s.name)) continue;
                dispatch(addSuSubtype({ typeId: def.id, name: s.name, shape: s.shape, color: s.color }));
                subtypesCreated++;
            }
        }
        return { typesCreated, subtypesCreated };
    };

/**
 * Typen aus einem anderen Projekt übernehmen (2026-11-19, Plan aus
 * `utils/typeTransfer.ts`): fehlende Typ-Definitionen anlegen, je nach Modus
 * Typ/Subtyp an die passenden SUs schreiben. Synchron in EINEM Durchgang —
 * damit genau ein Rückgängig-Schritt.
 */
export const applyTypeTransfer =
    (plan: TypeTransferPlan, mode: TypeTransferMode) =>
    (dispatch: AppDispatch): { typesCreated: number; subtypesCreated: number; assigned: number } => {
        const created = dispatch(ensureSuTypeDefs(plan.defs));
        const changes = mode === 'fill' ? plan.fill : mode === 'replace' ? plan.replace : [];
        for (const c of changes) dispatch(updateSu({ id: c.id, changes: { type: c.type, subtype: c.subtype } }));
        return { ...created, assigned: changes.length };
    };
