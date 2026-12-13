import { ActionIcon, Box, Button, Center, Group, Loader, Stack, Text, Tooltip } from '@mantine/core';
import { IconMarquee2 } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { useAppSelector } from '../../state/hooks/redux';
import { selectActiveProjectId } from '../../state/slices/projectsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { featureKey, type FeatureRef } from '../geo/featureRef';
import { joinLayer, loadGeoLayers, useGeoState, type LayerJoin } from '../geo/geoStore';
import type { FitRequest, HoverInfo } from '../geo/MapView';
import { PickModeControl } from './PickModeControl';
import { EMPTY_CHAIN, isClassPickMode, useRelatedSus, type PickMode, type RelPickMode } from './relationPick';

const MapView = lazy(() => import('../geo/MapView'));

interface Props {
    suId: string;
    suName: string;
    /** Klick im Modus jünger/älter: Relation zur gezeigten SU anlegen (prüft + meldet die Seite). */
    onPick: (mode: RelPickMode, targetSuId: string) => void;
    /** Rahmen im Modus jünger/älter: alle SUs der umrahmten Flächen auf einmal. */
    onPickMany: (mode: RelPickMode, targetSuIds: string[]) => void;
    /** Klick im Modus „anzeigen": Panel springt zur SU. */
    onShow: (suId: string) => void;
    /**
     * Fester Klick-Modus (Wähler am SU-Panel): kein Umschalter, kein Anzeigen-Modus.
     * „contemporary"/„sameAs" (2026-12-01): Klick setzt zeitgleich bzw. gleich, ohne Rahmen-Werkzeug.
     */
    fixedMode?: RelPickMode;
}

/**
 * Reiter „2D" im Relationen-Screen (2026-11-10): die Ebenen des 2D-Screens
 * (IndexedDB `hma-geo`), gezeigte SU orange, direkt verbundene SUs violett;
 * Hover zeigt SU, Ebene und Relation; Klick setzt je Modus jüngere/ältere
 * Relation oder springt zur SU. Auswahl, Rechteck, Kontextmenü des 2D-Screens
 * gibt es hier nicht — dafür der 2D-Screen selbst.
 */
