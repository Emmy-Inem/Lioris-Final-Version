import React, { useState, useEffect, useMemo } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { router, useSegments } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { UserTypeBadge } from './UserTypeBadge';
import { VerifiedBadge } from './VerifiedBadge';
import { AmbassadorBadge } from './AmbassadorBadge';
import { SolidCard } from './SolidCard';
import { AppButton } from './AppButton';
import { AppTextField } from './AppTextField';
import { ActionSheetModal } from './ActionSheetModal';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sendConnectionRequest, checkConnectionStatus, deleteConnection, blockUser } from '@/api/connections';
import { getOrCreateConversationWithUser } from '@/api/messaging';
import { getPublicProfile } from '@/api/profile';
import { submitReport } from '@/api/moderation';
import { useSignedUrl } from '@/api/signedUrls';
import { SUPABASE_URL } from '@/api/supabase';
import { UserProfile, UserRole } from '@/api/types';
import { haptics } from '@/utils/haptics';
import { getFriendlyErrorMessage } from '@/utils/errors';
import { useAuth } from '@/auth/AuthContext';

const STOCK_IMAGES: Record<string, any> = {
 campus_students_photo: require('../../assets/images/campus_students_photo.jpg'),
 campus_library_study: require('../../assets/images/campus_library_study.jpg'),
 student_rep_group: require('../../assets/images/student_rep_group.jpg'),
 event_tech_hackathon: require('../../assets/images/event_tech_hackathon.jpg'),
 hero_student_3d: require('../../assets/images/hero_student_3d.jpg'),
};

interface UserProfileModalProps {
 visible: boolean;
 onClose: () => void;
 userId?: string;
 userName?: string;
 userRole?: UserRole;
 userAvatarUrl?: string | null;
 coverImageUrl?: string | null;
 department?: string;
 institution?: string;
 isVerified?: boolean;
}

