/**
 * ATTRIBUT-WERTE EINER SU IM MERKMALE-SCREEN (2026-10-31: freie
 * Attribute je SE; seit 2026-11-07 unter „Merkmale" statt „Relationen"): freie
 * Attribute je SE). EINE Zeile je Attribut: links der Name (feste Spalte,
 * Beschreibung als Tooltip), rechts das Feld passend zum Typ — Ja/Nein →
 * Schalter, Text → mitwachsende Textarea (ganzer Text sichtbar, ab 5 Zeilen
 * scrollbar; Übernahme bei Blur, Enter = Zeilenumbruch), Zahl → Zahlenfeld,
 * Auswahl → Select (leerbar). Jeder Wert geht über `setSuAttributeForClass`
 * an die GANZE Gleichsetzungs-Klasse der SU. Per key={su.id} einsetzen
 * (Entwurfs-Reset beim SU-Wechsel).
 */
import { NumberInput, Select, Switch, Text, Textarea, Tooltip } from '@mantine/core';
import { Fragment, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAttributeDefs, selectSuAttributeValues } from '../../state/slices/attributeSlice';
import { setSuAttributeForClass } from '../../state/thunks/attributeThunks';
import { ATTRIBUTE_LIMITS, type AttributeDef, type AttributeValue, type ID } from '../../state/types/domain';
import { groupAttributeDefs } from '../../state/utils/attributes';

/**
 * Namensspalte: so breit wie der längste Name, höchstens NAME_MAX px; längere
 * Namen brechen um statt abgeschnitten zu werden (2026-11-18, vorher
 * schnitten die Eingabefelder die Namen ab). Alle
 * Felder beginnen auf derselben Linie (CSS-Grid, Zeilen als display: contents).
 */
const NAME_MAX = 220;
/** Textarea: ganzer Text sichtbar, ab dieser Zeilenzahl scrollbar (2026-10-31). */
const TEXT_MAX_ROWS = 5;

export function SuAttributeFields({ suId }: { suId: ID }) {
    const { t } = useTranslation('structure');
    const defs = useAppSelector(selectAttributeDefs);
    const values = useAppSelector(selectSuAttributeValues(suId));
    if (defs.length === 0) return null;
    return (
        <div style={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: `fit-content(${NAME_MAX}px) minmax(0, 1fr)`, columnGap: 'var(--mantine-spacing-sm)', rowGap: 6, alignItems: 'start' }}>
            {/* Attributgruppen (2026-11-24): Überschrift über beide Spalten, sobald es Gruppen gibt. */}
            {groupAttributeDefs(defs).map((section, _i, all) => (
                <Fragment key={section.group ?? ''}>
                    {(section.group || all.length > 1) && (
                        <Text size="xs" fw={700} c="dimmed" tt="uppercase" mt={6} style={{ gridColumn: '1 / -1', borderBottom: '1px solid var(--mantine-color-default-border)' }}>
                            {section.group ?? t('attributes.ungrouped')}
                        </Text>
                    )}
                    {section.defs.map(def => (
                        <AttributeField key={`${suId}:${def.id}`} suId={suId} def={def} value={values[def.id]} />
                    ))}
                </Fragment>
            ))}
        </div>
    );
}

function Row({ def, children }: { def: AttributeDef; children: ReactNode }) {
    return (
        <div style={{ display: 'contents' }}>
            <Tooltip label={def.description} disabled={!def.description} withArrow openDelay={300}>
                <Text size="xs" pt={5} style={{ overflowWrap: 'anywhere' }}>
                    {def.name}
                </Text>
            </Tooltip>
            <div style={{ minWidth: 0 }}>{children}</div>
        </div>
    );
}

function AttributeField({ suId, def, value }: { suId: ID; def: AttributeDef; value: AttributeValue | undefined }) {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const set = (v: AttributeValue | undefined) => dispatch(setSuAttributeForClass(suId, def.id, v));
    switch (def.type) {
        case 'boolean':
            return (
                <Row def={def}>
                    <Switch
                        mt={4}
                        label={value === true ? t('common:yes') : t('common:no')}
                        checked={value === true}
                        onChange={e => set(e.currentTarget.checked ? true : undefined)}
                    />
                </Row>
            );
        case 'number':
            return (
                <Row def={def}>
                    <NumberInput
                        w={140}
                        value={typeof value === 'number' ? value : ''}
                        onChange={v => set(typeof v === 'number' && Number.isFinite(v) ? v : undefined)}
                        placeholder={t('attributes.unset')}
                    />
                </Row>
            );
        case 'enum':
            return (
                <Row def={def}>
                    <Select
                        maw={280}
                        data={def.options ?? []}
                        value={typeof value === 'string' ? value : null}
                        onChange={v => set(v ?? undefined)}
                        placeholder={t('attributes.unset')}
                        clearable
                        searchable
                    />
                </Row>
            );
        case 'string':
            return (
                <Row def={def}>
                    <StringField value={typeof value === 'string' ? value : ''} onCommit={v => set(v || undefined)} placeholder={t('attributes.unset')} />
                </Row>
            );
    }
}

function StringField({ value, onCommit, placeholder }: { value: string; onCommit: (v: string) => void; placeholder: string }) {
    const [draft, setDraft] = useState(value);
    const commit = () => {
        const v = draft.trim().slice(0, ATTRIBUTE_LIMITS.stringLen);
        if (v !== value) onCommit(v);
    };
    return (
        <Textarea
            autosize
            minRows={1}
            maxRows={TEXT_MAX_ROWS}
            maxLength={ATTRIBUTE_LIMITS.stringLen}
            placeholder={placeholder}
            value={draft}
            onChange={e => setDraft(e.currentTarget.value)}
            onBlur={commit}
        />
    );
}
