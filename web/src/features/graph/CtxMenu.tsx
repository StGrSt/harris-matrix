import { UnstyledButton } from '@mantine/core';
import type { ReactNode } from 'react';

import ctxStyles from './ContextMenu.module.css';

/**
 * Bausteine des Kontextmenüs (2026-11-07, aus GraphView herausgelöst
 * 2026-11-08, weil der 3D-Viewer dasselbe Menü braucht): Abschnitte mit
 * Titel in Kapitälchen, jeder zweite abgesetzt (ContextMenu.module.css),
 * Zeilen mit Hover in Primärfarbe.
 */

/** Abschnitt des Kontextmenüs: Titel in Kapitälchen, jeder zweite abgesetzt. */
export function CtxSection({ title, children }: { title?: ReactNode; children: ReactNode }) {
    return (
        <div className={ctxStyles.section}>
            {title !== undefined && title !== null && title !== false && (
                <div className={ctxStyles.title}>{title}</div>
            )}
            {children}
        </div>
    );
}

/** Menü-Eintrag — gleiche Hover-Optik wie das Hover-Menü; `sub` = eingerückt. */
export function CtxMenuItem({ onClick, children, sub }: { onClick: () => void; children: ReactNode; sub?: boolean }) {
    return (
        <UnstyledButton
            onClick={onClick}
            className={sub ? `${ctxStyles.item} ${ctxStyles.sub}` : ctxStyles.item}
        >
            {children}
        </UnstyledButton>
    );
}
