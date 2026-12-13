/**
 * Fortschritts-Anzeige eines Layout-Laufs (2026-09-15: Statusmeldungen
 * der Library im Lade-Dialog, geschätzte Restdauer, Animation).
 *
 * Liest den Fortschritts-Store aus useHarrisLayout (Phase, Teilschritt,
 * Zähler, Phasen-Startzeiten, Referenzzeiten des letzten Laufs) und zeigt:
 * Balken, die sieben Phasen als Liste (erledigt / läuft / offen), Laufzeit
 * seit Start des Laufs (überlebt Tab-Wechsel, weil der Start im Modul
 * liegt) und — sobald ein früherer Lauf desselben Projekts als Referenz
 * vorliegt — „noch ca. n s".
 *
 * Links die Baustelle: ein Kran setzt die Knoten einer kleinen Harris-
 * Matrix, die Kanten werden gezogen, zwei Bauarbeiter hämmern.
 */

import { Button, Group, Loader, Progress, Stack, Text } from '@mantine/core';
import { IconCheck, IconPoint } from '@tabler/icons-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { LAYOUT_STAGES, LAYOUT_STAGE_LABEL, describeCounter, estimateRemainingMs, stageFraction } from './layout/layoutProgress';
import { cancelLayoutRun, getLayoutRunProgress, layoutProgressStore } from './useHarrisLayout';
import styles from './LayoutProgress.module.css';

function formatSeconds(ms: number): string {
    const s = ms / 1000;
    if (s < 10) return `${s.toFixed(1)} s`;
    if (s < 90) return `${Math.round(s)} s`;
    const m = Math.floor(s / 60);
    return `${m}:${String(Math.round(s - m * 60)).padStart(2, '0')} min`;
}

export function LayoutProgress() {
    const { t } = useTranslation(['graphParts', 'common']);
    useSyncExternalStore(layoutProgressStore.subscribe, layoutProgressStore.getSnapshot);
    const run = getLayoutRunProgress();
    const [now, setNow] = useState(() => performance.now());
    useEffect(() => {
        const id = window.setInterval(() => setNow(performance.now()), 100);
        return () => window.clearInterval(id);
    }, []);

    const info = run?.info ?? null;
    const stage = info?.stage ?? null;
    const idx = stage ? LAYOUT_STAGES.indexOf(stage) : -1;
    const elapsedMs = run ? Math.max(0, now - run.startedAt) : 0;
    const remaining = run ? estimateRemainingMs(run.reference, run.stageStart, stage, elapsedMs) : null;

    return (
        <Group wrap="nowrap" gap="md" align="center">
            <BuildScene />
            <Stack gap={4} w={250}>
                <Progress value={info ? stageFraction(info) * 100 : 3} size="sm" striped animated />
                {LAYOUT_STAGES.map((s, i) => {
                    const done = i < idx;
                    const active = i === idx;
                    return (
                        <Group key={s} gap={6} wrap="nowrap" align="center">
                            {done ? (
                                <IconCheck size={12} style={{ flexShrink: 0, color: 'var(--mantine-color-green-6)' }} />
                            ) : active ? (
                                <Loader size={10} style={{ flexShrink: 0 }} />
                            ) : (
                                <IconPoint size={12} style={{ flexShrink: 0, color: 'var(--mantine-color-dimmed)' }} />
                            )}
                            <Text size="xs" c={active ? undefined : 'dimmed'} fw={active ? 600 : 400} truncate style={{ minWidth: 0 }}>
                                {LAYOUT_STAGE_LABEL[s]}
                                {active && info?.detail && ` — ${info.detail}`}
                                {active && info && (info.round ? ` · ${describeCounter(info)}` : info.step ? ` ${describeCounter(info)}` : '')}
                            </Text>
                        </Group>
                    );
                })}
                <Group justify="space-between" wrap="nowrap" gap="xs">
                    {/* Abbrechen beendet den Engine-Worker (2026-09-18) — die
                        Library selbst hat keine Stopp-Funktion. */}
                    <Button size="compact-xs" variant="default" disabled={!run} onClick={cancelLayoutRun}>
                        {t('common:cancel')}
                    </Button>
                    <Text size="xs" c="dimmed" ta="right">
                        {formatSeconds(elapsedMs)}
                        {remaining !== null && t('progress.remaining', { time: formatSeconds(remaining) })}
                    </Text>
                </Group>
            </Stack>
        </Group>
    );
}

