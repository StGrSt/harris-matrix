import { Alert, Anchor, Badge, Box, Button, Flex, Group, Paper, Stack, Table, Text } from '@mantine/core';
import { IconAlertTriangle, IconCircleX, IconInfoCircle } from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { FindingAnalysis } from '../../state/utils/importAnalysis';
import type { FindingSeverity, ImportFinding } from '../../state/utils/importValidation';
import { countFindings } from '../../state/utils/importValidation';
import { CycleDiagram } from './CycleDiagram';
import type { ImportFix } from './pipeline/manualFixes';

const SEVERITY_META: Record<FindingSeverity, {
    color: string;
    titleKey: 'severity.error' | 'severity.warning' | 'severity.info';
    Icon: typeof IconCircleX;
}> = {
    error: { color: 'red', titleKey: 'severity.error', Icon: IconCircleX },
    warning: { color: 'yellow', titleKey: 'severity.warning', Icon: IconAlertTriangle },
    info: { color: 'gray', titleKey: 'severity.info', Icon: IconInfoCircle },
};

const MAX_SHOWN = 80;
/** Höchstzahl der Einzelposten je Meldung in der Aufklapp-Liste. */
const MAX_DETAILS = 300;

/**
 * Ursachen-Analyse als Tabelle (2026-10-06, sauberere Auflistung mit
 * fester Position der Lösch-Knöpfe): links der Befund, rechts die
 * Aktionen. Zyklen: JEDE Relation des Kreises bekommt eine Zeile (Vorschläge
 * zuerst, mit Punktzahl und Gründen); Perioden-Konflikte: je Zuweisung die
 * Partner, dazu Knöpfe für beide Zuweisungen UND die direkte Relation.
 *
 * FARBEN (2026-11-28, viele verschiedene rötliche Töne vertrugen sich
 * nicht): keine getönten Flächen; Rot nur gefüllt und nur am wahrscheinlichsten
 * Vorschlag (Plakette + Knopf), alles andere neutral. Der Zyklus ist immer
 * gezeichnet (kein Umschalter mehr).
 */
