/**
 * EDITOR FÜR GLEICHSETZUNGEN UND ZEITGLEICHHEITEN (2026-10-08: unter
 * „Strukturieren" Bereiche für gleich- und zeitgleich-gesetzte SUs,
 * ähnlich wie Gruppen- und Perioden-Editor).
 *
 * Beide Beziehungen sind symmetrisch und im Store transitiv abgeschlossen
 * (`utils/pairClosure.ts`) — fachlich sind es KLASSEN. Der Editor zeigt je
 * Klasse eine Karte und arbeitet ausschließlich über die bestehenden Wege:
 * - Anlegen/Erweitern: Gleichsetzung über den Übernahme-Dialog
 *   (`useSameAsTakeover`), Zeitgleichheit über `safeAddContemporaryPair`
 *   (dieselbe Prüfung wie im Relationen-Screen:
 *   kein chronologischer Pfad, Gruppenphasen, bei Zeitgleichheit Perioden-
 *   Konsistenz mit Übernahme),
 * - Lösen über `removeSameAsMember` / `removeContemporaryMember` (alle Paare
 *   der SU; der Rest bleibt eine Klasse),
 * - Auflösen = jedes Mitglied lösen. Undo bündelt alle Actions eines Tasks
 *   zu EINEM Schritt.
 */

import {
    Switch,
    ActionIcon,
    Alert,
    Badge,
    Button,
    Card,
    Group,
    Modal,
    MultiSelect,
    SegmentedControl,
    Select,
    Stack,
    Text,
    TextInput,
    Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconBinaryTree, IconPlus, IconSearch, IconTrash } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { PageHeader } from '../../app/components/PageHeader';
import { SuChip } from '../../app/components/SuChip';
import { SuPicker, type SuPickOption } from '../../app/components/SuPicker';
import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { removeContemporaryMember, selectContemporaryInGraph, selectContemporaryPairs, setContemporaryInGraph } from '../../state/slices/contemporarySlice';
import { selectEdges } from '../../state/slices/graphSlice';
import { selectAllPeriods, selectPeriodChronology } from '../../state/slices/periodSlice';
import { removeSameAsMember, selectSameAsPairs } from '../../state/slices/sameAsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { checkContemporaryPair, safeAddContemporaryPair } from '../../state/thunks/contemporaryThunks';
import { checkSameAsPair, setSameAsGraphLabel } from '../../state/thunks/sameAsThunks';
import { useSameAsTakeover } from './useSameAsTakeover';
import { useContemporaryConflictNotify } from './contemporaryConflictNotify';
import { SameAsPeriodConflictAlert } from './SameAsPeriodConflictAlert';
import { useSameAsPeriodConflicts } from '../../state/hooks/useSameAsPeriodConflicts';
import type { SameAsPeriodConflict } from '../../state/utils/sameAsPeriods';
import type { ID } from '../../state/types/domain';
import { buildSameAsRep, sameAsClassMembers } from '../../state/utils/sameAs';

export type EquivalenceKind = 'sameAs' | 'contemporary';

/** Texte je Art: `structure:eq.<kind>.*` (Übersetzung beim Rendern). */
const STYLE = {
    sameAs: {
        sep: ' = ',
        /** Farbe wie die Pills im SU-Panel (2026-10-08). */
        color: 'cyan',
    },
    contemporary: {
        sep: ' ~ ',
        color: 'teal',
    },
} as const;

type AddResult = {
    valid: boolean;
    reason?: string;
    message?: string;
    path?: ID[];
    propagate?: { periodId: ID; suIds: ID[] };
};

