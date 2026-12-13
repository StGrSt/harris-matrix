import { Alert, Badge, Button, Card, Group, SegmentedControl, Select, Stack, TagsInput, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowDown, IconArrowUp, IconInfoCircle, IconRoute, IconTrash } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '../../app/components/PageHeader';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { useEdgeValidation } from '../../state/hooks/useEdgeValidation';
import { addEdge } from '../../state/slices/graphSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import type { ID, SU } from '../../state/types/domain';
import { invalidEdgeReason } from '../graph/edgeReason';
import { RelationConfirmModal, type RelationPlan } from '../graph/RelationConfirmModal';

/**
 * KETTEN (2026-11-08): hier entstehen möglichst schnell Ketten, also
 * einsträngige Von-bis-Verbindungen, z. B. von SE 2 – SE 27 alle
 * SEs 2→3→4→…→26→27 und rückwärts; dazu eigene Ketten, bei denen jedes Glied
 * getippt bzw. ausgewählt wird.
 *
 * Bereich: Von/Bis über die NUMMER im SU-Namen (Präfix/Suffix müssen gleich
 * sein, z. B. „SE 2" … „SE 27"); fehlende Nummern werden übersprungen, Von > Bis
 * läuft rückwärts. Eigene Kette: Glieder tippen oder wählen (TagsInput), ein
 * Token „2-27" ergänzt den Bereich. Richtung getrennt: Anfang jünger (oben)
 * oder älter (unten). Anlegen über denselben Fluss wie Graph/2D/3D:
 * `validateMany` → `RelationConfirmModal` → `addEdge` (from = jünger).
 */

type Direction = 'firstYounger' | 'firstOlder';

interface NameParts { prefix: string; num: number; suffix: string }

function parseName(name: string): NameParts | null {
    const m = /^(.*?)(\d+)(\D*)$/.exec(name.trim());
    return m ? { prefix: m[1].trim().toLowerCase(), num: Number(m[2]), suffix: m[3].trim().toLowerCase() } : null;
}

function sameSeries(a: NameParts, b: NameParts): boolean {
    return a.prefix === b.prefix && a.suffix === b.suffix;
}

/** Alle SUs der Nummern-Serie von `from` bis `to` (inklusive), in Laufrichtung; `gaps` = fehlende Nummern. */
function rangeMembers(from: SU, to: SU, sus: SU[]): { members: SU[]; gaps: number[] } | { error: 'noNumber' | 'prefixMismatch'; name?: string } {
    const a = parseName(from.name), b = parseName(to.name);
    if (!a) return { error: 'noNumber', name: from.name };
    if (!b) return { error: 'noNumber', name: to.name };
    if (!sameSeries(a, b)) return { error: 'prefixMismatch' };
    const byNum = new Map<number, SU>();
    for (const s of sus) {
        const p = parseName(s.name);
        if (p && sameSeries(p, a) && !byNum.has(p.num)) byNum.set(p.num, s);
    }
    const step = a.num <= b.num ? 1 : -1;
    const members: SU[] = [];
    const gaps: number[] = [];
    for (let n = a.num; step > 0 ? n <= b.num : n >= b.num; n += step) {
        const s = byNum.get(n);
        if (s) members.push(s); else gaps.push(n);
    }
    return { members, gaps };
}

/** Eine Steuerelement-Gruppe (Bereich ODER eigene Kette): Richtung, Eingaben, Hinweise, Vorschau, Knöpfe. */
function ChainSection({ title, direction, onDirection, members, canClear, onClear, onCheck, children, notes }: {
    title: string;
    direction: Direction;
    onDirection: (d: Direction) => void;
    members: SU[];
    canClear: boolean;
    onClear: () => void;
    onCheck: () => void;
    children: React.ReactNode;
    notes?: React.ReactNode;
}) {
    const { t } = useTranslation(['chains', 'graph', 'common']);
    const pairCount = Math.max(0, members.length - 1);
    const DirIcon = direction === 'firstYounger' ? IconArrowDown : IconArrowUp;
    return (
        <Card withBorder padding="md">
            <Stack gap="md">
                <Group justify="space-between" align="flex-end" wrap="wrap">
                    <Title order={3} fw={700}>{title}</Title>
                    <Stack gap={4}>
                        <Text size="xs" fw={600}>{t('direction.label')}</Text>
                        <SegmentedControl
                            value={direction}
                            onChange={v => onDirection(v as Direction)}
                            data={[
                                { value: 'firstYounger', label: t('direction.firstYounger') },
                                { value: 'firstOlder', label: t('direction.firstOlder') },
                            ]}
                        />
                    </Stack>
                </Group>
                {children}
                {notes}
                <Group justify="space-between" wrap="wrap">
                    <Group gap="xs">
                        <Text fw={600} size="sm">{t('preview.title')}</Text>
                        <Text size="xs" c="dimmed">{t('preview.members', { count: members.length })} · {t('preview.pairs', { count: pairCount })}</Text>
                    </Group>
                    <Group gap="xs">
                        <Button variant="default" leftSection={<IconTrash size={14} />} disabled={!canClear} onClick={onClear}>
                            {t('preview.clear')}
                        </Button>
                        <Button color="orange" disabled={pairCount === 0} onClick={onCheck}>
                            {t('graph:canvas.checkRelations', { n: pairCount })}
                        </Button>
                    </Group>
                </Group>
                {members.length < 2 ? (
                    <Text size="sm" c="dimmed">{t('preview.needTwo')}</Text>
                ) : (
                    <Group gap={6} align="center" wrap="wrap">
                        {members.map((s, i) => (
                            <Group key={s.id} gap={6} wrap="nowrap">
                                <Badge variant={i === 0 || i === members.length - 1 ? 'filled' : 'light'} color={direction === 'firstYounger' ? (i === 0 ? 'blue' : 'gray') : (i === members.length - 1 ? 'blue' : 'gray')}>
                                    {s.name}
                                </Badge>
                                {i + 1 < members.length && <DirIcon size={14} style={{ opacity: 0.6 }} />}
                            </Group>
                        ))}
                    </Group>
                )}
                <Text size="xs" c="dimmed">{t('direction.hint')}</Text>
            </Stack>
        </Card>
    );
}

