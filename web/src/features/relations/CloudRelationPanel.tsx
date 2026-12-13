import { ActionIcon, Box, Button, Center, Group, Loader, Stack, Text, Tooltip } from '@mantine/core';
import { IconMarquee2 } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { useAppSelector } from '../../state/hooks/redux';
import { selectActiveProjectId } from '../../state/slices/projectsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { loadCloudDoc, useCloudState, type CloudGeometry } from '../cloud/cloudStore';
import type { Frame, HoverInfo, ViewGeometry } from '../cloud/CloudView';
import { PickModeControl } from './PickModeControl';
import { EMPTY_CHAIN, isClassPickMode, useRelatedSus, type PickMode, type RelPickMode } from './relationPick';

const CloudView = lazy(() => import('../cloud/CloudView'));

const UNASSIGNED_COLOR = '#868e96';
const DEFAULT_FRAME: Frame = { origin: [0, 0, 0], bbox: { min: [-5, -5, -5], max: [5, 5, 5] } };

/** Rahmen (Ursprung + Box) aller Stützpunkte; null = keine. */
function frameOf(geoms: readonly CloudGeometry[]): Frame | null {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let origin: [number, number, number] | null = null;
    for (const g of geoms) {
        const v = g.vertices;
        for (let i = 0; i + 2 < v.length; i += 3) {
            origin ??= [v[i], v[i + 1], v[i + 2]];
            for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], v[i + k]); max[k] = Math.max(max[k], v[i + k]); }
        }
    }
    return origin ? { origin, bbox: { min, max } } : null;
}

interface Props {
    suId: string;
    suName: string;
    onPick: (mode: RelPickMode, targetSuId: string) => void;
    /** Rahmen im Modus jünger/älter: alle SUs der umrahmten Geometrien auf einmal. */
    onPickMany: (mode: RelPickMode, targetSuIds: string[]) => void;
    onShow: (suId: string) => void;
    /**
     * Fester Klick-Modus (Wähler am SU-Panel): kein Umschalter, kein Anzeigen-Modus.
     * „contemporary"/„sameAs" (2026-12-01): Klick setzt zeitgleich bzw. gleich, ohne Rahmen-Werkzeug.
     */
    fixedMode?: RelPickMode;
}

/**
 * Reiter „3D" im Relationen-Screen (2026-11-10): die Geometrien des 3D-Screens
 * (IndexedDB `hma-cloud`; die Punktwolke lebt nur im 3D-Screen), gezeigte SU
 * orange, direkt verbundene SUs violett; Hover zeigt SU, Layer und Relation;
 * Klick setzt je Modus jüngere/ältere Relation oder springt zur SU.
 */