export function EquivalenceClassEditor({ kind }: { kind: EquivalenceKind }) {
    const { t: tr } = useTranslation(['structure', 'common']);
    const t = {
        ...STYLE[kind],
        title: tr(`eq.${kind}.title`),
        subtitle: tr(`eq.${kind}.subtitle`),
        newClass: tr(`eq.${kind}.newClass`),
        empty: tr(`eq.${kind}.empty`),
        rule: tr(`eq.${kind}.rule`),
        failTitle: tr(`eq.${kind}.failTitle`),
    };
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const sus = useAppSelector(selectAllSus);
    const periods = useAppSelector(selectAllPeriods);
    const sameAsPairs = useAppSelector(selectSameAsPairs);
    const contemporaryPairs = useAppSelector(selectContemporaryPairs);
    const edges = useAppSelector(selectEdges);
    const chrono = useAppSelector(selectPeriodChronology);
    const pairs = kind === 'sameAs' ? sameAsPairs : contemporaryPairs;
    const contemporaryInGraph = useAppSelector(selectContemporaryInGraph);

    const nameOf = useMemo(() => new Map(sus.map(s => [s.id, s.name])), [sus]);
    /** Datierungs-Widersprüche je Gleichsetzungs-Klasse (2026-10-08). */
    const sameAsConflicts = useSameAsPeriodConflicts();
    /** SU.sameAsLabel je SU — gewählte Graph-Beschriftung der Klasse. */
    const labelOf = useMemo(() => new Map(sus.map(s => [s.id, !!s.sameAsLabel])), [sus]);
    const suOrder = useMemo(() => sus.map(s => s.id), [sus]);
    const byName = (a: ID, b: ID) =>
        (nameOf.get(a) ?? a).localeCompare(nameOf.get(b) ?? b, 'de', { numeric: true });

    /**
     * Datierung je SU (2026-10-08, im Hintergrund auch Periode/
     * Phasen/Subphasen sichtbar): voller Pfad „Periode › Phase › Subphase",
     * Farbe des innersten Knotens, Slot-Spanne für die Sortierung.
     */
    const datingOf = useMemo(() => {
        const parent = new Map<ID, ID>();
        for (const p of periods) for (const c of p.subPeriodIds ?? []) parent.set(c, p.id);
        const byId = new Map(periods.map(p => [p.id, p]));
        const out = new Map<ID, { periodId: ID; path: string; color: string; lo: number | null; hi: number | null }>();
        for (const p of periods) {
            const names: string[] = [p.name];
            const seen = new Set<ID>([p.id]);
            for (let q = parent.get(p.id); q && !seen.has(q); q = parent.get(q)) {
                seen.add(q);
                names.unshift(byId.get(q)?.name ?? q);
            }
            const span = chrono.span.get(p.id);
            const info = { periodId: p.id, path: names.join(' › '), color: p.color, lo: span?.lo ?? null, hi: span?.hi ?? null };
            for (const s of p.members) if (!out.has(s)) out.set(s, info);
        }
        return out;
    }, [periods, chrono]);

    /**
     * Stratigrafische Ebene je SU (längster Weg von oben, Gleichsetzungen
     * zusammengefasst) — Sortierung der Zeitgleichheiten, wo die Perioden
     * nicht entscheiden. Knoten in Zyklen bekommen keine Ebene.
     */
    const layerOf = useMemo(() => {
        const rep = buildSameAsRep(sameAsPairs, suOrder);
        const r = (id: ID) => rep.get(id) ?? id;
        const succ = new Map<ID, ID[]>();
        const indeg = new Map<ID, number>();
        for (const id of suOrder) indeg.set(r(id), 0);
        for (const e of edges) {
            const a = r(e.from), b = r(e.to);
            if (a === b) continue;
            (succ.get(a) ?? succ.set(a, []).get(a)!).push(b);
            indeg.set(b, (indeg.get(b) ?? 0) + 1);
        }
        const layer = new Map<ID, number>();
        const queue = [...indeg].filter(([, d]) => d === 0).map(([id]) => id);
        for (const id of queue) layer.set(id, 0);
        while (queue.length) {
            const u = queue.shift()!;
            for (const w of succ.get(u) ?? []) {
                layer.set(w, Math.max(layer.get(w) ?? 0, (layer.get(u) ?? 0) + 1));
                const d = (indeg.get(w) ?? 1) - 1;
                indeg.set(w, d);
                if (d === 0) queue.push(w);
            }
        }
        const out = new Map<ID, number>();
        for (const id of suOrder) {
            const l = layer.get(r(id));
            if (l !== undefined && (indeg.get(r(id)) ?? 0) === 0) out.set(id, l);
        }
        return out;
    }, [sameAsPairs, suOrder, edges]);

    /**
     * Klassen (≥ 2 Mitglieder), Mitglieder nach Namen. Sortierung wählbar
     * (2026-10-08): „kleinste SU-Nummer" der Kette (numerischer
     * Namensvergleich) oder „Periode" = Chronologie, jüngste zuerst — erst
     * Perioden-Slot, sonst stratigrafische Ebene, zuletzt Name. Voreinstellung:
     * Gleichsetzungen nach Nummer, Zeitgleichheiten nach Periode.
     */
    const [sortBy, setSortBy] = useState<'number' | 'period'>(kind === 'sameAs' ? 'number' : 'period');
    const classes = useMemo(() => {
        const rep = buildSameAsRep(pairs, suOrder);
        const out = [...sameAsClassMembers(rep).values()].map(m => [...m].sort(byName));
        if (sortBy === 'number') {
            out.sort((a, b) => byName(a[0], b[0]));
            return out;
        }
        const minOf = (vals: (number | null | undefined)[]) => {
            const xs = vals.filter((v): v is number => typeof v === 'number');
            return xs.length > 0 ? Math.min(...xs) : null;
        };
        const keyed = out.map(members => ({
            members,
            slot: minOf(members.map(id => datingOf.get(id)?.lo)),
            layer: minOf(members.map(id => layerOf.get(id))),
        }));
        keyed.sort((a, b) => {
            if (a.slot !== null && b.slot !== null && a.slot !== b.slot) return a.slot - b.slot;
            if (a.layer !== null && b.layer !== null && a.layer !== b.layer) return a.layer - b.layer;
            if (a.slot !== null && b.slot === null) return -1;
            if (a.slot === null && b.slot !== null) return 1;
            return byName(a.members[0], b.members[0]);
        });
        return keyed.map(k => k.members);
        // byName hängt nur an nameOf
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pairs, suOrder, nameOf, sortBy, datingOf, layerOf]);

    const suOptions = useMemo(
        () => [...sus]
            .sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }))
            .map(s => ({ value: s.id, label: s.name })),
        [sus],
    );

    const [filter, setFilter] = useState('');
    // SUCHE NACH EINER BESTIMMTEN SU (2026-10-22): trifft die Eingabe
    // einen Namen GENAU (ohne Groß/Klein), zählt nur dessen Klasse — „2"
    // zeigt dann nicht mehr 12, 20, 200 … Sonst wie bisher Teiltreffer.
    const { shown, exactSu, exactInClass } = useMemo(() => {
        const q = filter.trim().toLowerCase();
        if (!q) return { shown: classes, exactSu: null as string | null, exactInClass: true };
        const exact = sus.find(s => s.name.trim().toLowerCase() === q);
        if (exact) {
            const hit = classes.filter(c => c.includes(exact.id));
            return { shown: hit, exactSu: exact.name, exactInClass: hit.length > 0 };
        }
        return { shown: classes.filter(c => c.some(id => (nameOf.get(id) ?? '').toLowerCase().includes(q))), exactSu: null, exactInClass: true };
    }, [classes, filter, nameOf, sus]);

    /**
     * Gleichsetzen läuft über den Übernahme-Dialog (2026-10-08) — bei
     * mehreren SUs nacheinander, je eine an die wachsende Klasse.
     */
    const takeover = useSameAsTakeover();
    const notifyContemporaryConflict = useContemporaryConflictNotify();

    /** SU → ihre Klasse (SU-Picker: gelb = schon in anderer Klasse; Hinzufügen vereint beide). */
    const classOf = useMemo(() => {
        const m = new Map<ID, ID[]>();
        for (const c of classes) for (const id of c) m.set(id, c);
        return m;
    }, [classes]);

    /**
     * SU-Picker je Klasse (2026-11-06, einheitlich mit Perioden/Gruppen):
     * Mitglied, Prüfung lehnt ab (Grund als Tooltip), in anderer Klasse, frei.
     */
    function pickerOptions(members: ID[]): SuPickOption[] {
        const inClass = new Set(members);
        const anchor = members[0];
        return suOptions.map((o): SuPickOption => {
            if (inClass.has(o.value)) return { id: o.value, label: o.label, status: 'member' };
            const res: AddResult = kind === 'sameAs'
                ? dispatch(checkSameAsPair(anchor, o.value))
                : dispatch(checkContemporaryPair(anchor, o.value));
            if (!res.valid) return { id: o.value, label: o.label, status: 'blocked', hint: reasonText(res) };
            const other = classOf.get(o.value);
            if (other) {
                return { id: o.value, label: o.label, status: 'elsewhere', hint: tr('eq.inClass', { names: other.map(id => nameOf.get(id) ?? id).join(t.sep) }) };
            }
            return { id: o.value, label: o.label, status: 'free' };
        });
    }

    const [createOpen, setCreateOpen] = useState(false);
    const [createIds, setCreateIds] = useState<string[]>([]);
    const [confirmDissolve, setConfirmDissolve] = useState<ID[] | null>(null);

    function reasonText(r: AddResult): string {
        if (r.reason === 'group-phase' && r.message) return r.message;
        if (r.reason === 'duplicate') return kind === 'sameAs' ? tr('eq.reason.duplicateSameAs') : tr('eq.reason.duplicateContemporary');
        if (r.reason === 'self') return tr('eq.reason.self');
        if (r.reason === 'same-class') return tr('eq.reason.sameClass');
        if (r.reason === 'period-conflict') return tr('eq.reason.periodConflict');
        if (r.reason === 'chronological-path') {
            const path = r.path?.map(id => nameOf.get(id) ?? id).join(' → ');
            return path ? tr('eq.reason.chronologicalPath', { path }) : tr('eq.reason.chronological');
        }
        return r.reason ?? tr('eq.reason.unknown');
    }

    /** Fügt `others` der Klasse von `anchor` hinzu; meldet Abgelehntes und Übernahmen. */
    function addToClass(anchor: ID, others: ID[]) {
        if (kind === 'sameAs') {
            takeover.requestMany(anchor, others);
            return true;
        }
        const failed: string[] = [];
        const propagated = new Set<ID>();
        for (const id of others) {
            const raw = dispatch(safeAddContemporaryPair(anchor, id));
            if (!raw.valid && raw.reason === 'period-conflict') {
                // Eigene Meldung mit Perioden und Maßnahmen (2026-10-22).
                notifyContemporaryConflict(raw, anchor, id);
                failed.push('');
                continue;
            }
            const res: AddResult = raw;
            if (!res.valid) {
                failed.push(`${nameOf.get(id) ?? id}: ${reasonText(res)}`);
                continue;
            }
            for (const p of res.propagate?.suIds ?? []) propagated.add(p);
        }
        const failedTexts = failed.filter(Boolean);
        if (failedTexts.length > 0) {
            notifications.show({
                color: 'red',
                title: t.failTitle,
                message: failedTexts.join(' · '),
                autoClose: 10000,
            });
        }
        if (propagated.size > 0) {
            notifications.show({
                color: 'teal',
                title: tr('eq.periodTakenOver'),
                message: [...propagated].map(id => nameOf.get(id) ?? id).join(', '),
            });
        }
        return failed.length < others.length;
    }

    function removeMember(id: ID) {
        dispatch(kind === 'sameAs' ? removeSameAsMember(id) : removeContemporaryMember(id));
    }

    function dissolve(members: ID[]) {
        for (const id of members) removeMember(id);
        setConfirmDissolve(null);
    }

    function create() {
        if (createIds.length < 2) return;
        const [anchor, ...rest] = createIds;
        addToClass(anchor, rest);
        setCreateIds([]);
        setCreateOpen(false);
    }

    return (
        <Stack gap="md">
            <PageHeader
                title={t.title}
                subtitle={t.subtitle}
                actions={
                    <Button leftSection={<IconPlus size={16} />} onClick={() => setCreateOpen(true)} disabled={sus.length < 2}>
                        {t.newClass}
                    </Button>
                }
            />

            {kind === 'contemporary' && (
                /* Zeitgleich-Klassen im Graph (2026-10-29: Schalter hier statt „Aus" im Graph-Screen). */
                <Switch
                    label={tr('eq.contemporaryInGraph')}
                    description={tr('eq.contemporaryInGraphHint')}
                    checked={contemporaryInGraph}
                    onChange={e => dispatch(setContemporaryInGraph(e.currentTarget.checked))}
                />
            )}

            <Group justify="space-between" align="center">
                <TextInput
                    w={280}
                    leftSection={<IconSearch size={14} />}
                    placeholder={tr('eq.searchSu')}
                    value={filter}
                    onChange={e => setFilter(e.currentTarget.value)}
                />
                <Group gap="xs" ml="auto">
                    <Text size="sm" c="dimmed">{tr('eq.sortBy')}</Text>
                    <SegmentedControl
                        value={sortBy}
                        onChange={v => setSortBy(v as 'number' | 'period')}
                        data={[
                            { value: 'number', label: tr('eq.sortNumber') },
                            { value: 'period', label: tr('eq.sortPeriod') },
                        ]}
                    />
                </Group>
                <Text size="sm" c="dimmed">
                    {tr('eq.classCount', { count: classes.length })} ·{' '}
                    {tr('eq.suCount', { count: classes.reduce((n, c) => n + c.length, 0) })}
                </Text>
            </Group>

            {classes.length === 0 && (
                <Alert color="gray">{t.empty} {t.rule}</Alert>
            )}

            {shown.map(members => (
                <ClassCard
                    key={members.join('|')}
                    members={members}
                    sep={t.sep}
                    nameOf={nameOf}
                    datingOf={datingOf}
                    color={t.color}
                    conflicts={kind === 'sameAs'
                        ? sameAsConflicts.filter(c => c.members.length > 1 && c.members.some(m => members.includes(m)))
                        : []}
                    graphLabel={kind === 'sameAs'
                        ? {
                              primaryId: members.find(id => labelOf.get(id)) ?? null,
                              onChange: id => dispatch(setSameAsGraphLabel(members, id)),
                          }
                        : undefined}
                    buildOptions={() => pickerOptions(members)}
                    onAdd={id => addToClass(members[0], [id])}
                    onRemove={removeMember}
                    onDissolve={() => setConfirmDissolve(members)}
                    onOpenSu={id => navigate(`/app/project/relations?su=${encodeURIComponent(id)}`)}
                    onShowInGraph={id => navigate(`/app/project/graph?su=${encodeURIComponent(id)}`)}
                />
            ))}

            {classes.length > 0 && shown.length === 0 && (
                <Text size="sm" c="dimmed">
                    {exactSu && !exactInClass ? tr('eq.suNotInClass', { name: exactSu }) : tr('eq.noMatch', { filter })}
                </Text>
            )}

            {takeover.modal}

            <Modal opened={createOpen} onClose={() => setCreateOpen(false)} title={t.newClass} centered>
                <Stack gap="sm">
                    <Text size="sm" c="dimmed">{t.rule}</Text>
                    <MultiSelect
                        label={tr('eq.createLabel')}
                        data={suOptions}
                        value={createIds}
                        onChange={setCreateIds}
                        searchable
                        limit={50}
                        placeholder={tr('eq.chooseSu')}
                        nothingFoundMessage={tr('eq.noSuFound')}
                    />
                    <Text size="xs" c="dimmed">
                        {tr('eq.createHint')}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setCreateOpen(false)}>{tr('common:cancel')}</Button>
                        <Button onClick={create} disabled={createIds.length < 2}>{tr('common:create')}</Button>
                    </Group>
                </Stack>
            </Modal>

            <Modal
                opened={confirmDissolve !== null}
                onClose={() => setConfirmDissolve(null)}
                title={tr('eq.dissolveTitle')}
                centered
            >
                <Stack gap="sm">
                    <Text size="sm">
                        {tr(`eq.${kind}.dissolveText`, { members: confirmDissolve?.map(id => nameOf.get(id) ?? id).join(t.sep) ?? '' })}
                    </Text>
                    <Group justify="flex-end">
                        <Button variant="default" onClick={() => setConfirmDissolve(null)}>{tr('common:cancel')}</Button>
                        <Button color="red" onClick={() => confirmDissolve && dissolve(confirmDissolve)}>{tr('eq.dissolve')}</Button>
                    </Group>
                </Stack>
            </Modal>
        </Stack>
    );
}

