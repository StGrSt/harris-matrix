import '@fontsource-variable/inter'
import '@mantine/core/styles.css'
import '@mantine/notifications/styles.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { PersistGate } from 'redux-persist/integration/react'

import './index.css'
import { store, persistor } from './state/store'
import { AppRoot } from './app/AppRoot'
import { BrowserGate } from './app/components/BrowserGate'
import { loadRulesWasm } from './rules/loadRules'

// Regelmodul (Rust → WebAssembly, Pilot 2026-12-09) im Hintergrund laden: bis
// es da ist und falls das Laden scheitert, rechnet die TypeScript-Fassung
// (gleiches Ergebnis, s. state/utils/rulesEngine.ts).
loadRulesWasm().catch(err => console.warn('[rules] Regelmodul nicht geladen:', err))

/**
 * BrowserGate liegt VOR Store und Provider (2026-09-26): Kann der Browser
 * nicht in einen Ordner schreiben (Firefox, Safari), erscheint nur der Hinweis
 * — keine halb funktionierende App, die Daten sammelt und sie nicht dauerhaft
 * ablegen kann.
 */
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserGate>
      <Provider store={store}>
        <PersistGate loading={null} persistor={persistor}>
          <AppRoot />
        </PersistGate>
      </Provider>
    </BrowserGate>
  </StrictMode>,
)
