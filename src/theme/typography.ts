import { Platform } from'react-native';

/**
 * PRD Section 8 (Typography): SF Pro Display on iOS, Inter on Android/Web.
 *
 * SF Pro Display is Apple system property and can't be redistributed via
 * npm/Google Fonts - on iOS we simply use the OS default system font,
 * which *is* SF Pro Display/Text, so no bundled font file is required there.
 * On Android/Web we load Inter explicitly via @expo-google-fonts/inter
 * (see src/theme/useLoadFonts.ts) and reference it by family name below.
 */
const WEB_INTER_STACK = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

export const fontFamily = Platform.select({
 ios: undefined, // undefined -> RN falls back to the system font (SF Pro)
 android: 'Inter_400Regular',
 web: WEB_INTER_STACK,
 default: 'Inter_400Regular',
});

export const fontFamilyMedium = Platform.select({
 ios: undefined,
 android: 'Inter_500Medium',
 web: WEB_INTER_STACK,
 default: 'Inter_500Medium',
});

export const fontFamilySemiBold = Platform.select({
 ios: undefined,
 android: 'Inter_600SemiBold',
 web: WEB_INTER_STACK,
 default: 'Inter_600SemiBold',
});

export const fontFamilyBold = Platform.select({
 ios: undefined,
 android: 'Inter_700Bold',
 web: WEB_INTER_STACK,
 default: 'Inter_700Bold',
});

// iOS and Web use a single font family with numeric fontWeight to select the cut.
// Android uses per-weight font files from @expo-google-fonts/inter.
export const weightForPlatform = {
 regular: Platform.select({ android: undefined, default: '400' }) as
 | '400'
 | undefined,
 medium: Platform.select({ android: undefined, default: '500' }) as
 | '500'
 | undefined,
 semiBold: Platform.select({ android: undefined, default: '600' }) as
 | '600'
 | undefined,
 bold: Platform.select({ android: undefined, default: '700' }) as
 | '700'
 | undefined,
};

export const typeScale = {
 display: { fontSize: 32, lineHeight: 38 },
 h1: { fontSize: 26, lineHeight: 32 },
 h2: { fontSize: 22, lineHeight: 28 },
 h3: { fontSize: 18, lineHeight: 24 },
 body: { fontSize: 15, lineHeight: 22 },
 bodySmall: { fontSize: 13, lineHeight: 18 },
 caption: { fontSize: 12, lineHeight: 16 },
} as const;
