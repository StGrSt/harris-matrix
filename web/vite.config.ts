import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
    // Kein Proxy: die App läuft ohne Server und lädt nur ihre
    // eigenen statischen Dateien.
    plugins: [react()],
})
