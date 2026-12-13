/**
 * PRÜFBERICHT-Modal (2026-07-30, exaktes Analysewerkzeug):
 * zeigt den Prüfbericht der App UND die Prüfung der Layout-Engine.
 * Reine Anzeige; die Prüfregeln der App rechnet das Engine-Modul
 * (`engine/src/audit.rs`, geholt über layout/auditWire.ts), die der Engine
 * kommen mit deren Ergebnis (`HarrisLayout.engine`).
 *
 * EINE LISTE (2026-10-23, App-Fehler und Engine-Fehler in derselben
 * Liste, nicht mehr in unterschiedlichen Tabs), SEIT 2026-10-24 NACH
 * POSITION (nicht mehr nach Kategorie, sondern nach Position;
 * Spalten Fehler | Position | betroffene Knoten | Nr./Regel | App oder
 * Engine): eine Tabelle aller FEHLER-Zeilen, oben → unten, links → rechts
 * (`layout/auditRows.ts`); meldet die App und die Engine dieselbe Stelle
 * (gleiche Nummer + gleiche Knoten oder gleicher Punkt), steht sie EINMAL
 * mit Quelle „App · Engine". Darunter die Zählung je Regel-Nummer (immer
 * alle 1–16), dann Regeln und Hinweise der App, Reparatur-Bilanz,
 * Engine-Hinweise und Kennzahlen.
 *
 * FEHLLESUNG ROT (2026-10-24): Zeilen der Regel 15 tragen den Linienzug
 * der Lesung (`AuditRow.path`, aus dem Prüf-Worker); Klick auf Koordinate
 * oder Knoten gibt ihn an GraphView weiter, das den „falschen Edge" rot
 * zeichnet (bis Esc oder neues Layout).
 *
 * Klickbare Knoten/Koordinaten: Flug im Graphen + Kurz-Highlight.
 */

import { Accordion, Anchor, Badge, Button, Divider, Group, Modal, ScrollArea, Stack, Table, Text, Tooltip } from '@mantine/core';
import { useTranslation } from 'react-i18next';

import type { AuditFinding, AuditReport, AuditRuleResult, AuditSeverity } from './layout/layoutAudit';
import { TABU_LIST } from './layout/layoutAudit';
import type { AuditRow, Point } from './layout/auditRows';
import { buildAuditRows } from './layout/auditRows';
import { auditReportToCsv } from './layout/auditCsv';
import type { EngineReport } from './layout/types';
import { downloadText, sanitizeForFile } from './svgExport';

/** Alle Regel-Nummern — im Bericht stehen sie immer, auch ohne Befund (2026-10-23). */
const ALL_RULE_NOS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
/** Mehr Zeilen zeichnet die Tabelle nicht (H5000: Hunderte Befunde sind möglich). */
const MAX_ROWS = 500;

/** Regel-Wortlaut der Engine (README von layer-engine, „Regelverstöße"). */
const ENGINE_RULE_KEYS = {
    1: 'audit.engineRules.r1',
    2: 'audit.engineRules.r2',
    3: 'audit.engineRules.r3',
    4: 'audit.engineRules.r4',
    5: 'audit.engineRules.r5',
    6: 'audit.engineRules.r6',
    7: 'audit.engineRules.r7',
    8: 'audit.engineRules.r8',
    9: 'audit.engineRules.r9',
    10: 'audit.engineRules.r10',
    11: 'audit.engineRules.r11',
    12: 'audit.engineRules.r12',
    13: 'audit.engineRules.r13',
    14: 'audit.engineRules.r14',
    15: 'audit.engineRules.r15',
} as const;
type EngineRuleKey = (typeof ENGINE_RULE_KEYS)[keyof typeof ENGINE_RULE_KEYS];
const engineRuleKey = (no: number): EngineRuleKey | undefined =>
    (ENGINE_RULE_KEYS as Record<number, EngineRuleKey | undefined>)[no];

const SEV_COLOR: Record<AuditSeverity, string> = {
    TABU: 'red',
    REGEL: 'orange',
    HINWEIS: 'gray',
};

