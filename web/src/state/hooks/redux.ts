import { type TypedUseSelectorHook, useDispatch, useSelector, useStore } from "react-redux";
import type { AppDispatch, RootState } from "../store";

export const useAppDispatch = () => useDispatch<AppDispatch>();
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;
/** Store-Zugriff für Thunk-nahe Hooks (z. B. Klassen-Auflösung vor einem Dialog). */
export const useAppStore = () => useStore<RootState>();