export function CloudRelationPanel({ suId, suName, onPick, onPickMany, onShow, fixedMode }: Props) {
    const { t } = useTranslation('relations');
    const projectId = useAppSelector(selectActiveProjectId);
    const sus = useAppSelector(selectAllSus);
    const store = useCloudState();
    useEffect(() => {
        if (projectId) void loadCloudDoc(projectId);
    }, [projectId]);

    const layers = useMemo(() => (store.projectId === projectId ? store.layers : []), [store.projectId, store.layers, projectId]);
    const geometries = useMemo(() => (store.projectId === projectId ? store.geometries : []), [store.projectId, store.geometries, projectId]);
    const layerById = useMemo(() => new Map(layers.map(l => [l.id, l])), [layers]);
    const suById = useMemo(() => new Map(sus.map(s => [s.id, s])), [sus]);
    const suOfGeometry = useCallback((g: CloudGeometry): string | null => (g.layerId ? layerById.get(g.layerId)?.suId ?? null : null), [layerById]);
    const visible = useMemo(() => geometries.filter(g => !g.layerId || !layerById.has(g.layerId) || layerById.get(g.layerId)!.visible), [geometries, layerById]);
    const hasGeometries = visible.length > 0;
    const viewGeometries = useMemo<ViewGeometry[]>(() => visible.map(g => ({
        id: g.id, kind: g.kind, closed: g.closed, vertices: g.vertices, name: g.name,
        color: (g.layerId && layerById.get(g.layerId)?.color) || UNASSIGNED_COLOR,
    })), [visible, layerById]);
    const geomById = useMemo(() => new Map(visible.map(g => [g.id, g])), [visible]);
    const frame = useMemo(() => frameOf(visible) ?? DEFAULT_FRAME, [visible]);
    const related = useRelatedSus(suId);

    const [ownMode, setMode] = useState<PickMode>('younger');
    const mode: PickMode | RelPickMode = fixedMode ?? ownMode;
    const classMode = isClassPickMode(mode);
    /** Rechteck-Modus (CloudMode 'box'): Linksziehen zieht den Rahmen (sonst Shift+Ziehen in Navigieren). */
    const [boxMode, setBoxMode] = useState(false);
    const [fitReq, setFitReq] = useState<{ seq: number; box: Frame['bbox'] | null }>({ seq: 0, box: null });
    const own = useMemo(() => visible.filter(g => suOfGeometry(g) === suId), [visible, suOfGeometry, suId]);
    const ownBox = useMemo(() => frameOf(own)?.bbox ?? null, [own]);
    const selected = useMemo(() => new Set(own.map(g => g.id)), [own]);
    const targets = useMemo(() => {
        const ids = new Set<string>();
        for (const g of visible) { const s = suOfGeometry(g); if (s && related.has(s)) ids.add(g.id); }
        return ids;
    }, [visible, suOfGeometry, related]);

    // SU-Wechsel (oder Geometrien geladen) → auf die SU zoomen, sonst Übersicht („adjust state during render")
    // + Aufleuchten der Geometrien der SU (2026-11-12, wie im 3D-Screen)
    const [flash, setFlash] = useState<ReadonlySet<string>>(() => new Set());
    useEffect(() => {
        if (flash.size === 0) return;
        const id = window.setTimeout(() => setFlash(new Set()), 2000);
        return () => window.clearTimeout(id);
    }, [flash]);
    const fitKey = suId + '|' + String(hasGeometries);
    const [fitFor, setFitFor] = useState<string | null>(null);
    if (fitFor !== fitKey) {
        setFitFor(fitKey);
        setFitReq(r => ({ seq: r.seq + 1, box: ownBox }));
        setFlash(new Set(own.map(g => g.id)));
    }
    const zoomToSu = () => {
        setFitReq(r => ({ seq: r.seq + 1, box: ownBox }));
        setFlash(new Set(own.map(g => g.id)));
    };

    // EIN Label je SU (gezeigte + verbundene), am ersten sichtbaren Objekt der SU, mit dem
    // SU-Namen — nicht je Geometrie des Layers (2026-11-10, wie im großen 3D-Tab).
    const labelOf = useMemo(() => {
        const m = new Map<string, string>();
        const seen = new Set<string>();
        for (const g of visible) {
            const s = suOfGeometry(g);
            if (!s || seen.has(s) || (s !== suId && !related.has(s))) continue;
            seen.add(s);
            m.set(g.id, suById.get(s)?.name ?? s);
        }
        return m;
    }, [visible, suOfGeometry, suId, related, suById]);
    const labelFor = useCallback((g: ViewGeometry) => labelOf.get(g.id) ?? null, [labelOf]);

    const hoverInfo = useCallback((id: string): HoverInfo | null => {
        const g = geomById.get(id);
        const layer = g?.layerId ? layerById.get(g.layerId) : undefined;
        const s = layer?.suId ?? null;
        if (!layer || !s) return null;
        const rel = s === suId ? t('geoPanel.current')
            : related.get(s) === 'younger' ? t('geoPanel.isYounger', { name: suName })
            : related.get(s) === 'older' ? t('geoPanel.isOlder', { name: suName })
            : undefined;
        return { title: suById.get(s)?.name ?? s, subtitle: [layer.name, rel].filter(Boolean).join(' · ') };
    }, [geomById, layerById, suById, suId, suName, related, t]);

    /** Rahmen (2026-11-10): SUs der umrahmten Geometrien als jüngere/ältere Relationen zur gezeigten SU. */
    function boxSelect(ids: string[]) {
        if (mode === 'show' || classMode) return;
        const sus = [...new Set(ids.map(id => { const g = geomById.get(id); return g ? suOfGeometry(g) : null; }).filter((s): s is string => !!s && s !== suId))];
        if (sus.length === 0) { notifications.show({ color: 'yellow', message: t('geoPanel.boxNoSu') }); return; }
        onPickMany(mode, sus);
    }

    function click(id: string | null) {
        if (!id) return;
        const g = geomById.get(id);
        const s = g ? suOfGeometry(g) : null;
        if (!s) { notifications.show({ color: 'yellow', message: t('geoPanel.noSu') }); return; }
        if (mode === 'show') { onShow(s); return; }
        if (s === suId) return;
        onPick(mode, s);
    }

    if (!hasGeometries) {
        return (
            <Stack gap="xs" align="flex-start">
                <Text size="sm" c="dimmed">{t('geoPanel.empty3d')}</Text>
                <Button variant="default" component={Link} to="/app/project/cloud">{t('geoPanel.open3d')}</Button>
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
                    <Button size="compact-xs" variant="default" disabled={!ownBox} onClick={zoomToSu}>{t('geoPanel.fitSu')}</Button>
                    <Button size="compact-xs" variant="default" onClick={() => setFitReq(r => ({ seq: r.seq + 1, box: null }))}>{t('geoPanel.fitAll')}</Button>
                </Group>
            </Group>
            {own.length === 0 && <Text size="xs" c="orange">{t('geoPanel.notInCloud', { name: suName })}</Text>}
            <Box style={{ height: 380, position: 'relative' }}>
                <Suspense fallback={<Center h="100%"><Loader size="sm" /></Center>}>
                    <CloudView
                        cloud={null}
                        frame={frame}
                        geometries={viewGeometries}
                        selected={selected}
                        targets={targets}
                        chain={EMPTY_CHAIN}
                        hoverInfo={hoverInfo}
                        labelFor={labelFor}
                        flash={flash}
                        draft={null}
                        mode={boxMode ? 'box' : 'navigate'}
                        pointSize={2}
                        fitSeq={fitReq.seq}
                        fitBox={fitReq.box}
                        onPick={() => {}}
                        onMiss={() => {}}
                        onSelect={click}
                        onBoxSelect={boxSelect}
                        onDoubleClick={() => {}}
                        onContextMenu={() => {}}
                    />
                </Suspense>
            </Box>
            <Text size="xs" c="dimmed">{mode === 'contemporary' ? t('geoPanel.hintContemporary', { name: suName }) : mode === 'sameAs' ? t('geoPanel.hintSameAs', { name: suName }) : t('geoPanel.hint3d', { name: suName })}</Text>
        </Stack>
    );
}
