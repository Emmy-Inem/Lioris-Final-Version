import React, { useState } from 'react';
import { Alert, Modal, Pressable, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SolidCard } from '@/components/SolidCard';
import { AppText } from '@/components/AppText';
import { AppTextField } from '@/components/AppTextField';
import { Badge } from '@/components/Badge';
import { AppButton } from '@/components/AppButton';
import { EmptyState } from '@/components/EmptyState';
import { ErrorStateView } from '@/components/ErrorStateView';
import { queryErrorMode } from '@/utils/queryError';
import { useTheme } from '@/theme/ThemeProvider';
import { MFA_REQUIRED_CODE, verifyMfaCode } from '@/api/auth';
import {
  GivingCampaign,
  getCampaignClickCount,
  listPendingGivingCampaigns,
  reviewGivingCampaign,
  updateGivingCampaignTotal,
  listGivingCampaigns,
} from '@/api/donations';
import { haptics } from '@/utils/haptics';

function formatNaira(amount: number): string {
  return `₦${amount.toLocaleString('en-NG', { maximumFractionDigits: 0 })}`;
}

function ClickCount({ campaignId }: { campaignId: string }) {
  const { data: clickCount } = useQuery({
    queryKey: ['giving-campaign-clicks', campaignId],
    queryFn: () => getCampaignClickCount(campaignId),
  });
  if (typeof clickCount !== 'number') return null;
  return (
    <AppText variant="caption" tone="secondary" style={{ marginTop: 2 }}>
      {clickCount} click{clickCount === 1 ? '' : 's'} on the giving link
    </AppText>
  );
}