function dedupe(raw: SU[]): SU[] {
    const seen = new Set<ID>();
    return raw.filter(s => (seen.has(s.id) ? false : (seen.add(s.id), true)));
}

export default function ChainsPage() {
    const { t } = useTranslation(['chains', 'graph', 'common']);
    const dispatch = useAppDispatch();
    const sus = useAppSelector(selectAllSus);
    const { validateMany } = useEdgeValidation();
    // ZWEI GETRENNTE GRUPPEN (2026-11-10: von–bis und eigene nicht umschaltbar,
    // sondern zwei getrennte Steuerelement-Gruppen): je eigene Richtung, Eingabe,
    // Vorschau und Prüfen-Knopf; der Bestätigungsdialog ist gemeinsam.
    const [rangeDirection, setRangeDirection] = useState<Direction>('firstYounger');
    const [customDirection, setCustomDirection] = useState<Direction>('firstYounger');
    const [fromId, setFromId] = useState<string | null>(null);
    const [toId, setToId] = useState<string | null>(null);
    const [tags, setTags] = useState<string[]>([]);
    const [plan, setPlan] = useState<{ plan: RelationPlan; onDone: () => void } | null>(null);

    const suById = useMemo(() => new Map(sus.map(s => [s.id, s])), [sus]);
    const suByName = useMemo(() => {
        const m = new Map<string, SU>();
        for (const s of sus) { const k = s.name.trim().toLowerCase(); if (!m.has(k)) m.set(k, s); }
        return m;
    }, [sus]);
    const suData = useMemo(
        () => sus.map(s => ({ value: s.id, label: s.name })).sort((x, y) => x.label.localeCompare(y.label, undefined, { numeric: true })),
        [sus],
    );
    const nameList = useMemo(() => suData.map(d => d.label), [suData]);

    // ─── Bereich ───────────────────────────────────────────────────────────
    const range = useMemo(() => {
        const from = fromId ? suById.get(fromId) : undefined;
        const to = toId ? suById.get(toId) : undefined;
        if (!from || !to) return null;
        return rangeMembers(from, to, sus);
    }, [fromId, toId, suById, sus]);
    const rangeMembersList = useMemo(() => dedupe(range && 'members' in range ? range.members : []), [range]);

    // ─── Eigene Kette ──────────────────────────────────────────────────────
    /** Tokens „a-b" zur Serie ergänzen, Rest unverändert (unbekannte Namen bleiben zur Anzeige stehen). */
    function onTagsChange(next: string[]) {
        const out: string[] = [];
        for (const raw of next) {
            const tag = raw.trim();
            if (!tag) continue;
            const m = /^(.+?)\s*[-–]\s*(.+)$/.exec(tag);
            if (m && !suByName.has(tag.toLowerCase())) {
                const a = suByName.get(m[1].trim().toLowerCase()), b = suByName.get(m[2].trim().toLowerCase());
                if (a && b) {
                    const r = rangeMembers(a, b, sus);
                    if ('members' in r) { out.push(...r.members.map(s => s.name)); continue; }
                }
            }
            out.push(tag);
        }
        setTags(out);
    }
    const customResolved = useMemo(() => {
        const members: SU[] = [];
        const unknown: string[] = [];
        for (const tag of tags) {
            const s = suByName.get(tag.trim().toLowerCase());
            if (s) members.push(s); else unknown.push(tag);
        }
        return { members: dedupe(members), unknown };
    }, [tags, suByName]);

    // ─── Prüfen → Bestätigen (gemeinsam) ───────────────────────────────────
    function openPlan(members: SU[], direction: Direction, onDone: () => void) {
        if (members.length < 2) return;
        const pairs: { from: ID; to: ID }[] = [];
        for (let i = 0; i + 1 < members.length; i++) {
            const a = members[i].id, b = members[i + 1].id;
            pairs.push(direction === 'firstYounger' ? { from: a, to: b } : { from: b, to: a });
        }
        const results = validateMany(pairs);
        const next: RelationPlan = { rel: direction === 'firstYounger' ? 'juenger' : 'aelter', planned: [], skipped: [] };
        results.forEach((res, i) => {
            const { from, to } = pairs[i];
            const fromName = suById.get(from)?.name ?? from;
            const toName = suById.get(to)?.name ?? to;
            if (res.valid) next.planned.push({ fromId: from, fromName, toId: to, toName, redundant: res.redundant });
            else next.skipped.push({ fromName, toName, reason: invalidEdgeReason(res) });
        });
        setPlan({ plan: next, onDone });
    }

    function confirmPlan() {
        if (!plan) return;
        for (const r of plan.plan.planned) dispatch(addEdge(r.fromId, r.toId, 'earlierThan'));
        const redundant = plan.plan.planned.filter(r => r.redundant).length;
        notifications.show({
            color: redundant > 0 ? 'yellow' : undefined,
            title: t('graph:canvas.relationsCreated', { count: plan.plan.planned.length }),
            message: (redundant > 0 ? t('graph:canvas.relationsRedundant', { n: redundant }) : '') + t('done.hint'),
        });
        plan.onDone();
        setPlan(null);
    }

    return (
        <Stack gap="md">
            <PageHeader title={t('title')} subtitle={t('subtitle')} />

            <ChainSection
                title={t('mode.custom')}
                direction={customDirection}
                onDirection={setCustomDirection}
                members={customResolved.members}
                canClear={tags.length > 0}
                onClear={() => setTags([])}
                onCheck={() => openPlan(customResolved.members, customDirection, () => setTags([]))}
                notes={customResolved.unknown.length > 0 ? (
                    <Text size="xs" c="red">{t('custom.unknown', { names: customResolved.unknown.join(', ') })}</Text>
                ) : undefined}
            >
                <TagsInput
                    label={t('custom.label')}
                    placeholder={t('custom.placeholder')}
                    data={nameList}
                    value={tags}
                    onChange={onTagsChange}
                    splitChars={[',', ';', '\n']}
                    allowDuplicates={false}
                    clearable
                    disabled={sus.length === 0}
                />
            </ChainSection>

            <ChainSection
                title={t('mode.range')}
                direction={rangeDirection}
                onDirection={setRangeDirection}
                members={rangeMembersList}
                canClear={!!fromId || !!toId}
                onClear={() => { setFromId(null); setToId(null); }}
                onCheck={() => openPlan(rangeMembersList, rangeDirection, () => { setFromId(null); setToId(null); })}
                notes={
                    <>
                        {range && 'error' in range && (
                            <Alert color="yellow" icon={<IconInfoCircle size={16} />} py={6}>
                                {range.error === 'noNumber'
                                    ? t('range.noNumber', { name: range.name })
                                    : t('range.prefixMismatch', { a: suById.get(fromId!)?.name, b: suById.get(toId!)?.name })}
                            </Alert>
                        )}
                        {range && 'gaps' in range && range.gaps.length > 0 && (
                            <Text size="xs" c="dimmed">{t('range.gaps', { list: range.gaps.join(', ') })}</Text>
                        )}
                    </>
                }
            >
                <Group gap="md" align="flex-start" grow>
                    <Select
                        label={t('range.from')}
                        placeholder={t('range.placeholder')}
                        data={suData}
                        value={fromId}
                        onChange={setFromId}
                        searchable
                        clearable
                        nothingFoundMessage={t('range.nothing')}
                        disabled={sus.length === 0}
                    />
                    <Select
                        label={t('range.to')}
                        placeholder={t('range.placeholder')}
                        data={suData}
                        value={toId}
                        onChange={setToId}
                        searchable
                        clearable
                        nothingFoundMessage={t('range.nothing')}
                        disabled={sus.length === 0}
                    />
                </Group>
            </ChainSection>

            {plan && <RelationConfirmModal plan={plan.plan} onClose={() => setPlan(null)} onConfirm={confirmPlan} />}
        </Stack>
    );
}

export const feature: Feature = {
    id: 'chains',
    path: '/app/project/chains',
    layout: 'app',
    scope: 'project',
    element: <ChainsPage />,
    nav: {
        get label() { return i18n.t('chains:nav.label'); },
        Icon: IconRoute,
        order: 13,
        get section() { return i18n.t('common:navSection.work'); },
    },
};