type Jump = {
    suNames?: Map<string, string>;
    /** `path` = Linienzug einer Fehllesung, den der Graph rot zeichnet. */
    onJumpToSu?: (id: string, path?: Point[]) => void;
    onJumpToPoint?: (pt: { x: number; y: number }, path?: Point[]) => void;
};

/** Betroffene Knoten als klickbare Links (dedupliziert, nur im Layout vorhandene). */
function SuLinks({ suIds, suNames, onJumpToSu }: { suIds?: string[] } & Pick<Jump, 'suNames' | 'onJumpToSu'>) {
    if (!onJumpToSu || !suIds || suIds.length === 0) return null;
    const targets = [...new Set(suIds)].filter(id => suNames?.has(id));
    if (targets.length === 0) return null;
    return (
        <>
            {' — '}
            {targets.map((id, i) => (
                <span key={id}>
                    {i > 0 && ' · '}
                    <Anchor component="button" type="button" size="xs" onClick={() => onJumpToSu(id)}>
                        {suNames?.get(id) ?? id}
                    </Anchor>
                </span>
            ))}
        </>
    );
}

function PointLink({ at, onJumpToPoint }: { at?: { x: number; y: number } } & Pick<Jump, 'onJumpToPoint'>) {
    const { t } = useTranslation('graphParts');
    if (!at) return null;
    return (
        <>
            {t('audit.at')}
            {onJumpToPoint ? (
                <Anchor component="button" type="button" size="xs" onClick={() => onJumpToPoint({ x: at.x, y: at.y })}>
                    ({Math.round(at.x)}, {Math.round(at.y)})
                </Anchor>
            ) : `(${Math.round(at.x)}, ${Math.round(at.y)})`}
        </>
    );
}

/** Befund-Liste einer App-Regel (Kappung bei 200). */
function AppFindings({ rule, ...jump }: { rule: AuditRuleResult } & Jump) {
    const { t } = useTranslation('graphParts');
    if (!rule.checked) return <Text size="xs" c="dimmed">{t('audit.notChecked', { reason: rule.skippedReason })}</Text>;
    if (rule.findings.length === 0) return <Text size="xs" c="dimmed">{t('audit.noViolations')}</Text>;
    return (
        <Stack gap={2}>
            {rule.findings.slice(0, 200).map((f: AuditFinding, i) => (
                <Text key={i} size="xs">
                    • {f.message}
                    <PointLink at={f.at} onJumpToPoint={jump.onJumpToPoint} />
                    <SuLinks suIds={f.suIds} suNames={jump.suNames} onJumpToSu={jump.onJumpToSu} />
                </Text>
            ))}
            {rule.findings.length > 200 && <Text size="xs" c="dimmed">{t('audit.more', { count: rule.findings.length - 200 })}</Text>}
        </Stack>
    );
}

/** Knoten-Links ohne Trenner davor (Tabellen-Zelle). */
function SuCell({ suIds, path, suNames, onJumpToSu }: { suIds: string[]; path?: Point[] } & Pick<Jump, 'suNames' | 'onJumpToSu'>) {
    const targets = suIds.filter(id => suNames?.has(id));
    if (targets.length === 0) return <Text size="xs" c="dimmed">—</Text>;
    return (
        <Text size="xs">
            {targets.map((id, i) => (
                <span key={id}>
                    {i > 0 && ' · '}
                    {onJumpToSu ? (
                        <Anchor component="button" type="button" size="xs" onClick={() => onJumpToSu(id, path)}>
                            {suNames?.get(id) ?? id}
                        </Anchor>
                    ) : (suNames?.get(id) ?? id)}
                </span>
            ))}
        </Text>
    );
}

/** Zeig-Punkt als Link (Tabellen-Zelle). */
function PointCell({ at, path, onJumpToPoint }: { at?: Point; path?: Point[] } & Pick<Jump, 'onJumpToPoint'>) {
    if (!at) return <Text size="xs" c="dimmed">—</Text>;
    const label = `(${Math.round(at.x)}, ${Math.round(at.y)})`;
    return onJumpToPoint ? (
        <Anchor component="button" type="button" size="xs" onClick={() => onJumpToPoint({ x: at.x, y: at.y }, path)} style={{ whiteSpace: 'nowrap' }}>
            {label}
        </Anchor>
    ) : <Text size="xs" style={{ whiteSpace: 'nowrap' }}>{label}</Text>;
}