function AnalysisBlock({ analysis, onFix }: { analysis: FindingAnalysis; onFix?: (fix: ImportFix) => void }) {
    const { t } = useTranslation(['import', 'common']);
    const fixButton = (fix: ImportFix, label: string, variant: 'filled' | 'default' = 'default') => onFix && (
        <Button size="compact-xs" variant={variant} color={variant === 'filled' ? 'red' : undefined} onClick={() => onFix(fix)}>{label}</Button>
    );
    const actions = (children: ReactNode) => (
        <Table.Td style={{ width: 1, whiteSpace: 'nowrap' }}>
            <Group gap={4} justify="flex-end" wrap="nowrap">{children}</Group>
        </Table.Td>
    );
    if (analysis.kind === 'contemporary-conflict') {
        // Zeitgleich-Paar mit widersprüchlicher Datierung (2026-10-22): je
        // Paar beide Seiten mit Periode; Maßnahmen = Zuweisung einer Seite
        // lösen (die andere gilt dann für die Klasse) oder Paar entfernen.
        const side = (s: { names: string[]; period?: string }) =>
            s.period ? t('findings.sideDated', { names: s.names.join(' = '), period: s.period }) : t('findings.sideUndated', { names: s.names.join(' = ') });
        return (
            <Stack gap={4} mt={6}>
                <Table fz="xs" verticalSpacing={4} horizontalSpacing="xs" withTableBorder>
                    <Table.Thead>
                        <Table.Tr>
                            <Table.Th>{t('findings.contemporaryPair')}</Table.Th>
                            <Table.Th>{t('findings.problem')}</Table.Th>
                            <Table.Th style={{ textAlign: 'right' }}>{t('findings.action')}</Table.Th>
                        </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                        {analysis.items.slice(0, 50).map(it => (
                            <Table.Tr key={`${it.pair.a}≈${it.pair.b}`}>
                                <Table.Td style={{ whiteSpace: 'nowrap' }}>{side(it.a)} ≈ {side(it.b)}</Table.Td>
                                <Table.Td>
                                    <Text span size="xs" c="dimmed">
                                        {it.blocked ? t('findings.contemporaryBlocked', { names: it.blocked.join(', ') }) : t('findings.contemporaryContradiction')}
                                    </Text>
                                </Table.Td>
                                {actions(
                                    <Stack gap={2} align="flex-end">
                                        {[it.a, it.b].filter(s => s.period).map(s => (
                                            <Group key={s.names[0]} gap={4} wrap="nowrap">
                                                {s.names.map(n => fixButton({ kind: 'drop-period', su: n, period: s.period! }, t('findings.dropAssignment', { name: n })))}
                                            </Group>
                                        ))}
                                        {fixButton({ kind: 'drop-contemporary', a: it.pair.a, b: it.pair.b }, t('findings.dropContemporary', { a: it.pair.a, b: it.pair.b }))}
                                    </Stack>,
                                )}
                            </Table.Tr>
                        ))}
                    </Table.Tbody>
                </Table>
                {analysis.items.length > 50 && <Text size="xs" c="dimmed">{t('findings.more', { count: analysis.items.length - 50 })}</Text>}
            </Stack>
        );
    }
    if (analysis.kind === 'cycle') {
        const suggested = new Map(analysis.suggestions.map(s => [`${s.from}→${s.to}`, s]));
        const rest = analysis.edges.filter(e => !suggested.has(`${e.from}→${e.to}`));
        const nameOf = new Map(analysis.nodes.map(n => [n.id, n.name]));
        return (
            <Flex gap="md" mt={6} align="flex-start" wrap="wrap">
            <Stack gap={4} style={{ flex: '1 1 520px', minWidth: 0 }}>
                <Table fz="xs" verticalSpacing={4} horizontalSpacing="xs" withTableBorder withColumnBorders={false}>
                    <Table.Thead>
                        <Table.Tr>
                            <Table.Th>{t('common:relation')}</Table.Th>
                            <Table.Th>{t('findings.evidence')}</Table.Th>
                            <Table.Th style={{ textAlign: 'right' }}>{t('findings.action')}</Table.Th>
                        </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                        {analysis.suggestions.map((s, i) => (
                            <Table.Tr key={`${s.from}→${s.to}`}>
                                <Table.Td style={{ whiteSpace: 'nowrap' }}>
                                    <Badge size="xs" variant={i === 0 ? 'filled' : 'light'} color={i === 0 ? 'red' : 'gray'} mr={6}>{i === 0 ? t('findings.likely') : t('findings.rank', { rank: i + 1 })}</Badge>
                                    <b>{s.fromName} → {s.toName}</b>
                                </Table.Td>
                                <Table.Td>{s.reasons.join('; ')}{s.reversible ? t('findings.reversible') : ''}</Table.Td>
                                {actions(fixButton({ kind: 'drop-edge', from: s.fromName, to: s.toName }, t('findings.removeRelation'), i === 0 ? 'filled' : 'default'))}
                            </Table.Tr>
                        ))}
                        {rest.map(e => {
                            const from = nameOf.get(e.from) ?? e.from, to = nameOf.get(e.to) ?? e.to;
                            return (
                                <Table.Tr key={`${e.from}→${e.to}`}>
                                    <Table.Td style={{ whiteSpace: 'nowrap' }}>{from} → {to}</Table.Td>
                                    <Table.Td><Text span size="xs" c="dimmed">{t('findings.noEvidence')}</Text></Table.Td>
                                    {actions(fixButton({ kind: 'drop-edge', from, to }, t('findings.removeRelation')))}
                                </Table.Tr>
                            );
                        })}
                    </Table.Tbody>
                </Table>
                {analysis.suggestions.length === 0 && (
                    <Text size="xs" c="dimmed">{t('findings.noEvidenceAtAll')}</Text>
                )}
            </Stack>
            <Box
                p={analysis.truncated ? 0 : 4}
                style={analysis.truncated ? undefined : {
                    flex: '0 1 auto', maxWidth: '100%',
                    border: '1px solid var(--mantine-color-default-border)',
                    borderRadius: 'var(--mantine-radius-sm)',
                    background: 'var(--mantine-color-body)',
                }}
            >
                <CycleDiagram analysis={analysis} compact />
            </Box>
            </Flex>
        );
    }
    return (
        <Stack gap={4} mt={6}>
            <Table fz="xs" verticalSpacing={4} horizontalSpacing="xs" withTableBorder>
                <Table.Thead>
                    <Table.Tr>
                        <Table.Th>{t('findings.assignment')}</Table.Th>
                        <Table.Th>{t('findings.collidesWith')}</Table.Th>
                        <Table.Th>{t('findings.suggestion')}</Table.Th>
                        <Table.Th style={{ textAlign: 'right' }}>{t('findings.action')}</Table.Th>
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                    {analysis.items.slice(0, 50).map(it => (
                        <Table.Tr key={it.suId}>
                            <Table.Td style={{ whiteSpace: 'nowrap' }}><b>{it.name}</b> {t('findings.quotedPeriod', { period: it.period })}</Table.Td>
                            <Table.Td>
                                {it.conflicts.map(c => (
                                    <div key={c.id}>{t(c.relation === 'über' ? 'findings.conflictAbove' : 'findings.conflictBelow', { name: c.name, period: c.period })}{c.direct ? t('findings.directRelation') : ''}</div>
                                ))}
                            </Table.Td>
                            <Table.Td><Text span size="xs" c="dimmed">{it.suggestion}</Text></Table.Td>
                            {actions(
                                <Stack gap={2} align="flex-end">
                                    {fixButton({ kind: 'drop-period', su: it.name, period: it.period }, t('findings.dropAssignment', { name: it.name }))}
                                    {it.conflicts.map(c => (
                                        <Group key={c.id} gap={4} wrap="nowrap">
                                            {fixButton({ kind: 'drop-period', su: c.name, period: c.period }, t('findings.dropAssignment', { name: c.name }))}
                                            {c.direct && fixButton(
                                                c.relation === 'über'
                                                    ? { kind: 'drop-edge', from: c.name, to: it.name }
                                                    : { kind: 'drop-edge', from: it.name, to: c.name },
                                                c.relation === 'über' ? t('findings.dropRelation', { from: c.name, to: it.name }) : t('findings.dropRelation', { from: it.name, to: c.name }),
                                            )}
                                        </Group>
                                    ))}
                                </Stack>,
                            )}
                        </Table.Tr>
                    ))}
                </Table.Tbody>
            </Table>
            {analysis.items.length > 50 && <Text size="xs" c="dimmed">{t('findings.more', { count: analysis.items.length - 50 })}</Text>}
        </Stack>
    );}

