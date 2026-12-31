import React, { useEffect, useState } from 'react';
import { Modal, Pressable, View } from 'react-native';
import { AppButton } from '@/components/AppButton';
import { AppText } from '@/components/AppText';
import { AppTextField } from '@/components/AppTextField';
import { useTheme } from '@/theme/ThemeProvider';

export interface AdminReasonModalProps {
  visible: boolean;
  title: string;
  description?: string;
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
  confirmVariant?: 'primary' | 'danger' | 'secondary' | 'ghost';
  minLength?: number;
  loading?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void | Promise<void>;
}

/**
 * In-app reason prompt used across admin moderation & directory flows instead of browser `window.prompt`,
 * which is blocked or returns null in iOS standalone PWAs and embedded webviews.
 */
export function AdminReasonModal({
  visible,
  title,
  description,
  label = 'Reason',
  placeholder = 'Provide a clear reason...',
  defaultValue = '',
  confirmLabel = 'Confirm',
  confirmVariant = 'danger',
  minLength = 0,
  loading = false,
  onCancel,
  onConfirm,
}: AdminReasonModalProps) {
  const { colors, spacing, radius } = useTheme();
  const [reason, setReason] = useState(defaultValue);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setReason(defaultValue);
      setError(null);
    }
  }, [visible, defaultValue]);

  const handleConfirm = () => {
    const trimmed = reason.trim();
    if (minLength > 0 && trimmed.length < minLength) {
      setError(`Please enter at least ${minLength} characters.`);
      return;
    }
    setError(null);
    void onConfirm(trimmed);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable
        onPress={loading ? undefined : onCancel}
        style={{
          flex: 1,
          backgroundColor: 'rgba(0,0,0,0.6)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: spacing.lg,
        }}
      >
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={{
            width: '100%',
            maxWidth: 440,
            backgroundColor: colors.surface,
            borderRadius: radius.xl,
            borderWidth: 1,
            borderColor: colors.border,
            padding: spacing.lg,
            gap: spacing.md,
          }}
        >
          <View style={{ gap: 4 }}>
            <AppText variant="h3" weight="bold">
              {title}
            </AppText>
            {description ? (
              <AppText variant="bodySmall" tone="secondary">
                {description}
              </AppText>
            ) : null}
          </View>

          <AppTextField
            label={label}
            value={reason}
            onChangeText={(text) => {
              setReason(text);
              if (error) setError(null);
            }}
            placeholder={placeholder}
            multiline
            numberOfLines={3}
            error={error ?? undefined}
          />

          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm }}>
            <AppButton label="Cancel" variant="ghost" disabled={loading} onPress={onCancel} />
            <AppButton
              label={confirmLabel}
              variant={confirmVariant === 'danger' ? 'primary' : confirmVariant}
              loading={loading}
              onPress={handleConfirm}
            />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
