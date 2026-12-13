import type de from '../de/properties';

const messages: typeof de = {
    nav: {
        label: 'Properties',
    },
    page: {
        title: 'Record properties',
        subtitle: 'Type, subtype, external identifier and attributes per SU.',
    },
    type: {
        subtypeCreated: 'Subtype “{{subtype}}” created for “{{type}}” (type menu).',
        suTypeAria: 'SU type',
        subtypePlaceholder: 'Subtype of {{type}} (e.g. backfill)',
        noType: 'no type',
        subtypeDetect: 'Subtype (type is detected)',
        typeDetected: 'Subtype “{{subtype}}” → type “{{type}}” detected.',
        subtypeUnknown: '“{{subtype}}” does not belong to any type — choose a type first; the subtype is then created there.',
        pickTitle: 'Choose type',
        pickText: 'The subtype “{{subtype}}” exists in several types. Which one is meant?',
        pickRemember: 'Remember',
        pickRememberHint: 'Use this type for this subtype from now on without asking (in this browser).',
    },
    externalId: {
        placeholder: 'Identifier in the GIS / external system',
        help: 'Join key for GIS features (CSV/GeoPackage export). No effect on chronology or layout.',
    },
    panel: {
        rowType: 'Type',
        rowAttributes: 'Attributes',
        noAttributes: 'No attributes defined yet.',
        defineAttributes: 'Define attributes',
        classNote: 'Also applies to the same-as SUs {{list}} — type, subtype and attributes belong to the whole unit.',
    },
};

export default messages;