/**
 * Eine Meldung; hat sie `details` (betroffene Relationen/Zuordnungen im
 * Klartext, 2026-10-06), lassen sie sich aufklappen; eine `analysis` zeigt
 * Lösungsvorschläge und ggf. die Zeichnung des Zyklus.
 */
function FindingItem({ finding, onFix }: { finding: ImportFinding; onFix?: (fix: ImportFix) => void }) {
    const { t } = useTranslation('import');
    const [open, setOpen] = useState(false);
    const details = finding.details ?? [];
    return (
        <div>
            <Text size="sm">
                {finding.message}
                {details.length > 0 && (
                    <>
                        {' '}
                        <Anchor component="button" type="button" size="sm" onClick={() => setOpen(o => !o)}>
                            {open ? t('findings.hideEntries') : t('findings.showEntries', { count: details.length })}
                        </Anchor>
                    </>
                )}
            </Text>
            {finding.analysis && <AnalysisBlock analysis={finding.analysis} onFix={onFix} />}
            {open && (
                <Stack gap={0} pl="md" mt={2}>
                    {details.slice(0, MAX_DETAILS).map((d, i) => (
                        <Text key={i} size="xs" ff="monospace">{d}</Text>
                    ))}
                    {details.length > MAX_DETAILS && (
                        <Text size="xs" c="dimmed">{t('findings.more', { count: details.length - MAX_DETAILS })}</Text>
                    )}
                </Stack>
            )}
        </div>
    );
}

/** Import-Report: Findings gruppiert nach Schwere, kompakt gerendert; `onFix` schaltet die Klick-Korrekturen frei. */
export function FindingsList({ findings, onFix, hideCounts }: {
    findings: ImportFinding[];
    onFix?: (fix: ImportFix) => void;
    /** Ohne die Zähl-Badges je Schwere (Konflikt-Stufe: die Überschrift zählt schon). */
    hideCounts?: boolean;
}) {
    const { t } = useTranslation('import');
    if (findings.length === 0) {
        return (
            <Alert color="teal" icon={<IconInfoCircle size={18} />}>
                {t('findings.none')}
            </Alert>
        );
    }
    const counts = countFindings(findings);
    return (
        <Stack gap="sm">
            {!hideCounts && (
                <Group gap="xs">
                    {(['error', 'warning', 'info'] as const).map(sev =>
                        counts[sev] > 0 ? (
                            <Badge key={sev} color={SEVERITY_META[sev].color} variant="dot">
                                {counts[sev]} {t(SEVERITY_META[sev].titleKey)}
                            </Badge>
                        ) : null,
                    )}
                </Group>
            )}
            {(['error', 'warning', 'info'] as const).map(sev => {
                const items = findings.filter(f => f.severity === sev);
                if (items.length === 0) return null;
                const { color, titleKey, Icon } = SEVERITY_META[sev];
                const title = t(titleKey);
                return (
                    <Paper key={sev} withBorder p="sm" style={{ borderLeft: `4px solid var(--mantine-color-${color}-filled)` }}>
                        <Group gap={8} mb={6} wrap="nowrap">
                            <Icon size={18} color={`var(--mantine-color-${color}-filled)`} />
                            <Text size="sm" fw={600}>{title}</Text>
                        </Group>
                        <Stack gap={6}>
                            {items.slice(0, MAX_SHOWN).map((f, i) => (
                                <FindingItem key={i} finding={f} onFix={onFix} />
                            ))}
                            {items.length > MAX_SHOWN && (
                                <Text size="sm" c="dimmed">{t('findings.more', { count: items.length - MAX_SHOWN })}</Text>
                            )}
                        </Stack>
                    </Paper>
                );
            })}
        </Stack>
    );
}
