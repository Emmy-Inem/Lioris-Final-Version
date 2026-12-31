import React, { useState } from'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery, useQueryClient } from'@tanstack/react-query';
import { SolidCard } from'@/components/SolidCard';
import { AppText } from'@/components/AppText';
import { AppTextField } from '@/components/AppTextField';
import { Badge } from'@/components/Badge';
import { AppButton } from'@/components/AppButton';
import { EmptyState } from'@/components/EmptyState';
import { ErrorStateView } from '@/components/ErrorStateView';
import { queryErrorMode } from '@/utils/queryError';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { listVerificationRequests, respondToVerificationRequest, getVerificationDocumentUrl } from '@/api/verification';
import { listWaitlist, respondToWaitlistEntry } from '@/api/institutions';
import { listResources, approveResource, rejectResource } from '@/api/resources';
import { resolveMediaUrl } from '@/api/signedUrls';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { Resource } from '@/api/types';
import { haptics } from '@/utils/haptics';
import { AdminReasonModal } from '@/components/admin/AdminReasonModal';

interface ApprovalsModerationTabProps {
 /** 'admin' (default) sees every campus and the platform-governance campus-node federation queue. 'staff' is scoped to their own campus and never sees federation approvals. */
 scope?: 'admin' | 'staff';
 /** Required to actually scope down when scope === 'staff'. Ignored for admin. */
 campusCode?: string;
}

