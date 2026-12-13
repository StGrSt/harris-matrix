import { openEditor } from '../../app/editorModal';
/**
 * MERKMALE EINER SU (2026-11-07: Relationen nur noch stratigraphisch +
 * Datierung/Gruppen; Typ, Subtyp, externe Kennung und Attribute wandern in
 * den neuen Punkt „Merkmale" unter Erfassen). Typ/Subtyp und Attribute gelten
 * für die GANZE Gleichsetzungs-Klasse (Thunks `setSuTypeForClass`,
 * `assignSuSubtype`, `setSuAttributeForClass`; Dialog `useSameAsTypeConfirm`
 * fragt bei weiteren Mitgliedern nach).
 */
import { Anchor, Autocomplete, Button, Card, Checkbox, Group, Modal, Radio, Select, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconTag } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAttributeDefs } from '../../state/slices/attributeSlice';
import { selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectAllSus, updateSu } from '../../state/slices/suSlice';
import { findSuTypeDef, selectAllSuTypes } from '../../state/slices/suTypeSlice';
import { assignSuSubtype, setSuTypeForClass } from '../../state/thunks/suTypeThunks';
import { SU_EXTERNAL_ID_MAX_LEN, type ID, type SU } from '../../state/types/domain';
import { buildSameAsRep } from '../../state/utils/sameAs';
import { allSubtypeNames, typesOfSubtype } from '../../state/utils/subtypeLookup';
import { rememberedTypeOf, rememberTypeOf } from './subtypeTypeChoice';
import { useSameAsTypeConfirm } from '../sameAs/useSameAsTypeConfirm';
import { AttrRow } from '../su/SuHeader';
import { SuAttributeFields } from './SuAttributeFields';

/**
 * Externe Kennung (2026-10-29: Join-Schlüssel für GIS-Flächen): freier
 * Text je SU, beim Verlassen des Felds übernommen; leer = keine Kennung.
 * `key` am Aufrufer setzt den Entwurf je SU zurück.
 */
function ExternalIdField({ suId, value }: { suId: ID; value: string }) {
    const { t } = useTranslation('properties');
    const dispatch = useAppDispatch();
    const [draft, setDraft] = useState(value);
    const commit = () => {
        const v = draft.trim().slice(0, SU_EXTERNAL_ID_MAX_LEN);
        if (v === value) return;
        dispatch(updateSu({ id: suId, changes: { externalId: v || undefined } }));
    };
    return (
        <TextInput
            w={260}
            maxLength={SU_EXTERNAL_ID_MAX_LEN}
            placeholder={t('externalId.placeholder')}
            title={t('externalId.help')}
            value={draft}
            onChange={e => setDraft(e.currentTarget.value)}
            onBlur={commit}
            onKeyDown={e => {
                if (e.key === 'Enter') e.currentTarget.blur();
            }}
        />
    );
}

/**
 * SU-Typ + Subtyp (Typen-Menü 2026-07-24, Subtypen 2026-09-05): `SU.type`
 * referenziert einen Typ aus dem Typen-Menü (bestimmt die Zeichenform im
 * Graphen), `SU.subtype` einen SPEICHERBAREN Subtyp dieses Typs. Ein hier
 * eingetippter neuer Name wird als Subtyp angelegt und erscheint im Typen-
 * Menü; Vorschläge sind die Subtypen des Typs plus bereits vergebene Werte.
 * Altdaten ('other' oder freie Typtexte) lesen sich als ohne Typ; ein freier
 * Alttext füllt den Subtyp vor und wird beim ersten Commit migriert.
 * Per key={su.id} eingesetzt (Entwurf-Reset beim SU-Wechsel).
 */