/**
 * FEHLER-Tabelle nach Position: Fehler | Position | Knoten | Nr./Regel |
 * Quelle.
 */
function ErrorTable({ rows, ruleText, ...jump }: {
    rows: AuditRow[];
    ruleText: (no: number) => string;
} & Jump) {
    const { t } = useTranslation('graphParts');
    if (rows.length === 0) return <Text size="xs" c="dimmed">{t('audit.noViolations')}</Text>;
    return (
        <Table striped highlightOnHover withTableBorder withColumnBorders fz="xs" verticalSpacing={4} horizontalSpacing={6}>
            <Table.Thead>
                <Table.Tr>
                    <Table.Th>{t('audit.table.error')}</Table.Th>
                    <Table.Th>{t('audit.table.position')}</Table.Th>
                    <Table.Th>{t('audit.table.nodes')}</Table.Th>
                    <Table.Th>{t('audit.table.rule')}</Table.Th>
                    <Table.Th>{t('audit.table.source')}</Table.Th>
                </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
                {rows.slice(0, MAX_ROWS).map(r => {
                    const canon = r.rule != null ? (TABU_LIST[r.rule] ?? ruleText(r.rule)) : undefined;
                    return (
                        <Table.Tr key={r.key}>
                            <Table.Td style={{ minWidth: 220 }}>
                                <Text size="xs">{r.message}</Text>
                                {r.engineMsg && r.engineMsg !== r.message && (
                                    <Text size="xs" c="dimmed">{t('audit.sourceEngine')}: {r.engineMsg}</Text>
                                )}
                            </Table.Td>
                            <Table.Td><PointCell at={r.at} path={r.path} onJumpToPoint={jump.onJumpToPoint} /></Table.Td>
                            <Table.Td><SuCell suIds={r.suIds} path={r.path} suNames={jump.suNames} onJumpToSu={jump.onJumpToSu} /></Table.Td>
                            <Table.Td>
                                <Badge size="xs" color={r.warning ? 'orange' : 'red'} variant="filled">
                                    {r.warning ? t('audit.warningBadge', { no: r.no }) : t('audit.errorBadge', { no: r.no })}
                                </Badge>
                                {canon && <Text size="xs" c="dimmed" lineClamp={2}>{canon}</Text>}
                            </Table.Td>
                            <Table.Td style={{ whiteSpace: 'nowrap' }}>
                                <Text size="xs">
                                    {r.fromApp && r.fromEngine ? t('audit.table.both') : r.fromApp ? t('audit.sourceApp') : t('audit.sourceEngine')}
                                </Text>
                            </Table.Td>
                        </Table.Tr>
                    );
                })}
            </Table.Tbody>
            {rows.length > MAX_ROWS && (
                <Table.Caption>{t('audit.more', { count: rows.length - MAX_ROWS })}</Table.Caption>
            )}
        </Table>
    );
}