export function ApprovalsModerationTab({ scope = 'admin', campusCode }: ApprovalsModerationTabProps) {
 const { colors, spacing, radius } = useTheme();
 const { isDesktop } = useResponsive();
 const insets = useSafeAreaInsets();
 const queryClient = useQueryClient();
 const isStaffScope = scope === 'staff';
 const [section, setSection] = useState<'resources' | 'credentials' | 'nodes'>('resources');
 const [actingId, setActingId] = useState<string | null>(null);
 const [previewResource, setPreviewResource] = useState<Resource | null>(null);
 const [rejectVerificationId, setRejectVerificationId] = useState<string | null>(null);
 const [rejectVerificationReason, setRejectVerificationReason] = useState('Provided document could not be verified.');

 const { data: allResourcesData, isLoading: loadingResources, isError: resourcesError, error: resourcesErrorObj, refetch: refetchResources } = useQuery({
 queryKey: ['resources', 'admin-approvals', isStaffScope ? campusCode ?? 'none' : 'all'],
 queryFn: () => listResources({ approvalStatus: 'pending', ...(isStaffScope && campusCode ? { campusCode } : {}) }),
 });

 const { data: verificationsData, isLoading: loadingVerifications, isError: verificationsError, error: verificationsErrorObj, refetch: refetchVerifications } = useQuery({
 queryKey: ['verification-requests', isStaffScope ? 'staff-desk' : 'admin-desk', isStaffScope ? campusCode ?? 'none' : 'all'],
 queryFn: () => listVerificationRequests(isStaffScope && campusCode ? campusCode : undefined),
 });

 // listVerificationRequests has no server-side campus filter, so staff scoping is applied
 // client-side against the claimed institution on each request.
 const verificationsRaw = verificationsData ?? [];
 const verifications = isStaffScope && campusCode
 ? verificationsRaw.filter((v) => (v.institutionClaimed || '').toUpperCase() === campusCode.toUpperCase())
 : verificationsRaw;

 const { data: waitlistData, isLoading: loadingWaitlist, isError: waitlistError, error: waitlistErrorObj, refetch: refetchWaitlist } = useQuery({
 queryKey: ['waitlist', 'admin-desk'],
 queryFn: listWaitlist,
 // Campus-node federation approval is platform-governance and admin-only; never fetched for staff.
 enabled: !isStaffScope,
 });

 const allResources = allResourcesData ?? [];
 const waitlist = waitlistData ?? [];
 const pendingResources = allResources.filter((r) => r.approvalStatus === 'pending');

 // A failed load is not "All ... reviewed": with nothing cached the error replaces the list and the tab counts.
 const resourcesErrorMode = queryErrorMode({ isError: resourcesError, data: allResourcesData });
 const verificationsErrorMode = queryErrorMode({ isError: verificationsError, data: verificationsData });
 const waitlistErrorMode = queryErrorMode({ isError: waitlistError, data: waitlistData });
 const countLabel = (loaded: unknown, n: number) => (loaded ? ` (${n})` : '');

 async function handleApproveResource(resource: Resource) {
 haptics.medium();
 setActingId(resource.id);
 try {
 await approveResource(resource.id);
 queryClient.invalidateQueries({ queryKey: ['resources'] });
 Alert.alert('Resource Approved & Indexed', `"${resource.title}" has been published to the student catalog.`);
 } catch (err: any) {
 Alert.alert('Approval Failed', err?.message || 'Could not approve this resource.');
 } finally {
 setActingId(null);
 }
 }

 const [rejectResourceTarget, setRejectResourceTarget] = useState<Resource | null>(null);

 function handleRejectResource(resource: Resource) {
   haptics.error();
   setRejectResourceTarget(resource);
 }

 async function submitResourceRejection(resource: Resource, reason: string) {
   haptics.error();
   setActingId(resource.id);
   try {
     await rejectResource(resource.id, reason || 'File did not meet quality standards.');
     queryClient.invalidateQueries({ queryKey: ['resources'] });
     setRejectResourceTarget(null);
     Alert.alert('Submission Declined', `"${resource.title}" has been returned to the uploader.`);
   } catch (err: any) {
     Alert.alert('Rejection Failed', err?.message || 'Could not decline this resource.');
   } finally {
     setActingId(null);
   }
 }

 async function submitVerificationDecision(id: string, status: 'approved' | 'rejected', reason?: string) {
   haptics.medium();
   setActingId(id);
   try {
     await respondToVerificationRequest(id, status, reason ? { reason } : undefined);
     queryClient.invalidateQueries({ queryKey: ['verification-requests'] });
     queryClient.invalidateQueries({ queryKey: ['verifications', 'pending'] });
     Alert.alert(
       status === 'approved' ? 'Credential Verified' : 'Application Rejected',
       `Verification request has been marked as ${status}.`,
     );
   } catch (err: any) {
     Alert.alert('Update Failed', err?.message || 'Could not update verification status.');
   } finally {
     setActingId(null);
   }
 }

 async function handleVerificationResponse(id: string, status: 'approved' | 'rejected') {
   if (status === 'rejected') {
     setRejectVerificationReason('Provided document could not be verified.');
     setRejectVerificationId(id);
     return;
   }
   await submitVerificationDecision(id, status);
 }

 async function handleNodeResponse(id: string, status: 'approved' | 'rejected') {
 haptics.medium();
 setActingId(id);
 try {
 await respondToWaitlistEntry(id, status);
 queryClient.invalidateQueries({ queryKey: ['waitlist'] });
 Alert.alert(
 status === 'approved' ? 'Campus Node Approved' : 'Request Declined',
 `Institution federation request has been ${status}.`,
 );
 } catch (err: any) {
 Alert.alert('Action Failed', err?.message || 'Could not update campus node request.');
 } finally {
 setActingId(null);
 }
 }

 return (
 <>
 {/* 3-Way Segmented Control Bar */}
 <View style={{ flexShrink: 0, marginBottom: spacing.md }}>
 <ScrollView
 horizontal
 showsHorizontalScrollIndicator={false}
 contentContainerStyle={{ gap: spacing.xs }}
 style={{ flexGrow: 0, flexShrink: 0 }}
 {...({ 'data-horizontal-scroll': 'true' } as any)}
 >
 <Pressable
 onPress={() => {
 haptics.light();
 setSection('resources');
 }}
 style={{
 paddingHorizontal: spacing.md,
 paddingVertical: 8,
 alignItems: 'center',
 borderRadius: radius.pill,
 backgroundColor: section === 'resources' ? colors.brandPrimary : colors.divider,
 }}
 >
 <AppText variant="caption"weight="bold"tone={section === 'resources' ? 'onBrand' : 'secondary'}>
 Resource Submissions{countLabel(allResourcesData, pendingResources.length)}
 </AppText>
 </Pressable>

 <Pressable
 onPress={() => {
 haptics.light();
 setSection('credentials');
 }}
 style={{
 paddingHorizontal: spacing.md,
 paddingVertical: 8,
 alignItems: 'center',
 borderRadius: radius.pill,
 backgroundColor: section === 'credentials' ? colors.brandPrimary : colors.divider,
 }}
 >
 <AppText variant="caption"weight="bold"tone={section === 'credentials' ? 'onBrand' : 'secondary'}>
 ID Verifications{countLabel(verificationsData, verifications.length)}
 </AppText>
 </Pressable>

 {!isStaffScope && (
 <Pressable
 onPress={() => {
 haptics.light();
 setSection('nodes');
 }}
 style={{
 paddingHorizontal: spacing.md,
 paddingVertical: 8,
 alignItems: 'center',
 borderRadius: radius.pill,
 backgroundColor: section === 'nodes' ? colors.brandPrimary : colors.divider,
 }}
 >
 <AppText variant="caption"weight="bold"tone={section === 'nodes' ? 'onBrand' : 'secondary'}>
 Campus Nodes{countLabel(waitlistData, waitlist.length)}
 </AppText>
 </Pressable>
 )}
 </ScrollView>
 </View>

 <ScrollView
 style={{ flex: 1, minHeight: 0, width: '100%' }}
 showsVerticalScrollIndicator={false}
 keyboardShouldPersistTaps="handled"
 contentContainerStyle={{ paddingBottom: isDesktop ? 60 : 140 }}
 >
 {/* Resource Upload Submissions Queue */}
 {section === 'resources' ? (
 <View>
 {resourcesErrorMode === 'inline' ? (
 <ErrorStateView compact subject="resource submissions" title="Couldn't refresh submissions" error={resourcesErrorObj} onRetry={refetchResources} style={{ marginBottom: spacing.sm }} />
 ) : null}
 {pendingResources.map((res) => (
 <SolidCard key={res.id} radius={18} frosted style={{ marginBottom: spacing.md, borderWidth: 1, borderColor: colors.border }}>
 <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: spacing.xs }}>
 <View style={{ flex: 1, marginRight: spacing.sm }}>
 <AppText weight="bold"variant="body">
 {res.title}
 </AppText>
 <AppText tone="secondary"variant="caption"weight="bold">
 {res.courseCode} • {res.department} • {res.category} ({res.fileSize})
 </AppText>
 </View>
 <Badge label="Pending Review"tone="warning" />
 </View>

 <AppText tone="secondary"variant="caption"style={{ marginBottom: 4 }}>
 Uploader: <AppText weight="bold">{res.authorName}</AppText> ({res.academicLevel || 'Student'}) • Format: {res.fileType || 'PDF'}
 </AppText>

 <View style={{ backgroundColor: colors.divider, padding: spacing.sm, borderRadius: radius.sm, marginVertical: spacing.xs }}>
 <AppText variant="caption"weight="bold"tone="secondary"style={{ marginBottom: 2 }}>
 SYLLABUS SUMMARY:
 </AppText>
 <AppText tone="secondary"variant="bodySmall">
 {res.description}
 </AppText>
 </View>

            <View style={{ flexDirection: 'row', gap: spacing.xs, marginTop: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <AppButton
                  label="Approve & Index"
                  variant="primary"
                  loading={actingId === res.id}
                  onPress={() => handleApproveResource(res)}
                />
              </View>
              <View style={{ flex: 1 }}>
                <AppButton
                  label="Decline"
                  variant="secondary"
                  loading={actingId === res.id}
                  onPress={() => handleRejectResource(res)}
                />
              </View>
 <Pressable accessibilityRole="button" accessibilityLabel="View"
 onPress={() => setPreviewResource(res)}
 hitSlop={8}
 style={{
 width: 40,
 height: 40,
 borderRadius: radius.md,
 backgroundColor: colors.divider,
 alignItems: 'center',
 justifyContent: 'center',
 }}
 >
 <Ionicons name="eye-outline"size={18} color={colors.textPrimary} />
 </Pressable>
 </View>
 </SolidCard>
 ))}

 {!loadingResources && resourcesErrorMode === 'blocking' ? (
 <ErrorStateView subject="resource submissions" error={resourcesErrorObj} onRetry={refetchResources} />
 ) : !loadingResources && pendingResources.length === 0 ? (
 <EmptyState title="All resource submissions reviewed"description="No pending course materials awaiting moderator indexing." />
 ) : null}
 </View>
 ) : null}

 {/* ID & Credential Verifications */}
 {section === 'credentials' ? (
 <View>
 {verificationsErrorMode === 'inline' ? (
 <ErrorStateView compact subject="verification requests" title="Couldn't refresh verification requests" error={verificationsErrorObj} onRetry={refetchVerifications} style={{ marginBottom: spacing.sm }} />
 ) : null}
 {verifications.map((v) => (
 <SolidCard key={v.id} radius={18} frosted style={{ marginBottom: spacing.md }}>
 <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: spacing.xs }}>
 <View style={{ flex: 1, marginRight: spacing.sm }}>
 <AppText weight="bold"variant="body">
 {v.applicantName}
 </AppText>
 <AppText tone="brand"variant="caption"weight="bold">
 {v.documentType} • Ref: {v.documentReference}
 </AppText>
 </View>
 <Badge label="Pending Review"tone="warning" />
 </View>

 <AppText tone="secondary"variant="bodySmall"style={{ marginBottom: spacing.sm }}>
 Claimed Institution: {v.institutionClaimed}
 </AppText>
 {v.documentPhotoUri ? (
 <View style={{ marginBottom: spacing.sm }}>
 <AppButton
 label="View Uploaded ID Document"
 variant="secondary"
 onPress={async () => {
 try {
 const doc = await getVerificationDocumentUrl(v);
 if (doc?.signedUrl) {
 await openExternalUrl(doc.signedUrl);
 } else {
 Alert.alert('Unable to Open Document', 'Could not generate a secure link to the uploaded ID document.');
 }
 } catch (err: any) {
 Alert.alert('Unable to Open Document', err?.message || 'Could not open the uploaded ID document.');
 }
 }}
 />
 </View>
 ) : null}

 <View style={{ flexDirection: 'row', gap: spacing.sm }}>
 <View style={{ flex: 1 }}>
 <AppButton
 label="Grant Verified Badge"variant="primary"loading={actingId === v.id}
 onPress={() => handleVerificationResponse(v.id, 'approved')}
 />
 </View>
 <View style={{ flex: 1 }}>
 <AppButton
 label="Decline"variant="secondary"loading={actingId === v.id}
 onPress={() => handleVerificationResponse(v.id, 'rejected')}
 />
 </View>
 </View>
 </SolidCard>
 ))}
 {!loadingVerifications && verificationsErrorMode === 'blocking' ? (
 <ErrorStateView subject="verification requests" error={verificationsErrorObj} onRetry={refetchVerifications} />
 ) : !loadingVerifications && verifications.length === 0 ? (
 <EmptyState title="All credential verifications reviewed"description="No pending student or faculty ID requests." />
 ) : null}
 </View>
 ) : null}

 {/* Campus Node Federations - platform-governance, admin-only */}
 {!isStaffScope && section === 'nodes' ? (
 <View>
 {waitlistErrorMode === 'inline' ? (
 <ErrorStateView compact subject="campus node requests" title="Couldn't refresh requests" error={waitlistErrorObj} onRetry={refetchWaitlist} style={{ marginBottom: spacing.sm }} />
 ) : null}
 {waitlist.map((w) => (
 <SolidCard key={w.id} radius={18} frosted style={{ marginBottom: spacing.md }}>
 <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: spacing.xs }}>
 <AppText weight="bold"variant="body"style={{ flex: 1 }}>
 {w.universityName}
 </AppText>
 <Badge label="Federation Request"tone="neutral" />
 </View>

 <AppText tone="secondary"variant="bodySmall"style={{ marginBottom: spacing.md }}>
 Registrar / Admin Email: {w.email}
 </AppText>

 <View style={{ flexDirection: 'row', gap: spacing.sm }}>
 <View style={{ flex: 1 }}>
 <AppButton
 label="Approve Campus Node"variant="primary"loading={actingId === w.id}
 onPress={() => handleNodeResponse(w.id, 'approved')}
 />
 </View>
 <View style={{ flex: 1 }}>
 <AppButton
 label="Decline"variant="secondary"loading={actingId === w.id}
 onPress={() => handleNodeResponse(w.id, 'rejected')}
 />
 </View>
 </View>
 </SolidCard>
 ))}
 {!loadingWaitlist && waitlistErrorMode === 'blocking' ? (
 <ErrorStateView subject="campus node requests" error={waitlistErrorObj} onRetry={refetchWaitlist} />
 ) : !loadingWaitlist && waitlist.length === 0 ? (
 <EmptyState title="No pending campus nodes"description="All university federation requests have been processed." />
 ) : null}
 </View>
 ) : null}
 </ScrollView>

 {/* Document Inspector Modal */}
  <Modal visible={!!previewResource} transparent animationType="fade" onRequestClose={() => setPreviewResource(null)}>
    <View accessibilityViewIsModal
      style={{
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.7)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: isDesktop ? spacing.xl : spacing.md,
        paddingBottom: Math.max(insets.bottom, 16),
      }}
    >
      <Pressable style={StyleSheet.absoluteFill} onPress={() => setPreviewResource(null)} />
      <View
        style={{
          backgroundColor: colors.surface,
          borderRadius: 24,
          padding: isDesktop ? spacing.xl : spacing.lg,
          maxHeight: '85%',
          width: '100%',
          maxWidth: 560,
          overflow: 'hidden',
        }}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md, flexShrink: 0 }}>
          <AppText variant="h3" weight="bold">
            Resource Submission Preview
          </AppText>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setPreviewResource(null)} hitSlop={8} style={{ padding: 4 }}>
            <Ionicons name="close" size={22} color={colors.textSecondary} />
          </Pressable>
        </View>

        {previewResource ? (
          <ScrollView style={{ flexGrow: 0, flexShrink: 1, minHeight: 0, width: '100%' }} showsVerticalScrollIndicator={false}>
            <AppText variant="body" weight="bold" style={{ marginBottom: 4 }}>
              {previewResource.title}
            </AppText>
            <AppText tone="secondary" variant="caption" weight="bold" style={{ marginBottom: spacing.md }}>
              {previewResource.courseCode} • {previewResource.department} • {previewResource.fileType} ({previewResource.fileSize})
            </AppText>

            <View style={{ backgroundColor: colors.divider, padding: spacing.md, borderRadius: radius.md, marginBottom: spacing.md }}>
              <AppText variant="caption" weight="bold" tone="secondary" style={{ marginBottom: 4 }}>
                AUTHENTICITY & METADATA:
              </AppText>
              <AppText variant="caption">Author: {previewResource.authorName}</AppText>
              <AppText variant="caption">Academic Cohort: {previewResource.academicLevel || 'Undergraduate'}</AppText>
              <AppText variant="caption">Topic: {previewResource.syllabusTopic || 'Core Syllabus'}</AppText>
            </View>

            <AppText variant="caption" weight="bold" tone="secondary" style={{ marginBottom: 4 }}>
              DESCRIPTION & SCOPE:
            </AppText>
            <AppText tone="primary" variant="bodySmall" style={{ lineHeight: 20 }}>
              {previewResource.description}
            </AppText>
          </ScrollView>
        ) : null}

        <View style={{ marginTop: spacing.md, flexShrink: 0, gap: spacing.xs }}>
          {previewResource?.fileUrl ? (
            <AppButton
              label="Open Uploaded File"
              variant="secondary"
              onPress={async () => {
                try {
                  const resolved = await resolveMediaUrl('resources', previewResource?.fileUrl);
                  if (resolved) {
                    await openExternalUrl(resolved);
                  } else {
                    Alert.alert('Unable to Open File', 'Could not generate a secure link to the uploaded resource.');
                  }
                } catch (err: any) {
                  Alert.alert('Unable to Open File', err?.message || 'Could not open the uploaded resource URL.');
                }
              }}
            />
          ) : null}
          <AppButton label="Close Preview" onPress={() => setPreviewResource(null)} />
        </View>
      </View>
    </View>
  </Modal>

  {/* Verification Rejection Reason Modal (avoids blocking browser window.prompt) */}
  <Modal
    visible={!!rejectVerificationId}
    transparent
    animationType="fade"
    onRequestClose={() => setRejectVerificationId(null)}
  >
    <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: spacing.lg }}>
      <View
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
        <AppText variant="h3" weight="bold">Reject Verification Request</AppText>
        <AppText variant="bodySmall" tone="secondary">
          Enter a brief reason so the applicant knows what to correct and resubmit.
        </AppText>
        <AppTextField
          label="Rejection Reason"
          value={rejectVerificationReason}
          onChangeText={setRejectVerificationReason}
          placeholder="e.g. Document image is blurry or name does not match."
          multiline
          numberOfLines={3}
        />
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <View style={{ flex: 1 }}>
            <AppButton label="Cancel" variant="secondary" onPress={() => setRejectVerificationId(null)} />
          </View>
          <View style={{ flex: 1 }}>
            <AppButton
              label="Reject"
              loading={!!actingId}
              disabled={rejectVerificationReason.trim().length < 5 || !!actingId}
              onPress={async () => {
                const targetId = rejectVerificationId;
                const cleanReason = rejectVerificationReason.trim();
                if (!targetId || cleanReason.length < 5) return;
                setRejectVerificationId(null);
                await submitVerificationDecision(targetId, 'rejected', cleanReason);
              }}
            />
          </View>
        </View>
      </View>
    </View>
  </Modal>
  <AdminReasonModal
    visible={!!rejectResourceTarget}
    title="Reject Resource Submission"
    description={rejectResourceTarget ? `Provide a reason for declining "${rejectResourceTarget.title}".` : undefined}
    defaultValue="File did not meet quality standards."
    confirmLabel="Decline"
    loading={!!actingId}
    onCancel={() => setRejectResourceTarget(null)}
    onConfirm={(reason) => {
      if (rejectResourceTarget) return submitResourceRejection(rejectResourceTarget, reason);
    }}
  />
 </>
 );
}
