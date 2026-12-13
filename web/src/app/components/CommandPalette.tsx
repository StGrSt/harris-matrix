import { Badge, Box, Group, Kbd, Modal, ScrollArea, Stack, Text, TextInput, UnstyledButton } from '@mantine/core';
import { IconArrowRight, IconSearch } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import { setCurrentSuId } from '../../features/su/currentSu';
import { useAppSelector } from '../../state/hooks/redux';
import { selectActiveProject } from '../../state/slices/projectsSlice';
import { selectAllSus } from '../../state/slices/suSlice';
import { selectAllGroups } from '../../state/slices/groupSlice';
import { selectAllPeriods } from '../../state/slices/periodSlice';
import { colorOfTypeName, selectAllSuTypes } from '../../state/slices/suTypeSlice';
import { openEditor } from '../editorModal';
import { getNavFeatures, scopeFromPath } from '../featureRegistry';

/** Seiten, in denen der SU-Inspektor die gewählte SU direkt zeigt. */
const INSPECTOR_PATHS = ['/app/project/graph', '/app/project/map', '/app/project/cloud', '/app/project/relations'];

interface Item {
    key: string;
    kind: 'su' | 'group' | 'period' | 'page';
    label: string;
    hint?: string;
    color?: string;
    run: () => void;
}

const MAX_SU_HITS = 8;
const MAX_AREA_HITS = 6;

/**
 * BEFEHLSPALETTE (2026-11-16, Design-Konzept Schritt 3): Strg+K / ⌘K oder
 * Suchfeld im Kopf. Findet SUs des offenen Projekts (→ wird die global
 * gewählte SU; auf Seiten ohne Inspektor geht es zur Relationen-Seite),
 * GRUPPEN und PERIODEN/Phasen (2026-11-18; → Flug im Graphen über
 * `?group=`/`?period=`) und alle Seiten der Navigation. Pfeiltasten +
 * Enter, Esc schließt.
 */
export function CommandPalette({ opened, onClose }: { opened: boolean; onClose: () => void }) {
    const { t } = useTranslation('common');
    return (
        <Modal
            opened={opened}
            onClose={onClose}
            withCloseButton={false}
            size="lg"
            yOffset="12vh"
            padding={0}
            radius="md"
        >
            {opened && <PaletteBody onClose={onClose} placeholder={t('palette.placeholder')} />}
        </Modal>
    );
}