function ClassCard({
    members,
    sep,
    nameOf,
    datingOf,
    buildOptions,
    onAdd,
    onRemove,
    onDissolve,
    onOpenSu,
    onShowInGraph,
    color,
    graphLabel,
    conflicts,
}: {
    /** Datierungs-Widersprüche dieser Klasse (nur Gleichsetzungen). */
    conflicts: SameAsPeriodConflict[];
    color: string;
    /** Nur Gleichsetzungen: Beschriftung des zusammengefassten Knotens im Graph. */
    graphLabel?: { primaryId: ID | null; onChange: (id: ID | null) => void };
    members: ID[];
    sep: string;
    nameOf: Map<ID, string>;
    datingOf: Map<ID, { periodId: ID; path: string; color: string; lo: number | null; hi: number | null }>;
    buildOptions: () => SuPickOption[];
    onAdd: (id: ID) => void;
    onRemove: (id: ID) => void;
    onDissolve: () => void;
    onOpenSu: (id: ID) => void;
    onShowInGraph: (id: ID) => void;
}) {
    const { t } = useTranslation(['structure', 'common']);
    // Datierungen der Klasse (Pfad + Farbe), je Periode/Phase einmal.
    const datings = [...new Map(
        members.flatMap(id => {
            const d = datingOf.get(id);
            return d ? [[d.periodId, d] as const] : [];
        }),
    ).values()];
    // Widersprüchlich nur, wenn sich zwei Bereiche nicht überschneiden —
    // Periode und eine ihrer Phasen passen zusammen.
    const contradictory = datings.some((x, i) => datings.slice(i + 1).some(y =>
        x.lo !== null && x.hi !== null && y.lo !== null && y.hi !== null && (x.hi < y.lo || y.hi < x.lo)));
    // Hintergrund: die engste Datierung (kleinste Spanne).
    const narrowest = [...datings].sort((x, y) =>
        ((x.hi ?? 99) - (x.lo ?? 0)) - ((y.hi ?? 99) - (y.lo ?? 0)))[0];
    const tint = !contradictory ? narrowest?.color : undefined;
    return (
        <Card
            withBorder
            padding="sm"
            style={{
                borderLeft: `4px solid var(--mantine-color-${color}-6)`,
                // Datierung im Hintergrund (2026-10-08): Perioden-/Phasenfarbe, schwach.
                background: tint
                    ? `color-mix(in srgb, ${tint} 12%, var(--mantine-color-body))`
                    : undefined,
            }}
        >
            <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
                <Stack gap={6} style={{ minWidth: 0, flex: 1 }}>
                    <Group gap={6}>
                        <Text fw={600} size="sm" c={`${color}.7`}>{members.map(id => nameOf.get(id) ?? id).join(sep)}</Text>
                        <Badge size="xs" variant="light" color={color}>{t('eq.suCount', { count: members.length })}</Badge>
                        {datings.map(d => (
                            <Badge
                                key={d.periodId}
                                size="sm"
                                variant="outline"
                                color="gray"
                                style={{ textTransform: 'none', borderColor: d.color }}
                                leftSection={<span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: d.color }} />}
                            >
                                {d.path}
                            </Badge>
                        ))}
                        {datings.length === 0 && (
                            <Badge size="sm" variant="outline" color="gray" style={{ textTransform: 'none' }}>{t('eq.noPeriod')}</Badge>
                        )}
                        {contradictory && (
                            <Badge size="sm" variant="light" color="orange" style={{ textTransform: 'none' }}>
                                {t('eq.contradictoryDating')}
                            </Badge>
                        )}
                    </Group>
                    <Group gap={6}>
                        {members.map(id => (
                            <SuChip
                                key={id}
                                label={nameOf.get(id) ?? id}
                                color={`var(--mantine-color-${color}-6)`}
                                clickTitle={t('eq.openInRelations')}
                                onClick={() => onOpenSu(id)}
                                onRemove={() => onRemove(id)}
                            />
                        ))}
                        {graphLabel && (
                            <Select
                                w={200}
                                aria-label={t('eq.graphLabel')}
                                title={t('eq.graphLabelTitle')}
                                allowDeselect={false}
                                data={[
                                    { value: '__all__', label: t('eq.graphLabelAll', { name: members.map(id => nameOf.get(id) ?? id).join('=') }) },
                                    ...members.map(id => ({ value: id, label: t('eq.graphLabelOnly', { name: nameOf.get(id) ?? id }) })),
                                ]}
                                value={graphLabel.primaryId ?? '__all__'}
                                onChange={v => graphLabel.onChange(v && v !== '__all__' ? v : null)}
                            />
                        )}
                        <SuPicker
                            size="xs"
                            label={t('eq.addSu')}
                            buildOptions={buildOptions}
                            onPick={opt => (opt.status === 'member' ? onRemove(opt.id) : onAdd(opt.id))}
                        />
                    </Group>
                    {conflicts.map((c, i) => (
                        <SameAsPeriodConflictAlert key={i} conflict={c} />
                    ))}
                </Stack>
                <Group gap={4} wrap="nowrap">
                    <Tooltip label={t('eq.showInGraph')} withArrow>
                        <ActionIcon variant="subtle" aria-label={t('eq.showInGraph')} onClick={() => onShowInGraph(members[0])}>
                            <IconBinaryTree size={16} />
                        </ActionIcon>
                    </Tooltip>
                    <Tooltip label={t('eq.dissolveClass')} withArrow>
                        <ActionIcon variant="subtle" color="red" aria-label={t('eq.dissolveClass')} onClick={onDissolve}>
                            <IconTrash size={16} />
                        </ActionIcon>
                    </Tooltip>
                </Group>
            </Group>
        </Card>
    );
}
