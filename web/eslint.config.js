import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    // Feature-Seiten exportieren NEBEN der Komponente per Architektur-Vorgabe
    // ein `feature`-Objekt (app/featureRegistry.ts sammelt es per
    // import.meta.glob aus `src/features/*/*Page.tsx` ein — daher MUSS es in
    // derselben Datei stehen). react-refresh kann diesen Zusatz-Export
    // vertragen, wenn man ihn benennt; Fast Refresh bleibt für die
    // Komponente aktiv.
    files: ['src/features/*/*Page.tsx'],
    rules: {
      'react-refresh/only-export-components': [
        'error',
        { allowExportNames: ['feature'] },
      ],
    },
  },
  {
    // Debug-/Mess-Werkzeuge (scripts/*.mts): laufen in Node, nicht im Browser,
    // und haben mit React nichts zu tun — deshalb ein eigener Block ohne die
    // React-Regeln des App-Blocks. Sie importieren aber App-Quellen, also
    // sollen sie mitgeprüft werden (tsconfig.scripts.json macht dasselbe für
    // den Typecheck).
    files: ['scripts/**/*.mts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      // Die Werkzeuge lesen ungetypte JSON-Dateien von der Platte
      // (Snapshots, .hma.json, Konfigurationen). `any` an der Einlese-Grenze
      // ist dort die ehrliche Angabe; alles andere wäre eine Typ-Behauptung
      // über fremde Dateien.
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
])
