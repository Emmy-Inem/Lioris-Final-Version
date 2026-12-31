import React, { useEffect, useState } from'react';
import { AdminSectionTabs } from '@/components/admin/AdminSectionTabs';
import { useAdminBadges } from '@/components/admin/useAdminBadges';
import { ActivityIndicator, Alert, Image, Modal, Pressable, ScrollView, View } from'react-native';
import { useQuery, useQueryClient } from'@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ScreenContainer } from'@/components/ScreenContainer';
import { AppHeader } from'@/components/AppHeader';
import { AppText } from'@/components/AppText';
import { AppTextField } from'@/components/AppTextField';
import { SolidCard } from'@/components/SolidCard';
import { AppButton } from'@/components/AppButton';
import { Badge } from'@/components/Badge';
import { Avatar } from'@/components/Avatar';
import { EmptyState } from'@/components/EmptyState';
import { ErrorStateView } from '@/components/ErrorStateView';
import { queryErrorMode } from '@/utils/queryError';
import { QueueItemSkeletonList } from '@/components/Skeleton';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { useAuth } from '@/auth/AuthContext';
import {
  getVerificationDocumentUrl,
  listVerificationRequests,
  respondToVerificationRequest,
  VerificationDocument,
  VerificationRequest,
} from '@/api/verification';
import { haptics } from '@/utils/haptics';
import { openExternalUrl } from '@/utils/openExternalUrl';

const REJECTION_REASONS = [
  'Document photo is blurry / unreadable',
  'Student ID number does not match university database',
  'Expired student identity card',
  'Name does not match academic registrar records',
  'Invalid document type submitted',
];

type DocumentState =
  | { status: 'loading' }
  | { status: 'ready'; document: VerificationDocument }
  | { status: 'missing' }
  | { status: 'error'; message: string };

/**
 * Loads and displays the applicant's actual uploaded evidence.
 *
 * Before this existed the reviewer saw a *mocked-up* ID card drawn from the applicant's name and
 * an avatar placeholder - it looked like a scanned document but contained no uploaded data at
 * all, so every approval was effectively blind.
 *
 * The `verifications` bucket is private (it holds government ID photos), so the image is fetched
 * through a five-minute signed URL minted on open. No public URL is ever constructed.
 */