function SuTypeControls({
    suId, typeName, kindValue, isLegacyFreeType, typeNames,
}: {
    suId: ID;
    typeName: string;
    kindValue: string;
    /** true → `SU.type` war ein freier Alttext und wandert beim Commit in den Subtyp. */
    isLegacyFreeType: boolean;
    typeNames: string[];
}) {
    const { t } = useTranslation(['properties', 'common']);
    const dispatch = useAppDispatch();
    const suTypeDefs = useAppSelector(selectAllSuTypes);
    const allSus = useAppSelector(selectAllSus);
    const [kindDraft, setKindDraft] = useState(kindValue);
    const suggestions = useMemo(() => {
        // Ohne Typ: alle bekannten Subtypen — der Typ wird beim Übernehmen erkannt (2026-11-12).
        if (!typeName) return allSubtypeNames(suTypeDefs, allSus);
        const def = findSuTypeDef(suTypeDefs, typeName);
        const set = new Set<string>();
        for (const s of def?.subtypes ?? []) set.add(s.name);
        for (const s of allSus) {
            if (s.subtype && s.type?.toLowerCase() === typeName.toLowerCase()) set.add(s.subtype);
        }
        return [...set].sort((a, b) => a.localeCompare(b));
    }, [suTypeDefs, allSus, typeName]);
    // Typ/Subtyp gelten für die GANZE Gleichsetzungs-Klasse (2026-10-31);
    // bei weiteren Mitgliedern fragt der Dialog erst nach.
    const { request: requestTypeChange, modal: typeConfirmModal } = useSameAsTypeConfirm();
    /** Mehrdeutiger Subtyp: Typ-Wahl mit „Merken" (2026-11-12). */
    const [pick, setPick] = useState<{ subtype: string; types: string[] } | null>(null);
    const [pickType, setPickType] = useState<string | null>(null);
    const [pickRemember, setPickRemember] = useState(false);

    const apply = (type: string, subtype: string) => {
        requestTypeChange([suId], targets => {
            const { created } = dispatch(assignSuSubtype(targets, type, subtype));
            if (created) {
                notifications.show({ color: 'teal', message: t('type.subtypeCreated', { subtype, type }) });
            } else if (!typeName && subtype) {
                notifications.show({ color: 'teal', message: t('type.typeDetected', { subtype, type }) });
            }
        });
    };

    const commitKind = () => {
        const draft = kindDraft.trim();
        if (draft === kindValue && !isLegacyFreeType) return;
        // Mit gewähltem Typ wie bisher: Subtyp dieses Typs (neu → angelegt).
        if (typeName) {
            apply(typeName, draft);
            return;
        }
        if (!draft) return;
        // Ohne Typ: Typ aus dem Subtyp erkennen.
        const types = typesOfSubtype(suTypeDefs, allSus, draft);
        if (types.length === 1) {
            apply(types[0], draft);
            return;
        }
        if (types.length === 0) {
            notifications.show({ color: 'yellow', message: t('type.subtypeUnknown', { subtype: draft }) });
            return;
        }
        const remembered = rememberedTypeOf(draft);
        const hit = remembered ? types.find(n => n.toLowerCase() === remembered.toLowerCase()) : undefined;
        if (hit) {
            apply(hit, draft);
            return;
        }
        setPickType(null);
        setPickRemember(false);
        setPick({ subtype: draft, types });
    };

    const confirmPick = () => {
        if (!pick || !pickType) return;
        if (pickRemember) rememberTypeOf(pick.subtype, pickType);
        const subtype = pick.subtype;
        setPick(null);
        apply(pickType, subtype);
    };
    return (
        <Group gap="xs" wrap="wrap">
            {typeConfirmModal}
            <Modal opened={pick !== null} onClose={() => setPick(null)} title={t('type.pickTitle')} centered>
                {pick && (
                    <Stack>
                        <Text size="sm">{t('type.pickText', { subtype: pick.subtype })}</Text>
                        <Radio.Group value={pickType} onChange={setPickType}>
                            <Stack gap="xs">
                                {pick.types.map(n => <Radio key={n} value={n} label={n} />)}
                            </Stack>
                        </Radio.Group>
                        <Checkbox
                            label={t('type.pickRemember')}
                            description={t('type.pickRememberHint')}
                            checked={pickRemember}
                            onChange={e => setPickRemember(e.currentTarget.checked)}
                        />
                        <Group justify="flex-end">
                            <Button variant="default" onClick={() => setPick(null)}>{t('common:cancel')}</Button>
                            <Button disabled={!pickType} onClick={confirmPick}>{t('common:apply')}</Button>
                        </Group>
                    </Stack>
                )}
            </Modal>
            <Select
                w={160}
                data={typeNames}
                // Kein fester Standardtyp (2026-10-31): leer = ohne Typ (zeichnet als Rechteck).
                value={typeName || null}
                placeholder={t('type.noType')}
                clearable
                onChange={v => {
                    // Subtypen gehören zu ihrem Typ — beim Typwechsel entfällt der alte.
                    requestTypeChange([suId], targets => {
                        dispatch(setSuTypeForClass(targets, v ?? undefined, undefined));
                        setKindDraft('');
                    });
                }}
                leftSection={<IconTag size={12} />}
                aria-label={t('type.suTypeAria')}
            />
            <Autocomplete
                w={200}
                data={suggestions}
                value={kindDraft}
                onChange={setKindDraft}
                placeholder={typeName ? t('type.subtypePlaceholder', { type: typeName }) : t('type.subtypeDetect')}
                onBlur={commitKind}
                onKeyDown={e => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                }}
                aria-label={t('common:subtype')}
            />
        </Group>
    );
}

