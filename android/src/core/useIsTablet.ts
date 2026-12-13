import { useWindowDimensions } from 'react-native';

/** Ab dieser Breite (dp) zwei Spalten: SU-Liste links, Detail rechts. */
export const TABLET_MIN_WIDTH = 720;

export function useIsTablet(): boolean {
    return useWindowDimensions().width >= TABLET_MIN_WIDTH;
}
