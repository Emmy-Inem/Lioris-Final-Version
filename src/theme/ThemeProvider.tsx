import React, { createContext, useContext, useEffect, useMemo, useState } from'react';
import { Platform, useColorScheme } from'react-native';
import * as SecureStore from'expo-secure-store';
import { useQuery } from'@tanstack/react-query';
import { darkColors, lightColors, ThemeColors, institutionThemeOverrides, ACCENT_PRESETS, AccentPreset } from'./colors';
import { spacing, radius, minTouchTarget, glassBlur } from'./tokens';
import { onBrandColor } from'./contrast';
import { useAuth } from'@/auth/AuthContext';
import { getMyProfile } from'@/api/profile';
import { useViewScope } from'@/hooks/useViewScope';

export type ThemeMode = 'system' | 'light' | 'dark';

const THEME_MODE_KEY = 'lioris.themeMode';
const ACCENT_COLOR_KEY = 'lioris.customAccent';
const FONT_SCALE_KEY = 'lioris.fontScale';
const isWeb = Platform.OS === 'web';

/** Discrete steps rather than a free slider - keeps every screen's layout testable. */
export const FONT_SCALE_STEPS = [
  { value: 0.9, label: 'Small' },
  { value: 1, label: 'Default' },
  { value: 1.15, label: 'Large' },
  { value: 1.3, label: 'Extra Large' },
] as const;
export type FontScale = (typeof FONT_SCALE_STEPS)[number]['value'];

async function getStoredValue(key: string): Promise<string | null> {
 try {
 if (isWeb) {
 return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
 }
 return await SecureStore.getItemAsync(key);
 } catch {
 return null;
 }
}

async function setStoredValue(key: string, value: string): Promise<void> {
 try {
 if (isWeb) {
 if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
 return;
 }
 await SecureStore.setItemAsync(key, value);
 } catch {}
}

interface ThemeContextValue {
 colors: ThemeColors;
 isDark: boolean;
 themeMode: ThemeMode;
 setThemeMode: (mode: ThemeMode) => Promise<void>;
 toggleTheme: () => Promise<void>;
 customAccent: string | null;
 setCustomAccent: (accentId: string | null) => Promise<void>;
 resetToDefaultTheme: () => Promise<void>;
 isDefaultTheme: boolean;
 accentPresets: AccentPreset[];
 spacing: typeof spacing;
 radius: typeof radius;
 minTouchTarget: number;
 glassBlur: typeof glassBlur;
 fontScale: FontScale;
 setFontScale: (scale: FontScale) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

/**
 * Web-only global accessibility CSS: a visible keyboard focus ring (some
 * components set `outline-style: none`, which would otherwise leave keyboard
 * users without a focus indicator) and reduced-motion support for CSS
 * transitions/animations.
 */
function useWebA11yStyles(ringColor: string) {
 useEffect(() => {
 if (!isWeb || typeof document === 'undefined') return;
 const id = 'lioris-a11y-css';
 let el = document.getElementById(id) as HTMLStyleElement | null;
 if (!el) {
 el = document.createElement('style');
 el.id = id;
 document.head.appendChild(el);
 }
 el.textContent =
 `a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,` +
 `[role="button"]:focus-visible,[role="link"]:focus-visible,[role="tab"]:focus-visible,[role="checkbox"]:focus-visible,` +
 `[role="switch"]:focus-visible,[role="radio"]:focus-visible,[role="menuitem"]:focus-visible,[tabindex="0"]:focus-visible{` +
 `outline:2px solid ${ringColor} !important;outline-offset:2px !important;}` +
 `@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:0.01ms !important;` +
 `animation-iteration-count:1 !important;transition-duration:0.01ms !important;scroll-behavior:auto !important;}}`;
 }, [ringColor]);
}

function readStoredThemeModeSync(): ThemeMode {
 try {
 if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
 const stored = localStorage.getItem(THEME_MODE_KEY);
 if (stored === 'system' || stored === 'light' || stored === 'dark') return stored;
 }
 } catch {
 // storage blocked: fall back to the system theme
 }
 return 'system';
}

function readStoredAccentSync(): string | null {
 try {
 if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
 return localStorage.getItem(ACCENT_COLOR_KEY) || null;
 }
 } catch {}
 return null;
}