function VerificationDocumentPanel({
  request,
  onExpand,
}: {
  request: VerificationRequest;
  onExpand: (document: VerificationDocument) => void;
}) {
  const { colors, spacing, radius } = useTheme();
  const [state, setState] = useState<DocumentState>({ status: 'loading' });
  const [imageFailed, setImageFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    setImageFailed(false);

    getVerificationDocumentUrl(request)
      .then((document) => {
        if (cancelled) return;
        setState(document ? { status: 'ready', document } : { status: 'missing' });
      })
      .catch((err: any) => {
        if (cancelled) return;
        setState({
          status: 'error',
          message: err?.message || 'This document could not be loaded.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [request.id, request.documentStoragePath, request.documentPhotoUri, reloadToken]);

  const frameStyle = {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    backgroundColor: colors.divider,
    overflow: 'hidden' as const,
  };

  if (state.status === 'loading') {
    return (
      <View style={[frameStyle, { paddingVertical: spacing.xl, alignItems: 'center', gap: spacing.sm }]}>
        <ActivityIndicator size="large" color={colors.brandPrimary} />
        <AppText tone="secondary" variant="caption">Loading the uploaded document...</AppText>
      </View>
    );
  }

  if (state.status === 'missing') {
    return (
      <View style={[frameStyle, { padding: spacing.lg, alignItems: 'center', gap: spacing.xs }]}>
        <Ionicons name="document-outline" size={36} color={colors.textSecondary} />
        <AppText weight="bold" variant="bodySmall" style={{ textAlign: 'center' }}>
          No document was uploaded
        </AppText>
        <AppText tone="secondary" variant="caption" style={{ textAlign: 'center' }}>
          This application has no file attached, so there is nothing to check against. Reject it and
          ask the applicant to re-apply with a photo of their ID.
        </AppText>
      </View>
    );
  }

  if (state.status === 'error') {
    return (
      <View style={[frameStyle, { padding: spacing.lg, alignItems: 'center', gap: spacing.sm }]}>
        <Ionicons name="alert-circle-outline" size={36} color={colors.critical} />
        <AppText weight="bold" variant="bodySmall" style={{ textAlign: 'center' }}>
          The document could not be loaded
        </AppText>
        <AppText tone="secondary" variant="caption" style={{ textAlign: 'center' }}>
          {state.message}
        </AppText>
        <AppButton label="Try again" variant="secondary" size="sm" onPress={() => setReloadToken((t) => t + 1)} />
      </View>
    );
  }

  const { document } = state;

  if (document.kind === 'image' && !imageFailed) {
    return (
      <View style={{ gap: spacing.xs }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open the document full screen"
          onPress={() => onExpand(document)}
          style={[frameStyle, { minHeight: 240 }]}
        >
          <Image
            source={{ uri: document.signedUrl }}
            accessibilityLabel="Submitted verification document"
            style={{ width: '100%', height: 260 }}
            resizeMode="contain"
            onError={() => setImageFailed(true)}
          />
          <View
            style={{
              position: 'absolute',
              right: 8,
              bottom: 8,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              paddingHorizontal: 10,
              minHeight: 32,
              borderRadius: radius.pill,
              backgroundColor: 'rgba(0,0,0,0.6)',
            }}
          >
            <Ionicons name="expand" size={13} color="#FFFFFF" />
            <AppText variant="caption" weight="bold" style={{ color: '#FFFFFF', fontSize: 11 }}>
              Tap to zoom
            </AppText>
          </View>
        </Pressable>
        <AppText tone="secondary" variant="caption">
          Uploaded evidence, loaded over a 5-minute private link. Do not share this screen.
        </AppText>
      </View>
    );
  }

  // PDFs, unknown types, and images the <Image> element refused to decode.
  return (
    <View style={[frameStyle, { padding: spacing.lg, alignItems: 'center', gap: spacing.sm }]}>
      <Ionicons name="document-text-outline" size={36} color={colors.textSecondary} />
      <AppText weight="bold" variant="bodySmall" style={{ textAlign: 'center' }}>
        {document.kind === 'pdf' ? 'This document is a PDF' : 'This document cannot be previewed inline'}
      </AppText>
      <AppText tone="secondary" variant="caption" style={{ textAlign: 'center' }}>
        Open it in a new tab to review it. The link expires in {Math.round(document.expiresIn / 60)} minutes.
      </AppText>
      <AppButton
        label="Open document"
        size="sm"
        onPress={() => {
          void openExternalUrl(document.signedUrl);
        }}
      />
    </View>
  );
}

export default function VerificationRequestsScreen() {
  const adminBadges = useAdminBadges();
  const { colors, spacing, radius } = useTheme();
  const { isDesktop } = useResponsive();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const campusFilter = user?.isCampusAdmin && user?.campusCode ? user.campusCode : undefined;
  const { data: requests, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['verification-requests', campusFilter],
    queryFn: () => listVerificationRequests(campusFilter),
  });
  // A failed load is not an empty queue: with nothing cached the error replaces the list (and its "0 Pending" / "All applications reviewed").
  const errorMode = queryErrorMode({ isError, data: requests });

  const [inspectDocRequest, setInspectDocRequest] = useState<VerificationRequest | null>(null);
  const [fullScreenDocument, setFullScreenDocument] = useState<VerificationDocument | null>(null);
  const [rejectModalRequest, setRejectModalRequest] = useState<VerificationRequest | null>(null);
  const [selectedRejectReason, setSelectedRejectReason] = useState(REJECTION_REASONS[0]);
  const [customRejectNote, setCustomRejectNote] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);

  // Bulk selection state - lets an admin approve/reject many pending
  // requests at once instead of one card at a time.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkRejectModalOpen, setBulkRejectModalOpen] = useState(false);
  const [bulkProcessing, setBulkProcessing] = useState(false);

  function toggleSelected(id: string) {
    haptics.light();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  function invalidateVerificationQueries() {
    queryClient.invalidateQueries({ queryKey: ['verification-requests'] });
    queryClient.invalidateQueries({ queryKey: ['verifications', 'pending'] });
    queryClient.invalidateQueries({ queryKey: ['profile'] });
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  }

  // Core mutation logic shared by both the single-item and bulk approve
  // flows - throws on failure so callers can decide how to surface it
  // (an Alert for a single item, a tallied summary for a bulk run).
  async function approveRequestCore(req: VerificationRequest) {
    // respondToVerificationRequest already writes the audit log entry and the applicant
    // notification (see src/api/verification.ts) - doing it again here used to double-write
    // both with slightly different copy on every approval. grantVerification() only mutated a
    // stale in-memory Map (src/api/profile.ts) and touched nothing in the database, so it is
    // dropped rather than carried along as dead weight.
    await respondToVerificationRequest(req.id, 'approved');
  }

  // Core mutation logic shared by both the single-item and bulk reject
  // flows.
  async function rejectRequestCore(req: VerificationRequest, finalReason: string) {
    // Same as above: respondToVerificationRequest already records the audit entry and
    // notifies the applicant, and already persists the reason into review_notes.
    // markVerificationRejected() was the same kind of dead in-memory no-op as grantVerification().
    await respondToVerificationRequest(req.id, 'rejected', { reason: finalReason });
  }

  async function handleApprove(req: VerificationRequest) {
    haptics.medium();
    setProcessingId(req.id);
    try {
      await approveRequestCore(req);
      invalidateVerificationQueries();
      Alert.alert('Verification Granted', `${req.applicantName}'s verified identity badge has been activated.`);
    } catch (err: any) {
      // Without this the rejection was unhandled: the spinner cleared and
      // the row stayed put, so the admin couldn't tell an approval had
      // failed from one that simply hadn't refreshed yet.
      haptics.error();
      Alert.alert(
        'Could not approve request',
        err?.message || `${req.applicantName}'s verification could not be approved. Please try again.`,
      );
    } finally {
      setProcessingId(null);
    }
  }

  async function handleConfirmReject() {
    if (!rejectModalRequest) return;
    haptics.medium();
    const req = rejectModalRequest;
    const finalReason = customRejectNote.trim() ? `${selectedRejectReason}: ${customRejectNote.trim()}` : selectedRejectReason;

    try {
      await rejectRequestCore(req, finalReason);
      invalidateVerificationQueries();

      setRejectModalRequest(null);
      setCustomRejectNote('');
      Alert.alert('Request Rejected', `Rejection notice dispatched to ${req.applicantName}.`);
    } catch (err: any) {
      // `catch {}` here meant a failed rejection did nothing at all - the
      // modal stayed open with no error, so "Confirm" read as a dead button.
      haptics.error();
      Alert.alert(
        'Could not reject request',
        err?.message || `${req.applicantName}'s verification could not be rejected. Please try again.`,
      );
    }
  }

  function getSelectedRequests(): VerificationRequest[] {
    return (requests ?? []).filter((r) => selectedIds.has(r.id));
  }

  async function handleBulkApprove() {
    const targets = getSelectedRequests();
    if (targets.length === 0 || bulkProcessing) return;
    haptics.medium();
    setBulkProcessing(true);

    let succeeded = 0;
    let failed = 0;
    // Sequential (not Promise.all) so we don't hammer Supabase with a
    // burst of concurrent writes, and so a failure on one item doesn't
    // obscure whether the others made it through.
    for (const req of targets) {
      try {
        await approveRequestCore(req);
        succeeded += 1;
      } catch {
        failed += 1;
      }
    }

    invalidateVerificationQueries();
    setBulkProcessing(false);
    clearSelection();

    if (failed > 0) haptics.error();
    else haptics.success();

    Alert.alert(
      'Bulk Approve Complete',
      failed > 0 ? `${succeeded} approved, ${failed} failed. Retry the failed ones individually.` : `${succeeded} verification request${succeeded === 1 ? '' : 's'} approved.`,
    );
  }

  async function handleConfirmBulkReject() {
    const targets = getSelectedRequests();
    if (targets.length === 0 || bulkProcessing) return;
    haptics.medium();
    const finalReason = customRejectNote.trim() ? `${selectedRejectReason}: ${customRejectNote.trim()}` : selectedRejectReason;
    setBulkProcessing(true);

    let succeeded = 0;
    let failed = 0;
    for (const req of targets) {
      try {
        await rejectRequestCore(req, finalReason);
        succeeded += 1;
      } catch {
        failed += 1;
      }
    }

    invalidateVerificationQueries();
    setBulkProcessing(false);
    setBulkRejectModalOpen(false);
    setCustomRejectNote('');
    clearSelection();

    if (failed > 0) haptics.error();
    else haptics.success();

    Alert.alert(
      'Bulk Reject Complete',
      failed > 0 ? `${succeeded} rejected, ${failed} failed. Retry the failed ones individually.` : `${succeeded} verification request${succeeded === 1 ? '' : 's'} rejected.`,
    );
  }

  return (
    <ScreenContainer glow={false}>
      {!isDesktop && <AppHeader />}
      <View style={{ paddingTop: isDesktop ? 4 : 8 }}>
        <AdminSectionTabs group="people" badges={{ verification: adminBadges.verification, support: adminBadges.support }} />
      </View>
      <ScrollView style={{ flex: 1, width: '100%', minHeight: 0 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        contentContainerStyle={{ paddingBottom: isDesktop ? 60 : 150 }}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', rowGap: spacing.sm, paddingTop: isDesktop ? spacing.xs : spacing.md, marginBottom: spacing.xs, gap: spacing.sm }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText variant={isDesktop ? 'h1' : 'h3'} weight="bold">
              Verify Credentials
            </AppText>
            <AppText tone="secondary" variant="caption">Review student ID records & verification</AppText>
          </View>
          <View style={{ flexShrink: 0 }}>
            {requests ? <Badge label={`${requests.length} Pending`} tone="neutral" /> : null}
          </View>
        </View>

        <View style={{ height: spacing.md }} />

        {/* Bulk Action Bar - only appears once the admin has checked at least one request */}
        {selectedIds.size > 0 && (
          <SolidCard radius={16} style={{ marginBottom: spacing.md, borderWidth: 1, borderColor: colors.brandPrimary, backgroundColor: colors.pastelPrimaryBg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
              <View style={{ flex: 1, minWidth: 120 }}>
                <AppText weight="bold" variant="bodySmall">{selectedIds.size} selected</AppText>
              </View>
              <View style={{ flexShrink: 0 }}>
                <AppButton label="Clear" variant="ghost" size="sm" onPress={clearSelection} disabled={bulkProcessing} />
              </View>
              <View style={{ flexShrink: 0, minWidth: 110 }}>
                <AppButton label="Bulk Reject" variant="secondary" size="sm" loading={bulkProcessing} onPress={() => setBulkRejectModalOpen(true)} />
              </View>
              <View style={{ flexShrink: 0, minWidth: 130 }}>
                <AppButton label="Bulk Approve" size="sm" loading={bulkProcessing} onPress={handleBulkApprove} />
              </View>
            </View>
          </SolidCard>
        )}

        {errorMode === 'inline' && (
          <ErrorStateView
            compact
            subject="verification requests"
            title="Couldn't refresh verification requests"
            error={error}
            onRetry={refetch}
            style={{ marginBottom: spacing.sm }}
          />
        )}

        {isLoading ? (
          <QueueItemSkeletonList count={4} />
        ) : errorMode === 'blocking' ? (
          <ErrorStateView subject="verification requests" error={error} onRetry={refetch} />
        ) : (
          <View style={isDesktop ? { flexDirection: 'row', flexWrap: 'wrap', gap: 16 } : undefined}>
          {requests?.map((req) => (
            <View key={req.id} style={isDesktop ? { flexGrow: 1, flexBasis: 0, minWidth: 320, maxWidth: 580 } : undefined}>
              <SolidCard radius={20} style={{ marginBottom: spacing.md }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: spacing.xs, gap: spacing.sm }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1, minWidth: 0 }}>
                    <Pressable
                      onPress={() => toggleSelected(req.id)}
                      hitSlop={8}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: selectedIds.has(req.id) }}
                      aria-checked={selectedIds.has(req.id)}
                      accessibilityLabel={`Select ${req.applicantName}`}
                      style={{ flexShrink: 0 }}
                    >
                      <Ionicons
                        name={selectedIds.has(req.id) ? 'checkbox' : 'square-outline'}
                        size={22}
                        color={selectedIds.has(req.id) ? colors.brandPrimary : colors.textSecondary}
                      />
                    </Pressable>
                    <View style={{ flexShrink: 0 }}>
                      <Avatar name={req.applicantName} size={42} role="student" />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <AppText weight="bold" variant="bodySmall">
                        {req.applicantName}
                      </AppText>
                      <AppText tone="secondary" variant="caption">
                        Institution: {req.institutionClaimed}
                      </AppText>
                    </View>
                  </View>
                  <View style={{ flexShrink: 0 }}>
                    <Badge label={req.documentType.toUpperCase()} tone="accent" />
                  </View>
                </View>

                {/* Document Reference Box */}
                <View style={{ backgroundColor: colors.divider, padding: spacing.md, borderRadius: 14, marginVertical: spacing.sm, borderWidth: 1, borderColor: colors.border, gap: 4 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
                    <AppText variant="caption" tone="secondary">Student ID / Certificate Ref</AppText>
                    <AppText variant="caption" weight="bold" style={{ flexShrink: 1, textAlign: 'right' }}>
                      {req.documentReference || 'Not provided'}
                    </AppText>
                  </View>
                  {/* Surfaced up-front so an admin can see, without opening anything, whether there
                      is any evidence at all to review. */}
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
                    <AppText variant="caption" tone="secondary">Uploaded evidence</AppText>
                    <AppText
                      variant="caption"
                      weight="bold"
                      style={{ flexShrink: 1, textAlign: 'right', color: req.documentStoragePath ? colors.success : colors.critical }}
                    >
                      {req.documentStoragePath ? 'Document attached' : 'No document uploaded'}
                    </AppText>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
                    <AppText variant="caption" tone="secondary">Status</AppText>
                    <AppText variant="caption" weight="bold" style={{ flexShrink: 1, textAlign: 'right' }}>
                      Awaiting Admin Verification
                    </AppText>
                  </View>
                </View>

                <View style={{ flexDirection: 'row', gap: 6, marginTop: spacing.xs, flexWrap: 'wrap' }}>
                  <View style={{ flex: 1, minWidth: 110 }}>
                    <AppButton
                      label="View document"
                      variant="ghost"
                      size="sm"
                      onPress={() => setInspectDocRequest(req)}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 100 }}>
                    <AppButton
                      label="Approve"
                      size="sm"
                      loading={processingId === req.id}
                      onPress={() => handleApprove(req)}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 100 }}>
                    <AppButton
                      label="Reject"
                      variant="secondary"
                      size="sm"
                      onPress={() => setRejectModalRequest(req)}
                    />
                  </View>
                </View>
              </SolidCard>
            </View>
          ))}
        </View>
        )}

        {!isLoading && errorMode !== 'blocking' && (requests?.length ?? 0) === 0 ? (
          <EmptyState title="All applications reviewed" description="There are no pending identity verification requests right now." />
        ) : null}
      </ScrollView>

      {/* Inspect Document Modal - shows the applicant's ACTUAL uploaded evidence */}
      <Modal visible={!!inspectDocRequest} transparent animationType="fade" onRequestClose={() => setInspectDocRequest(null)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', alignItems: 'center', padding: spacing.md }}>
          {inspectDocRequest && (
            <SolidCard radius={24} style={{ width: '100%', maxWidth: 440, maxHeight: '92%', overflow: 'hidden' }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: spacing.md, gap: spacing.sm, flexShrink: 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flex: 1, minWidth: 0 }}>
                  <View style={{ flexShrink: 0 }}>
                    <Ionicons name="document-text" size={20} color={colors.brandPrimary} />
                  </View>
                  <AppText variant={isDesktop ? 'h2' : 'h3'} weight="bold" style={{ flexShrink: 1 }}>
                    Credential Verification
                  </AppText>
                </View>
                <Pressable
                  onPress={() => setInspectDocRequest(null)}
                  hitSlop={12}
                  accessibilityRole="button"
                  accessibilityLabel="Close"
                  style={{ flexShrink: 0, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Ionicons name="close" size={22} color={colors.textSecondary} />
                </Pressable>
              </View>

              <ScrollView
                style={{ flexGrow: 0, flexShrink: 1, minHeight: 0, width: '100%' }}
                contentContainerStyle={{ gap: spacing.md, paddingBottom: spacing.sm }}
                showsVerticalScrollIndicator={false}
              >
                {/* What the applicant claimed */}
                <View style={{ backgroundColor: colors.divider, borderRadius: 14, padding: spacing.md, gap: 6 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
                    <AppText variant="caption" tone="secondary">Applicant</AppText>
                    <AppText variant="caption" weight="bold" style={{ flexShrink: 1, textAlign: 'right' }}>
                      {inspectDocRequest.applicantName}
                    </AppText>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
                    <AppText variant="caption" tone="secondary">Institution claimed</AppText>
                    <AppText variant="caption" weight="bold" style={{ flexShrink: 1, textAlign: 'right' }}>
                      {inspectDocRequest.institutionClaimed}
                    </AppText>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
                    <AppText variant="caption" tone="secondary">Document type</AppText>
                    <AppText variant="caption" weight="bold" style={{ flexShrink: 1, textAlign: 'right' }}>
                      {inspectDocRequest.documentType}
                    </AppText>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
                    <AppText variant="caption" tone="secondary">Reference given</AppText>
                    <AppText variant="caption" weight="bold" style={{ flexShrink: 1, textAlign: 'right' }}>
                      {inspectDocRequest.documentReference || 'Not provided'}
                    </AppText>
                  </View>
                </View>

                {/* The real uploaded file */}
                <View style={{ gap: spacing.xs }}>
                  <AppText variant="caption" weight="bold" tone="secondary">
                    UPLOADED DOCUMENT
                  </AppText>
                  <VerificationDocumentPanel request={inspectDocRequest} onExpand={setFullScreenDocument} />
                </View>
              </ScrollView>

              <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md, flexWrap: 'wrap', flexShrink: 0 }}>
                <View style={{ flex: 1, minWidth: 130 }}>
                  <AppButton
                    label="Reject"
                    variant="secondary"
                    onPress={() => {
                      const req = inspectDocRequest;
                      setInspectDocRequest(null);
                      setRejectModalRequest(req);
                    }}
                    fullWidth
                  />
                </View>
                <View style={{ flex: 1, minWidth: 130 }}>
                  <AppButton
                    label="Grant Verified Status"
                    onPress={() => {
                      const req = inspectDocRequest;
                      setInspectDocRequest(null);
                      handleApprove(req);
                    }}
                    fullWidth
                  />
                </View>
              </View>
            </SolidCard>
          )}
        </View>
      </Modal>

      {/* Full-screen document viewer */}
      <Modal
        visible={!!fullScreenDocument}
        animationType="fade"
        onRequestClose={() => setFullScreenDocument(null)}
      >
        <View style={{ flex: 1, backgroundColor: '#000000' }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: spacing.md,
              paddingTop: spacing.xl,
              paddingBottom: spacing.sm,
              gap: spacing.sm,
            }}
          >
            <AppText weight="bold" style={{ color: '#FFFFFF', flexShrink: 1 }}>
              Uploaded verification document
            </AppText>
            <Pressable
              onPress={() => setFullScreenDocument(null)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Close full screen document"
              style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="close" size={26} color="#FFFFFF" />
            </Pressable>
          </View>
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}
            maximumZoomScale={4}
            minimumZoomScale={1}
            centerContent
          >
            {fullScreenDocument && (
              <Image
                source={{ uri: fullScreenDocument.signedUrl }}
                accessibilityLabel="Submitted verification document, full size"
                style={{ width: '100%', height: 560 }}
                resizeMode="contain"
              />
            )}
          </ScrollView>
        </View>
      </Modal>

 {/* Rejection Reason Modal */}
 <Modal visible={!!rejectModalRequest} transparent animationType="slide"onRequestClose={() => setRejectModalRequest(null)}>
 <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' }}>
 <Pressable style={{ flex: 1 }} onPress={() => setRejectModalRequest(null)} />
 <View style={{ backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: spacing.lg }}>
 <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm, gap: spacing.sm }}>
 <View style={{ flex: 1, minWidth: 0 }}>
 <AppText variant={isDesktop ? 'h2' : 'h3'} weight="bold" style={{ flexShrink: 1 }}>
 Decline Verification Submission
 </AppText>
 </View>
 <Pressable onPress={() => setRejectModalRequest(null)} hitSlop={8} style={{ flexShrink: 0 }}>
 <Ionicons name="close"size={22} color={colors.textSecondary} />
 </Pressable>
 </View>

 <AppText tone="secondary"variant="bodySmall"style={{ marginBottom: spacing.md }}>
 Select an official rejection reason to inform {rejectModalRequest?.applicantName}:
 </AppText>

 {REJECTION_REASONS.map((reason) => {
 const isSelected = selectedRejectReason === reason;
 return (
 <Pressable
 key={reason}
 onPress={() => setSelectedRejectReason(reason)}
 style={{
 flexDirection: 'row',
 alignItems: 'center',
 gap: spacing.sm,
 paddingVertical: 10,
 paddingHorizontal: spacing.md,
 borderRadius: radius.md,
 backgroundColor: isSelected ? colors.pastelPrimaryBg : colors.surface,
 borderWidth: 1,
 borderColor: isSelected ? colors.brandPrimary : colors.border,
 marginBottom: spacing.xs,
 }}
 >
 <Ionicons
 name={isSelected ? 'radio-button-on' : 'radio-button-off'}
 size={16}
 color={isSelected ? colors.brandPrimary : colors.textSecondary}
 />
 <AppText variant="bodySmall"weight={isSelected ? 'bold' : 'regular'} tone={isSelected ? 'brand' : 'primary'} style={{ flex: 1 }}>
 {reason}
 </AppText>
 </Pressable>
 );
 })}

 <AppTextField
 label="Additional Guidance Note (Optional)"placeholder="e.g. Please take a clear photo showing your ID number and expiration year."value={customRejectNote}
 onChangeText={setCustomRejectNote}
 />

 <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
 <View style={{ flex: 1 }}>
 <AppButton label="Cancel"variant="ghost"onPress={() => setRejectModalRequest(null)} fullWidth />
 </View>
 <View style={{ flex: 2 }}>
 <AppButton label="Confirm Rejection & Notify"variant="secondary"onPress={handleConfirmReject} fullWidth />
 </View>
 </View>
 </View>
 </View>
 </Modal>

      {/* Bulk Rejection Reason Modal - same reason picker, applied to every selected request */}
      <Modal visible={bulkRejectModalOpen} transparent animationType="slide" onRequestClose={() => setBulkRejectModalOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' }}>
          <Pressable style={{ flex: 1 }} onPress={() => setBulkRejectModalOpen(false)} />
          <View style={{ backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: spacing.lg }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm, gap: spacing.sm }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText variant={isDesktop ? 'h2' : 'h3'} weight="bold" style={{ flexShrink: 1 }}>
                  Decline {selectedIds.size} Verification Submission{selectedIds.size === 1 ? '' : 's'}
                </AppText>
              </View>
              <Pressable onPress={() => setBulkRejectModalOpen(false)} hitSlop={8} style={{ flexShrink: 0 }}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>

            <AppText tone="secondary" variant="bodySmall" style={{ marginBottom: spacing.md }}>
              Select an official rejection reason to send to all {selectedIds.size} selected applicant{selectedIds.size === 1 ? '' : 's'}:
            </AppText>

            {REJECTION_REASONS.map((reason) => {
              const isSelected = selectedRejectReason === reason;
              return (
                <Pressable
                  key={reason}
                  onPress={() => setSelectedRejectReason(reason)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.sm,
                    paddingVertical: 10,
                    paddingHorizontal: spacing.md,
                    borderRadius: radius.md,
                    backgroundColor: isSelected ? colors.pastelPrimaryBg : colors.surface,
                    borderWidth: 1,
                    borderColor: isSelected ? colors.brandPrimary : colors.border,
                    marginBottom: spacing.xs,
                  }}
                >
                  <Ionicons
                    name={isSelected ? 'radio-button-on' : 'radio-button-off'}
                    size={16}
                    color={isSelected ? colors.brandPrimary : colors.textSecondary}
                  />
                  <AppText variant="bodySmall" weight={isSelected ? 'bold' : 'regular'} tone={isSelected ? 'brand' : 'primary'} style={{ flex: 1 }}>
                    {reason}
                  </AppText>
                </Pressable>
              );
            })}

            <AppTextField
              label="Additional Guidance Note (Optional)"
              placeholder="e.g. Please take a clear photo showing your ID number and expiration year."
              value={customRejectNote}
              onChangeText={setCustomRejectNote}
            />

            <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
              <View style={{ flex: 1 }}>
                <AppButton label="Cancel" variant="ghost" onPress={() => setBulkRejectModalOpen(false)} disabled={bulkProcessing} fullWidth />
              </View>
              <View style={{ flex: 2 }}>
                <AppButton label="Confirm Bulk Rejection & Notify" variant="secondary" loading={bulkProcessing} onPress={handleConfirmBulkReject} fullWidth />
              </View>
            </View>
          </View>
        </View>
      </Modal>
 </ScreenContainer>
 );
}
