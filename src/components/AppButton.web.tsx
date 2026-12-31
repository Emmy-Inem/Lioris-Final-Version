// Web only: avoids bundling react-native-reanimated into __common just for a 0.97 button press scale.
import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  PressableProps,
  StyleSheet,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ensureContrast, readableOn } from '@/theme/contrast';
import { useTheme } from '@/theme/ThemeProvider';
import { AppText } from './AppText';

interface AppButtonProps extends Omit<PressableProps, 'style'> {
  label: string;
  variant?: 'primary' | 'secondary' | 'accent' | 'ghost';
  size?: 'sm' | 'md';
  loading?: boolean;
  fullWidth?: boolean;
  icon?: keyof typeof Ionicons.glyphMap;
}

export function AppButton({
  label,
  variant = 'primary',
  size = 'md',
  loading,
  fullWidth,
  disabled,
  icon,
  ...rest
}: AppButtonProps) {
  const { colors, radius, spacing, minTouchTarget } = useTheme();

  const palette = {
    primary: { bg: colors.brandPrimary, fg: colors.onBrand, border: 'transparent' },
    accent: { bg: colors.brandAccent, fg: readableOn(colors.brandAccent), border: 'transparent' },
    secondary: { bg: 'transparent', fg: ensureContrast(colors.brandPrimary, colors.background), border: colors.brandPrimary },
    ghost: { bg: 'transparent', fg: colors.textPrimary, border: 'transparent' },
  }[variant];

  const isSmall = size === 'sm';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled || !!loading, busy: !!loading }}
      aria-disabled={!!disabled || !!loading}
      aria-busy={!!loading}
      disabled={disabled || loading}
      hitSlop={isSmall ? { top: 6, bottom: 6, left: 4, right: 4 } : undefined}
      style={({ pressed }) => [
        styles.base,
        {
          backgroundColor: palette.bg,
          borderColor: palette.border,
          borderWidth: palette.border === 'transparent' ? 0 : 1.5,
          borderRadius: isSmall ? radius.pill : radius.md,
          minHeight: isSmall ? 34 : minTouchTarget,
          paddingHorizontal: isSmall ? spacing.md : spacing.lg,
          paddingVertical: isSmall ? 6 : 10,
          opacity: disabled ? 0.5 : 1,
          width: fullWidth ? '100%' : undefined,
          transform: [{ scale: pressed ? 0.97 : 1 }],
          transitionProperty: 'transform, opacity',
          transitionDuration: '120ms',
          cursor: disabled || loading ? 'default' : 'pointer',
        } as any,
      ]}
      {...rest}
    >
      <View style={[styles.content, { gap: isSmall ? 6 : 8 }]}>
        {loading ? (
          <ActivityIndicator color={palette.fg} size={isSmall ? 'small' : undefined} />
        ) : (
          <>
            {icon && <Ionicons name={icon} size={isSmall ? 15 : 18} color={palette.fg} />}
            <AppText
              weight="semiBold"
              variant={isSmall ? 'caption' : 'body'}
              style={{
                color: palette.fg,
                fontSize: isSmall ? 12 : undefined,
                flexShrink: 1,
                textAlign: 'center',
              }}
            >
              {label}
            </AppText>
          </>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    maxWidth: '100%',
  },
});
