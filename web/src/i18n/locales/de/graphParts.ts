/**
 * Teile des Graph-Screens: Prüfbericht-Modal, Fortschritt, Minigraph,
 * Schranken-Dialog, Relations-Bestätigung.
 */
const messages = {
    audit: {
        engineRules: {
            r1: 'keine aufwärts laufenden Kanten',
            r2: 'keine Kanten durch unbeteiligte Knoten',
            r3: 'keine unmarkierten Kreuzungen',
            r4: 'keine fremden Knoten in Bändern/Rahmen (Gruppenphasen-Band: kein Gruppenmitglied ohne Zugehörigkeit auf Höhe des Bands)',
            r5: 'keine überlappenden Kreuzungsmarkierungen',
            r6: 'kein zugewiesener Knoten außerhalb seines Bandes',
            r7: 'kein fehlendes Band bei vorhandenen Mitgliedern',
            r8: 'keine überlappenden Knoten-Flächen',
            r9: 'keine Geister-Kanten',
            r10: 'Zeitgleiche nebeneinander auf gleicher Höhe',
            r11: 'keine überlappenden Rahmen/Bänder außer echter Verschachtelung',
            r12: 'geroutete Kreuzungen ≤ 1,3 × Kreuzungen der Feinordnung',
            r13: 'kein unerlaubtes Merging',
            r14: 'Gruppenphasen-Folge: ältere Gruppenphase vollständig unter jeder jüngeren derselben Gruppe',
            r15: 'keine Fehllesung im Liniennetz (vom Quell-Stub verfolgt erreicht man keinen Knoten ohne Kante)',
        },
        ruleFallback: 'Regel {{no}}',
        engineDivider: 'Prüfung der Layout-Engine (layer-engine)',
        violations_one: '{{count}} Verstöße',
        violations_other: '{{count}} Verstöße',
        at: ' — bei ',
        more: '… und {{count}} weitere',
        engineNotes: 'Hinweise der Engine',
        notChecked: 'Nicht geprüft: {{reason}}',
        notCheckedShort: 'nicht geprüft',
        noViolations: 'Keine Verstöße.',
        severity: {
            TABU: 'TABU',
            REGEL: 'REGEL',
            HINWEIS: 'HINWEIS',
        },
        title: 'Prüfbericht — was im Graphen schiefläuft',
        tabApp: 'Prüfbericht (App)',
        tabEngine: 'Prüfung der Layout-Engine',
        csv: {
            button: 'Als CSV speichern',
            source: 'Quelle',
            severity: 'Schwere',
            no: 'Nr',
            ruleId: 'Regel-Id',
            rule: 'Regel',
            message: 'Meldung',
            nodes: 'Knoten',
            sourceApp: 'App',
            sourceEngine: 'Engine',
            engineViolation: 'VERSTOSS',
            engineWarning: 'WARNUNG',
            engineNote: 'HINWEIS',
            notChecked: 'nicht geprüft: {{reason}}',
        },
        noEngineReport: 'Kein Engine-Bericht vorhanden.',
        sourceApp: 'App',
        sourceEngine: 'Engine',
        engineSilent: 'Die Engine meldet zu dieser Regel nichts — Unterschied der Prüfmodelle, bitte die betroffenen Stellen im Graphen ansehen.',
        noLayout: 'Kein Layout vorhanden.',
        countErrors_one: '{{count}} Fehler',
        countErrors_other: '{{count}} Fehler',
        countRuleViolations_one: '{{count}} Regel-Verstöße',
        countRuleViolations_other: '{{count}} Regel-Verstöße',
        countNotes_one: '{{count}} Hinweise',
        countNotes_other: '{{count}} Hinweise',
        checkedIn: 'geprüft in {{ms}} ms',
        crossingsLabel: 'Kreuzungen: ',
        crossingsTotal: ' gesamt',
        crossingsWanted: '{{count}} gewollte Junctions',
        crossingsUnwantedMarked: '{{count}} ungewollte mit Markierung (Bögchen/Lücke)',
        crossingsUnwantedUnmarked: '{{count}} ungewollte ohne Markierung',
        crossingsTabuRef: '(Fehler 3)',
        allClear:
            'Keine Fehler oder Regel-Verstöße gefunden. (Hinweise unten sind gemessene ' +
            'Schönheits-/Lesbarkeitsbefunde, keine harten Fehler.)',
        dividerErrors: 'Fehler (Ausschlusskriterien — müssen 0 sein)',
        dividerRules: 'Regeln',
        dividerNotes: 'Hinweise (gemessene Schönheits-/Lesbarkeitsbefunde)',
        errorBadge: 'FEHLER {{no}}',
        warningBadge: 'WARNUNG {{no}}',
        engineWarnings: '{{count}} Warnungen',
        warningHint: 'Warnung der Engine (seit layer-engine 3.15.0 ist Regel 12 eine Warnung, kein Verstoß) — nicht reparierbar.',
        table: {
            error: 'Fehler',
            position: 'Position',
            nodes: 'Betroffene Knoten',
            rule: 'Nr. / Regel',
            source: 'Quelle',
            both: 'App · Engine',
            perRule: 'Je Regel-Nummer:',
        },
    },
    progress: {
        remaining: ' · noch ca. {{time}}',
    },
    neighborhood: {
        title: 'Nachbarschaft von {{name}}',
        surroundings: 'Umfeld',
        selectionOnly: 'nur Auswahl',
        oneLevel: '1 Stufe',
        contextTooltip:
            'Gruppen-Rahmen und Perioden-Bänder mitzeichnen. Achtung: im Ausschnitt ' +
            'ist eine Gruppe meist unvollständig — der Rahmen umfasst dann nur die ' +
            'hier sichtbaren Mitglieder.',
        contextSwitch: 'Gruppen & Perioden',
        markTooltip:
            'Die Ausgangs-SU(s) blau umranden. Für eine Abbildung meist störend — der Schalter wirkt auch auf den Export.',
        markSwitch: 'Ausgangs-SU markieren',
        contemporarySwitch: 'Zeitgleiche',
        contemporaryTooltip: 'Zeitgleich gesetzte SUs mitzeichnen: die Paare gehen an die Engine (eigene Zeile je Klasse, Verbinder), zeitgleiche Partner der gezeigten SUs kommen in den Ausschnitt. Aus = der Minigraph zeigt nur die stratigrafischen Relationen.',
        badge: '{{nodes}} Knoten · {{edges}} Relationen',
        truncated:
            'Ausschnitt bei {{max}} Knoten abgeschnitten — auf dieser Stufe ist die ' +
            'Nachbarschaft größer als hier gezeigt. Eine Stufe zurückgehen zeigt sie ' +
            'vollständig.',
        partial: 'Nur teilweise im Ausschnitt: {{names}} — die Rahmen zeigen nicht die ganze Gruppe.',
        layoutError: 'Layout-Fehler',
        pngFailed: 'PNG-Export fehlgeschlagen',
        goTo: 'Zu {{name}}',
        empty: 'Keine Nachbarschaft.',
        explanation:
            'Ausschnitt aus dem Gesamtgraphen: alles, was über höchstens so viele Relationen ' +
            'erreichbar ist wie die gewählte Stufe — ab Stufe 2 also auch Geschwister ' +
            '(weitere Kinder derselben Eltern) und weitere Eltern der eigenen Kinder. ' +
            'Zeitgleiche und gleichgesetzte Partner kommen immer mit. Oben = jünger.',
        fileProject: 'projekt',
        fileSuffix: 'Umfeld',
        cutTool: 'Schneiden',
        cutTooltip: 'Schneidewerkzeug: Klick auf eine Relation löscht sie (Strg+Z macht es rückgängig). Bei gleichgesetzten oder zeitgleichen Einheiten fragt ein Dialog nach.',
        cutHint: 'Relation anklicken, um sie zu löschen',
        cutEdge: 'Relation {{from}} → {{to}} löschen',
        plannedEdge: 'geplante Relation',
    },
    periodBound: {
        title: 'Zeitlich zwischen zwei Perioden/Phasen einordnen',
        partialFailTitle: 'Teilweise nicht möglich',
        bothAssigned: 'Beide Schranken auf „{{name}}" — Periode direkt zugewiesen.',
        failedTitle: 'Schranke nicht möglich',
        failedMessage: 'Widerspricht Relationen, Gegen-Schranke oder fester Zuweisung: {{names}}',
        setOk: 'Zeitliche Einordnung gesetzt',
        takenOver: ' · mit übernommen: {{names}}',
        cleared: 'Schranken entfernt.',
        targetOne: 'SU {{name}}',
        targetMany: '{{count}} ausgewählte SUs',
        intro:
            'ohne feste Zuweisung, aber mit begrenztem Spielraum. Die Schranken gelten ' +
            'auch für verbundene SUs (jünger/gleich → Vorfahren, älter/gleich → Nachfahren) ' +
            'und für zeitgleiche Partner.',
        youngerEqOption: '≤ jünger oder gleich',
        youngerStrictOption: '< jünger als',
        youngerEqLabel: '≤ Jünger oder gleich',
        youngerStrictLabel: '< Jünger als',
        youngerStrictDesc: 'Jünger als ALLES in dieser Periode/Phase',
        youngerEqDesc: 'Höchstens so alt wie diese Periode/Phase — sie ist die ÄLTESTE mögliche',
        olderEqOption: '≥ älter oder gleich',
        olderStrictOption: '> älter als',
        olderEqLabel: '≥ Älter oder gleich',
        olderStrictLabel: '> Älter als',
        olderStrictDesc: 'Älter als ALLES in dieser Periode/Phase',
        olderEqDesc: 'Mindestens so alt wie diese Periode/Phase — sie ist die JÜNGSTE mögliche',
        noBound: 'keine Schranke',
        inverted:
            'Die obere Schranke liegt unter der unteren — so bleibt kein Spielraum ' +
            'übrig. Bitte tauschen.',
        sameExact:
            'Beide Schranken zeigen auf dieselbe Periode/Phase — das ist eine feste ' +
            'Zuweisung und wird auch als solche gespeichert.',
        clear: 'Schranken entfernen',
    },
    relationConfirm: {
        layoutFailed: 'Layout fehlgeschlagen.',
        title: 'Relationen anlegen — Bestätigung',
        none: 'Keine der gewählten Relationen ist anlegbar.',
        willCreate_one: '{{count}} Relation wird angelegt — oben = jünger, Pfeil zeigt zur älteren SU.',
        willCreate_other: '{{count}} Relationen werden angelegt — oben = jünger, Pfeil zeigt zur älteren SU.',
        redundant:
            '{{count}} davon redundant (indirekter Pfad existiert bereits) — gestrichelt ' +
            'dargestellt, angelegt wie im Relationen-Screen trotzdem.',
        skipped_one: '{{count}} Kandidat nicht anlegbar — wird übersprungen',
        skipped_other: '{{count}} Kandidaten nicht anlegbar — werden übersprungen',
        previewFailed: 'Vorschau nicht möglich: {{error}}',
        legend: 'blau = Auswahl · orange = gewählte Ziel-SUs',
        create_one: '{{count}} Relation anlegen',
        create_other: '{{count}} Relationen anlegen',
    },
    svgExport: {
        imageLoadFailed: 'SVG-Image konnte nicht geladen werden',
        noCanvas: 'Canvas-2D-Context nicht verfügbar',
    },
    renderedStatus: {
        sus: 'SUs',
        relations: 'Relationen',
        groups: 'Gruppen',
        periods: 'Perioden',
        sameAs: 'Gleichsetzungen',
        contemporary: 'Zeitgleichheiten',
        groupPhases: 'Gruppenphasen',
    },
};

export default messages;
