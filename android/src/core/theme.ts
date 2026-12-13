import { MD3LightTheme, type MD3Theme } from 'react-native-paper';

/** Material 3, ruhige Farben — Oberfläche folgt dem Relationen-Screen der Web-App (neutral, wenig Akzent). */
export const theme: MD3Theme = {
    ...MD3LightTheme,
    colors: {
        ...MD3LightTheme.colors,
        primary: '#1f5aa6',
        secondary: '#5c6b7a',
        surfaceVariant: '#eef1f5',
        background: '#f7f8fa',
    },
};

/** Farben der Relations-Chips wie im SU-Panel der Web-App: Gleichsetzung cyan, Zeitgleich teal, redundant gelb. */
export const CHIP = {
    sameAs: '#0e9fbf',
    contemporary: '#12a594',
    redundant: '#e6a700',
    younger: '#1f5aa6',
    older: '#1f5aa6',
    period: '#7a4ea8',
    group: '#5c6b7a',
};
