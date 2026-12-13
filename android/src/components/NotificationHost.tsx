import { Snackbar, Text } from 'react-native-paper';

import { dismissNotice, useNotices, type NotifyColor } from '../core/notify';

const BG: Record<NotifyColor, string> = {
    info: '#323940',
    success: '#1b7f5c',
    warning: '#9a6b00',
    error: '#a3262c',
};

/** Zeigt die Meldungen aus `core/notify.ts` nacheinander als Snackbar. */
export function NotificationHost() {
    const notices = useNotices();
    const first = notices[0];
    if (!first) return null;
    return (
        <Snackbar
            visible
            duration={first.color === 'error' ? 8000 : 4000}
            onDismiss={() => dismissNotice(first.id)}
            style={{ backgroundColor: BG[first.color] }}
            action={{ label: 'OK', onPress: () => dismissNotice(first.id), textColor: '#fff' }}
        >
            <Text style={{ color: '#fff', fontWeight: '600' }}>{first.title}</Text>
            {first.message ? <Text style={{ color: '#fff' }}>{'\n' + first.message}</Text> : null}
        </Snackbar>
    );
}
