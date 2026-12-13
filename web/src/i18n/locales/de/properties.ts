const messages = {
    nav: {
        label: 'Merkmale',
    },
    page: {
        title: 'Merkmale erfassen',
        subtitle: 'Typ, Subtyp, externe Kennung und Attribute je SU.',
    },
    type: {
        subtypeCreated: 'Subtyp „{{subtype}}" für „{{type}}" angelegt (Typen-Menü).',
        suTypeAria: 'SU-Typ',
        subtypePlaceholder: 'Subtyp von {{type}} (z. B. Verfüllung)',
        noType: 'kein Typ',
        subtypeDetect: 'Subtyp (Typ wird erkannt)',
        typeDetected: 'Subtyp „{{subtype}}" → Typ „{{type}}" erkannt.',
        subtypeUnknown: '„{{subtype}}" ist keinem Typ zugeordnet — zuerst einen Typ wählen, dann wird der Subtyp dort angelegt.',
        pickTitle: 'Typ wählen',
        pickText: 'Den Subtyp „{{subtype}}" gibt es in mehreren Typen. Welcher ist gemeint?',
        pickRemember: 'Merken',
        pickRememberHint: 'Bei diesem Subtyp künftig ohne Rückfrage diesen Typ nehmen (in diesem Browser).',
    },
    externalId: {
        placeholder: 'Kennung im GIS / Fremdsystem',
        help: 'Join-Schlüssel für GIS-Flächen (Export CSV/GeoPackage). Kein Einfluss auf Chronologie und Layout.',
    },
    panel: {
        rowType: 'Typ',
        rowAttributes: 'Attribute',
        noAttributes: 'Noch keine Attribute definiert.',
        defineAttributes: 'Attribute anlegen',
        classNote: 'Gilt auch für die gleichgesetzten SUs {{list}} — Typ, Subtyp und Attribute gehören zur ganzen Einheit.',
    },
};

export default messages;
