# Harris Matrix – Android (Expo)

Android-App (Telefon und Tablet) zur Harris-Matrix-Anwendung. Sie
verwendet **denselben State wie die Web-App**: Redux-Slices, Thunks,
Validierung, Typen und i18n kommen unverändert aus `../web/src`
(Alias `@hma/*`, s. `metro.config.js`). Nichts davon ist kopiert.

Die App arbeitet **ohne Konto und ohne eigenen Server**: Projekte liegen auf dem Gerät
(Ablage der App, `hma-projects/<id>.json`) und wandern als **Austauschdatei**
(`<Name>.hma.json`, dasselbe Format wie „Speichern"/„Öffnen" der Web-App)
zwischen Handy und Desktop — in beide Richtungen:

- **Exportieren**: Projekt-Liste → Menü am Projekt → „Austauschdatei teilen …"
  (Teilen-Dialog des Systems) oder „Austauschdatei in Ordner speichern …"
  (Ordnerwahl des Systems, auch ohne Netz, z. B. für die Übertragung per USB).
- **Importieren**: Symbol oben in der Projekt-Liste → Datei wählen. Die Datei
  wird geprüft wie beim Öffnen in der Web-App; gibt es das Projekt schon auf
  dem Gerät, fragt die App: ersetzen oder als Kopie anlegen.

## Starten

```
npm install
npx expo start            # Entwicklung (Hot Reload)
npm run start:fast        # Production-Bündel in Expo Go: deutlich flüssiger, kein Hot Reload
```

QR-Code mit „Expo Go" (SDK 58) scannen.

### Eigener App-Build (nötig für Sprachsteuerung und Regelmodul)

`expo-speech-recognition` und das Regelmodul (`modules/hma-rules`) sind native
Module — in Expo Go fehlen sie (der Mikrofon-Knopf meldet das, die Regeln
rechnet dann die TypeScript-Fassung; sonst läuft alles). Einmalig bauen und
direkt aufs Handy installieren, ohne Expo-Konto:

1. Am Handy Entwickleroptionen → „USB-Debugging" an, per USB anstecken
   (oder ab Android 11 „Kabelloses Debugging": `adb pair <ip>:<port>`, dann
   `adb connect <ip>:<port>`); `adb devices` muss das Gerät zeigen.
2. `npx expo run:android` — erzeugt `android/android/` (gitignored, nie von
   Hand ändern), baut und installiert die App und startet Metro.

Danach kommen Code-Änderungen wie bei Expo Go live über Metro (`npx expo start`,
in der installierten App verbinden). Neu bauen nur, wenn ein natives Modul
dazukommt oder wegfällt oder `app.json`-Plugins sich ändern.

Die Sprachsteuerung nutzt den Spracherkennungsdienst des Geräts (meist den von
Google). Dieser Dienst kann das Gesprochene auf eigenen Servern verarbeiten; er
läuft nur, solange die Sprachsteuerung eingeschaltet ist.

Prüfen ohne Gerät: `npx tsc --noEmit` (Typen), `npx expo lint` und
`npx expo export --platform android --output-dir <tmp>` (Metro-Bündel).

## Aufbau

| Ordner | Inhalt |
|---|---|
| `src/core/` | Store (`createAppStore` der Web-App mit AsyncStorage), lokale Projekte, Austauschdatei, Sprache, Meldungen, Theme, Regelmodul |
| `src/components/` | SU-Raster (`SuGrid`, jede SU-Auswahl ist ein Kachel-Raster), Picker, Dialoge, Meldungen, Projekt-Leiste (`ProjectBar`: Projektname und Speicher-Zustand als Streifen unter der Kopfzeile jedes Projekt-Screens) |
| `src/screens/` | Projekte · Relationen · Strukturieren · Einstellungen |
| `src/relations/` | SU-Detail (Relationen, Gleichsetzung, Zeitgleich, Datierung, Gruppen), geteilter SU-Index (`suIndex.ts`), SU-Raster (Tablet), Suchleiste (Telefon), Wisch-Pager (Telefon) |
| `src/structure/` | Tabs des Strukturieren-Screens: Gruppen (+ Gruppenphasen), Perioden, Typen, Attribute, Gleichsetzungen, Zeitgleich |
| `src/voice/` | Sprachsteuerung im Relationen-Screen: Befehls-Parser (`voiceParser.ts`, rein), Erkennung (`useVoiceControl.ts`), Anzeige (`VoiceOverlay.tsx`) |
| `src/core/localCache.ts` | Ablage auf dem Gerät: ein Projekt je Datei (`hma-projects/<id>.json`), Kopfdaten der Liste (`heads.json`); geschrieben wird über eine Zwischendatei |
| `src/core/projects.ts` | Lokale Projekte ↔ Redux: Liste, Öffnen (geprüft wie beim Import), Autosave, Anlegen, Umbenennen, Löschen |
| `src/core/exchangeFile.ts` | Austauschdatei `.hma.json`: Teilen, in Ordner speichern, Importieren mit Prüfung |
| `src/shims/` | Ersatz für zwei Web-Module mit Browser-Abhängigkeiten (Arbeitsordner, IndexedDB) |
