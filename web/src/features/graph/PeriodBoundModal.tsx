/**
 * ZEITLICHE EINORDNUNG ZWISCHEN ZWEI PERIODEN/PHASEN (2026-07-29,
 * Knoten-Menü: bei der Periodenzuordnung kann eine SU auch zwischen
 * zwei Perioden oder Phasen eingeordnet werden).
 *
 * Fachlich ist das keine Zuweisung, sondern ein Paar SCHRANKEN: „jünger oder
 * gleich P" und „älter oder gleich Q" (`SU.youngerOrEqualPeriodId` /
 * `olderOrEqualPeriodId`, 2026-07-26). Genau dafür gibt es sie — eine SU,
 * deren Periode nicht feststeht, deren Spielraum aber begrenzt ist. Beide
 * Schranken auf DERSELBEN Periode heißen „genau diese Periode", dann wird
 * regulär zugewiesen (gleiche Regel wie im Relationen-Screen).
 *
 * Warum ein eigener Dialog und keine Selects im Kontextmenü: Das Menü
 * schließt bei jedem mousedown außerhalb seines Papers, und ein
 * Select-Dropdown rendert in einem Portal — es liegt außerhalb. Ein Dialog
 * hat außerdem Platz für die Rückmeldung, welche SUs die Schranke mit
 * übernommen haben (die Propagation ist alles-oder-nichts und betrifft
 * regelmäßig Dutzende SUs).
 *
 * Der Dialog wirkt auf ALLE übergebenen SUs (die Graph-Auswahl) — jede
 * einzeln über denselben Thunk `setPeriodBound`, damit Validierung,
 * Vorfahren-/Nachfahren-Propagation und Zeitgleich-Übernahme identisch
 * greifen. Schlägt eine SU fehl, bleiben die übrigen gesetzt; die Meldung
 * nennt die gescheiterten beim Namen.
 */

import { Alert, Button, Group, Modal, SegmentedControl, Select, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppDispatch, useAppSelector } from '../../state/hooks/redux';
import { selectAllPeriods, selectPeriodChronology } from '../../state/slices/periodSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { describeRejectedAssignments, safeAddPeriodMembers, setPeriodBound } from '../../state/thunks/periodThunks';
import { boundSlot } from '../../state/utils/periodValidation';

export function PeriodBoundModal({
    suIds,
    onClose,
}: {
    /** Ziel-SUs; null = geschlossen. */
    suIds: string[] | null;
    onClose: () => void;
}) {
    const { t } = useTranslation('graphParts');
    // Der Inhalt wird erst mit den Ziel-SUs gemountet: die Selects können
    // ihre Vorbelegung dann im useState-Initializer aus dem Store ziehen,
    // statt sie in einem Effekt nachzuschieben (react-hooks/
    // set-state-in-effect). Der `key` erzwingt das auch bei einem Wechsel
    // der Auswahl ohne Schließen.
    return (
        <Modal
            opened={suIds !== null}
            onClose={onClose}
            title={t('periodBound.title')}
            centered
            size="md"
        >
            {suIds && <BoundForm key={suIds.join(',')} suIds={suIds} onClose={onClose} />}
        </Modal>
    );
}

