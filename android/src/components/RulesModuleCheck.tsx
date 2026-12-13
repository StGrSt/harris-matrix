/**
 * Einstellungen › Regelmodul (Pilot 2026-12-09, Perioden/Schranken,
 * Gleichsetzen/Zeitgleich/Gruppenphasen und Import-Validierung 2026-12-10): zeigt, ob die native
 * Bibliothek rechnet, und vergleicht auf Knopfdruck ihre Ergebnisse mit der
 * TypeScript-Fassung — auf den Daten des geöffneten Projekts (Relationen,
 * Gleichsetzungen, Perioden, Zuweisungen, Schranken, Zeitgleichheiten,
 * Gruppen, Gruppenphasen, das Projekt als Ganzes wie beim Öffnen;
 * `@hma/state/utils/rulesSelfTest`), mit beiden Zeiten.
 */
import { useState } from 'react';
import { View } from 'react-native';
import { Button, List, Text } from 'react-native-paper';

import { store } from '../core/store';
import { tm } from '../core/i18n';
import { nativeRulesProblem } from '../core/rulesNative';
import { selectContemporaryPairs } from '@hma/state/slices/contemporarySlice';
import { selectEdges } from '@hma/state/slices/graphSlice';
import { selectAllGroupPhases, selectAllGroups, selectGroupPhaseContemporary } from '@hma/state/slices/groupSlice';
import { selectAllPeriods } from '@hma/state/slices/periodSlice';
import { selectSameAsPairs } from '@hma/state/slices/sameAsSlice';
import { selectAllSus } from '@hma/state/slices/suSlice';
import { buildProjectSnapshot } from '@hma/state/thunks/projectThunks';
import { getRulesEngineInfo } from '@hma/state/utils/rulesEngine';
import { buildProjectRulesCases, RULES_OP_NAMES, runRulesSelfTest, type RulesSelfTestResult } from '@hma/state/utils/rulesSelfTest';

const ms = (v: number): string => (v < 10 ? v.toFixed(1) : String(Math.round(v)));

export function RulesModuleCheck() {
    const [result, setResult] = useState<{ res: RulesSelfTestResult; sus: number; edges: number; periods: number } | null>(null);
    const [running, setRunning] = useState(false);
    const info = getRulesEngineInfo();
    const problem = nativeRulesProblem();

    const run = () => {
        setRunning(true);
        // Erst den Knopf als „läuft" zeichnen lassen, dann rechnen (synchron).
        setTimeout(() => {
            const s = store.getState();
            const sus = selectAllSus(s);
            const edges = selectEdges(s);
            const periods = selectAllPeriods(s).filter(Boolean);
            const res = runRulesSelfTest(buildProjectRulesCases(sus.map(x => x.id), edges, selectSameAsPairs(s), 60, {
                sus,
                periods,
                contemporary: selectContemporaryPairs(s),
                groupPhases: selectAllGroupPhases(s).filter(Boolean),
                groupPhaseContemporary: selectGroupPhaseContemporary(s) ?? [],
                groupMembers: selectAllGroups(s).filter(Boolean).map(g => g.members),
                snapshot: buildProjectSnapshot(s) ?? undefined,
            }));
            setResult({ res, sus: sus.length, edges: edges.length, periods: periods.length });
            setRunning(false);
        }, 50);
    };

    const status = info
        ? tm('rulesActive', { version: info.version, ms: ms(info.loadMs ?? 0) })
        : problem
            ? tm('rulesBroken', { message: problem })
            : tm('rulesMissing');

    return (
        <View>
            <List.Subheader>{tm('rulesTitle')}</List.Subheader>
            <Text style={{ marginBottom: 12 }}>{status}</Text>
            {info && info.stage < 3 ? <Text style={{ marginBottom: 12 }}>{tm('rulesOutdated', { version: info.version })}</Text> : null}
            {info ? (
                <Button mode="outlined" icon="check-decagram-outline" loading={running} disabled={running} onPress={run}>
                    {tm('rulesCheck')}
                </Button>
            ) : null}
            {result ? (
                <View style={{ marginTop: 12 }}>
                    <Text>
                        {result.res.deviations === 0 && result.res.unanswered === 0
                            ? tm('rulesResultOk', { n: result.res.comparisons, sus: result.sus, edges: result.edges, periods: result.periods })
                            : tm('rulesResultBad', { n: result.res.comparisons, dev: result.res.deviations, un: result.res.unanswered })}
                    </Text>
                    <Text style={{ opacity: 0.7, marginTop: 4 }}>
                        {tm('rulesTimes', { ts: ms(result.res.tsMs), native: ms(result.res.nativeMs) })}
                    </Text>
                    {RULES_OP_NAMES.map(op => {
                        const v = result.res.perOp[op];
                        return v.n > 0 ? (
                            <Text key={op} style={{ opacity: 0.7, fontSize: 12 }}>
                                {tm('rulesOpLine', { op: tm(`rulesOp_${op}`), n: v.n, ts: (v.tsMs / v.n).toFixed(2), native: (v.nativeMs / v.n).toFixed(2) })}
                            </Text>
                        ) : null;
                    })}
                    {result.res.details.slice(0, 3).map((d, i) => (
                        <Text key={i} style={{ fontSize: 12, marginTop: 4 }}>{d}</Text>
                    ))}
                </View>
            ) : null}
        </View>
    );
}