function TotalEditor({
  campaign,
  onSaved,
  onRequireMfa,
}: {
  campaign: GivingCampaign;
  onSaved: () => void;
  onRequireMfa: (title: string, retry: () => Promise<void>) => void;
}) {
  const { spacing } = useTheme();
  // Start from what the organiser reported when nothing has been confirmed yet - the admin is expected
  // to verify it against the organiser's own giving platform before saving.
  const [value, setValue] = useState(String(campaign.confirmedTotal || campaign.reportedTotal));
  const [saving, setSaving] = useState(false);

  async function save() {
    const num = Number(value.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(num) || num < 0) return;
    setSaving(true);
    try {
      await updateGivingCampaignTotal(campaign.id, num);
      onSaved();
    } catch (err: any) {
      if (err?.code === MFA_REQUIRED_CODE) {
        onRequireMfa('Verify to Update Campaign Total', save);
        return;
      }
      Alert.alert('Could not update total', err?.message || 'Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs, marginTop: spacing.sm }}>
      <View style={{ flex: 1 }}>
        <AppTextField label="Confirmed Total (₦) - admin-verified" value={value} onChangeText={(t) => setValue(t.replace(/[^0-9.]/g, ''))} keyboardType="numeric" />
      </View>
      <AppButton label="Save" variant="secondary" size="sm" loading={saving} onPress={save} />
    </View>
  );
}

export function DonationsModerationTab() {
  const { colors, spacing, radius } = useTheme();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<'pending' | 'approved'>('pending');
  const [actingId, setActingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [mfaPrompt, setMfaPrompt] = useState<{ title: string; retry: () => Promise<void> } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [mfaChecking, setMfaChecking] = useState(false);
  const [rejectModal, setRejectModal] = useState<{ title: string; onSubmit: (reason: string) => Promise<void> } | null>(null);
  const [rejectReason, setRejectReason] = useState('The giving link does not look legitimate.');

  function promptForMfa(title: string, retry: () => Promise<void>) {
    setMfaCode('');
    setMfaError(null);
    setMfaPrompt({ title, retry });
  }

  async function submitMfaCode() {
    if (!mfaPrompt || mfaChecking) return;
    setMfaChecking(true);
    setMfaError(null);
    try {
      await verifyMfaCode(mfaCode);
    } catch (err: any) {
      haptics.error();
      const message: string = err?.message || 'That code was not accepted. Please try again.';
      setMfaError(
        /not set up/i.test(message)
          ? 'This action needs two-factor authentication, but it is not turned on for your account. Turn it on in Settings → Security, then try again.'
          : message,
      );
      setMfaChecking(false);
      return;
    }
    const retry = mfaPrompt.retry;
    setMfaPrompt(null);
    setMfaCode('');
    setMfaChecking(false);
    await retry();
  }

  const pendingQuery = useQuery({
    queryKey: ['giving-campaigns', 'admin-pending'],
    queryFn: listPendingGivingCampaigns,
    enabled: section === 'pending',
  });
  const approvedQuery = useQuery({
    queryKey: ['giving-campaigns', 'admin-approved'],
    queryFn: () => listGivingCampaigns(),
    enabled: section === 'approved',
  });

  const pending = pendingQuery.data ?? [];
  const { refetch: refetchPending } = pendingQuery;
  const { refetch: refetchApproved } = approvedQuery;

  function refreshAll() {
    queryClient.invalidateQueries({ queryKey: ['giving-campaigns'] });
    refetchPending();
    refetchApproved();
  }

  async function handleApprove(c: GivingCampaign) {
    haptics.medium();
    setActingId(c.id);
    try {
      await reviewGivingCampaign(c.id, 'approve');
      refreshAll();
      Alert.alert('Campaign Approved', `"${c.title}" is now visible to alumni.`);
    } catch (err: any) {
      if (err?.code === MFA_REQUIRED_CODE) {
        promptForMfa('Verify to Approve Campaign', () => handleApprove(c));
        return;
      }
      Alert.alert('Could not approve', err?.message || 'Please try again.');
    } finally {
      setActingId(null);
    }
  }

  function handleRejectConfirm(c: GivingCampaign) {
    haptics.error();
    const doReject = async (reason?: string) => {
      if (!reason || reason.trim().length < 5) {
        Alert.alert('Reason required', 'Please provide a reason of at least 5 characters.');
        return;
      }
      setActingId(c.id);
      try {
        await reviewGivingCampaign(c.id, 'reject', reason);
        refreshAll();
        Alert.alert('Campaign Rejected', 'The creator will see this was declined.');
      } catch (err: any) {
        if (err?.code === MFA_REQUIRED_CODE) {
          promptForMfa('Verify to Reject Campaign', () => doReject(reason));
          return;
        }
        Alert.alert('Could not reject', err?.message || 'Please try again.');
      } finally {
        setActingId(null);
      }
    };
    setRejectReason('The giving link does not look legitimate.');
    setRejectModal({
      title: `Reject "${c.title}"`,
      onSubmit: (reason) => doReject(reason),
    });
  }

  const activeQuery = section === 'pending' ? pendingQuery : approvedQuery;
  const list = activeQuery.data ?? [];
  const isLoading = activeQuery.isLoading;
  // A failed load is not "No pending campaigns": with nothing cached the error replaces the list.
  const errorMode = queryErrorMode({ isError: activeQuery.isError, data: activeQuery.data });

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

  function changeSection(next: 'pending' | 'approved') {
    clearSelection();
    setSection(next);
  }

  function getSelectedCampaigns(): GivingCampaign[] {
    return pending.filter((c) => selectedIds.has(c.id));
  }

  async function handleBulkApprove() {
    const targets = getSelectedCampaigns();
    if (targets.length === 0 || bulkProcessing) return;
    haptics.medium();
    setBulkProcessing(true);
    let succeeded = 0;
    let failed = 0;
    for (const campaign of targets) {
      try {
        await reviewGivingCampaign(campaign.id, 'approve');
        succeeded += 1;
      } catch (err: any) {
        if (err?.code === MFA_REQUIRED_CODE) {
          setBulkProcessing(false);
          promptForMfa('Verify to Approve Campaigns', handleBulkApprove);
          return;
        }
        failed += 1;
      }
    }
    refreshAll();
    setBulkProcessing(false);
    clearSelection();
    if (failed > 0) haptics.error();
    else haptics.success();
    Alert.alert('Bulk Approve Complete', failed > 0 ? `${succeeded} approved, ${failed} failed. Retry the failed ones individually.` : `${succeeded} campaign${succeeded === 1 ? '' : 's'} approved.`);
  }

  function handleBulkReject() {
    const targets = getSelectedCampaigns();
    if (targets.length === 0 || bulkProcessing) return;
    haptics.error();
    const doReject = async (reason?: string) => {
      if (!reason || reason.trim().length < 5) {
        Alert.alert('Reason required', 'Please provide a reason of at least 5 characters.');
        return;
      }
      setBulkProcessing(true);
      let succeeded = 0;
      let failed = 0;
      for (const campaign of targets) {
        try {
          await reviewGivingCampaign(campaign.id, 'reject', reason);
          succeeded += 1;
        } catch (err: any) {
          if (err?.code === MFA_REQUIRED_CODE) {
            setBulkProcessing(false);
            promptForMfa('Verify to Reject Campaigns', () => doReject(reason));
            return;
          }
          failed += 1;
        }
      }
      refreshAll();
      setBulkProcessing(false);
      clearSelection();
      if (failed > 0) haptics.error();
      else haptics.success();
      Alert.alert('Bulk Reject Complete', failed > 0 ? `${succeeded} rejected, ${failed} failed. Retry the failed ones individually.` : `${succeeded} campaign${succeeded === 1 ? '' : 's'} rejected.`);
    };
    setRejectReason('The giving link does not look legitimate.');
    setRejectModal({
      title: `Reject ${targets.length} Campaign${targets.length === 1 ? '' : 's'}`,
      onSubmit: (reason) => doReject(reason),
    });
  }

  return (
    <View>
      <View style={{ flexDirection: 'row', gap: spacing.xs, marginBottom: spacing.md }}>
        <View style={{ flex: 1 }}>
          <AppButton
            label={pendingQuery.data ? `Pending (${pending.length})` : 'Pending'}
            variant={section === 'pending' ? 'primary' : 'secondary'}
            size="sm"
            fullWidth
            onPress={() => changeSection('pending')}
          />
        </View>
        <View style={{ flex: 1 }}>
          <AppButton
            label="Approved & Live"
            variant={section === 'approved' ? 'primary' : 'secondary'}
            size="sm"
            fullWidth
            onPress={() => changeSection('approved')}
          />
        </View>
      </View>

      {section === 'pending' && selectedIds.size > 0 && (
        <SolidCard radius={16} style={{ marginBottom: spacing.md, borderWidth: 1, borderColor: colors.brandPrimary, backgroundColor: colors.pastelPrimaryBg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <View style={{ flex: 1, minWidth: 120 }}>
              <AppText weight="bold" variant="bodySmall">{selectedIds.size} selected</AppText>
            </View>
            <View style={{ flexShrink: 0 }}>
              <AppButton label="Clear" variant="ghost" size="sm" onPress={clearSelection} disabled={bulkProcessing} />
            </View>
            <View style={{ flexShrink: 0, minWidth: 110 }}>
              <AppButton label="Bulk Reject" variant="secondary" size="sm" loading={bulkProcessing} onPress={handleBulkReject} />
            </View>
            <View style={{ flexShrink: 0, minWidth: 130 }}>
              <AppButton label="Bulk Approve" size="sm" loading={bulkProcessing} onPress={handleBulkApprove} />
            </View>
          </View>
        </SolidCard>
      )}

      {errorMode === 'inline' ? (
        <ErrorStateView compact subject="campaigns" title="Couldn't refresh campaigns" error={activeQuery.error} onRetry={activeQuery.refetch} style={{ marginBottom: spacing.sm }} />
      ) : null}

      {list.map((c) => (
        <SolidCard key={c.id} radius={18} style={{ padding: spacing.md, marginBottom: spacing.md }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs, flex: 1, minWidth: 0 }}>
              {section === 'pending' ? (
                <Pressable
                  onPress={() => toggleSelected(c.id)}
                  hitSlop={8}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: selectedIds.has(c.id) }}
                  aria-checked={selectedIds.has(c.id)}
                  accessibilityLabel={`Select ${c.title}`}
                  style={{ paddingTop: 2 }}
                >
                  <Ionicons
                    name={selectedIds.has(c.id) ? 'checkbox' : 'square-outline'}
                    size={18}
                    color={selectedIds.has(c.id) ? colors.brandPrimary : colors.textSecondary}
                  />
                </Pressable>
              ) : null}
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText variant="body" weight="bold">
                  {c.title}
                </AppText>
                {c.creatorName && (
                  <AppText tone="secondary" variant="caption" style={{ marginTop: 2 }}>
                    Started by {c.creatorName}
                  </AppText>
                )}
                <AppText tone="secondary" variant="caption" numberOfLines={1} style={{ marginTop: 2 }}>
                  {c.givingUrl}
                </AppText>
              </View>
            </View>
            <Badge label={section === 'pending' ? 'Pending' : 'Live'} tone={section === 'pending' ? 'warning' : 'success'} />
          </View>

          {c.description && (
            <AppText tone="secondary" variant="bodySmall" numberOfLines={3} style={{ marginTop: spacing.sm }}>
              {c.description}
            </AppText>
          )}

          <AppText variant="caption" tone="secondary" style={{ marginTop: spacing.sm }}>
            {formatNaira(c.confirmedTotal)} confirmed by admin
            {c.goalAmount ? ` of ${formatNaira(c.goalAmount)} goal` : ''}
            {' - '}
            {formatNaira(c.reportedTotal)} reported by the organiser (unverified)
          </AppText>
          <ClickCount campaignId={c.id} />

          {section === 'pending' ? (
            <View style={{ flexDirection: 'row', gap: spacing.xs, marginTop: spacing.md }}>
              <View style={{ flex: 1 }}>
                <AppButton label="Reject" variant="ghost" onPress={() => handleRejectConfirm(c)} />
              </View>
              <View style={{ flex: 1 }}>
                <AppButton label="Approve" variant="primary" loading={actingId === c.id} onPress={() => handleApprove(c)} />
              </View>
            </View>
          ) : (
            <TotalEditor campaign={c} onSaved={refreshAll} onRequireMfa={promptForMfa} />
          )}
        </SolidCard>
      ))}

      {!isLoading && errorMode === 'blocking' ? (
        <ErrorStateView subject="campaigns" error={activeQuery.error} onRetry={activeQuery.refetch} />
      ) : !isLoading && list.length === 0 ? (
        <EmptyState
          icon="heart-outline"
          title={section === 'pending' ? 'No pending campaigns' : 'No live campaigns'}
          description={section === 'pending' ? 'New alumni giving campaigns will appear here.' : 'Approved campaigns will appear here.'}
        />
      ) : null}

      {/* Rejection Reason Modal */}
      <Modal visible={!!rejectModal} transparent animationType="fade" onRequestClose={() => setRejectModal(null)}>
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
            <AppText variant="h3" weight="bold">{rejectModal?.title}</AppText>
            <AppTextField
              label="Reason for declining"
              value={rejectReason}
              onChangeText={setRejectReason}
              placeholder="Explain why this campaign cannot be approved"
              multiline
              numberOfLines={3}
            />
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <AppButton label="Cancel" variant="secondary" onPress={() => setRejectModal(null)} />
              </View>
              <View style={{ flex: 1 }}>
                <AppButton
                  label="Reject"
                  disabled={rejectReason.trim().length < 5}
                  onPress={async () => {
                    const handler = rejectModal?.onSubmit;
                    const cleanReason = rejectReason.trim();
                    setRejectModal(null);
                    if (handler) await handler(cleanReason);
                  }}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* MFA Step-Up Modal */}
      <Modal visible={!!mfaPrompt} transparent animationType="fade" onRequestClose={() => !mfaChecking && setMfaPrompt(null)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: spacing.lg }}>
          <View
            style={{
              width: '100%',
              maxWidth: 420,
              backgroundColor: colors.surface,
              borderRadius: radius.xl,
              borderWidth: 1,
              borderColor: colors.border,
              padding: spacing.lg,
              gap: spacing.md,
            }}
          >
            <AppText variant="h3" weight="bold">{mfaPrompt?.title || 'Two-Factor Verification'}</AppText>
            <AppText variant="bodySmall" tone="secondary">
              Enter the 6-digit code from your authenticator app to confirm this admin action.
            </AppText>
            <AppTextField
              label="6-Digit Authenticator Code"
              value={mfaCode}
              onChangeText={(t) => {
                setMfaCode(t.replace(/\D/g, '').slice(0, 6));
                if (mfaError) setMfaError(null);
              }}
              keyboardType="number-pad"
              maxLength={6}
              placeholder="123456"
              error={mfaError ?? undefined}
            />
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <AppButton label="Cancel" variant="secondary" onPress={() => setMfaPrompt(null)} disabled={mfaChecking} />
              </View>
              <View style={{ flex: 1 }}>
                <AppButton label="Verify & Continue" onPress={submitMfaCode} loading={mfaChecking} disabled={mfaCode.length !== 6 || mfaChecking} />
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
