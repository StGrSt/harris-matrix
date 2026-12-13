/**
 * Rauchtest der reinen Teile des Arbeitsordners (2026-09-26).
 *
 * Die File System Access API gibt es in Node nicht — geprüft wird, was ohne
 * Browser läuft: Dateinamen-Bildung, Namens-Kollisionen und die Bereinigung der
 * Einstellungs-Datei. Die Ordner-Bedienung selbst bleibt Sichtprüfung im
 * Browser.
 *
 * Aufruf aus `web/`:  npx tsx scripts/smoke-workspace.mts
 */

import {
    projectFileName,
    uniqueFileName,
    PROJECT_SUFFIX,
} from '../src/state/fs/fileSystemAccess';
import { sanitizeSettings, SETTINGS_MAGIC } from '../src/state/fs/settingsFile';

let failed = 0;
function check(label: string, actual: unknown, expected: unknown): void {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
        console.log(`  ok   ${label}`);
    } else {
        failed++;
        console.log(`  FAIL ${label}\n       erwartet ${e}\n       war      ${a}`);
    }
}

console.log('Dateinamen');
check('einfacher Name', projectFileName('Pompeji'), `Pompeji${PROJECT_SUFFIX}`);
check('Leerzeichen → Bindestrich', projectFileName('Ausgrabung Pompeji 2024'), `Ausgrabung-Pompeji-2024${PROJECT_SUFFIX}`);
check('Umlaute', projectFileName('Kärnten Süd'), `Kaernten-Sued${PROJECT_SUFFIX}`);
check('Sonderzeichen', projectFileName('Grab/Schnitt #3: Ost'), `Grab-Schnitt-3-Ost${PROJECT_SUFFIX}`);
check('Unterstrich bleibt', projectFileName('Grab_01'), `Grab_01${PROJECT_SUFFIX}`);
check('Akzent', projectFileName('Thérèse'), `Therese${PROJECT_SUFFIX}`);
check('leerer Name', projectFileName('   '), `projekt${PROJECT_SUFFIX}`);
check('nur Sonderzeichen', projectFileName('///'), `projekt${PROJECT_SUFFIX}`);

console.log('Namens-Kollisionen');
const taken = new Set([`Pompeji${PROJECT_SUFFIX}`, `Pompeji-2${PROJECT_SUFFIX}`]);
check('frei', uniqueFileName(`Rom${PROJECT_SUFFIX}`, taken), `Rom${PROJECT_SUFFIX}`);
check('belegt → -3', uniqueFileName(`Pompeji${PROJECT_SUFFIX}`, taken), `Pompeji-3${PROJECT_SUFFIX}`);

console.log('Einstellungen bereinigen');
check('Müll → Standardwerte', sanitizeSettings(null).ui, {});
check('fremde Datei ohne magic wird verworfen',
    sanitizeSettings({ ui: { theme: 'neon' } }).ui, {});
check('gültige Werte',
    sanitizeSettings({ magic: SETTINGS_MAGIC, ui: { theme: 'neon', colorScheme: 'light', projectsView: 'list' } }).ui,
    { theme: 'neon', colorScheme: 'light', projectsView: 'list' });
check('unsinniges Farbschema fällt weg',
    sanitizeSettings({ magic: SETTINGS_MAGIC, ui: { colorScheme: 'pink' } }).ui, {});
check('Typ mit erfundener Form fällt auf RECT',
    sanitizeSettings({
        magic: SETTINGS_MAGIC,
        vorlagen: { suTypes: [{ id: 'a', name: 'Mauer', shape: '<script>' }] },
    }).vorlagen.suTypes,
    [{ id: 'a', name: 'Mauer', shape: 'RECT' }]);
check('ungültige Farbe fällt weg',
    sanitizeSettings({
        magic: SETTINGS_MAGIC,
        vorlagen: { suTypes: [{ id: 'a', name: 'Mauer', shape: 'ELLIPSE', color: 'javascript:alert(1)' }] },
    }).vorlagen.suTypes,
    [{ id: 'a', name: 'Mauer', shape: 'ELLIPSE' }]);
check('gültige Farbe bleibt',
    sanitizeSettings({
        magic: SETTINGS_MAGIC,
        vorlagen: { suTypes: [{ id: 'a', name: 'Mauer', shape: 'ELLIPSE', color: '#3498db' }] },
    }).vorlagen.suTypes,
    [{ id: 'a', name: 'Mauer', shape: 'ELLIPSE', color: '#3498db' }]);
check('Typ ohne Namen fällt weg',
    sanitizeSettings({ magic: SETTINGS_MAGIC, vorlagen: { suTypes: [{ id: 'a' }] } }).vorlagen.suTypes,
    undefined);
check('Subtypen kommen mit',
    sanitizeSettings({
        magic: SETTINGS_MAGIC,
        vorlagen: {
            suTypes: [{ id: 'a', name: 'Deposit', shape: 'RECT', subtypes: [{ id: 's', name: 'Schicht' }, { name: 'ohne id' }] }],
        },
    }).vorlagen.suTypes,
    [{ id: 'a', name: 'Deposit', shape: 'RECT', subtypes: [{ id: 's', name: 'Schicht' }] }]);
check('Perioden-Vorlage: Hülle bleibt',
    sanitizeSettings({
        magic: SETTINGS_MAGIC,
        vorlagen: { perioden: [{ id: 'p', name: 'Standard-Chronologie', createdAt: '2026-09-26T10:00:00.000Z', periods: [] }] },
    }).vorlagen.perioden,
    [{ id: 'p', name: 'Standard-Chronologie', createdAt: '2026-09-26T10:00:00.000Z', periods: [] }]);

console.log(failed === 0 ? '\nAlles in Ordnung.' : `\n${failed} Prüfung(en) fehlgeschlagen.`);
process.exit(failed === 0 ? 0 : 1);
