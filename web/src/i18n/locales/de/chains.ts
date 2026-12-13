/**
 * Ketten (2026-11-08) — `features/chains/`: einsträngige Relationsfolgen
 * schnell anlegen (Bereich von–bis über die Nummer im SU-Namen oder eigene
 * Kette aus getippten/gewählten Gliedern).
 */
const messages = {
    nav: {
        label: 'Ketten',
    },
    title: 'Ketten',
    subtitle: 'Einsträngige Folgen von Relationen schnell anlegen: Bereich von – bis über die Nummern der SUs oder eigene Kette aus beliebigen Gliedern.',
    mode: {
        label: 'Art',
        range: 'Bereich von – bis',
        custom: 'Eigene Kette',
    },
    direction: {
        label: 'Richtung',
        firstYounger: 'Anfang ist jünger (oben)',
        firstOlder: 'Anfang ist älter (unten)',
        hint: 'Jedes Glied wird mit dem nächsten verbunden. „Anfang ist jünger": 2 → 3 heißt 2 liegt über 3. Von > Bis läuft rückwärts.',
    },
    range: {
        from: 'Von SU',
        to: 'Bis SU',
        placeholder: 'SU wählen …',
        nothing: 'Keine SU',
        noNumber: '„{{name}}" enthält keine Nummer — kein Bereich möglich, bitte „Eigene Kette" verwenden.',
        prefixMismatch: 'Von und Bis müssen gleich benannt sein, nur die Nummer verschieden: „{{a}}" ↔ „{{b}}".',
        gaps: 'Nicht vorhandene Nummern werden übersprungen: {{list}}',
    },
    custom: {
        label: 'Glieder in Reihenfolge',
        placeholder: 'SU-Namen tippen oder wählen (Enter/Komma trennt); „2-27" ergänzt den Bereich',
        unknown: 'Keine SU mit diesem Namen: {{names}}',
    },
    preview: {
        title: 'Kette',
        members_one: '{{count}} Glied',
        members_other: '{{count}} Glieder',
        pairs_one: '{{count}} Relation',
        pairs_other: '{{count}} Relationen',
        needTwo: 'Mindestens zwei verschiedene Glieder nötig.',
        clear: 'Leeren',
    },
    done: {
        hint: 'Die Relationen stehen im Graph und im Relationen-Screen.',
    },
    /** Ketten-Modus in 2D/3D (2026-11-10): Geometrien nacheinander anklicken. */
    pick: {
        block: 'Relationen',
        button: 'Kette',
        buttonHint: 'Ketten-Modus: Geometrien nacheinander anklicken, jede SU wird das nächste Glied einer Relationskette (nur Geometrien mit SU). Beim Überfahren erscheinen SU und Layer.',
        hintEmpty: 'KETTE: Geometrien nacheinander anklicken — jede SU wird das nächste Glied. Nur Geometrien mit SU-Zuordnung zählen; beim Überfahren erscheinen SU und Layer. Esc verwirft.',
        label: 'Kette:',
        undo: 'Letztes Glied',
        noSu: 'Diese Geometrie hat keine SU (Layer ohne SU-Zuordnung).',
        duplicate: '{{name}} ist schon in der Kette.',
        invalid: '{{from}} → {{to}} nicht möglich',
        discarded: 'Kette verworfen.',
    },
};

export default messages;
