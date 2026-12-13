/**
 * ATTRIBUT-EDITOR (2026-10-31): weiterer Strukturieren-Bereich
 * „Attribute" — frei definierbare Attribute für SEs, z. B.
 * hasFinds (boolean), Beschreibung (string), wahlweise auch im Graphen
 * dargestellt, z. B. mit Umrandung.
 *
 * Hier werden nur die DEFINITIONEN gepflegt (Name, Typ, Optionen,
 * Beschreibung, Umrandung im Graph + Farbe, Reihenfolge = Ring-Reihenfolge).
 * Umrandung nur für Ja/Nein (Ja → Ring) und Auswahl (Farbe je Wert; 2026-11-06).
 * ATTRIBUTGRUPPEN (2026-11-24): freier Gruppenname je Attribut; die Liste
 * zeigt je Gruppe eine Überschrift (umbenennen/auflösen), die Pfeile rücken
 * innerhalb der Gruppe.
 * Die WERTE setzt der Merkmale-Screen je SU (`SuAttributeFields`), immer
 * für die ganze Gleichsetzungs-Klasse. Datenmodell: domain.ts › AttributeDef.
 */
import {
    ActionIcon,
    Autocomplete,
    Badge,
    Button,
    Card,
    ColorInput,
    ColorSwatch,
    Group,
    Modal,
    Select,
    Stack,
    Switch,
    TagsInput,
    Text,
    TextInput,
    Textarea,
    Tooltip,
} from '@mantine/core';
import { IconArrowDown, IconArrowUp, IconPencil, IconPlus, IconTags, IconTrash, IconX } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '../../app/components/PageHeader';
import { TemplateMenu } from '../templates/TemplateMenu';
import { applyAttributeTemplate } from '../../state/thunks/templateThunks';
import { attributesToTemplate, parseAttributeTemplate } from '../../state/utils/templates';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { GROUP_COLORS, isHexColor, pickColor } from '../../state/config/groupColors';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import {
    addAttributeDef,
    moveAttributeDef,
    removeAttributeDef,
    renameAttributeGroup,
    selectAttributeDefs,
    selectAttributeValues,
    updateAttributeDef,
} from '../../state/slices/attributeSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { ATTRIBUTE_LIMITS, type AttributeDef, type AttributeValueType, type ID } from '../../state/types/domain';
import {
    ATTRIBUTE_VALUE_TYPES, attributeNameTaken, attributeRingable, attributeValueIsSet, countAttributeValues, groupAttributeDefs,
} from '../../state/utils/attributes';

interface Form {
    name: string;
    /** Attributgruppe; leer = ohne Gruppe. */
    group: string;
    description: string;
    type: AttributeValueType;
    options: string[];
    show: boolean;
    color: string;
    /** Nur Auswahl: Ringfarbe je Option; fehlt = keine Umrandung für diesen Wert. */
    optionColors: Record<string, string>;
}

const emptyForm = (index: number): Form => ({
    name: '', group: '', description: '', type: 'boolean', options: [], show: false, color: pickColor(index), optionColors: {},
});

const formOf = (d: AttributeDef): Form => ({
    name: d.name,
    group: d.group ?? '',
    description: d.description ?? '',
    type: d.type,
    options: d.options ?? [],
    show: d.graph?.show ?? false,
    color: d.graph?.color ?? pickColor(0),
    optionColors: d.graph?.optionColors ?? {},
});

/** Optionen ohne Farbe mit der Palette vorbelegen (beim Einschalten bzw. neuen Optionen). */
function withDefaultColors(options: string[], colors: Record<string, string>): Record<string, string> {
    const next: Record<string, string> = {};
    options.forEach((o, i) => { next[o] = colors[o] ?? pickColor(i); });
    return next;
}

/** Nur Farben zu vorhandenen Optionen, nur gültige Hex-Werte. */
function cleanOptionColors(options: string[], colors: Record<string, string>): Record<string, string> {
    const next: Record<string, string> = {};
    for (const o of options) if (colors[o] && isHexColor(colors[o])) next[o] = colors[o];
    return next;
}

