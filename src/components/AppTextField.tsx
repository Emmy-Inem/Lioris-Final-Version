import React, { useState } from'react';
import { StyleSheet, TextInput, TextInputProps, View } from'react-native';
import { useTheme } from'@/theme/ThemeProvider';
import { AppText } from'./AppText';
import { fontFamily, weightForPlatform } from'@/theme/typography';

import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable } from'react-native';

interface AppTextFieldProps extends TextInputProps {
 label?: string;
 error?: string;
 helperText?: string;
 leftIcon?: keyof typeof Ionicons.glyphMap;
 showPasswordToggle?: boolean;
 inputRef?: React.Ref<TextInput>;
}

export function AppTextField({
 label,
 error,
 helperText,
 leftIcon,
 showPasswordToggle,
 secureTextEntry,
 inputRef,
 style,
 onFocus,
 onBlur,
 ...rest
}: AppTextFieldProps) {
 const { colors, radius, spacing, minTouchTarget } = useTheme();
 const [focused, setFocused] = useState(false);
 const [isSecure, setIsSecure] = useState(!!secureTextEntry);

 const errorId = React.useId();
 const accessibleLabel = rest.accessibilityLabel || label || (typeof rest.placeholder === 'string' ? rest.placeholder : undefined);

 return (
 <View style={{ marginBottom: spacing.md }}>
 {label ? (
 <AppText variant="bodySmall"weight="medium"tone="secondary"style={{ marginBottom: spacing.xs }}>
 {label}
 </AppText>
 ) : null}
 <View
 style={[
 styles.inputContainer,
 {
 minHeight: minTouchTarget,
 borderRadius: radius.md,
 borderColor: error ? colors.critical : focused ? colors.brandPrimary : colors.inputBorder,
 backgroundColor: colors.surface,
 },
 ]}
 >
 {leftIcon ? (
 <Ionicons
 name={leftIcon}
 size={18}
 color={focused ? colors.brandPrimary : colors.textSecondary}
 style={{ marginLeft: spacing.md, marginRight: spacing.xs }}
 />
 ) : null}
 <TextInput
 {...rest}
 ref={inputRef}
 accessibilityLabel={accessibleLabel}
 accessibilityState={{ disabled: rest.editable === false }}
 aria-disabled={rest.editable === false}
 aria-invalid={error ? true : undefined}
 aria-describedby={error ? errorId : undefined}
 placeholderTextColor={colors.textSecondary}
 secureTextEntry={showPasswordToggle ? isSecure : secureTextEntry}
 onFocus={(e) => {
 setFocused(true);
 onFocus?.(e);
 }}
 onBlur={(e) => {
 setFocused(false);
 onBlur?.(e);
 }}
 style={[
 styles.input,
 {
 paddingHorizontal: spacing.md,
 color: colors.textPrimary,
 fontFamily,
 fontWeight: weightForPlatform.regular,
 },
 style,
 ]}
 />
 {showPasswordToggle ? (
 <Pressable
 onPress={() => setIsSecure(!isSecure)}
 hitSlop={8}
 style={{ paddingHorizontal: spacing.md, minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' }}
 accessibilityRole="button"
 accessibilityLabel={isSecure ? 'Show password' : 'Hide password'}
 >
 <Ionicons
 name={isSecure ? 'eye-outline' : 'eye-off-outline'}
 size={20}
 color={colors.textSecondary}
 />
 </Pressable>
 ) : null}
 </View>
 {error ? (
 <AppText
 nativeID={errorId}
 variant="caption"
 tone="critical"
 accessibilityRole="alert"
 accessibilityLiveRegion="polite"
 style={{ marginTop: spacing.xs }}
 >
 {error}
 </AppText>
 ) : helperText ? (
 <AppText
 variant="caption"
 tone="secondary"
 style={{ marginTop: spacing.xs }}
 >
 {helperText}
 </AppText>
 ) : null}
 </View>
 );
}

const styles = StyleSheet.create({
 inputContainer: {
 flexDirection: 'row',
 alignItems: 'center',
 borderWidth: 1.5,
 },
 input: {
 flex: 1,
 minWidth: 0,
 fontSize: 15,
 minHeight: 44,
 },
});