// ── Baustelle ──────────────────────────────────────────────────────────
// Knoten-Boxen (Mitte) der Mini-Matrix, in Setz-Reihenfolge; Kanten vom
// Boden der oberen zur Decke der unteren Box, orthogonal wie im Graphen.
const NW = 24, NH = 12;
const NODES = [
    { x: 90, y: 22 },
    { x: 60, y: 48 }, { x: 120, y: 48 },
    { x: 40, y: 74 }, { x: 90, y: 74 }, { x: 140, y: 74 },
];
const EDGES: Array<[number, number]> = [[0, 1], [0, 2], [1, 3], [1, 4], [2, 4], [2, 5]];
const JIB_Y = 8;
/** Takt (ms); je Knoten drei Takte: anfahren · absenken · loslassen. */
const TICK_MS = 380;
const PLACE_TICKS = NODES.length * 3;
const HOLD_TICKS = 6;
const CYCLE = PLACE_TICKS + HOLD_TICKS;

function edgePath(a: number, b: number): string {
    const A = NODES[a], B = NODES[b];
    const y1 = A.y + NH / 2, y2 = B.y - NH / 2, mid = (y1 + y2) / 2;
    return `M${A.x},${y1} V${mid} H${B.x} V${y2}`;
}

function BuildScene() {
    const [tick, setTick] = useState(0);
    useEffect(() => {
        const id = window.setInterval(() => setTick(t => (t + 1) % CYCLE), TICK_MS);
        return () => window.clearInterval(id);
    }, []);

    const placing = Math.min(NODES.length, Math.floor(tick / 3));
    const phase = tick % 3;
    const holding = tick >= PLACE_TICKS;
    const placed = (i: number) => holding || i < placing || (i === placing && phase === 2);
    const carrying = !holding && phase < 2;
    const target = NODES[Math.min(placing, NODES.length - 1)];
    const hookY = carrying && phase === 1 ? target.y - NH / 2 : JIB_Y + 6;
    const trolleyX = holding ? 24 : target.x;

    return (
        <svg className={styles.scene} viewBox="0 0 180 108" aria-hidden="true">
            {/* Kran */}
            <line className={styles.steel} x1={8} y1={100} x2={8} y2={JIB_Y} />
            <line className={styles.steel} x1={4} y1={JIB_Y} x2={172} y2={JIB_Y} />
            <line className={styles.steel} x1={8} y1={JIB_Y + 14} x2={30} y2={JIB_Y} />
            <rect className={styles.trolley} x={-5} y={JIB_Y - 2} width={10} height={4} rx={1}
                style={{ transform: `translate(${trolleyX}px, 0px)` }} />
            {/* Das Seil hängt lang am Haken und wird oberhalb des Auslegers
                abgeschnitten — so folgt es dem weichen Übergang des Hakens,
                ohne dass seine Länge springt. */}
            <clipPath id="hma-progress-below-jib">
                <rect x={0} y={JIB_Y} width={180} height={100} />
            </clipPath>
            <g clipPath="url(#hma-progress-below-jib)">
                <g className={styles.hook} style={{ transform: `translate(${trolleyX}px, ${hookY}px)` }}>
                    <line className={styles.cable} x1={0} y1={-120} x2={0} y2={0} />
                    <rect className={`${styles.node} ${carrying ? '' : styles.nodeHidden}`} x={-NW / 2} y={0} width={NW} height={NH} rx={1} />
                </g>
            </g>
            {/* Matrix */}
            {EDGES.map(([a, b], i) => (
                <path key={i} pathLength={1}
                    className={`${styles.edge} ${placed(a) && placed(b) ? '' : styles.edgeHidden}`}
                    d={edgePath(a, b)} />
            ))}
            {NODES.map((n, i) => (
                <rect key={i} className={`${styles.node} ${placed(i) ? '' : styles.nodeHidden}`}
                    x={n.x - NW / 2} y={n.y - NH / 2} width={NW} height={NH} rx={1} />
            ))}
            {/* Boden + Bauarbeiter */}
            <line className={styles.ground} x1={4} y1={100} x2={176} y2={100} />
            <Worker x={24} mirror={false} />
            <Worker x={162} mirror />
        </svg>
    );
}

/** Strichmännchen mit Helm; der Arm hämmert (CSS). `mirror` = blickt nach links. */
function Worker({ x, mirror }: { x: number; mirror: boolean }) {
    const d = mirror ? -1 : 1;
    const handX = x + d * 8;
    return (
        <g className={styles.worker}>
            <circle cx={x} cy={85} r={3} />
            <path className={styles.helmet} d={`M${x - 4},${85} a4,4 0 0 1 8,0 z`} />
            <line x1={x} y1={88} x2={x} y2={95} />
            <line x1={x} y1={95} x2={x - 3} y2={100} />
            <line x1={x} y1={95} x2={x + 3} y2={100} />
            <line x1={x} y1={90} x2={x - d * 3} y2={94} />
            {/* Hammer-Arm, dreht um die Schulter (x, 90) */}
            <g className={`${styles.arm} ${mirror ? styles.armMirror : ''}`}
                style={{ transformOrigin: `${x}px 90px` }}>
                <line x1={x} y1={90} x2={handX} y2={87} />
                <rect x={handX - 2} y={84} width={4} height={3} fill="var(--mantine-color-text)" stroke="none" />
            </g>
        </g>
    );
}