export default function AttributesPage() {
    const { t } = useTranslation(['structure', 'common']);
    const dispatch = useAppDispatch();
    const defs = useAppSelector(selectAttributeDefs);
    const values = useAppSelector(selectAttributeValues);
    const sus = useAppSelector(selectAllSus);
    const counts = useMemo(() => countAttributeValues(defs, values), [defs, values]);
    const suName = useMemo(() => new Map(sus.map(s => [s.id, s.name])), [sus]);

    const [editing, setEditing] = useState<{ id: ID | null; form: Form } | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<AttributeDef | null>(null);
    const grouped = useMemo(() => groupAttributeDefs(defs), [defs]);
    const groupNames = useMemo(() => grouped.map(g => g.group).filter((g): g is string => !!g), [grouped]);
    const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);

    const typeLabel = (type: AttributeValueType) => t(`attributes.type${type[0].toUpperCase()}${type.slice(1)}` as 'attributes.typeBoolean');

    function save() {
        if (!editing) return;
        const f = editing.form;
        const name = f.name.trim();
        if (!name || attributeNameTaken(defs, name, editing.id ?? undefined)) return;
        if (f.type === 'enum' && f.options.length === 0) return;
        if (!isHexColor(f.color)) return;
        if (f.type === 'enum' && Object.values(f.optionColors).some(c => c && !isHexColor(c))) return;
        const group = f.group.trim().slice(0, ATTRIBUTE_LIMITS.groupLen);
        const payload: Omit<AttributeDef, 'id'> = {
            name,
            type: f.type,
            ...(group ? { group } : {}),
            ...(f.description.trim() ? { description: f.description.trim().slice(0, ATTRIBUTE_LIMITS.descriptionLen) } : {}),
            ...(f.type === 'enum' ? { options: f.options } : {}),
            graph: {
                // Umrandung nur für Ja/Nein und Auswahl — bei Text/Zahl bleibt der Schalter aus.
                show: attributeRingable(f.type) && f.show,
                color: f.color,
                ...(f.type === 'enum' ? { optionColors: cleanOptionColors(f.options, f.optionColors) } : {}),
            },
        };
        if (editing.id) {
            dispatch(updateAttributeDef({ id: editing.id, changes: { ...payload, group: payload.group, description: payload.description, options: payload.options } }));
        } else {
            dispatch(addAttributeDef(payload));
        }
        setEditing(null);
    }

    /** SUs mit gesetztem Wert, als Namensliste (gekürzt). */
    function valueNames(def: AttributeDef): { shown: string[]; more: number } {
        const names: string[] = [];
        for (const s of sus) {
            if (attributeValueIsSet(def, values[s.id]?.[def.id])) names.push(suName.get(s.id) ?? s.id);
        }
        return { shown: names.slice(0, 12), more: Math.max(0, names.length - 12) };
    }

    const f = editing?.form;
    const nameError = f
        ? (!f.name.trim() ? t('attributes.nameRequired')
            : attributeNameTaken(defs, f.name, editing?.id ?? undefined) ? t('attributes.nameTaken') : undefined)
        : undefined;
    const atLimit = defs.length >= ATTRIBUTE_LIMITS.defs;

    return (
        <Stack gap="md">
            <PageHeader
                title={t('attributes.title')}
                subtitle={t('attributes.subtitle')}
                actions={
                    <Group gap="xs">
                        {/* Vorlagen je Unternehmen (2026-10-31): Definitionen ohne Werte. */}
                        <TemplateMenu
                            kind="attributes"
                            buildData={() => attributesToTemplate(defs)}
                            modes={[{ value: 'merge', label: t('templates.apply') }]}
                            onApply={data => {
                                const tpl = parseAttributeTemplate(data);
                                if (!tpl) throw new Error(t('templates.invalid'));
                                const r = dispatch(applyAttributeTemplate(tpl));
                                return t('templates.attributesApplied', { added: r.added, skipped: r.skipped });
                            }}
                        />
                        <Tooltip label={t('attributes.limitReached', { max: ATTRIBUTE_LIMITS.defs })} disabled={!atLimit}>
                            <Button
                                leftSection={<IconPlus size={16} />}
                                disabled={atLimit}
                                onClick={() => setEditing({ id: null, form: emptyForm(defs.length) })}
                            >
                                {t('attributes.newAttribute')}
                            </Button>
                        </Tooltip>
                    </Group>
                }
            />

            {defs.length === 0 && <Text c="dimmed" size="sm">{t('attributes.empty')}</Text>}

            {grouped.map(section => (
                <Stack key={section.group ?? ''} gap="xs">
                    {(section.group || grouped.length > 1) && (
                        <Group gap={6} mt="xs">
                            <Text fw={700} size="sm" tt="uppercase" c="dimmed">
                                {section.group ?? t('attributes.ungrouped')}
                            </Text>
                            <Badge variant="light" color="gray" size="sm">{section.defs.length}</Badge>
                            {section.group && (
                                <Tooltip label={t('attributes.renameGroup')}>
                                    <ActionIcon variant="subtle" size="sm" onClick={() => setRenaming({ from: section.group!, to: section.group! })} aria-label={t('attributes.renameGroup')}>
                                        <IconPencil size={14} />
                                    </ActionIcon>
                                </Tooltip>
                            )}
                        </Group>
                    )}
                    {section.defs.map((d, i) => {
                const { shown, more } = valueNames(d);
                return (
                    <Card key={d.id} withBorder padding="sm">
                        <Group justify="space-between" wrap="nowrap" align="flex-start">
                            <Stack gap={4} style={{ minWidth: 0, flex: 1 }}>
                                <Group gap="xs" wrap="wrap">
                                    {d.graph?.show && d.type === 'boolean' && <ColorSwatch color={d.graph.color} size={14} />}
                                    <Text fw={600}>{d.name}</Text>
                                    <Badge variant="light" color="gray">{typeLabel(d.type)}</Badge>
                                    <Badge variant="outline" color={d.graph?.show ? 'blue' : 'gray'}>
                                        {d.graph?.show ? t('attributes.inGraph') : t('attributes.notInGraph')}
                                    </Badge>
                                    <Text size="sm" c="dimmed">{t('attributes.valueCount', { count: counts.get(d.id) ?? 0 })}</Text>
                                </Group>
                                {d.description && <Text size="sm" c="dimmed">{d.description}</Text>}
                                {d.type === 'enum' && (
                                    <Group gap={4}>
                                        {(d.options ?? []).map(o => {
                                            const c = d.graph?.show ? d.graph.optionColors?.[o] : undefined;
                                            return (
                                                <Badge key={o} variant="default" size="sm" leftSection={c ? <ColorSwatch color={c} size={10} /> : undefined}>
                                                    {o}
                                                </Badge>
                                            );
                                        })}
                                    </Group>
                                )}
                                {shown.length > 0 && (
                                    <Text size="xs" c="dimmed">
                                        {t('attributes.valuesWith')} {shown.join(', ')}
                                        {more > 0 && ` ${t('attributes.valuesMore', { count: more })}`}
                                    </Text>
                                )}
                            </Stack>
                            <Group gap={4} wrap="nowrap">
                                <Tooltip label={t('attributes.moveUp')}>
                                    <ActionIcon variant="subtle" disabled={i === 0} onClick={() => dispatch(moveAttributeDef({ id: d.id, delta: -1 }))} aria-label={t('attributes.moveUp')}>
                                        <IconArrowUp size={16} />
                                    </ActionIcon>
                                </Tooltip>
                                <Tooltip label={t('attributes.moveDown')}>
                                    <ActionIcon variant="subtle" disabled={i === section.defs.length - 1} onClick={() => dispatch(moveAttributeDef({ id: d.id, delta: 1 }))} aria-label={t('attributes.moveDown')}>
                                        <IconArrowDown size={16} />
                                    </ActionIcon>
                                </Tooltip>
                                <Tooltip label={t('common:edit')}>
                                    <ActionIcon variant="subtle" onClick={() => setEditing({ id: d.id, form: formOf(d) })} aria-label={t('common:edit')}>
                                        <IconPencil size={16} />
                                    </ActionIcon>
                                </Tooltip>
                                <Tooltip label={t('common:delete')}>
                                    <ActionIcon variant="subtle" color="red" onClick={() => setConfirmDelete(d)} aria-label={t('common:delete')}>
                                        <IconTrash size={16} />
                                    </ActionIcon>
                                </Tooltip>
                            </Group>
                        </Group>
                    </Card>
                );
                    })}
                </Stack>
            ))}

            <Modal
                opened={editing !== null}
                onClose={() => setEditing(null)}
                title={editing?.id ? t('attributes.editAttribute') : t('attributes.newAttribute')}
                centered
            >
                {editing && f && (
                    <Stack gap="sm">
                        <TextInput
                            label={t('attributes.name')}
                            placeholder={t('attributes.namePlaceholder')}
                            maxLength={ATTRIBUTE_LIMITS.nameLen}
                            value={f.name}
                            onChange={e => { const v = e.currentTarget.value; setEditing(ed => ed && { ...ed, form: { ...ed.form, name: v } }); }}
                            error={f.name ? nameError : undefined}
                            data-autofocus
                        />
                        <Autocomplete
                            label={t('attributes.group')}
                            description={t('attributes.groupHint')}
                            placeholder={t('attributes.groupPlaceholder')}
                            data={groupNames}
                            maxLength={ATTRIBUTE_LIMITS.groupLen}
                            value={f.group}
                            onChange={v => setEditing(ed => ed && { ...ed, form: { ...ed.form, group: v } })}
                        />
                        <Select
                            label={t('attributes.type')}
                            data={ATTRIBUTE_VALUE_TYPES.map(v => ({ value: v, label: typeLabel(v) }))}
                            value={f.type}
                            allowDeselect={false}
                            onChange={v => v && setEditing(ed => ed && { ...ed, form: { ...ed.form, type: v as AttributeValueType } })}
                            description={editing.id ? t('attributes.typeChangeHint') : undefined}
                        />
                        {f.type === 'enum' && (
                            <TagsInput
                                label={t('attributes.options')}
                                placeholder={t('attributes.optionsPlaceholder')}
                                value={f.options}
                                maxTags={ATTRIBUTE_LIMITS.options}
                                onChange={opts => setEditing(ed => {
                                    if (!ed) return ed;
                                    const options = opts.map(o => o.trim().slice(0, ATTRIBUTE_LIMITS.optionLen)).filter(Boolean);
                                    const optionColors = ed.form.show ? withDefaultColors(options, ed.form.optionColors) : ed.form.optionColors;
                                    return { ...ed, form: { ...ed.form, options, optionColors } };
                                })}
                                error={f.options.length === 0 ? t('attributes.optionsRequired') : undefined}
                            />
                        )}
                        <Textarea
                            label={t('attributes.description')}
                            autosize
                            minRows={1}
                            maxLength={ATTRIBUTE_LIMITS.descriptionLen}
                            value={f.description}
                            onChange={e => { const v = e.currentTarget.value; setEditing(ed => ed && { ...ed, form: { ...ed.form, description: v } }); }}
                        />
                        {attributeRingable(f.type) ? (
                            <Switch
                                label={t('attributes.showInGraph')}
                                description={t('attributes.showInGraphHint')}
                                checked={f.show}
                                onChange={e => {
                                    const c = e.currentTarget.checked;
                                    setEditing(ed => ed && {
                                        ...ed,
                                        form: {
                                            ...ed.form,
                                            show: c,
                                            optionColors: c && ed.form.type === 'enum' ? withDefaultColors(ed.form.options, ed.form.optionColors) : ed.form.optionColors,
                                        },
                                    });
                                }}
                            />
                        ) : (
                            <Text size="xs" c="dimmed">{t('attributes.noRingForType')}</Text>
                        )}
                        {f.show && f.type === 'enum' && (
                            <Stack gap={6}>
                                <div>
                                    <Text size="sm" fw={500}>{t('attributes.optionColors')}</Text>
                                    <Text size="xs" c="dimmed">{t('attributes.optionColorsHint')}</Text>
                                </div>
                                {f.options.map(o => {
                                    const c = f.optionColors[o];
                                    return (
                                        <Group key={o} gap="xs" wrap="nowrap">
                                            <Badge variant="default" size="sm" style={{ minWidth: 96, justifyContent: 'flex-start' }}>{o}</Badge>
                                            <ColorInput
                                                style={{ flex: 1 }}
                                                format="hex"
                                                swatches={GROUP_COLORS}
                                                placeholder={t('attributes.optionNoRing')}
                                                value={c ?? ''}
                                                onChange={v => setEditing(ed => ed && { ...ed, form: { ...ed.form, optionColors: { ...ed.form.optionColors, [o]: v } } })}
                                                error={c && !isHexColor(c) ? t('color.invalid') : undefined}
                                                aria-label={t('attributes.optionColorFor', { name: o })}
                                            />
                                            <ActionIcon
                                                variant="subtle"
                                                color="gray"
                                                disabled={!c}
                                                aria-label={t('attributes.optionNoRing')}
                                                onClick={() => setEditing(ed => {
                                                    if (!ed) return ed;
                                                    const optionColors = { ...ed.form.optionColors };
                                                    delete optionColors[o];
                                                    return { ...ed, form: { ...ed.form, optionColors } };
                                                })}
                                            >
                                                <IconX size={14} />
                                            </ActionIcon>
                                        </Group>
                                    );
                                })}
                            </Stack>
                        )}
                        {f.show && f.type === 'boolean' && (
                            <Stack gap={6}>
                                <Group gap={6}>
                                    {GROUP_COLORS.map(c => (
                                        <ColorSwatch
                                            key={c}
                                            color={c}
                                            size={22}
                                            component="button"
                                            type="button"
                                            aria-label={t('color.swatch', { color: c })}
                                            onClick={() => setEditing(ed => ed && { ...ed, form: { ...ed.form, color: c } })}
                                            style={{
                                                cursor: 'pointer',
                                                border: f.color.toLowerCase() === c.toLowerCase()
                                                    ? '2px solid var(--mantine-color-text)'
                                                    : '2px solid transparent',
                                            }}
                                        />
                                    ))}
                                </Group>
                                <ColorInput
                                    placeholder={t('color.custom')}
                                    format="hex"
                                    value={f.color}
                                    onChange={v => setEditing(ed => ed && { ...ed, form: { ...ed.form, color: v } })}
                                    error={isHexColor(f.color) ? undefined : t('color.invalid')}
                                    aria-label={t('color.custom')}
                                />
                            </Stack>
                        )}
                        <Group justify="flex-end" mt="xs">
                            <Button variant="default" onClick={() => setEditing(null)}>{t('common:cancel')}</Button>
                            <Button
                                onClick={save}
                                disabled={
                                    Boolean(nameError)
                                    || (f.type === 'enum' && f.options.length === 0)
                                    || (f.show && f.type === 'boolean' && !isHexColor(f.color))
                                    || (f.show && f.type === 'enum' && Object.values(f.optionColors).some(c => c && !isHexColor(c)))
                                }
                            >
                                {editing.id ? t('common:save') : t('common:create')}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            <Modal opened={renaming !== null} onClose={() => setRenaming(null)} title={t('attributes.renameGroup')} centered>
                {renaming && (
                    <Stack gap="md">
                        <TextInput
                            label={t('attributes.group')}
                            description={t('attributes.renameGroupHint')}
                            maxLength={ATTRIBUTE_LIMITS.groupLen}
                            value={renaming.to}
                            onChange={e => { const v = e.currentTarget.value; setRenaming(r => r && { ...r, to: v }); }}
                            data-autofocus
                        />
                        <Group justify="flex-end">
                            <Button variant="default" onClick={() => setRenaming(null)}>{t('common:cancel')}</Button>
                            <Button onClick={() => { dispatch(renameAttributeGroup(renaming)); setRenaming(null); }}>
                                {renaming.to.trim() ? t('common:save') : t('attributes.dissolveGroup')}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>

            <Modal opened={confirmDelete !== null} onClose={() => setConfirmDelete(null)} title={t('common:delete')} centered>
                {confirmDelete && (
                    <Stack gap="md">
                        <Text size="sm">
                            {t('attributes.deleteConfirm', { name: confirmDelete.name }).replace(/<\/?b>/g, '')}
                        </Text>
                        <Group justify="flex-end">
                            <Button variant="default" onClick={() => setConfirmDelete(null)}>{t('common:cancel')}</Button>
                            <Button color="red" onClick={() => { dispatch(removeAttributeDef(confirmDelete.id)); setConfirmDelete(null); }}>
                                {t('common:delete')}
                            </Button>
                        </Group>
                    </Stack>
                )}
            </Modal>
        </Stack>
    );
}

export const feature: Feature = {
    id: 'attributes',
    modal: true,
    path: '/app/project/attributes',
    layout: 'app',
    scope: 'project',
    element: <AttributesPage />,
    nav: {
        get label() {
            return i18n.t('structure:nav.attributes');
        },
        Icon: IconTags,
        order: 35,
        get section() {
            return i18n.t('common:navSection.structure');
        },
    },
};