export function LayoutAuditModal({
    opened,
    onClose,
    report,
    suNames,
    onJumpToSu,
    onJumpToPoint,
    engine,
    projectName,
    suPositions,
}: {
    opened: boolean;
    /** Für den Dateinamen der CSV. */
    projectName?: string;
    onClose: () => void;
    report: AuditReport | null;
    /** Prüfung der Layout-Engine selbst. */
    engine?: EngineReport;
    /** Layout-Id → Anzeigename (für die klickbaren Knoten-Links). */
    suNames?: Map<string, string>;
    /** Layout-Id → Knoten-Mitte (Sortier-Position für Zeilen ohne Zeig-Punkt). */
    suPositions?: Map<string, Point>;
    /** Klick auf einen betroffenen Knoten: Modal schließen + hinfliegen (`path` = Fehllesung rot zeichnen). */
    onJumpToSu?: (id: string, path?: Point[]) => void;
    /** Klick auf eine Koordinate: Modal schließen + an den Punkt fliegen (`path` wie oben). */
    onJumpToPoint?: (pt: { x: number; y: number }, path?: Point[]) => void;
}) {
    const { t } = useTranslation('graphParts');
    const jump: Jump = { suNames, onJumpToSu, onJumpToPoint };
    const ruleText = (no: number) => { const k = engineRuleKey(no); return k ? t(k) : t('audit.ruleFallback', { no }); };

    // FEHLER: App-Befunde und Engine-Verstöße als EINE Liste nach Position
    // (Zusammenlegung gleicher Stellen in `buildAuditRows`).
    const { rows: errorRows, ruleCounts, warningCounts, unchecked } = buildAuditRows(report, engine, suPositions);
    // Warnungen der Engine (layer-engine ≥ 3.15.0, R12): orange, zählen nicht als Verstoß.
    const engineWarnCount = engine?.warnings?.length ?? 0;
    const flatRules: AuditRuleResult[] = (report?.rules ?? []).filter(r => r.severity !== 'TABU');
    const regelRules = flatRules.filter(r => r.severity === 'REGEL');
    const hinweisRules = flatRules.filter(r => r.severity === 'HINWEIS');
    const engineCount = engine?.violations.length ?? 0;
    const allClear = !!report && report.counts.tabu === 0 && report.counts.regel === 0 && engineCount === 0;

    const flatItem = (r: AuditRuleResult) => (
        <Accordion.Item key={r.ruleId} value={r.ruleId}>
            <Accordion.Control>
                <Group gap="xs" wrap="nowrap">
                    <Badge size="xs" color={SEV_COLOR[r.severity]} variant={r.findings.length > 0 ? 'filled' : 'light'} style={{ flexShrink: 0 }}>
                        {t(`audit.severity.${r.severity}`)}
                    </Badge>
                    <Text size="sm" fw={r.findings.length > 0 ? 700 : 400}>{r.title}</Text>
                    <Text size="sm" c={r.findings.length > 0 ? SEV_COLOR[r.severity] : 'dimmed'} fw={700}>
                        {r.checked ? r.findings.length : '—'}
                    </Text>
                </Group>
            </Accordion.Control>
            <Accordion.Panel>
                <AppFindings rule={r} {...jump} />
            </Accordion.Panel>
        </Accordion.Item>
    );

    return (
        <Modal
            opened={opened}
            onClose={onClose}
            title={
                <Group gap="sm" wrap="nowrap">
                    <Text fw={700}>{t('audit.title')}</Text>
                    <Button
                        size="compact-xs"
                        variant="default"
                        disabled={!report && !engine}
                        onClick={() => {
                            const d = new Date();
                            const p = (n: number) => String(n).padStart(2, '0');
                            const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
                            downloadText(
                                auditReportToCsv(report, engine, suNames),
                                `${sanitizeForFile(projectName ?? '', 'project')}_pruefbericht_${stamp}.csv`,
                                'text/csv',
                            );
                        }}
                    >
                        {t('audit.csv.button')}
                    </Button>
                </Group>
            }
            size="xl"
        >
            {!report && !engine ? (
                <Text size="sm" c="dimmed">{t('audit.noLayout')}</Text>
            ) : (
                <Stack gap="sm">
                    <Group gap="xs">
                        {report && (
                            <>
                                <Badge color="red" variant={report.counts.tabu > 0 ? 'filled' : 'light'}>
                                    {t('audit.sourceApp')}: {t('audit.countErrors', { count: report.counts.tabu })}
                                </Badge>
                                <Badge color="orange" variant={report.counts.regel > 0 ? 'filled' : 'light'}>
                                    {t('audit.countRuleViolations', { count: report.counts.regel })}
                                </Badge>
                                <Badge color="gray" variant="light">{t('audit.countNotes', { count: report.counts.hinweis })}</Badge>
                            </>
                        )}
                        {engine ? (
                            <>
                                <Badge color="red" variant={engineCount > 0 ? 'filled' : 'light'}>
                                    {t('audit.sourceEngine')}: {t('audit.violations', { count: engineCount })}
                                </Badge>
                                {engineWarnCount > 0 && (
                                    <Badge color="orange" variant="filled">
                                        {t('audit.sourceEngine')}: {t('audit.engineWarnings', { count: engineWarnCount })}
                                    </Badge>
                                )}
                            </>
                        ) : (
                            <Text size="xs" c="dimmed">{t('audit.noEngineReport')}</Text>
                        )}
                        {report && <Text size="xs" c="dimmed">{t('audit.checkedIn', { ms: report.ms })}</Text>}
                    </Group>
                    {report?.crossings && (
                        <Text size="xs">
                            {t('audit.crossingsLabel')}<b>{report.crossings.total}</b>{t('audit.crossingsTotal')}
                            {' — '}{t('audit.crossingsWanted', { count: report.crossings.wanted })}
                            {' · '}{t('audit.crossingsUnwantedMarked', { count: report.crossings.unwantedMarked })}
                            {' · '}
                            <Text span size="xs" fw={700} c={report.crossings.unwantedUnmarked > 0 ? 'red' : 'teal.7'}>
                                {t('audit.crossingsUnwantedUnmarked', { count: report.crossings.unwantedUnmarked })}
                            </Text>
                            {' '}{t('audit.crossingsTabuRef')}
                        </Text>
                    )}
                    {allClear && <Text size="sm" c="teal.7" fw={600}>{t('audit.allClear')}</Text>}
                    <ScrollArea.Autosize mah="60vh">
                        <Divider label={t('audit.dividerErrors')} labelPosition="left" mb={4} />
                        <ErrorTable
                            rows={errorRows}
                            ruleText={ruleText}
                            {...jump}
                        />
                        <Group gap={4} mt={6} wrap="wrap">
                            <Text size="xs" c="dimmed">{t('audit.table.perRule')}</Text>
                            {ALL_RULE_NOS.map(no => {
                                const n = ruleCounts.get(String(no)) ?? 0;
                                // Warnungen (R12 seit 3.15.0) orange mitzählen, aber nicht als Fehler.
                                const w = warningCounts.get(String(no)) ?? 0;
                                const skipped = unchecked.find(u => u.no === String(no));
                                const label = `${TABU_LIST[no] ?? ruleText(no)}${skipped ? ` — ${t('audit.notChecked', { reason: skipped.reason })}` : ''}`;
                                const color = n > 0 ? 'red' : w > 0 ? 'orange' : 'gray';
                                return (
                                    <Tooltip key={no} label={label} withArrow multiline w={300}>
                                        <Badge size="xs" color={color} variant={n + w > 0 ? 'filled' : 'outline'}>
                                            {no}: {skipped && n + w === 0 ? '—' : n + w}
                                        </Badge>
                                    </Tooltip>
                                );
                            })}
                        </Group>
                        {regelRules.length > 0 && (
                            <>
                                <Divider label={t('audit.dividerRules')} labelPosition="left" mt="sm" mb={4} />
                                <Accordion multiple defaultValue={regelRules.filter(r => r.findings.length > 0).map(r => r.ruleId)}>
                                    {regelRules.map(flatItem)}
                                </Accordion>
                            </>
                        )}
                        {hinweisRules.length > 0 && (
                            <>
                                <Divider label={t('audit.dividerNotes')} labelPosition="left" mt="sm" mb={4} />
                                <Accordion multiple defaultValue={hinweisRules.filter(r => r.findings.length > 0).map(r => r.ruleId)}>
                                    {hinweisRules.map(flatItem)}
                                </Accordion>
                            </>
                        )}
                        {engine && (
                            <>
                                <Divider label={t('audit.engineDivider')} labelPosition="left" mt="sm" mb={4} />
                                {engine.notes.length > 0 && (
                                    <Stack gap={2} mb="xs">
                                        <Text size="xs" fw={600}>{t('audit.engineNotes')}</Text>
                                        {engine.notes.slice(0, 100).map((n, i) => (
                                            <Text key={i} size="xs" c="dimmed">• {n}</Text>
                                        ))}
                                    </Stack>
                                )}
                                {engine.stats && (
                                    <Text size="xs" c="dimmed">
                                        {['V', 'E', 'L', 'cross', 'crossPts', 'ms']
                                            .filter(k => engine.stats![k] !== undefined)
                                            .map(k => `${k} ${engine.stats![k]}`)
                                            .join(' · ')}
                                    </Text>
                                )}
                            </>
                        )}
                    </ScrollArea.Autosize>
                </Stack>
            )}
        </Modal>
    );
}