function PaletteBody({ onClose, placeholder }: { onClose: () => void; placeholder: string }) {
    const { t } = useTranslation('common');
    const navigate = useNavigate();
    const location = useLocation();
    const sus = useAppSelector(selectAllSus);
    const typeDefs = useAppSelector(selectAllSuTypes);
    const activeProject = useAppSelector(selectActiveProject);
    const groups = useAppSelector(selectAllGroups);
    const periods = useAppSelector(selectAllPeriods);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(0);
    const listRef = useRef<HTMLDivElement>(null);

    const pages = useMemo(() => {
        const scopes = activeProject ? (['project', 'user'] as const) : (['user'] as const);
        return scopes.flatMap(sc => getNavFeatures(sc).map(f => ({ path: f.path, label: f.nav!.label, section: f.nav!.section, editor: f.modal ? f.id : null })));
    }, [activeProject]);

    const q = query.trim().toLowerCase();
    const items: Item[] = useMemo(() => {
        const out: Item[] = [];
        if (activeProject && q) {
            const hits = sus
                .filter(s => s.name.toLowerCase().includes(q))
                .sort((a, b) => {
                    const ax = a.name.toLowerCase() === q ? 0 : a.name.toLowerCase().startsWith(q) ? 1 : 2;
                    const bx = b.name.toLowerCase() === q ? 0 : b.name.toLowerCase().startsWith(q) ? 1 : 2;
                    return ax - bx || a.name.localeCompare(b.name, undefined, { numeric: true });
                })
                .slice(0, MAX_SU_HITS);
            for (const s of hits) {
                out.push({
                    key: `su-${s.id}`,
                    kind: 'su',
                    label: s.name,
                    hint: s.type && s.type !== 'other' ? s.type : undefined,
                    color: colorOfTypeName(typeDefs, s.type, s.subtype),
                    run: () => {
                        setCurrentSuId(s.id);
                        // Im Graphen zusätzlich hinfliegen (2026-11-18).
                        if (location.pathname.startsWith('/app/project/graph')) {
                            navigate(`/app/project/graph?su=${encodeURIComponent(s.id)}`);
                            return;
                        }
                        const here = scopeFromPath(location.pathname) === 'project'
                            && INSPECTOR_PATHS.some(p => location.pathname.startsWith(p));
                        if (!here) navigate(`/app/project/relations?su=${encodeURIComponent(s.id)}`);
                    },
                });
            }
        }
        if (activeProject && q) {
            const rank = (name: string) => (name.toLowerCase() === q ? 0 : name.toLowerCase().startsWith(q) ? 1 : 2);
            const groupHits = groups
                .filter(g => g.name.toLowerCase().includes(q) || (g.fullName ?? '').toLowerCase().includes(q))
                .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true }))
                .slice(0, MAX_AREA_HITS);
            for (const g of groupHits) {
                out.push({
                    key: `group-${g.id}`,
                    kind: 'group',
                    label: g.fullName && g.fullName !== g.name ? `${g.name} — ${g.fullName}` : g.name,
                    hint: t('palette.members', { count: g.members.length }),
                    color: g.color,
                    run: () => navigate(`/app/project/graph?group=${encodeURIComponent(g.id)}`),
                });
            }
            const periodHits = periods
                .filter(p => p.name.toLowerCase().includes(q))
                .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true }))
                .slice(0, MAX_AREA_HITS);
            for (const p of periodHits) {
                out.push({
                    key: `period-${p.id}`,
                    kind: 'period',
                    label: p.name,
                    hint: t('palette.members', { count: p.members.length }),
                    color: p.color,
                    run: () => navigate(`/app/project/graph?period=${encodeURIComponent(p.id)}`),
                });
            }
        }
        for (const p of pages) {
            if (q && !p.label.toLowerCase().includes(q) && !(p.section ?? '').toLowerCase().includes(q)) continue;
            out.push({ key: `page-${p.path}`, kind: 'page', label: p.label, hint: p.section, run: () => (p.editor ? openEditor(p.editor) : navigate(p.path)) });
        }
        return out;
    }, [q, sus, typeDefs, groups, periods, pages, activeProject, location.pathname, navigate, t]);

    const sel = Math.min(active, Math.max(0, items.length - 1));

    useEffect(() => {
        listRef.current?.querySelector(`[data-idx="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [sel]);

    function runAt(i: number) {
        const it = items[i];
        if (!it) return;
        onClose();
        it.run();
    }

    let lastKind: Item['kind'] | null = null;
    return (
        <Stack gap={0}>
            <TextInput
                data-autofocus
                size="lg"
                variant="unstyled"
                px="md"
                py={4}
                leftSection={<IconSearch size={18} />}
                placeholder={placeholder}
                aria-label={placeholder}
                value={query}
                onChange={e => { setQuery(e.currentTarget.value); setActive(0); }}
                onKeyDown={e => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(sel + 1, items.length - 1)); }
                    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(sel - 1, 0)); }
                    else if (e.key === 'Enter') { e.preventDefault(); runAt(sel); }
                }}
                style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
            />
            <ScrollArea.Autosize mah="55vh" type="auto" viewportRef={listRef}>
                <Box p={6}>
                    {items.length === 0 && <Text c="dimmed" ta="center" py="lg" size="sm">{t('palette.nothing')}</Text>}
                    {items.map((it, i) => {
                        const header = it.kind !== lastKind
                            ? <Text key={`h-${it.kind}`} size="xs" fw={600} c="dimmed" tt="uppercase" px="sm" pt={i === 0 ? 4 : 10} pb={4} style={{ letterSpacing: '0.05em' }}>
                                {it.kind === 'su' ? t('palette.sus') : it.kind === 'group' ? t('palette.groups') : it.kind === 'period' ? t('palette.periods') : t('palette.pages')}
                            </Text>
                            : null;
                        lastKind = it.kind;
                        const on = i === sel;
                        return (
                            <Box key={it.key}>
                                {header}
                                <UnstyledButton
                                    data-idx={i}
                                    onMouseEnter={() => setActive(i)}
                                    onClick={() => runAt(i)}
                                    w="100%"
                                    px="sm"
                                    py={8}
                                    style={{ borderRadius: 'var(--mantine-radius-default)', background: on ? 'var(--mantine-color-default-hover)' : undefined }}
                                >
                                    <Group gap="sm" wrap="nowrap">
                                        {it.kind !== 'page' && (
                                            <Box w={10} h={10} style={{ borderRadius: 3, flexShrink: 0, background: it.color ?? 'transparent', border: '1px solid var(--mantine-color-gray-5)' }} />
                                        )}
                                        <Text size="sm" fw={it.kind !== 'page' ? 600 : 500} style={{ flex: 1, minWidth: 0 }} truncate>{it.label}</Text>
                                        {it.hint && <Badge size="sm" variant="light" color="gray">{it.hint}</Badge>}
                                        {on && <IconArrowRight size={14} />}
                                    </Group>
                                </UnstyledButton>
                            </Box>
                        );
                    })}
                </Box>
            </ScrollArea.Autosize>
            <Group gap="md" px="md" py={6} style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
                <Text size="xs" c="dimmed"><Kbd size="xs">↑</Kbd> <Kbd size="xs">↓</Kbd> {t('palette.navigate')}</Text>
                <Text size="xs" c="dimmed"><Kbd size="xs">Enter</Kbd> {t('palette.open')}</Text>
                <Text size="xs" c="dimmed"><Kbd size="xs">Esc</Kbd> {t('palette.close')}</Text>
            </Group>
        </Stack>
    );
}
