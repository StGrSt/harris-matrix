import type { AppDispatch, RootState } from '../store';
import { ATTRIBUTE_LIMITS, type AttributeDef, type AttributeValue, type ID, type SuAttributeValues } from '../types/domain';
import { addAttributeDef, selectAttributeDefs, setSuAttribute, updateAttributeDef } from '../slices/attributeSlice';
import { sameAsClassOf } from '../utils/sameAsClass';

/**
 * Attribute eines IMPORTS ins laufende Projekt übernehmen (projekt-interner
 * Import, 2026-10-31): Definitionen werden per Name (ohne Groß/Klein) mit
 * dem Bestand abgeglichen — gleicher Name + gleicher Typ = dieselbe
 * Definition (Auswahl-Optionen werden ergänzt), gleicher Name + anderer Typ
 * = übersprungen (`skipped`), sonst neu angelegt. Werte nur für SUs in
 * `suIdOf` (Import-Id → Store-Id; der Aufrufer gibt nur NEUE SUs herein,
 * Bestand wird nicht verändert). Ein Undo-Schritt mit dem Merge.
 */
export const applyImportedAttributes =
    (defs: AttributeDef[], values: SuAttributeValues, suIdOf: Map<ID, ID>) =>
    (dispatch: AppDispatch, getState: () => RootState): { defsCreated: number; valuesSet: number; skipped: string[] } => {
        const existing = selectAttributeDefs(getState());
        const defIdOf = new Map<ID, ID>();
        const skipped: string[] = [];
        let defsCreated = 0;
        for (const d of defs) {
            const match = existing.find(e => e.name.toLowerCase() === d.name.toLowerCase());
            if (match) {
                if (match.type !== d.type) { skipped.push(d.name); continue; }
                defIdOf.set(d.id, match.id);
                if (d.type === 'enum') {
                    const have = match.options ?? [];
                    const missing = (d.options ?? []).filter(o => !have.includes(o));
                    if (missing.length > 0) {
                        dispatch(updateAttributeDef({ id: match.id, changes: { options: [...have, ...missing].slice(0, ATTRIBUTE_LIMITS.options) } }));
                    }
                }
                continue;
            }
            const action = dispatch(addAttributeDef({
                name: d.name, type: d.type,
                ...(d.description ? { description: d.description } : {}),
                ...(d.options ? { options: d.options } : {}),
                ...(d.graph ? { graph: d.graph } : {}),
            }));
            defIdOf.set(d.id, action.payload.id);
            defsCreated++;
        }
        let valuesSet = 0;
        for (const [suId, vals] of Object.entries(values)) {
            const target = suIdOf.get(suId);
            if (!target) continue;
            for (const [defId, v] of Object.entries(vals)) {
                const did = defIdOf.get(defId);
                if (!did) continue;
                dispatch(setSuAttribute({ suIds: [target], defId: did, value: v }));
                valuesSet++;
            }
        }
        return { defsCreated, valuesSet, skipped };
    };

/**
 * Attribut-Wert für eine SU UND ihre Gleichsetzungs-Klasse setzen
 * (2026-10-31: gleichgesetzte SEs tragen überall dieselben Werte). Ohne
 * Klasse nur die SU. `value` undefined = entfernen. Ein Undo-Schritt.
 */
export const setSuAttributeForClass =
    (suId: ID, defId: ID, value: AttributeValue | undefined) =>
    (dispatch: AppDispatch, getState: () => RootState): ID[] => {
        const suIds = sameAsClassOf(getState(), [suId]);
        dispatch(setSuAttribute({ suIds, defId, value }));
        return suIds;
    };
