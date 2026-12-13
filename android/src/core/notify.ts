/** Meldungen an den Nutzer (Snackbar) — Gegenstück zu `@mantine/notifications` der Web-App. Modul-Zustand, Anzeige in `components/NotificationHost.tsx`. */
import { useSyncExternalStore } from 'react';

export type NotifyColor = 'info' | 'success' | 'warning' | 'error';

export interface Notice {
    id: number;
    title: string;
    message?: string;
    color: NotifyColor;
}

let queue: Notice[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => {
    for (const l of listeners) l();
};

export function notify(title: string, message?: string, color: NotifyColor = 'info'): void {
    queue = [...queue, { id: ++seq, title, message: message || undefined, color }];
    emit();
}

export function dismissNotice(id: number): void {
    queue = queue.filter(n => n.id !== id);
    emit();
}

export function useNotices(): Notice[] {
    return useSyncExternalStore(
        l => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => queue,
    );
}
