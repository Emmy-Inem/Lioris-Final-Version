import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { resizeImageForUpload, resizePickedAsset } from '@/utils/pickImage';
import { MAX_DOCUMENT_IMAGE_WIDTH } from '@/utils/imageResize';
import Ionicons from '@expo/vector-icons/Ionicons';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { AppText } from './AppText';
import { AppTextField } from './AppTextField';
import { AppButton } from './AppButton';
import { useTheme } from '@/theme/ThemeProvider';
import { haptics } from '@/utils/haptics';

const DOCUMENT_TYPES = ['Student ID', 'Admission Letter', 'Staff ID', 'Alumni Certificate'] as const;

interface ApplyForVerificationModalProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    institutionClaimed: string;
    documentType: (typeof DOCUMENT_TYPES)[number];
    documentReference?: string;
    documentPhotoUri?: string | null;
    photoBlob?: Blob;
  }) => void | Promise<void>;
  defaultInstitution?: string;
}

/**
 * Backs the Profile screen's "Apply for Verification" banner for
 * accounts that didn't auto-verify at registration.
 */
export function ApplyForVerificationModal({ visible, onClose, onSubmit, defaultInstitution }: ApplyForVerificationModalProps) {
  const { colors, spacing, radius, isDark } = useTheme();
  const [institutionClaimed, setInstitutionClaimed] = useState(defaultInstitution || '');
  const [documentType, setDocumentType] = useState<(typeof DOCUMENT_TYPES)[number]>('Student ID');
  const [documentReference, setDocumentReference] = useState('');
  const [documentPhotoUri, setDocumentPhotoUri] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const opacity = useSharedValue(0);
  const scale = useSharedValue(0.92);

  useEffect(() => {
    if (visible) {
      opacity.value = withTiming(1, { duration: 180, easing: Easing.out(Easing.quad) });
      scale.value = withSpring(1, { damping: 16, stiffness: 220 });
      setErrorMessage(null);
      if (defaultInstitution && !institutionClaimed) {
        setInstitutionClaimed(defaultInstitution);
      }
    } else {
      opacity.value = 0;
      scale.value = 0.92;
    }
  }, [visible, opacity, scale, defaultInstitution]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));

  async function pickDocumentPhoto() {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.style.display = 'none';
      document.body.appendChild(input);
      input.onchange = (e: Event) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        document.body.removeChild(input);
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async (ev) => {
          const dataUrl = ev.target?.result as string;
          if (dataUrl) {
            setDocumentPhotoUri(await resizeImageForUpload(dataUrl, undefined, MAX_DOCUMENT_IMAGE_WIDTH));
            haptics.light();
            if (errorMessage) setErrorMessage(null);
          }
        };
        reader.readAsDataURL(file);
      };
      input.click();
      return;
    }

    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.8,
    });
    if (!result.canceled && result.assets[0]) {
      const photo = await resizePickedAsset(result.assets[0], { maxWidth: MAX_DOCUMENT_IMAGE_WIDTH });
      setDocumentPhotoUri(photo.uri);
      if (errorMessage) setErrorMessage(null);
      haptics.light();
    }
  }

  async function handleSubmit() {
    setErrorMessage(null);
    if (!institutionClaimed.trim()) {
      setErrorMessage('Please enter your university or institution name.');
      haptics.error();
      return;
    }
    if (!documentPhotoUri) {
      setErrorMessage('Please upload a clear photo of your student ID, admission letter or certificate so a moderator can verify you.');
      haptics.error();
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    try {
      let photoBlob: Blob | undefined;
      if (documentPhotoUri) {
        try {
          const res = await fetch(documentPhotoUri);
          photoBlob = await res.blob();
        } catch {
          // pass
        }
      }
      await onSubmit({
        institutionClaimed: institutionClaimed.trim(),
        documentType,
        documentReference: documentReference.trim() || undefined,
        documentPhotoUri,
        photoBlob,
      });
      haptics.success();
      onClose();
      setDocumentPhotoUri(null);
      setInstitutionClaimed(defaultInstitution || '');
      setDocumentReference('');
      setErrorMessage(null);
    } catch (err: any) {
      haptics.error();
      setErrorMessage(err?.message || 'Could not submit verification request. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView accessibilityViewIsModal
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: spacing.md }}
      >
        <Animated.View
          style={[
            {
              backgroundColor: colors.surface,
              borderRadius: radius.xl,
              padding: spacing.lg,
              width: '100%',
              maxWidth: 520,
              maxHeight: '90%',
              borderWidth: 1,
              borderColor: colors.border,
            },
            animatedStyle,
          ]}
        >
          {/* Header with Close */}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.xs }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1, minWidth: 0 }}>
              <Ionicons name="shield-checkmark" size={20} color={colors.brandPrimary} />
              <AppText variant="h3" weight="bold" style={{ flexShrink: 1 }}>
                Apply for Verification
              </AppText>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </Pressable>
          </View>
          <AppText tone="secondary" variant="caption" style={{ marginBottom: spacing.md, lineHeight: 16 }}>
            Submit your school and a supporting document reference for administrator review.
          </AppText>

          <ScrollView style={{ flex: 1, width: '100%' }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <AppText variant="caption" tone="secondary" style={{ marginBottom: spacing.md, lineHeight: 16 }}>
              Cover unrelated financial details, home addresses and identification numbers before uploading.
            </AppText>
            <AppTextField label="Your school" value={institutionClaimed} onChangeText={setInstitutionClaimed} placeholder="e.g. Obafemi Awolowo University" />

            <AppText weight="semiBold" variant="bodySmall" style={{ marginBottom: spacing.sm }}>
              Document type
            </AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.md }}>
              {DOCUMENT_TYPES.map((type) => {
                const selected = documentType === type;
                return (
                  <Pressable
                    key={type}
                    onPress={() => setDocumentType(type)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    aria-checked={selected}
                    accessibilityLabel={type}
                    style={{
                      paddingHorizontal: spacing.md,
                      paddingVertical: spacing.sm,
                      borderRadius: radius.pill,
                      backgroundColor: selected ? colors.pastelPrimaryBg : 'transparent',
                      borderWidth: selected ? 0 : 1,
                      borderColor: colors.border,
                    }}
                  >
                    <AppText variant="bodySmall" weight="semiBold" tone={selected ? 'brand' : 'secondary'}>
                      {type}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            <AppTextField
              label="Document reference (optional)"
              value={documentReference}
              onChangeText={setDocumentReference}
              placeholder="e.g. Admission letter or Student ID number"
            />

            <Pressable
              onPress={pickDocumentPhoto}
              accessibilityRole="button"
              accessibilityLabel={documentPhotoUri ? 'Change uploaded document photo' : 'Upload supporting document'}
              style={{
                borderWidth: 1,
                borderColor: colors.border,
                borderStyle: documentPhotoUri ? 'solid' : 'dashed',
                borderRadius: radius.md,
                alignItems: 'center',
                paddingVertical: documentPhotoUri ? 0 : spacing.lg,
                marginBottom: spacing.md,
                overflow: 'hidden',
              }}
            >
              {documentPhotoUri ? (
                <Image source={{ uri: documentPhotoUri }} accessibilityLabel="Photo of your verification document" style={{ width: '100%', height: 120 }} contentFit="cover" transition={200} />
              ) : (
                <>
                  <Ionicons name="cloud-upload-outline" size={20} color={colors.textSecondary} style={{ marginBottom: spacing.xs }} />
                  <AppText tone="secondary" variant="bodySmall">
                    Upload supporting document (required)
                  </AppText>
                </>
              )}
            </Pressable>

            {errorMessage ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  backgroundColor: isDark ? 'rgba(239, 68, 68, 0.14)' : '#FEE2E2',
                  borderColor: colors.critical,
                  borderWidth: 1,
                  borderRadius: radius.md,
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm,
                  marginBottom: spacing.md,
                }}
              >
                <Ionicons name="alert-circle" size={18} color={colors.critical} />
                <AppText
                  variant="bodySmall"
                  weight="semiBold"
                  style={{ color: colors.critical, flex: 1 }}
                >
                  {errorMessage}
                </AppText>
              </View>
            ) : null}
          </ScrollView>

          <View style={{ flexDirection: 'row', gap: spacing.sm, justifyContent: 'flex-end', paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border }}>
            <AppButton label="Cancel" variant="ghost" onPress={onClose} disabled={submitting} />
            <AppButton label="Submit for review" onPress={handleSubmit} loading={submitting} disabled={submitting} />
          </View>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
 );
}
