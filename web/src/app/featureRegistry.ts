import type { ComponentType, ReactElement } from 'react';

export type Scope = 'user' | 'project';

/**
 * Sidebar nav metadata for a feature. Omit on routes that should not appear
 * in the sidebar.
 */
export interface FeatureNav {
    label: string;
    Icon: ComponentType<{ size?: number | string; stroke?: number }>;
    order: number;
    /**
     * Gruppen-Überschrift in der Sidebar (2026-07-31: ähnliche
     * Menüpunkte gruppieren). Einträge mit gleicher section stehen unter
     * einem gemeinsamen, gedimmten Zwischentitel; ohne section rendert der
     * Eintrag frei (z. B. „Übersicht" ganz oben). Die Reihenfolge kommt
     * weiterhin allein aus `order` — Einträge einer section müssen dort
     * zusammenhängend liegen, sonst erscheint der Titel doppelt.
     */
    section?: string;
}

export interface Feature {
    id: string;
    path: string;
    element: ReactElement;
    layout: 'app';
    /** App-layout features belong to either the user or project scope. */
    scope?: Scope;
    nav?: FeatureNav;
    /**
     * EDITOR ALS DIALOG (2026-12-01): keine eigene Seite mehr — `element` wird im
     * Dialog gezeigt (`app/editorModal.ts › openEditor(id)`, Knopfreihe im Kopf);
     * `path` bleibt nur als Umleitung für alte Links.
     */
    modal?: boolean;
}

/**
 * Auto-discover features. Each feature folder under `src/features/<name>/`
 * has a `<Name>Page.tsx` exporting a named `feature: Feature`. Drop a folder
 * → it appears automatically in routing and (if `nav` is set) the sidebar.
 */
const modules = import.meta.glob<{ feature?: Feature }>('../features/*/*Page.tsx', { eager: true });

const collected: Feature[] = [];
for (const path in modules) {
    const f = modules[path]?.feature;
    if (f) collected.push(f);
}

export const features: Feature[] = collected;

/** Nav items for the given scope, sorted by `nav.order`. */
export function getNavFeatures(scope: Scope): Feature[] {
    return features
        .filter(f => f.nav && f.scope === scope)
        .sort((a, b) => a.nav!.order - b.nav!.order);
}

/** Editoren, die als Dialog laufen (Feature mit `modal: true`), in Menü-Reihenfolge. */
export function getEditorFeatures(): Feature[] {
    return features.filter(f => f.modal && f.nav).sort((a, b) => a.nav!.order - b.nav!.order);
}

/** Determine which scope a given pathname falls into. */
export function scopeFromPath(pathname: string): Scope {
    return pathname.startsWith('/app/project') ? 'project' : 'user';
}