function BoundForm({ suIds, onClose }: { suIds: string[]; onClose: () => void }) {
    const { t } = useTranslation(['graphParts', 'common']);
    const dispatch = useAppDispatch();
    const allSus = useAppSelector(selectAllSus);
    const allPeriods = useAppSelector(selectAllPeriods);
    const chrono = useAppSelector(selectPeriodChronology);

    const targets = useMemo(
        () => suIds.flatMap(id => {
            const su = allSus.find(s => s.id === id);
            return su ? [su] : [];
        }),
        [suIds, allSus],
    );

    /** Vorbelegung: nur wenn ALLE Ziel-SUs denselben Wert tragen. */
    const commonBound = (key: 'youngerOrEqualPeriodId' | 'olderOrEqualPeriodId'): string | null => {
        if (targets.length === 0) return null;
        const first = targets[0][key] ?? null;
        return targets.every(s => (s[key] ?? null) === first) ? first : null;
    };

    const [younger, setYounger] = useState<string | null>(() => commonBound('youngerOrEqualPeriodId'));
    const [older, setOlder] = useState<string | null>(() => commonBound('olderOrEqualPeriodId'));
    /** „als" statt „/gleich" (2026-10-08) — Vorbelegung nur, wenn alle Ziele es tragen. */
    const [youngerStrict, setYoungerStrict] = useState(
        () => targets.length > 0 && targets.every(s => !!s.youngerBoundStrict),
    );
    const [olderStrict, setOlderStrict] = useState(
        () => targets.length > 0 && targets.every(s => !!s.olderBoundStrict),
    );

    /** Perioden UND Phasen, Phasen eingerückt unter ihrer Mutter. */
    const options = useMemo(
        () =>
            chrono.flat.map(node => {
                const p = allPeriods.find(x => x.id === node.id);
                const indent = node.depth > 0 ? `${' '.repeat(node.depth * 3)}└ ` : '';
                return { value: node.id, label: `${indent}${p?.name ?? node.id}` };
            }),
        [chrono, allPeriods],
    );

    const nameOf = (id: string) => allSus.find(s => s.id === id)?.name ?? id;

    /**
     * Widerspruch schon in der Eingabe. Skala: Index 0 = jüngster Slot.
     * „jünger/gleich P" heißt Index ≤ hi(P) (P ist das ÄLTESTE, was sie sein
     * kann), „älter/gleich Q" heißt Index ≥ lo(Q). Es bleibt nur Spielraum,
     * solange lo(Q) ≤ hi(P) — dieselbe Rechnung wie in
     * `intrinsicPeriodBounds`.
     */
    const inverted = useMemo(() => {
        if (!younger || !older) return false;
        const max = boundSlot(chrono, 'younger', younger, youngerStrict);
        const min = boundSlot(chrono, 'older', older, olderStrict);
        return max !== undefined && min !== undefined && min > max;
    }, [younger, older, youngerStrict, olderStrict, chrono]);
    /** Beide „/gleich" auf derselben Periode = feste Zuweisung. */
    const sameExact = !!younger && younger === older && !youngerStrict && !olderStrict;

    function apply() {
        if (!suIds || suIds.length === 0) return;
        // Beide Schranken auf derselben Periode = feste Zuweisung (gleiche
        // Regel wie im Relationen-Screen) — das ist die klarere Aussage.
        if (sameExact && younger) {
            const result = dispatch(safeAddPeriodMembers(younger, suIds));
            const pName = allPeriods.find(p => p.id === younger)?.name ?? younger;
            if (result.rejected.length > 0) {
                notifications.show({
                    color: 'orange',
                    title: t('periodBound.partialFailTitle'),
                    message: describeRejectedAssignments(result.rejected, nameOf),
                });
            }
            if (result.rejected.length < suIds.length) {
                notifications.show({
                    color: 'teal',
                    message: t('periodBound.bothAssigned', { name: pName }),
                });
            }
            onClose();
            return;
        }

        const failed: string[] = [];
        const propagated = new Set<string>();
        for (const id of suIds) {
            const su = allSus.find(s => s.id === id);
            if (!su) continue;
            for (const [kind, value, current, strict, curStrict] of [
                ['youngerOrEqual', younger, su.youngerOrEqualPeriodId ?? null, youngerStrict, !!su.youngerBoundStrict],
                ['olderOrEqual', older, su.olderOrEqualPeriodId ?? null, olderStrict, !!su.olderBoundStrict],
            ] as const) {
                if (value === current && (value === null || strict === curStrict)) continue;
                const res = dispatch(setPeriodBound(id, kind, value, strict));
                if (!res.valid) {
                    failed.push(nameOf(res.failedSuId ?? id) + (res.message ? ` (${res.message})` : ''));
                    continue;
                }
                for (const p of res.propagated) propagated.add(p);
                for (const c of res.contemporaries ?? []) propagated.add(c);
            }
        }
        if (failed.length > 0) {
            notifications.show({
                color: 'orange',
                title: t('periodBound.failedTitle'),
                message: t('periodBound.failedMessage', { names: [...new Set(failed)].join(', ') }),
            });
        }
        if (failed.length < suIds.length) {
            const extra = [...propagated].map(nameOf).slice(0, 8);
            notifications.show({
                color: 'teal',
                message:
                    t('periodBound.setOk') +
                    (extra.length > 0
                        ? t('periodBound.takenOver', { names: `${extra.join(', ')}${propagated.size > extra.length ? ', …' : ''}` })
                        : ''),
            });
        }
        onClose();
    }

    function clearBounds() {
        for (const id of suIds) {
            dispatch(setPeriodBound(id, 'youngerOrEqual', null));
            dispatch(setPeriodBound(id, 'olderOrEqual', null));
        }
        notifications.show({ message: t('periodBound.cleared') });
        onClose();
    }

    return (
            <Stack gap="sm">
                <Text size="sm" c="dimmed">
                    {targets.length === 1
                        ? t('periodBound.targetOne', { name: targets[0].name })
                        : t('periodBound.targetMany', { count: targets.length })}
                    {' — '}
                    {t('periodBound.intro')}
                </Text>

                <SegmentedControl
                    fullWidth
                    data={[
                        { value: 'eq', label: t('periodBound.youngerEqOption') },
                        { value: 'strict', label: t('periodBound.youngerStrictOption') },
                    ]}
                    value={youngerStrict ? 'strict' : 'eq'}
                    onChange={v => setYoungerStrict(v === 'strict')}
                />
                <Select
                    label={youngerStrict ? t('periodBound.youngerStrictLabel') : t('periodBound.youngerEqLabel')}
                    description={youngerStrict
                        ? t('periodBound.youngerStrictDesc')
                        : t('periodBound.youngerEqDesc')}
                    placeholder={t('periodBound.noBound')}
                    data={options}
                    value={younger}
                    onChange={setYounger}
                    clearable
                    searchable
                />
                <SegmentedControl
                    fullWidth
                    data={[
                        { value: 'eq', label: t('periodBound.olderEqOption') },
                        { value: 'strict', label: t('periodBound.olderStrictOption') },
                    ]}
                    value={olderStrict ? 'strict' : 'eq'}
                    onChange={v => setOlderStrict(v === 'strict')}
                />
                <Select
                    label={olderStrict ? t('periodBound.olderStrictLabel') : t('periodBound.olderEqLabel')}
                    description={olderStrict
                        ? t('periodBound.olderStrictDesc')
                        : t('periodBound.olderEqDesc')}
                    placeholder={t('periodBound.noBound')}
                    data={options}
                    value={older}
                    onChange={setOlder}
                    clearable
                    searchable
                />

                {inverted && (
                    <Alert color="orange" p="xs">
                        <Text size="xs">
                            {t('periodBound.inverted')}
                        </Text>
                    </Alert>
                )}
                {sameExact && (
                    <Alert color="blue" p="xs">
                        <Text size="xs">
                            {t('periodBound.sameExact')}
                        </Text>
                    </Alert>
                )}

                <Group justify="space-between" mt="xs">
                    <Button variant="subtle" color="gray" onClick={clearBounds}>
                        {t('periodBound.clear')}
                    </Button>
                    <Group gap="xs">
                        <Button variant="default" onClick={onClose}>{t('common:cancel')}</Button>
                        <Button onClick={apply} disabled={inverted || targets.length === 0}>
                            {t('common:apply')}
                        </Button>
                    </Group>
                </Group>
            </Stack>
    );
}
