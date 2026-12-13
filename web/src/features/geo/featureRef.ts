/** Verweis auf eine Fläche einer Ebene (2D-Karte). Eigene Datei, damit MapView nur Komponenten exportiert (Fast Refresh). */
export interface FeatureRef {
    layerId: string;
    fid: number;
}

/** Schlüssel einer Fläche über alle Ebenen (= ol-Feature-Id). */
export function featureKey(ref: FeatureRef): string {
    return `${ref.layerId}:${ref.fid}`;
}