function readStoredFontScaleSync(): FontScale {
 try {
 if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
 const parsed = Number(localStorage.getItem(FONT_SCALE_KEY));
 if (FONT_SCALE_STEPS.some((s) => s.value === parsed)) return parsed as FontScale;
 }
 } catch {}
 return 1;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
 const systemScheme = useColorScheme();
 // On web the stored choices are read synchronously so the very first frame already uses the right theme,
 // accent, and font scale without triggering a second root re-render on mount.
 const [themeMode, setThemeModeState] = useState<ThemeMode>(() => readStoredThemeModeSync());
 const [customAccent, setCustomAccentState] = useState<string | null>(() => readStoredAccentSync());
 const [fontScale, setFontScaleState] = useState<FontScale>(() => readStoredFontScaleSync());
 const { user } = useAuth();
 const { scope, activeCampusCode } = useViewScope();

 useEffect(() => {
 if (Platform.OS === 'web') return;
 (async () => {
 const storedMode = await getStoredValue(THEME_MODE_KEY);
 if (storedMode === 'system' || storedMode === 'light' || storedMode === 'dark') {
 setThemeModeState(storedMode as ThemeMode);
 }
 const storedAccent = await getStoredValue(ACCENT_COLOR_KEY);
 if (storedAccent) {
 setCustomAccentState(storedAccent);
 }
 const storedFontScale = await getStoredValue(FONT_SCALE_KEY);
 const parsedScale = storedFontScale ? Number(storedFontScale) : NaN;
 if (FONT_SCALE_STEPS.some((s) => s.value === parsedScale)) {
 setFontScaleState(parsedScale as FontScale);
 }
 })();
 }, []);

 const isDark = themeMode === 'system' ? systemScheme === 'dark' : themeMode === 'dark';

 // Tell the page itself (html/body background, scrollbars, the route loading screen) which theme is active, so what
 // shows behind the app between screens always matches the app and never the device setting.
 useEffect(() => {
 if (Platform.OS !== 'web' || typeof document === 'undefined') return;
 document.documentElement.setAttribute('data-lioris-theme', isDark ? 'dark' : 'light');
 document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
 }, [isDark]);

 const { data: profile } = useQuery({
 queryKey: ['profile', 'me', user?.id],
 queryFn: () => getMyProfile(user!),
 enabled: !!user,
 });

 const setThemeMode = async (mode: ThemeMode) => {
 setThemeModeState(mode);
 await setStoredValue(THEME_MODE_KEY, mode);
 };

 const toggleTheme = async () => {
 const nextMode: ThemeMode = isDark ? 'light' : 'dark';
 await setThemeMode(nextMode);
 };

 const setFontScale = async (scale: FontScale) => {
 setFontScaleState(scale);
 await setStoredValue(FONT_SCALE_KEY, String(scale));
 };

 const setCustomAccent = async (accentId: string | null) => {
 setCustomAccentState(accentId);
 if (accentId) {
 await setStoredValue(ACCENT_COLOR_KEY, accentId);
 } else if (isWeb) {
 if (typeof localStorage !== 'undefined') localStorage.removeItem(ACCENT_COLOR_KEY);
 } else {
 await SecureStore.deleteItemAsync(ACCENT_COLOR_KEY).catch(() => {});
 }
 };

 const value = useMemo<ThemeContextValue>(() => {
 const base = isDark ? darkColors : lightColors;

 // Determine active override source: custom accent preset, global scope, or campus code
 let activeKey = customAccent;
 if (!activeKey) {
 if (scope === 'global') {
 activeKey = 'GLOBAL';
 } else {
 activeKey =
 activeCampusCode && activeCampusCode !== 'GLOBAL'
 ? activeCampusCode
 : profile?.institutionCode && profile.institutionCode !== 'GLOBAL'
 ? profile.institutionCode
 : 'GLOBAL';
 }
 }

 const override = activeKey ? institutionThemeOverrides[activeKey] : undefined;
 const merged = override ? { ...base, ...(isDark ? override.dark : override.light) } : base;
 // Whichever of navy / white reads better on this campus's brand fill (white on every light-theme brand, navy on the light dark-theme brands).
 const colors = { ...merged, onBrand: onBrandColor(merged.brandPrimary) };

 const isDefaultTheme = !customAccent || customAccent === 'GLOBAL';

 const resetToDefaultTheme = async () => {
 await setCustomAccent(null);
 };

 return {
 colors,
 isDark,
 themeMode,
 setThemeMode,
 toggleTheme,
 customAccent,
 setCustomAccent,
 resetToDefaultTheme,
 isDefaultTheme,
 accentPresets: ACCENT_PRESETS,
 spacing,
 radius,
 minTouchTarget,
 glassBlur,
 fontScale,
 setFontScale,
 };
 }, [isDark, themeMode, customAccent, scope, activeCampusCode, profile?.institutionCode, fontScale]);

 useWebA11yStyles(value.colors.brandPrimary);

 return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
 const ctx = useContext(ThemeContext);
 if (!ctx) throw new Error('useTheme must be used within a ThemeProvider');
 return ctx;
}

export function useSafeTheme(): { colors: ThemeColors; isDark: boolean } {
 const ctx = useContext(ThemeContext);
 const colorScheme = useColorScheme();
 if (ctx) {
 return { colors: ctx.colors, isDark: ctx.isDark };
 }
 const isDark = colorScheme === 'dark';
 return {
 colors: isDark ? darkColors : lightColors,
 isDark,
 };
}