export function UserProfileModal({
 visible,
 onClose,
 userId = 'user-1',
 userName = 'Campus Member',
 userRole = 'student',
 userAvatarUrl,
 coverImageUrl,
 department = 'Computer Science & AI',
 institution = 'Campus',
 isVerified = false,
}: UserProfileModalProps) {
 const { colors, spacing, radius } = useTheme();
 const { user: currentUser } = useAuth();
 const segments = useSegments();
 const roleGroup = segments[0] ?? '(student)';

 const [connected, setConnected] = useState(false);
 const [connecting, setConnecting] = useState(false);
 const [fetchedProfile, setFetchedProfile] = useState<UserProfile | null>(null);
 const [profileLoading, setProfileLoading] = useState(false);

 // Overflow menu (Block / Report) for inspecting someone else's profile
 const [menuOpen, setMenuOpen] = useState(false);
 const [reportOpen, setReportOpen] = useState(false);
 const [reportReason, setReportReason] = useState('');
 const [submittingReport, setSubmittingReport] = useState(false);
 const [reportError, setReportError] = useState<string | null>(null);
 const queryClient = useQueryClient();

 useEffect(() => {
 if (!visible || !userId) return;
 let cancelled = false;
 setFetchedProfile(null);
 setConnected(false);
 setProfileLoading(true);
 checkConnectionStatus(userId).then((status) => {
 if (!cancelled) setConnected(status === 'accepted' || status === 'pending');
 }).catch(() => {});

 getPublicProfile(userId)
 .then((p) => {
 if (!cancelled && p) setFetchedProfile(p);
 })
 .catch(() => {})
 .finally(() => {
 if (!cancelled) setProfileLoading(false);
 });
 return () => {
 cancelled = true;
 };
 }, [visible, userId]);

 const effectiveName = fetchedProfile?.fullName || userName;
 const effectiveRole = (fetchedProfile?.userType || userRole) as UserRole;
 const effectiveAvatar = fetchedProfile?.avatarUrl || userAvatarUrl;
 const effectiveCover = fetchedProfile?.coverUrl || coverImageUrl;
 const effectiveDepartment = fetchedProfile?.department || department;
 const effectiveInstitution = fetchedProfile?.institutionName || institution;
 const effectiveBio =
 fetchedProfile?.bio ||
 (effectiveRole === 'student'
 ? 'Undergraduate student and active member of the campus academic community.'
 : effectiveRole === 'alumni'
 ? 'University alumnus, industry professional and campus advisor.'
 : 'Faculty member and campus academic advisor.');

 const effectiveInterests =
 fetchedProfile?.interests && fetchedProfile.interests.length > 0
 ? fetchedProfile.interests
 : effectiveRole === 'alumni'
 ? ['Mentorship', 'Career Growth', 'Networking']
 : effectiveRole === 'staff'
 ? ['Curriculum Advisory', 'Academic Research']
 : ['Course Studies', 'Campus Life', 'Projects'];
 const isOwnProfile = !!currentUser?.id && currentUser.id === userId;

 const stockCover = effectiveCover ? STOCK_IMAGES[effectiveCover] : null;
 const coverPathForSigning = (effectiveCover && !stockCover && !/^(https?:|data:|blob:|file:)/i.test(effectiveCover)) ? effectiveCover : null;
 const { url: signedCoverUrl } = useSignedUrl('campus-media', coverPathForSigning);
  const resolvedCoverUrl = useMemo(() => {
    if (stockCover) return stockCover;
    if (effectiveCover && /^(https?:|data:|blob:|file:)/i.test(effectiveCover)) {
      return effectiveCover;
    }
    if (signedCoverUrl) return signedCoverUrl;
    if (effectiveCover) {
      const cleanPath = effectiveCover.replace(/^\/+/, '');
      return `${SUPABASE_URL}/storage/v1/object/public/avatars/${cleanPath}`;
    }
    return null;
  }, [stockCover, effectiveCover, signedCoverUrl]);
 const coverSource = stockCover ?? (resolvedCoverUrl ? { uri: resolvedCoverUrl } : null);

 async function handleToggleConnect() {
 haptics.medium();
 if (connected) {
 setConnected(false);
 try {
 await deleteConnection(userId);
 queryClient.invalidateQueries({ queryKey: ['connections'] });
 Alert.alert('Connection Removed', `You have disconnected from ${effectiveName}.`);
 } catch (err: any) {
 setConnected(true);
 haptics.error();
 Alert.alert('Could Not Disconnect', getFriendlyErrorMessage(err, 'Could not remove this connection. Please try again.'));
 }
 return;
 }

 setConnecting(true);
 try {
 await sendConnectionRequest(userId);
 setConnected(true);
 queryClient.invalidateQueries({ queryKey: ['connections'] });
 haptics.success();
 Alert.alert('Connection Request Sent', `Invitation dispatched to ${effectiveName}. You will be notified when accepted.`);
 } catch (err: any) {
 haptics.error();
 Alert.alert('Error', getFriendlyErrorMessage(err, 'Could not send connection request.'));
 } finally {
 setConnecting(false);
 }
 }

 function confirmBlock() {
 setMenuOpen(false);
 Alert.alert(
 `Block ${effectiveName}?`,
 `You will no longer see posts, comments, or events from ${effectiveName}. This decision is saved to your account.`,
 [
 { text: 'Cancel', style: 'cancel' },
 {
 text: 'Block User',
 style: 'destructive',
 onPress: async () => {
 haptics.medium();
 try {
 await blockUser(userId, effectiveName);
 queryClient.invalidateQueries({ queryKey: ['feed'] });
 queryClient.invalidateQueries({ queryKey: ['events'] });
 queryClient.invalidateQueries({ queryKey: ['resources'] });
 queryClient.invalidateQueries({ queryKey: ['marketplace'] });
 queryClient.invalidateQueries({ queryKey: ['connections'] });
 Alert.alert('User Blocked', `Content from ${effectiveName} has been hidden from your feed.`);
 onClose();
 } catch (err: any) {
 haptics.error();
 Alert.alert('Could Not Block User', getFriendlyErrorMessage(err, 'Could not block this user. Please try again.'));
 }
 },
 },
 ],
 );
 }

 async function handleStartChat() {
 haptics.light();
 try {
 const conv = await getOrCreateConversationWithUser(userId, effectiveName, effectiveAvatar);
 onClose();
 router.push(`/${roleGroup}/messages/${conv.id}` as any);
 } catch (err: any) {
 haptics.error();
 Alert.alert('Could Not Start Chat', getFriendlyErrorMessage(err, 'Unable to open a conversation with this member right now.'));
 }
 }

 const { isDesktop } = useResponsive();
 const { isFeatureEnabled } = useFeatureFlags();
 const insets = useSafeAreaInsets();

 return (
 <Modal
 visible={visible}
 transparent
 animationType="fade"
 presentationStyle="overFullScreen"
 statusBarTranslucent
 navigationBarTranslucent
 hardwareAccelerated
 onRequestClose={onClose}
 >
 <View accessibilityViewIsModal
 style={{
 flex: 1,
 backgroundColor: 'rgba(0,0,0,0.72)',
 justifyContent: isDesktop ? 'center' : 'flex-end',
 alignItems: isDesktop ? 'center' : 'stretch',
 padding: isDesktop ? spacing.lg : 0,
 }}
 >
 <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={onClose} />
 <View
 style={{
 backgroundColor: colors.surface,
 borderRadius: isDesktop ? 28 : undefined,
 borderTopLeftRadius: 28,
 borderTopRightRadius: 28,
 borderTopWidth: 1,
 borderColor: colors.border,
 overflow: 'hidden',
 height: isDesktop ? undefined : '92%',
 maxHeight: isDesktop ? '90%' : undefined,
 maxWidth: 540,
 width: '100%',
 alignSelf: 'center',
 position: 'relative',
 }}
 >
 {/* Persistent Floating Close Button */}
 <Pressable accessibilityRole="button" accessibilityLabel="Close"
 onPress={onClose}
 hitSlop={12}
 style={{
 position: 'absolute',
 top: 14,
 right: 14,
 width: 36,
 height: 36,
 borderRadius: 18,
 backgroundColor: 'rgba(0,0,0,0.65)',
 alignItems: 'center',
 justifyContent: 'center',
 borderWidth: 1,
 borderColor: 'rgba(255,255,255,0.25)',
 zIndex: 20,
 }}
 >
 <Ionicons name="close" size={20} color="#FFFFFF" />
 </Pressable>

 {/* Overflow Menu (Block / Report) - only when inspecting someone else's profile */}
 {!isOwnProfile ? (
 <Pressable accessibilityRole="button" accessibilityLabel="More options"
 onPress={() => { haptics.light(); setMenuOpen(true); }}
 hitSlop={12}
 style={{
 position: 'absolute',
 top: 14,
 right: 58,
 width: 36,
 height: 36,
 borderRadius: 18,
 backgroundColor: 'rgba(0,0,0,0.65)',
 alignItems: 'center',
 justifyContent: 'center',
 borderWidth: 1,
 borderColor: 'rgba(255,255,255,0.25)',
 zIndex: 20,
 }}
 >
 <Ionicons name="ellipsis-horizontal" size={20} color="#FFFFFF" />
 </Pressable>
 ) : null}

 <ScrollView
 style={{ flex: 1, width: '100%' }}
 showsVerticalScrollIndicator={false}
 nestedScrollEnabled
 keyboardShouldPersistTaps="handled"
 contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 40) }}
 >
 {/* Scrollable Cover Photo Banner (Scrolls naturally with content) */}
 <View style={{ height: 160, position: 'relative', width: '100%', backgroundColor: colors.divider }}>
 {coverSource ? (
 <Image
 source={coverSource}
 alt={`${effectiveName}'s profile cover`}
 accessibilityLabel={`${effectiveName}'s profile cover`}
 style={{ width: '100%', height: '100%' }}
 contentFit="cover"
 cachePolicy="memory-disk"
 transition={Platform.OS === 'web' ? 0 : 200}
 />
 ) : (
 <View
 style={{
 width: '100%',
 height: '100%',
 backgroundColor: colors.surface,
 alignItems: 'center',
 justifyContent: 'center',
 }}
 >
 <View
 style={{
 position: 'absolute',
 top: 0,
 left: 0,
 right: 0,
 bottom: 0,
 backgroundColor: colors.brandPrimary,
 opacity: 0.12,
 }}
 />
 <Ionicons
 name="image-outline"
 size={32}
 color={colors.textSecondary}
 />
 </View>
 )}
 <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.25)' }} />
 </View>

 {/* Profile Content Body */}
 <View style={{ paddingHorizontal: spacing.lg }}>
 {/* Avatar & Action Buttons Row (Overlaps bottom of cover naturally) */}
 <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: -44, marginBottom: spacing.sm, flexWrap: 'wrap', gap: 8 }}>
 <View
 style={{
 width: 88,
 height: 88,
 borderRadius: 44,
 backgroundColor: colors.surface,
 borderWidth: 4,
 borderColor: colors.surface,
 alignItems: 'center',
 justifyContent: 'center',
 shadowColor: '#000',
 shadowOffset: { width: 0, height: 2 },
 shadowOpacity: 0.06,
 shadowRadius: 4,
 elevation: 1,
 }}
 >
 <Avatar name={effectiveName} uri={effectiveAvatar} size={80} role={effectiveRole} />
 </View>

 <View style={{ flexDirection: 'row', gap: spacing.xs, flexShrink: 0 }}>
 {isOwnProfile ? (
 <AppButton
 label="Open My Profile"
 variant="secondary"
 onPress={() => {
 onClose();
 router.push(`/${roleGroup}/profile` as any);
 }}
 size="sm"
 />
 ) : (
 <>
 {/* A connection only ever produces a "wants to connect" notification and, once accepted, a
     nudge to open a chat. With messaging switched off there is nothing left for it to lead to,
     so the button is not offered at all. */}
 {isFeatureEnabled('e2ee_messaging') && (
 <>
 <AppButton
 label={connected ? 'Connected' : 'Connect'}
 variant={connected ? 'secondary' : 'primary'}
 onPress={handleToggleConnect}
 loading={connecting}
 size="sm"
 />
 <AppButton
 label="Message"
 variant="secondary"
 onPress={handleStartChat}
 size="sm"
 />
 </>
 )}
 </>
 )}
 </View>
 </View>

 {/* User Name & Academic Role Meta */}
 <View style={{ marginBottom: spacing.md }}>
 <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
 <AppText weight="bold" style={{ fontSize: isDesktop ? 22 : 18, lineHeight: isDesktop ? 28 : 22 }}>
 {effectiveName}
 </AppText>
  {/* Verification badge: admin always gets grey badge regardless of displayed role.
       fetchedProfile.isVerified is the canonical source — it already accounts for admin role
       at the API level. Fall back to the isVerified prop while the profile is loading. */}
  {(fetchedProfile ? fetchedProfile.isVerified : isVerified) ? (
  <VerifiedBadge size={18} role={effectiveRole} name={effectiveName} />
 ) : null}
 <UserTypeBadge role={effectiveRole} />
 {fetchedProfile?.isCampusAmbassador ? (
   <AmbassadorBadge size={13} label="Ambassador" />
 ) : null}
 </View>

 {profileLoading ? (
 <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: spacing.sm }}>
 <ActivityIndicator size="small" color={colors.brandPrimary} />
 <AppText variant="caption" tone="secondary">Loading current profile details…</AppText>
 </View>
 ) : null}

 {effectiveInstitution || effectiveDepartment ? (
 <AppText tone="secondary" weight="semiBold" variant="bodySmall" style={{ marginTop: 3, fontSize: 12, lineHeight: 16 }}>
 {[effectiveInstitution, effectiveDepartment].filter(Boolean).join(' | ')}
 </AppText>
 ) : null}
 </View>

 {/* Academic Bio */}
 <SolidCard frosted radius={16} style={{ marginBottom: spacing.md }}>
 <AppText variant="caption" weight="bold" tone="secondary" style={{ letterSpacing: 0.5, marginBottom: 4 }}>
 ABOUT & ACADEMIC BIO
 </AppText>
 <AppText variant="bodySmall" tone="primary" style={{ lineHeight: 20 }}>
 {effectiveBio}
 </AppText>
 </SolidCard>

 {/* Academic Interests Tags */}
 {effectiveInterests && effectiveInterests.length > 0 ? (
 <SolidCard frosted radius={16} style={{ marginBottom: spacing.md }}>
 <AppText variant="caption" weight="bold" tone="secondary" style={{ letterSpacing: 0.5, marginBottom: spacing.xs }}>
 FOCUS AREAS & INTERESTS
 </AppText>
 <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
 {effectiveInterests.map((tag) => (
 <View
 key={tag}
 style={{
 backgroundColor: colors.divider,
 borderRadius: radius.pill,
 paddingHorizontal: 10,
 paddingVertical: 5,
 borderWidth: 1,
 borderColor: colors.border,
 }}
 >
 <AppText variant="caption" weight="semiBold" tone="secondary">
 {tag}
 </AppText>
 </View>
 ))}
 </View>
 </SolidCard>
 ) : null}
 </View>
 </ScrollView>
 </View>
 </View>

 {/* Overflow Action Sheet: Block / Report */}
 {menuOpen && (
 <ActionSheetModal visible={menuOpen} onClose={() => setMenuOpen(false)}>
 <Pressable
 onPress={() => {
 setMenuOpen(false);
 setReportOpen(true);
 }}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, minHeight: 44 }}
 >
 <Ionicons name="flag-outline" size={18} color={colors.critical} />
 <AppText style={{ color: colors.critical }} weight="medium">Report user</AppText>
 </Pressable>
 <Pressable
 onPress={confirmBlock}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, minHeight: 44 }}
 >
 <Ionicons name="ban-outline" size={18} color={colors.critical} />
 <AppText style={{ color: colors.critical }} weight="medium">Block {effectiveName}</AppText>
 </Pressable>
 </ActionSheetModal>
 )}

 {/* Report User Modal */}
 {reportOpen && (
 <Modal visible={reportOpen} transparent animationType="fade" onRequestClose={() => setReportOpen(false)}>
 <KeyboardAvoidingView accessibilityViewIsModal
 behavior={Platform.OS === 'ios' ? 'padding' : undefined}
 style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: spacing.lg, paddingBottom: Math.max(insets.bottom, 16) }}
 >
 <Pressable style={StyleSheet.absoluteFill} onPress={() => setReportOpen(false)} />
 <SolidCard style={{ width: '100%', maxWidth: 420 }}>
 <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm }}>
 <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
 <Ionicons name="shield-outline" size={20} color={colors.critical} />
 <AppText variant="h3" weight="bold" style={{ color: colors.critical }}>
 Report User
 </AppText>
 </View>
 <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setReportOpen(false)} hitSlop={8} style={{ padding: 4 }}>
 <Ionicons name="close" size={20} color={colors.textSecondary} />
 </Pressable>
 </View>
 <AppText tone="secondary" variant="bodySmall" style={{ marginBottom: spacing.md }}>
 Describe how {effectiveName} has violated the Campus Honor Code or Community Guidelines.
 </AppText>
 <AppTextField
 label="Reason for Flag"
 placeholder="e.g. Harassment, impersonation, spam..."
 value={reportReason}
 onChangeText={(text) => { setReportReason(text); if (reportError) setReportError(null); }}
 error={reportError ?? undefined}
 multiline
 numberOfLines={3}
 />
 <View style={{ flexDirection: 'row', gap: spacing.sm, justifyContent: 'flex-end', marginTop: spacing.md }}>
 <AppButton label="Cancel" variant="ghost" onPress={() => setReportOpen(false)} />
 <AppButton
 label="Submit Report"
 variant="accent"
 loading={submittingReport}
 onPress={async () => {
 if (submittingReport) return;
 if (!reportReason.trim()) {
 setReportError('Tell moderators what is wrong with this account.');
 return;
 }
 setSubmittingReport(true);
 try {
 await submitReport({
 targetType: 'user',
 targetId: userId,
 reason: reportReason.trim(),
 });
 setReportOpen(false);
 setReportReason('');
 haptics.success();
 Alert.alert('Report Dispatched', 'Campus moderators have been notified.');
 } catch (err: any) {
 haptics.error();
 Alert.alert('Report Failed', getFriendlyErrorMessage(err, 'Could not submit your report. Please try again.'));
 } finally {
 setSubmittingReport(false);
 }
 }}
 />
 </View>
 </SolidCard>
 </KeyboardAvoidingView>
 </Modal>
 )}
 </Modal>
 );
}
