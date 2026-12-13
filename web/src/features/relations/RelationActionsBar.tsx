import { Button, Group, Text, Tooltip } from '@mantine/core';
import { IconArrowsLeftRight, IconEqual, IconLink, IconTimeline } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';


export type RelationKind = 'juenger' | 'aelter' | 'contemporary' | 'sameAs';

interface Props {
    /** Namensraum der Seite (`menu.multi*`-Texte): 'cloud' (3D) oder 'geo' (2D). */
    ns: 'cloud' | 'geo';
    chainActive: boolean;
    chainDisabled?: boolean;
    onChain: () => void;
    /** Auswahl enthält SUs → jünger/älter/zeitgleich/gleichsetzen möglich. */
    canRelate: boolean;
    onRelation: (kind: RelationKind) => void;
    disabled?: boolean;
}

/**
 * Block „Relationen" in der Werkzeugleiste von 3D und 2D (2026-11-10;
 * die Kette ist kein Zeichenwerkzeug, darum ein eigener Block, in dem auch
 * zeitgleich, ist-gleich und gewöhnliche älter/jünger-Relationen
 * gesetzt werden): Kette (Umschalter) + die vier Relation-Modi aus der Auswahl.
 */
export function RelationActionsBar({ ns, chainActive, chainDisabled, onChain, canRelate, onRelation, disabled }: Props) {
    const { t } = useTranslation([ns, 'chains']);
    const rel = (kind: RelationKind, icon: React.ReactNode, label: string) => (
        <Button variant="default" leftSection={icon} disabled={disabled || !canRelate} onClick={() => onRelation(kind)}>
            {label}
        </Button>
    );
    return (
        <Group gap={6} wrap="nowrap" align="center">
            <Text size="xs" c="dimmed" fw={600}>{t('chains:pick.block')}</Text>
            <Tooltip label={t('chains:pick.buttonHint')} multiline w={280}>
                <Button
                    variant={chainActive ? 'light' : 'default'}
                    leftSection={<IconTimeline size={14} />}
                    disabled={disabled || chainDisabled}
                    aria-pressed={chainActive}
                    onClick={onChain}
                >
                    {t('chains:pick.button')}
                </Button>
            </Tooltip>
            {rel('juenger', <IconLink size={14} />, t('menu.multiYounger'))}
            {rel('aelter', <IconLink size={14} />, t('menu.multiOlder'))}
            {rel('contemporary', <IconArrowsLeftRight size={14} />, t('menu.multiContemporary'))}
            {rel('sameAs', <IconEqual size={14} />, t('menu.multiSameAs'))}
        </Group>
    );
}
