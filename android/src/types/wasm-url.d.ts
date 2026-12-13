/**
 * Nur für den Typ-Check: `web/src/engine/engineSourceVite.ts` importiert die
 * Layout-Engine mit dem Vite-Zusatz `?url`. Die Datei hängt über Typ-Importe am
 * geteilten State (`projectThunks` → `layoutPersist` → `layoutEngine`), wird von
 * Metro aber nie gebündelt (`layoutPersist` ist durch `src/shims` ersetzt) — die
 * App zeichnet keinen Graphen.
 */
declare module '*.wasm?url' {
    const url: string;
    export default url;
}
