import React, { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import * as DocumentPicker from 'expo-document-picker';
import { AppText } from './AppText';
import { AppTextField } from './AppTextField';
import { AppButton } from './AppButton';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { router } from 'expo-router';
import { getStorageQuotas } from '@/api/platformSettings';

const CATEGORIES = ['Notes', 'Past Questions', 'Projects'] as const;

export interface UploadAcademicPayload {
 title: string;
 courseCode: string;
 description: string;
 category: (typeof CATEGORIES)[number];
 fileBlob?: Blob;
 fileSize?: string;
 fileSizeBytes?: number;
 fileMimeType?: string;
 fileType?: 'PDF' | 'ZIP' | 'EPUB' | 'DOC' | 'PPT' | 'XLS' | 'TXT' | 'IMG';
}

interface ShareAcademicFileModalProps {
 visible: boolean;
 onClose: () => void;
 onUpload: (payload: UploadAcademicPayload) => Promise<void> | void;
}

export function ShareAcademicFileModal({ visible, onClose, onUpload }: ShareAcademicFileModalProps) {
 const { colors, spacing, radius, isDark } = useTheme();
 const [title, setTitle] = useState('');
 const [courseCode, setCourseCode] = useState('');
 const [description, setDescription] = useState('');
 const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('Notes');
 const [selectedFile, setSelectedFile] = useState<{
 name: string;
 size?: number;
 mimeType?: string;
 file?: Blob;
 } | null>(null);
 const [errorMessage, setErrorMessage] = useState<string | null>(null);
 const [isUploading, setIsUploading] = useState(false);
 const [rightsConfirmed, setRightsConfirmed] = useState(false);

 /** image vs document - mirrors createResource()'s `ft === 'IMG' ? 'image' : 'document'` split, since that is the same quota the server enforces. */
 function kindOf(name: string, mimeType?: string): 'image' | 'document' {
   if (mimeType?.startsWith('image/')) return 'image';
   const lower = name.toLowerCase();
   return /\.(png|jpe?g|gif|webp)$/.test(lower) ? 'image' : 'document';
 }

 /** Returns an error message if too large for the admin-configured quota, or null if it's fine. */
 async function checkFileSize(name: string, size?: number, mimeType?: string): Promise<string | null> {
   if (!size) return null;
   const quotas = await getStorageQuotas();
   const kind = kindOf(name, mimeType);
   const limitMb = kind === 'image' ? quotas.maxImageMb : quotas.maxPdfMb;
   if (size > limitMb * 1024 * 1024) {
     return `This file is too large. Maximum allowed ${kind === 'image' ? 'image' : 'document'} size is ${limitMb} MB.`;
   }
   return null;
 }

 const translateY = useSharedValue(80);
 const backdropOpacity = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      translateY.value = withTiming(0, {
        duration: 220,
        easing: Easing.bezier(0.16, 1, 0.3, 1),
      });
      backdropOpacity.value = withTiming(1, { duration: 180, easing: Easing.out(Easing.quad) });
      setErrorMessage(null);
    } else {
      translateY.value = withTiming(80, { duration: 160, easing: Easing.in(Easing.quad) });
      backdropOpacity.value = withTiming(0, { duration: 150 });
    }
  }, [visible, translateY, backdropOpacity]);

 const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: translateY.value }] }));
 const backdropStyle = useAnimatedStyle(() => ({ opacity: backdropOpacity.value }));

 async function handlePickFile() {
 if (Platform.OS === 'web' && typeof document !== 'undefined') {
 const input = document.createElement('input');
 input.type = 'file';
 input.accept = '.pdf,.zip,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.png,.jpg,.jpeg';
 input.style.display = 'none';
 document.body.appendChild(input);
 const cleanup = () => {
 if (input.parentNode) input.parentNode.removeChild(input);
 };
 input.onchange = async (e: Event) => {
 const file = (e.target as HTMLInputElement).files?.[0];
 cleanup();
 if (!file) return;
 const sizeError = await checkFileSize(file.name, file.size, file.type);
 if (sizeError) {
 setErrorMessage(sizeError);
 return;
 }
 setSelectedFile({
 name: file.name,
 size: file.size,
 mimeType: file.type,
 file: file,
 });
 if (errorMessage) setErrorMessage(null);
 };
 input.addEventListener('cancel', cleanup, { once: true });
 input.click();
 return;
 }

 try {
 const result = await DocumentPicker.getDocumentAsync({
 type: [
 'application/pdf',
 'application/zip',
 'application/x-zip-compressed',
 'application/msword',
 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 'application/vnd.ms-powerpoint',
 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
 'application/vnd.ms-excel',
 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 'text/plain',
 'image/jpeg',
 'image/png',
 ],
 copyToCacheDirectory: true,
 });

 if (!result.canceled && result.assets && result.assets.length > 0) {
 const asset = result.assets[0];
 let fileBlob: Blob | undefined = asset.file;
 if (!fileBlob && asset.uri) {
 try {
 const response = await fetch(asset.uri);
 fileBlob = await response.blob();
 } catch {
 // fallback
 }
 }
 const resolvedSize = asset.size || fileBlob?.size;
 const resolvedMime = asset.mimeType || fileBlob?.type;
 const sizeError = await checkFileSize(asset.name, resolvedSize, resolvedMime);
 if (sizeError) {
 setErrorMessage(sizeError);
 return;
 }
 setSelectedFile({
 name: asset.name,
 size: resolvedSize,
 mimeType: resolvedMime,
 file: fileBlob,
 });
 if (errorMessage) setErrorMessage(null);
 }
 } catch {
 Alert.alert('File Picker Error', 'Unable to access document.');
 }
 }

 async function handleUpload() {
 setErrorMessage(null);
 if (!title.trim()) {
 setErrorMessage('Please enter a descriptive resource title.');
 return;
 }
 if (!courseCode.trim()) {
 setErrorMessage('Please enter the target course code (e.g. CSC 301).');
 return;
 }
 if (!selectedFile) {
 setErrorMessage('Please attach a document or file to share.');
 return;
 }
 if (!rightsConfirmed) {
 setErrorMessage('Please confirm you are allowed to share this file.');
 return;
 }

 setIsUploading(true);

 const realBytes = selectedFile?.size || selectedFile?.file?.size || 1024 * 1024;
 const sizeFormatted = realBytes > 1024 * 1024
 ? `${(realBytes / (1024 * 1024)).toFixed(1)} MB`
 : `${Math.round(realBytes / 1024)} KB`;

 const fileNameLower = (selectedFile?.name || '').toLowerCase();
 // Only types the storage bucket really accepts. Everything else used to fall through to "PDF", so a
 // .webp / .rar / .epub was stored under a .pdf name with a PDF content type and downloaded corrupted.
 let fileType: 'PDF' | 'ZIP' | 'DOC' | 'PPT' | 'XLS' | 'TXT' | 'IMG' | null = null;
 if (fileNameLower.endsWith('.pdf')) fileType = 'PDF';
 else if (fileNameLower.endsWith('.zip')) fileType = 'ZIP';
 else if (fileNameLower.endsWith('.doc') || fileNameLower.endsWith('.docx')) fileType = 'DOC';
 else if (fileNameLower.endsWith('.ppt') || fileNameLower.endsWith('.pptx')) fileType = 'PPT';
 else if (fileNameLower.endsWith('.xls') || fileNameLower.endsWith('.xlsx')) fileType = 'XLS';
 else if (fileNameLower.endsWith('.txt')) fileType = 'TXT';
 else if (fileNameLower.endsWith('.png') || fileNameLower.endsWith('.jpg') || fileNameLower.endsWith('.jpeg')) fileType = 'IMG';
 if (!fileType) {
 setIsUploading(false);
 setErrorMessage('That file type is not supported. Share a PDF, Word, PowerPoint, Excel, ZIP, text file or a JPG/PNG image.');
 return;
 }

 try {
 await onUpload({
 title: title.trim(),
 courseCode: courseCode.trim().toUpperCase(),
 description: description.trim(),
 category,
 fileBlob: selectedFile?.file,
 fileSize: sizeFormatted,
 fileSizeBytes: realBytes,
 fileMimeType: selectedFile?.mimeType,
 fileType,
 });
 setTitle('');
 setCourseCode('');
 setDescription('');
 setSelectedFile(null);
 setRightsConfirmed(false);
 setErrorMessage(null);
 onClose();
 } catch (err: any) {
 setErrorMessage(err?.message || 'Failed to upload resource. Please check and try again.');
 } finally {
 setIsUploading(false);
 }
 }

 const { isDesktop } = useResponsive();

 return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <KeyboardAvoidingView accessibilityViewIsModal
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1, justifyContent: isDesktop ? 'center' : 'flex-end', alignItems: isDesktop ? 'center' : 'stretch', padding: isDesktop ? spacing.lg : 0 }}
      >
        <Animated.View
          style={[
            { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)' },
            backdropStyle,
          ]}
        />
        <Animated.View
          style={[
            {
              backgroundColor: colors.background,
              borderRadius: isDesktop ? 24 : 0,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              padding: spacing.lg,
              paddingBottom: isDesktop ? spacing.lg : Platform.OS === 'ios' ? 34 : spacing.md,
              maxHeight: isDesktop ? '88%' : '92%',
              maxWidth: isDesktop ? 580 : undefined,
              width: isDesktop ? '100%' : undefined,
            },
            sheetStyle,
          ]}
        >
          {/* Mobile Drag Handle */}
          {!isDesktop && (
            <View style={{ alignItems: 'center', marginBottom: spacing.sm }}>
              <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colors.border }} />
            </View>
          )}

          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.xs }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1, minWidth: 0 }}>
              <Ionicons name="cloud-upload" size={20} color={colors.brandPrimary} />
              <AppText variant="h2" weight="bold">
                Share Academic File
              </AppText>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10} style={{ padding: 4 }}>
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </Pressable>
          </View>
          <AppText tone="secondary" variant="caption" style={{ marginBottom: spacing.md, lineHeight: 16 }}>
            Upload reference notes, past exams, or group projects to help your classmates learn.
          </AppText>

          <ScrollView style={{ flex: 1, width: '100%' }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <AppText variant="caption" tone="secondary" style={{ marginBottom: spacing.md, lineHeight: 16 }}>
              Upload only material you may lawfully share. Do not upload active exams, leaked marking schemes or personal data.
            </AppText>
            <AppTextField label="" placeholder="Resource Title / Subject" value={title} onChangeText={setTitle} />
            <AppTextField label="" placeholder="Course Code (e.g. CSC 301)" value={courseCode} onChangeText={setCourseCode} />
            <AppTextField label="" placeholder="Short Description" value={description} onChangeText={setDescription} multiline />

            {/* Document Attachment Picker Button */}
            <Pressable
              onPress={handlePickFile}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: spacing.md,
                borderRadius: radius.md,
                borderWidth: 1,
                borderStyle: 'dashed',
                borderColor: selectedFile ? colors.brandPrimary : colors.border,
                backgroundColor: selectedFile ? colors.pastelPrimaryBg : colors.surface,
                marginBottom: spacing.md,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1 }}>
                <Ionicons
                  name={selectedFile ? 'document-text' : 'attach-outline'}
                  size={20}
                  color={selectedFile ? colors.brandPrimary : colors.textSecondary}
                />
                <View style={{ flex: 1 }}>
                  <AppText weight="semiBold" variant="bodySmall">
                    {selectedFile ? selectedFile.name : 'Attach Document (PDF, ZIP)'}
                  </AppText>
                  {selectedFile?.size ? (
                    <AppText variant="caption" tone="secondary">
                      {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB
                    </AppText>
                  ) : null}
                </View>
              </View>
              <AppText variant="caption" weight="bold" tone="brand">
                {selectedFile ? 'Change' : 'Browse'}
              </AppText>
            </Pressable>

            <AppText weight="bold" variant="bodySmall" style={{ marginBottom: spacing.sm }}>
              Resource Category:
            </AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.lg }}>
              {CATEGORIES.map((cat) => {
                const selected = category === cat;
                return (
                  <Pressable
                    key={cat}
                    onPress={() => setCategory(cat)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    aria-checked={selected}
                    accessibilityLabel={cat}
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
                      {cat}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            {/* Rights warranty: what makes the upload lawful, and what the takedown route is. */}
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: rightsConfirmed }}
              aria-checked={rightsConfirmed}
              onPress={() => {
                setRightsConfirmed((v) => !v);
                if (errorMessage) setErrorMessage(null);
              }}
              style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start', marginBottom: spacing.md }}
            >
              <Ionicons
                name={rightsConfirmed ? 'checkbox' : 'square-outline'}
                size={22}
                color={rightsConfirmed ? colors.brandPrimary : colors.textSecondary}
              />
              <View style={{ flex: 1 }}>
                <AppText variant="caption" style={{ lineHeight: 17 }}>
                  I created this material, or I have permission to share it (for example, the lecturer allows it or it is
                  openly licensed). I understand it will be removed if the rights holder asks.
                </AppText>
                <Pressable
                  accessibilityRole="link"
                  onPress={() => {
                    onClose();
                    router.push('/copyright' as any);
                  }}
                  hitSlop={6}
                >
                  <AppText variant="caption" tone="brand" weight="semiBold" style={{ marginTop: 2 }}>
                    Copyright & Takedown Policy
                  </AppText>
                </Pressable>
              </View>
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
            <AppButton label="Cancel" variant="ghost" onPress={onClose} disabled={isUploading} />
            <AppButton
              label={isUploading ? 'Uploading...' : 'Upload File'}
              onPress={handleUpload}
              loading={isUploading}
            />
          </View>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
 );
}
