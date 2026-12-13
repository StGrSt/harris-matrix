/**
 * Regelmodul (Pilot 2026-12-09): meldet die native Bibliothek
 * (`modules/hma-rules`, Rust-Crate `../rules`) bei der gemeinsamen Brücke
 * `@hma/state/utils/rulesEngine` an. Die Validierung bleibt damit am Gerät
 * (offline), rechnet aber in übersetztem Code statt in JavaScript.
 *
 * Fehlt das Modul in der installierten App (Build von vor dem 2026-12-09)
 * oder lädt die Bibliothek nicht, bleibt alles bei der TypeScript-Fassung —
 * gleiches Ergebnis.
 */
import { requireOptionalNativeModule } from 'expo';

import { registerRulesBackend, RULES_OP, RulesInputError } from '@hma/state/utils/rulesEngine';

interface HmaRulesNative {
    /** `+<JSON>` Ergebnis · `-<Text>` Eingabe abgelehnt · `!<Text>` Modul nicht benutzbar. */
    call(op: number, input: string): string;
}

let state: 'unknown' | 'native' | 'missing' = 'unknown';
let problem: string | null = null;

function call(mod: HmaRulesNative, op: number, input: string): string {
    const answer = mod.call(op, input);
    const status = answer.charAt(0);
    if (status === '+') return answer.slice(1);
    if (status === '-') throw new RulesInputError(answer.slice(1));
    throw new Error(answer.slice(1) || 'Regelmodul antwortet nicht');
}

/** Einmal beim Start der App. true = die native Bibliothek rechnet. */
export function registerNativeRules(): boolean {
    if (state !== 'unknown') return state === 'native';
    const t0 = performance.now();
    try {
        const mod = requireOptionalNativeModule<HmaRulesNative>('HmaRules');
        if (!mod) {
            state = 'missing';
            return false;
        }
        const version = JSON.parse(call(mod, RULES_OP.version, '')) as string;
        registerRulesBackend({ kind: 'native', version, call: (op, input) => call(mod, op, input) }, { loadMs: performance.now() - t0 });
        state = 'native';
        return true;
    } catch (err) {
        state = 'missing';
        problem = err instanceof Error ? err.message : String(err);
        console.warn('[rules] natives Regelmodul nicht benutzbar:', err);
        return false;
    }
}

/** Grund, warum das Modul nicht benutzbar ist (null = fehlt schlicht in dieser App-Version). */
export function nativeRulesProblem(): string | null {
    return problem;
}