/**
 * Zeile „Typ / Subtyp" — seit 2026-11-10 im RELATIONEN-Screen (Typ und
 * Subtyp wandern von Merkmale in Relationen); Logik unverändert (Klasse,
 * Subtyp-Anlage, Bestätigungsdialog).
 */
export function SuTypeRow({ su, bare = false }: { su: SU; bare?: boolean }) {
    const { t } = useTranslation(['properties', 'common']);
    const suTypeDefs = useAppSelector(selectAllSuTypes);
    const typeNames = useMemo(() => suTypeDefs.map(d => d.name), [suTypeDefs]);
    const known = findSuTypeDef(suTypeDefs, su.type);
    const isLegacyFreeType = !known && !!su.type && su.type !== 'other';
    const controls = (
            <SuTypeControls
                key={`${su.id}:${su.type ?? ''}`}
                suId={su.id}
                typeName={known?.name ?? ''}
                kindValue={su.subtype ?? (isLegacyFreeType ? su.type! : '')}
                isLegacyFreeType={isLegacyFreeType}
                typeNames={typeNames}
            />
    );
    // `bare`: neben dem Knoten der Nodes-Seite, ohne Zeilen-Beschriftung (2026-11-22).
    if (bare) return <Group gap={6} wrap="wrap">{controls}</Group>;
    return <AttrRow label={t('panel.rowType')}>{controls}</AttrRow>;
}

export function SuPropertiesPanel({ su }: { su: SU }) {
    const { t } = useTranslation(['properties', 'common']);
    const allSus = useAppSelector(selectAllSus);
    const allSameAsPairs = useAppSelector(selectSameAsPairs);
    const attributeDefs = useAppSelector(selectAttributeDefs);

    // Gleichgesetzte SUs sind DIESELBE Einheit — Typ, Subtyp und Attribute
    // gelten für alle Mitglieder; der Hinweis nennt sie.
    const classMemberNames = useMemo(() => {
        if (allSameAsPairs.length === 0) return [];
        const rep = buildSameAsRep(allSameAsPairs);
        const myRep = rep.get(su.id);
        if (myRep === undefined) return [];
        return allSus
            .filter(s => s.id !== su.id && rep.get(s.id) === myRep)
            .map(s => s.name)
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }, [allSameAsPairs, allSus, su.id]);

    return (
        <Card padding="md">
            <Stack gap="sm">
                {classMemberNames.length > 0 && (
                    <Text size="xs" c="dimmed">
                        {t('panel.classNote', { list: classMemberNames.join(', ') })}
                    </Text>
                )}

                <AttrRow label={t('common:externalId')}>
                    <ExternalIdField key={`ext-${su.id}`} suId={su.id} value={su.externalId ?? ''} />
                </AttrRow>

                <AttrRow label={t('panel.rowAttributes')}>
                    {attributeDefs.length > 0 ? (
                        <SuAttributeFields key={`attr-${su.id}`} suId={su.id} />
                    ) : (
                        <Text size="sm" c="dimmed" fs="italic" pt={4}>
                            {t('panel.noAttributes')}{' '}
                            <Anchor component="button" type="button" onClick={() => openEditor('attributes')} size="sm">
                                {t('panel.defineAttributes')}
                            </Anchor>
                        </Text>
                    )}
                </AttrRow>
            </Stack>
        </Card>
    );
}