export function GeoRelationPanel({ suId, suName, onPick, onPickMany, onShow, fixedMode }: Props) {
    const { t } = useTranslation('relations');
    const projectId = useAppSelector(selectActiveProjectId);
    const sus = useAppSelector(selectAllSus);
    const geo = useGeoState();
    useEffect(() => {
        if (projectId) void loadGeoLayers(projectId);
    }, [projectId]);

    const layers = useMemo(() => (geo.projectId === projectId ? geo.layers.filter(l => l.visible) : []), [geo.projectId, geo.layers, projectId]);
    const hasLayers = layers.length > 0;
    const joins = useMemo(() => {
        const m = new Map<string, LayerJoin>();
        for (const l of layers) m.set(l.id, joinLayer(l, sus));
        return m;
    }, [layers, sus]);
    const suNames = useMemo(() => new Map(sus.map(s => [s.id, s.name])), [sus]);
    const layerNames = useMemo(() => new Map(layers.map(l => [l.id, l.name])), [layers]);
    const featuresOfSu = useMemo(() => {
        const m = new Map<string, FeatureRef[]>();
        for (const l of layers) {
            const j = joins.get(l.id);
            if (!j) continue;
            for (const [s, fids] of j.featuresOfSu) {
                const list = m.get(s) ?? [];
                for (const fid of fids) list.push({ layerId: l.id, fid });
                m.set(s, list);
            }
        }
        return m;
    }, [layers, joins]);
    const related = useRelatedSus(suId);

    const [ownMode, setMode] = useState<PickMode>('younger');
    const mode: PickMode | RelPickMode = fixedMode ?? ownMode;
    const classMode = isClassPickMode(mode);
    /** Rechteck-Modus: Linksziehen zieht den Rahmen (sonst Shift+Ziehen). */
    const [boxMode, setBoxMode] = useState(false);
    const [fit, setFit] = useState<FitRequest>({ seq: 0, target: null });
    const ownRefs = useMemo(() => featuresOfSu.get(suId) ?? [], [featuresOfSu, suId]);
    const selected = useMemo(() => new Set(ownRefs.map(featureKey)), [ownRefs]);
    const targets = useMemo(() => {
        const keys = new Set<string>();
        for (const s of related.keys()) for (const ref of featuresOfSu.get(s) ?? []) keys.add(featureKey(ref));
        return keys;
    }, [related, featuresOfSu]);

    // SU-Wechsel (oder Ebenen geladen) → auf die SU zoomen, sonst Übersicht („adjust state during render")
    const fitKey = suId + '|' + String(hasLayers);
    const [fitFor, setFitFor] = useState<string | null>(null);
    if (fitFor !== fitKey) {
        setFitFor(fitKey);
        setFit(f => ({ seq: f.seq + 1, target: ownRefs.length > 0 ? ownRefs : null }));
    }

    const suOfRef = useCallback((ref: FeatureRef): string | null => joins.get(ref.layerId)?.suOfFeature.get(ref.fid) ?? null, [joins]);
    const hoverInfo = useCallback((ref: FeatureRef): HoverInfo | null => {
        const s = suOfRef(ref);
        if (!s) return null;
        const rel = s === suId ? t('geoPanel.current')
            : related.get(s) === 'younger' ? t('geoPanel.isYounger', { name: suName })
            : related.get(s) === 'older' ? t('geoPanel.isOlder', { name: suName })
            : undefined;
        return { title: suNames.get(s) ?? s, subtitle: [layerNames.get(ref.layerId), rel].filter(Boolean).join(' · ') };
    }, [suOfRef, suId, suName, related, suNames, layerNames, t]);

    /** Rahmen (2026-11-10): SUs der umrahmten Flächen als jüngere/ältere Relationen zur gezeigten SU. */
    function boxSelect(refs: FeatureRef[]) {
        if (mode === 'show' || classMode) return;
        const ids = [...new Set(refs.map(suOfRef).filter((s): s is string => !!s && s !== suId))];
        if (ids.length === 0) { notifications.show({ color: 'yellow', message: t('geoPanel.boxNoSu') }); return; }
        onPickMany(mode, ids);
    }

    function click(ref: FeatureRef | null) {
        if (!ref) return;
        const s = suOfRef(ref);
        if (!s) { notifications.show({ color: 'yellow', message: t('geoPanel.noSu') }); return; }
        if (mode === 'show') { onShow(s); return; }
        if (s === suId) return;
        onPick(mode, s);
    }

    if (!hasLayers) {
        return (
            <Stack gap="xs" align="flex-start">
                <Text size="sm" c="dimmed">{t('geoPanel.empty2d')}</Text>
                <Button variant="default" component={Link} to="/app/project/map">{t('geoPanel.open2d')}</Button>
            </Stack>
        );
    }
    return (
        <Stack gap="xs">
            <Group gap="xs" justify="space-between" wrap="wrap">
                {fixedMode ? <span /> : <PickModeControl value={ownMode} onChange={setMode} />}
                <Group gap={4}>
                    {!classMode && (
                        <Tooltip label={t('geoPanel.boxMode')} multiline w={260}>
                            <ActionIcon variant={boxMode ? 'filled' : 'default'} size="sm" aria-label={t('geoPanel.boxMode')} aria-pressed={boxMode} onClick={() => setBoxMode(b => !b)}>
                                <IconMarquee2 size={14} />
                            </ActionIcon>
                        </Tooltip>
                    )}
                    <Button size="compact-xs" variant="default" disabled={ownRefs.length === 0} onClick={() => setFit(f => ({ seq: f.seq + 1, target: ownRefs }))}>{t('geoPanel.fitSu')}</Button>
                    <Button size="compact-xs" variant="default" onClick={() => setFit(f => ({ seq: f.seq + 1, target: null }))}>{t('geoPanel.fitAll')}</Button>
                </Group>
            </Group>
            {ownRefs.length === 0 && <Text size="xs" c="orange">{t('geoPanel.notOnMap', { name: suName })}</Text>}
            <Box style={{ height: 380, position: 'relative' }}>
                <Suspense fallback={<Center h="100%"><Loader size="sm" /></Center>}>
                    <MapView
                        layers={layers}
                        joins={joins}
                        suNames={suNames}
                        selected={selected}
                        targets={targets}
                        chain={EMPTY_CHAIN}
                        hoverInfo={hoverInfo}
                        onSelect={click}
                        onBoxSelect={boxSelect}
                        boxMode={boxMode}
                        onContextMenu={() => {}}
                        fit={fit}
                    />
                </Suspense>
            </Box>
            <Text size="xs" c="dimmed">{mode === 'contemporary' ? t('geoPanel.hintContemporary', { name: suName }) : mode === 'sameAs' ? t('geoPanel.hintSameAs', { name: suName }) : t('geoPanel.hint2d', { name: suName })}</Text>
        </Stack>
    );
}
