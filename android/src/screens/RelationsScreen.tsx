import { useMemo, useState } from 'react';
import { View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Appbar, Divider, Text } from 'react-native-paper';

import { useAppSelector } from '@hma/state/hooks/redux';
import type { ID } from '@hma/state/types/domain';
import { tm } from '../core/i18n';
import { useIsTablet } from '../core/useIsTablet';
import { ProjectBar } from '../components/ProjectBar';
import type { RootStackParamList } from '../navigation/AppNavigator';
import { SuDetail } from '../relations/SuDetail';
import { SuList } from '../relations/SuList';
import { SuPager } from '../relations/SuPager';
import { SuSelectBar } from '../relations/SuSelectBar';
import { selectSuIndex } from '../relations/suIndex';
import { useVoiceControl } from '../voice/useVoiceControl';
import { VOICE_RED, VoiceFrame, VoicePanel } from '../voice/VoiceOverlay';

type Props = NativeStackScreenProps<RootStackParamList, 'Relations'>;

/**
 * Tablet (≥ 720 dp): SU-Raster links, Detail rechts. Telefon: das Detail füllt
 * den Screen und lässt sich zur nächsten/vorigen SU wischen (`SuPager`), die
 * SU-Suche ist eine schmale Leiste oben (`SuSelectBar`). Ohne Auswahl steht
 * sofort die erste SU (Namensreihenfolge) — kein leerer Startscreen.
 */
export function RelationsScreen({ navigation, route }: Props) {
    const { sorted, byId } = useAppSelector(selectSuIndex);
    const tablet = useIsTablet();
    const [selected, setSelected] = useState<ID | null>(route.params?.suId ?? null);
    // Sprung von außen (neuer Parameter) übernimmt die Auswahl — State während des Renderns angleichen, kein Effekt.
    const [seenParam, setSeenParam] = useState(route.params?.suId);
    if (route.params?.suId !== seenParam) {
        setSeenParam(route.params?.suId);
        if (route.params?.suId) setSelected(route.params.suId);
    }

    const ids = useMemo(() => sorted.map(s => s.id), [sorted]);
    const current: ID | null = selected && byId.has(selected) ? selected : (ids[0] ?? null);

    // Sprachsteuerung (2026-11-14): SU-Name springt, Ketten werden vorgemerkt und mit „stopp"/Knopf übernommen.
    const voice = useVoiceControl(current, setSelected);

    const empty = <Text style={{ padding: 16, opacity: 0.6 }}>{tm('noSus')}</Text>;

    return (
        <View style={{ flex: 1 }}>
            <Appbar.Header>
                <Appbar.BackAction onPress={() => navigation.navigate('Projects')} />
                <Appbar.Content title={tm('relations')} />
                <Appbar.Action
                    icon={voice.active ? 'microphone' : 'microphone-outline'}
                    color={voice.active ? '#fff' : undefined}
                    style={voice.active ? { backgroundColor: VOICE_RED } : undefined}
                    onPress={() => (voice.active ? voice.confirm() : void voice.start())}
                    accessibilityLabel={tm('voiceStart')}
                />
                <Appbar.Action icon="file-tree-outline" onPress={() => navigation.navigate('Structure')} accessibilityLabel={tm('structure')} />
                <Appbar.Action icon="cog-outline" onPress={() => navigation.navigate('Settings')} accessibilityLabel={tm('settings')} />
            </Appbar.Header>
            <ProjectBar />
            {voice.active ? <VoicePanel voice={voice} /> : null}
            {tablet ? (
                <View style={{ flex: 1, flexDirection: 'row' }}>
                    <View style={{ width: 360 }}>
                        <SuList selectedId={current} onSelect={setSelected} />
                    </View>
                    <Divider style={{ width: 1, height: '100%' }} />
                    <View style={{ flex: 1 }}>{current ? <SuDetail key={current} suId={current} onOpenSu={setSelected} /> : empty}</View>
                </View>
            ) : (
                <SuSelectBar selectedId={current} onSelect={setSelected}>
                    {current ? (
                        <SuPager
                            ids={ids}
                            currentId={current}
                            onChange={setSelected}
                            titleOf={id => byId.get(id)?.name ?? id}
                            renderPage={id => <SuDetail suId={id} onOpenSu={setSelected} />}
                        />
                    ) : (
                        empty
                    )}
                </SuSelectBar>
            )}
            {voice.active ? <VoiceFrame /> : null}
        </View>
    );
}
