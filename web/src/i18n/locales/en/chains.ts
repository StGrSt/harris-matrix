import type de from '../de/chains';

const messages: typeof de = {
    nav: {
        label: 'Chains',
    },
    title: 'Chains',
    subtitle: 'Quickly create single-strand sequences of relations: a range from – to over the SU numbers, or a custom chain of arbitrary members.',
    mode: {
        label: 'Kind',
        range: 'Range from – to',
        custom: 'Custom chain',
    },
    direction: {
        label: 'Direction',
        firstYounger: 'Start is younger (top)',
        firstOlder: 'Start is older (bottom)',
        hint: 'Each member is linked to the next. “Start is younger”: 2 → 3 means 2 lies above 3. From > To runs backwards.',
    },
    range: {
        from: 'From SU',
        to: 'To SU',
        placeholder: 'Choose SU …',
        nothing: 'No SU',
        noNumber: '“{{name}}” contains no number — no range possible, use “Custom chain”.',
        prefixMismatch: 'From and To must be named alike, differing only in the number: “{{a}}” ↔ “{{b}}”.',
        gaps: 'Missing numbers are skipped: {{list}}',
    },
    custom: {
        label: 'Members in order',
        placeholder: 'Type or pick SU names (Enter/comma separates); “2-27” expands the range',
        unknown: 'No SU with this name: {{names}}',
    },
    preview: {
        title: 'Chain',
        members_one: '{{count}} member',
        members_other: '{{count}} members',
        pairs_one: '{{count}} relation',
        pairs_other: '{{count}} relations',
        needTwo: 'At least two different members are needed.',
        clear: 'Clear',
    },
    done: {
        hint: 'The relations appear in the graph and on the relations screen.',
    },
    pick: {
        block: 'Relations',
        button: 'Chain',
        buttonHint: 'Chain mode: click geometries one after another, each SU becomes the next member of a relation chain (geometries with SU only). Hovering shows SU and layer.',
        hintEmpty: 'CHAIN: click geometries one after another — each SU becomes the next member. Only geometries with an SU mapping count; hovering shows SU and layer. Esc discards.',
        label: 'Chain:',
        undo: 'Last member',
        noSu: 'This geometry has no SU (layer without SU mapping).',
        duplicate: '{{name}} is already in the chain.',
        invalid: '{{from}} → {{to}} not possible',
        discarded: 'Chain discarded.',
    },
};

export default messages;
