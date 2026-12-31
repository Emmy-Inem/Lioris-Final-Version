import React, { useState } from'react';
import { Alert, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from'@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import { SolidCard } from'./SolidCard';
import { AppText } from'./AppText';
import { Badge } from'./Badge';
import { AppButton } from'./AppButton';
import { AppTextField } from'./AppTextField';
import { ChipSelect } from'./ChipSelect';
import { EmptyState } from'./EmptyState';
import { ErrorStateView } from './ErrorStateView';
import { queryErrorMode } from '@/utils/queryError';
import { QueueItemSkeletonList } from './Skeleton';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { listReports, resolveReport, escalateReport, applyModerationSanction, ReportAlreadyHandledError, getOtherReportCountForAuthor } from '@/api/moderation';
import { recordAuditLogEntry } from '@/api/auditLog';
import { deletePost } from '@/api/posts';
import { deletePodPost } from '@/api/studyGroups';
import { ReportedContentPreview } from './ReportedContentPreview';
import { purgeEvent } from '@/api/events';
import { takedownListing } from '@/api/marketplace';
import { rejectJob } from '@/api/jobs';
import { deleteMessageAsAdmin } from '@/api/messaging';
import { Report } from '@/api/types';
import { haptics } from '@/utils/haptics';
import { buildCsv, downloadCsv, CsvColumn } from '@/utils/csvExport';

const STATUS_TONE: Record<Report['status'], 'warning' | 'brand' | 'success' | 'neutral'> = {
 open: 'warning',
 under_review: 'brand',
 resolved: 'success',
 dismissed: 'neutral',
};

const TARGET_FILTERS = ['All Flags', 'Posts', 'Pod posts', 'Messages', 'Events', 'Listings', 'Jobs', 'Users'];

const MODERATION_QUEUE_CSV_COLUMNS: CsvColumn<Report>[] = [
  { header: 'ID', value: (r) => r.id },
  { header: 'TargetType', value: (r) => r.targetType },
  { header: 'Institution', value: (r) => r.institutionCode ?? 'GLOBAL' },
  { header: 'Status', value: (r) => r.status },
  { header: 'Reason', value: (r) => r.reason },
  { header: 'TargetID', value: (r) => r.targetId },
  { header: 'Filed', value: (r) => r.createdAt },
];

interface ModerationQueueProps {
 institutionCode?: string;
 emptyTitle?: string;
 /** Admin gets full punitive power (shadowban/permaban); staff is restricted to lesser actions. Defaults to 'admin' for existing unscoped call sites. */
 role?: 'admin' | 'staff';
}

type PunishmentType = 'warn' | 'takedown' | 'mute' | 'escalate' | 'shadowban' | 'permaban';

/**
 * "N other reports against this user" - lets an admin spot a repeat
 * offender instead of reviewing every report in isolation. Best-effort: a
 * failed/zero lookup renders nothing, never a loading flicker on every card.
 */
function RepeatOffenderChip({ report }: { report: Report }) {
  const { data: otherCount } = useQuery({
    queryKey: ['report-author-count', report.id],
    queryFn: () => getOtherReportCountForAuthor(report),
    staleTime: 60_000,
  });
  if (!otherCount) return null;
  return (
    <Badge
      label={`${otherCount} other report${otherCount === 1 ? '' : 's'} against this user`}
      tone="warning"
    />
  );
}

export function ModerationQueue({ institutionCode, emptyTitle = 'Queue is clear', role = 'admin' }: ModerationQueueProps) {
 const { colors, spacing, radius } = useTheme();
 const { isDesktop } = useResponsive();
 const insets = useSafeAreaInsets();
 const queryClient = useQueryClient();
 const [submittingId, setSubmittingId] = useState<string | null>(null);
 const [filterType, setFilterType] = useState('All Flags');
 const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
 const [bulkProcessing, setBulkProcessing] = useState(false);
 const canPermaban = role === 'admin';

 // Takedown & Action Modal State
 const [actionModalReport, setActionModalReport] = useState<Report | null>(null);
 const [punishmentType, setPunishmentType] = useState<PunishmentType>('takedown');
 const [adminModNote, setAdminModNote] = useState('');
 const [applyingPenalty, setApplyingPenalty] = useState(false);

 const { data: reports, isLoading, isError, error, refetch } = useQuery({
 queryKey: ['reports', 'open', institutionCode ?? 'all'],
 queryFn: () => listReports({ status: 'open', institutionCode }),
 // A screen left open otherwise never sees a new report land, or notices
 // another admin already took one off the pending queue - keeps this in
 // sync with its own optimistic-concurrency guard in resolveReport().
 refetchInterval: 30_000,
 });

 const reportsErrorMode = queryErrorMode({ isError, data: reports });

 const filteredReports = (reports ?? []).filter((r) => {
 if (filterType === 'Posts') return r.targetType === 'post';
 if (filterType === 'Pod posts') return r.targetType === 'pod_post';
 if (filterType === 'Messages') return r.targetType === 'message';
 if (filterType === 'Events') return r.targetType === 'event';
 if (filterType === 'Listings') return r.targetType === 'marketplace_listing';
 if (filterType === 'Jobs') return r.targetType === 'job';
 if (filterType === 'Users') return r.targetType === 'user';
 return true;
 });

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

 async function handleExportCsv() {
 haptics.medium();
 const csvContent = buildCsv(filteredReports, MODERATION_QUEUE_CSV_COLUMNS);
 await downloadCsv(csvContent, 'moderation_queue', {
 successTitle: 'Moderation Queue Exported',
 successMessage: 'Compliance CSV download has been initiated.',
 shareTitle: 'Export Moderation Queue CSV',
 });
 }

 async function handleDismiss(report: Report) {
 haptics.light();
 setSubmittingId(report.id);
 try {
 // resolveReport() writes the (single) audit entry and notifies the reporter.
 await resolveReport(report.id, 'dismissed', 'Content complies with university community guidelines');
 queryClient.invalidateQueries({ queryKey: ['reports'] });
 queryClient.invalidateQueries({ queryKey: ['notifications'] });
 } catch (err) {
 if (err instanceof ReportAlreadyHandledError) {
 // Nothing left for us to do - refresh so it drops off this pending
 // list, same as a normal dismiss would have.
 queryClient.invalidateQueries({ queryKey: ['reports'] });
 Alert.alert('Already Handled', 'Another admin already made a decision on this report. The list has been refreshed.');
 } else {
 haptics.error();
 Alert.alert('Could Not Dismiss', (err as Error)?.message || 'Please check your connection and try again.');
 }
 } finally {
 setSubmittingId(null);
 }
 }

 function getSelectedReports(): Report[] {
 return filteredReports.filter((r) => selectedIds.has(r.id));
 }

 /** Lowest-risk bulk action for this queue: mark every selected report as not a violation. */
 async function handleBulkDismiss() {
 const targets = getSelectedReports();
 if (targets.length === 0 || bulkProcessing) return;
 haptics.medium();
 setBulkProcessing(true);
 let succeeded = 0;
 let alreadyHandled = 0;
 let failed = 0;
 for (const report of targets) {
 try {
 await resolveReport(report.id, 'dismissed', 'Content complies with university community guidelines (bulk dismiss)');
 succeeded += 1;
 } catch (err) {
 if (err instanceof ReportAlreadyHandledError) alreadyHandled += 1;
 else failed += 1;
 }
 }
 queryClient.invalidateQueries({ queryKey: ['reports'] });
 queryClient.invalidateQueries({ queryKey: ['notifications'] });
 setBulkProcessing(false);
 clearSelection();
 if (failed > 0) haptics.error();
 else haptics.success();
 const parts: string[] = [];
 if (succeeded > 0) parts.push(`${succeeded} dismissed`);
 if (alreadyHandled > 0) parts.push(`${alreadyHandled} already handled by another admin`);
 if (failed > 0) parts.push(`${failed} failed - retry individually`);
 Alert.alert('Bulk Dismiss Complete', parts.join(', ') || 'No reports were processed.');
 }

  async function handleConfirmTakedown() {
    if (!actionModalReport) return;
    // Defense in depth: staff must never be able to trigger permaban/shadowban even if
    // punishmentType somehow held a stale privileged value (the UI already hides these options).
    if (!canPermaban && (punishmentType === 'permaban' || punishmentType === 'shadowban')) {
      Alert.alert('Not Permitted', 'Account suspension is an admin-only action. Please escalate this report instead.');
      return;
    }
    haptics.medium();
    const report = actionModalReport;
    let actionLabel = 'Content removed and warning issued';
    let targetUserId: string | null = null;
    if (report.targetType === 'user') {
      targetUserId = report.targetId;
    }

    const shouldPurgeContent = punishmentType === 'takedown' || punishmentType === 'permaban' || punishmentType === 'shadowban';

    // The irreversible deletes below are only QUEUED here and run after the account sanction succeeded:
    // when the sanction RPC refuses (scope, hierarchy...), nothing has been deleted and the report stays open.
    let purgeContent: (() => Promise<void>) | null = null;
    let purgeLabel: string | null = null;

    setApplyingPenalty(true);
    try {
      const { supabase } = await import('@/api/supabase');

      // Execute targeted removal if post, and identify the post's author as the violator
      if (report.targetType === 'post' && report.targetId) {
        try {
          const { data: postRow } = await supabase.from('posts').select('author_id').eq('id', report.targetId).maybeSingle();
          if (postRow?.author_id) {
            targetUserId = postRow.author_id;
          }
        } catch {
          // ignore
        }

        if (shouldPurgeContent) {
          const id = report.targetId;
          purgeContent = () => deletePost(id);
          purgeLabel = 'Post purged from campus feed';
        }
      }

      // A study pod post: the author is the violator; taking it down deletes the post (and its replies).
      if (report.targetType === 'pod_post' && report.targetId) {
        try {
          const { data: podPostRow } = await supabase.from('study_group_posts').select('author_id').eq('id', report.targetId).maybeSingle();
          if (podPostRow?.author_id) {
            targetUserId = podPostRow.author_id;
          }
        } catch {
          // ignore
        }

        if (shouldPurgeContent) {
          const id = report.targetId;
          purgeContent = () => deletePodPost(id);
          purgeLabel = 'Study pod post removed';
        }
      }

      // Execute targeted removal if event, and identify the event's organizer as the violator.
      if (report.targetType === 'event' && report.targetId) {
        try {
          const { data: eventRow } = await supabase.from('events').select('creator_id').eq('id', report.targetId).maybeSingle();
          if (eventRow?.creator_id) {
            targetUserId = eventRow.creator_id;
          }
        } catch {
          // ignore
        }

        if (shouldPurgeContent) {
          const id = report.targetId;
          purgeContent = () => purgeEvent(id);
          purgeLabel = 'Event purged from campus calendar';
        }
      }

      // A reported chat message: the sender is the violator; taking it down hard-deletes the message.
      if (report.targetType === 'message' && report.targetId) {
        try {
          const { data: messageRow } = await supabase.from('chat_messages').select('sender_id').eq('id', report.targetId).maybeSingle();
          if (messageRow?.sender_id) {
            targetUserId = messageRow.sender_id;
          }
        } catch {
          // ignore
        }

        if (shouldPurgeContent) {
          const id = report.targetId;
          purgeContent = () => deleteMessageAsAdmin(id);
          purgeLabel = 'Message removed from the conversation';
        }
      }

      // A reported marketplace listing: the seller is the violator; taking it down deletes the listing.
      if (report.targetType === 'marketplace_listing' && report.targetId) {
        try {
          const { data: listingRow } = await supabase.from('marketplace_listings').select('seller_id').eq('id', report.targetId).maybeSingle();
          if (listingRow?.seller_id) {
            targetUserId = listingRow.seller_id;
          }
        } catch {
          // ignore
        }

        if (shouldPurgeContent) {
          const id = report.targetId;
          const note = adminModNote.trim() || `Removed following a user report: ${report.reason}`;
          purgeContent = () => takedownListing(id, note);
          purgeLabel = 'Listing removed from the marketplace';
        }
      }

      // A reported job posting: the poster is the violator; taking it down un-approves the posting.
      if (report.targetType === 'job' && report.targetId) {
        try {
          const { data: jobRow } = await supabase.from('jobs').select('poster_id').eq('id', report.targetId).maybeSingle();
          if (jobRow?.poster_id) {
            targetUserId = jobRow.poster_id;
          }
        } catch {
          // ignore
        }

        if (shouldPurgeContent) {
          const id = report.targetId;
          const note = adminModNote.trim() || `Removed following a user report: ${report.reason}`;
          purgeContent = () => rejectJob(id, note);
          purgeLabel = 'Job posting removed from the career board';
        }
      }

      const sanctionReason = adminModNote.trim() || `Moderation decision on report: ${report.reason}`;

      // Apply account-level sanction via RPC (warn, mute, shadowban, permaban, or user-target takedown)
      if (targetUserId && targetUserId !== 'unknown') {
        if (punishmentType === 'warn' || punishmentType === 'mute' || punishmentType === 'shadowban' || punishmentType === 'permaban') {
          await applyModerationSanction(targetUserId, punishmentType, sanctionReason);
        } else if (punishmentType === 'takedown' && report.targetType === 'user' && canPermaban) {
          await applyModerationSanction(targetUserId, 'permaban', sanctionReason);
        }
      }

      // Sanction (if any) succeeded - only now remove the reported content.
      if (purgeContent) {
        await purgeContent();
        if (purgeLabel) actionLabel = purgeLabel;
      }

      if (punishmentType === 'warn') {
        actionLabel = 'Official warning issued to user';
      } else if (punishmentType === 'mute') {
        actionLabel = 'Content flagged and author temporarily muted for 24 hours';
      } else if (punishmentType === 'shadowban') {
        actionLabel = 'Content removed and user account restricted';
      } else if (punishmentType === 'permaban') {
        actionLabel = 'Content removed and user account permanently suspended';
      } else if (punishmentType === 'escalate') {
        await escalateReport(report.id, adminModNote.trim() || undefined);
        actionLabel = 'Report escalated to admin for further review (kept open in admin queue)';
      }

      if (punishmentType !== 'escalate') {
        await resolveReport(report.id, 'resolved', adminModNote.trim() || undefined, {
          contentRemoved: shouldPurgeContent,
          sanction: punishmentType,
        });
      }

      // resolveReport() above already recorded report_resolved; only an escalation (which does not resolve) needs its own row.
      if (punishmentType === 'escalate') {
        recordAuditLogEntry({
          action: 'item_moderated',
          summary: `Moderation Action on #${report.id.substring(0, 8)} (${report.targetType}): ${actionLabel}`,
          targetType: 'report',
          targetId: report.id,
          institutionCode: report.institutionCode,
          reason: adminModNote.trim() || `Violation of guidelines: ${report.reason}`,
        });
      }

      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['reported-content', report.targetType, report.targetId] });
      if (shouldPurgeContent) {
        if (report.targetType === 'post') {
          queryClient.invalidateQueries({ queryKey: ['feed'] });
          queryClient.invalidateQueries({ queryKey: ['post'] });
          queryClient.invalidateQueries({ queryKey: ['post-comments'] });
        } else if (report.targetType === 'event') {
          queryClient.invalidateQueries({ queryKey: ['events'] });
        } else if (report.targetType === 'marketplace_listing') {
          queryClient.invalidateQueries({ queryKey: ['marketplace'] });
        } else if (report.targetType === 'job') {
          queryClient.invalidateQueries({ queryKey: ['jobs'] });
        } else if (report.targetType === 'message') {
          queryClient.invalidateQueries({ queryKey: ['messages'] });
        } else if (report.targetType === 'pod_post') {
          queryClient.invalidateQueries({ queryKey: ['study-groups'] });
        }
      }
      setActionModalReport(null);
      setAdminModNote('');
      Alert.alert('Moderation Action Applied', `${actionLabel}. Decision logged to the public campus audit ledger.`);
    } catch (err) {
      console.warn('[ModerationQueue] Failed to apply enforcement action:', err);
      if (err instanceof ReportAlreadyHandledError) {
        queryClient.invalidateQueries({ queryKey: ['reports'] });
        setActionModalReport(null);
        setAdminModNote('');
        Alert.alert('Already Handled', 'Another admin already made a decision on this report. The list has been refreshed.');
      } else {
        Alert.alert('Action Failed', (err as Error)?.message || 'We could not apply this moderation action. Please check your connection and try again.');
      }
    } finally {
      setApplyingPenalty(false);
    }
  }

  return (
    <>
      {/* Target Type Filter Bar */}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, marginBottom: spacing.md }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <ChipSelect options={TARGET_FILTERS} selected={[filterType]} onToggle={setFilterType} />
        </View>
        <View style={{ flexShrink: 0 }}>
          <AppButton
            label="Export CSV"
            variant="secondary"
            size="sm"
            onPress={handleExportCsv}
            disabled={filteredReports.length === 0}
          />
        </View>
      </View>

      {selectedIds.size > 0 && (
        <SolidCard radius={16} style={{ marginBottom: spacing.md, borderWidth: 1, borderColor: colors.brandPrimary, backgroundColor: colors.pastelPrimaryBg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <View style={{ flex: 1, minWidth: 120 }}>
              <AppText weight="bold" variant="bodySmall">{selectedIds.size} selected</AppText>
            </View>
            <View style={{ flexShrink: 0 }}>
              <AppButton label="Clear" variant="ghost" size="sm" onPress={clearSelection} disabled={bulkProcessing} />
            </View>
            <View style={{ flexShrink: 0, minWidth: 130 }}>
              <AppButton label="Bulk Dismiss" variant="secondary" size="sm" loading={bulkProcessing} onPress={handleBulkDismiss} />
            </View>
          </View>
        </SolidCard>
      )}

      {reportsErrorMode === 'inline' && (
        <ErrorStateView
          compact
          subject="reports"
          title="Couldn't refresh reports"
          error={error}
          onRetry={refetch}
          style={{ marginBottom: spacing.sm }}
        />
      )}

      {isLoading ? (
        <QueueItemSkeletonList count={4} />
      ) : reportsErrorMode === 'blocking' ? (
        // An empty "queue is clear" on a failed load would hide reports that still need action.
        <ErrorStateView subject="reports" error={error} onRetry={refetch} />
      ) : isDesktop ? (
        <ScrollView style={{ flex: 1, width: '100%' }} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 60 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
            {filteredReports.map((item) => (
              <View key={item.id} style={{ flexGrow: 1, flexBasis: '48%', minWidth: 340 }}>
                <SolidCard radius={20} style={{ marginBottom: spacing.md, borderWidth: 1, borderColor: `${colors.critical}40` }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.xs }}>
                    <View style={{ flexDirection: 'row', gap: spacing.xs, alignItems: 'center' }}>
                      <Pressable
                        onPress={() => toggleSelected(item.id)}
                        hitSlop={8}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: selectedIds.has(item.id) }}
                        aria-checked={selectedIds.has(item.id)}
                        accessibilityLabel={`Select report ${item.id}`}
                      >
                        <Ionicons
                          name={selectedIds.has(item.id) ? 'checkbox' : 'square-outline'}
                          size={18}
                          color={selectedIds.has(item.id) ? colors.brandPrimary : colors.textSecondary}
                        />
                      </Pressable>
                      <Badge label={item.targetType.toUpperCase()} tone="critical" />
                      {item.institutionCode ? <Badge label={item.institutionCode} tone="neutral" /> : null}
                    </View>
                    <Badge label={item.status.replace('_', ' ')} tone={STATUS_TONE[item.status]} />
                  </View>

                  <View style={{ flexDirection: 'row', marginBottom: spacing.xs }}>
                    <RepeatOffenderChip report={item} />
                  </View>

                  {/* Violation Reason Box */}
                  <View style={{ backgroundColor: `${colors.critical}15`, padding: spacing.md, borderRadius: 14, marginVertical: spacing.xs }}>
                    <AppText variant="caption" weight="bold" tone="critical" style={{ marginBottom: 2 }}>
                      FLAGGED REASON & POLICY VIOLATION:
                    </AppText>
                    <AppText weight="bold" tone="primary" variant="bodySmall">
                      "{item.reason}"
                    </AppText>
                  </View>

                  {/* Simulated Content Snippet */}
                  <View style={{ backgroundColor: colors.surface, padding: spacing.md, borderRadius: 12, borderWidth: 1, borderColor: colors.border, marginBottom: spacing.sm }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                      <AppText variant="caption" tone="secondary">Target ID: {item.targetId}</AppText>
                      <AppText variant="caption" tone="secondary">Filed: {new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</AppText>
                    </View>
                    <ReportedContentPreview report={item} />
                  </View>

                  {/* Action Buttons */}
                  <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                    <View style={{ flex: 2 }}>
                      <AppButton
                        label="Enforce Takedown / Ban"
                        onPress={() => setActionModalReport(item)}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <AppButton
                        label="Dismiss"
                        variant="secondary"
                        onPress={() => handleDismiss(item)}
                        loading={submittingId === item.id}
                      />
                    </View>
                  </View>
                </SolidCard>
              </View>
            ))}
          </View>
          {filteredReports.length === 0 && !isLoading ? (
            <EmptyState title={emptyTitle} description="No open reports matching this filter right now." />
          ) : null}
        </ScrollView>
      ) : (
        <FlatList
          style={{ flex: 1, minHeight: 0 }}
          data={filteredReports}
          keyExtractor={(item) => item.id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: 130, gap: spacing.sm }}
          renderItem={({ item }) => (
            <SolidCard radius={20} style={{ marginBottom: spacing.md, borderWidth: 1, borderColor: `${colors.critical}40` }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.xs }}>
                <View style={{ flexDirection: 'row', gap: spacing.xs, alignItems: 'center' }}>
                  <Pressable
                    onPress={() => toggleSelected(item.id)}
                    hitSlop={8}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: selectedIds.has(item.id) }}
                    aria-checked={selectedIds.has(item.id)}
                    accessibilityLabel={`Select report ${item.id}`}
                  >
                    <Ionicons
                      name={selectedIds.has(item.id) ? 'checkbox' : 'square-outline'}
                      size={18}
                      color={selectedIds.has(item.id) ? colors.brandPrimary : colors.textSecondary}
                    />
                  </Pressable>
                  <Badge label={item.targetType.toUpperCase()} tone="critical" />
                  {item.institutionCode ? <Badge label={item.institutionCode} tone="neutral" /> : null}
                </View>
                <Badge label={item.status.replace('_', ' ')} tone={STATUS_TONE[item.status]} />
              </View>

              <View style={{ flexDirection: 'row', marginBottom: spacing.xs }}>
                <RepeatOffenderChip report={item} />
              </View>

              {/* Violation Reason Box */}
              <View style={{ backgroundColor: `${colors.critical}15`, padding: spacing.md, borderRadius: 14, marginVertical: spacing.xs }}>
                <AppText variant="caption" weight="bold" tone="critical" style={{ marginBottom: 2 }}>
                  FLAGGED REASON & POLICY VIOLATION:
                </AppText>
                <AppText weight="bold" tone="primary" variant="bodySmall">
                  "{item.reason}"
                </AppText>
              </View>

              {/* Simulated Content Snippet */}
              <View style={{ backgroundColor: colors.surface, padding: spacing.md, borderRadius: 12, borderWidth: 1, borderColor: colors.border, marginBottom: spacing.sm }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                  <AppText variant="caption" tone="secondary">Target ID: {item.targetId}</AppText>
                  <AppText variant="caption" tone="secondary">Filed: {new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</AppText>
                </View>
                <ReportedContentPreview report={item} />
              </View>

              {/* Action Buttons */}
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                <View style={{ flex: 2 }}>
                  <AppButton
                    label="Enforce Action"
                    onPress={() => setActionModalReport(item)}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <AppButton
                    label="Dismiss"
                    variant="secondary"
                    onPress={() => handleDismiss(item)}
                    loading={submittingId === item.id}
                  />
                </View>
              </View>
            </SolidCard>
          )}
          ListEmptyComponent={
            !isLoading ? <EmptyState title={emptyTitle} description="No open reports matching this filter right now." /> : null
          }
        />
      )}

      {/* Enforcement & Strike Modal */}
      <Modal visible={!!actionModalReport} transparent animationType="slide" onRequestClose={() => setActionModalReport(null)}>
        <KeyboardAvoidingView accessibilityViewIsModal
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' }}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setActionModalReport(null)} />
          <View
            style={{
              backgroundColor: colors.surface,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              padding: isDesktop ? spacing.xl : spacing.lg,
              paddingBottom: Math.max(insets.bottom, spacing.lg),
              width: '100%',
              maxWidth: 560,
              alignSelf: 'center',
              maxHeight: '90%',
            }}
          >
            {/* Grab handle on mobile */}
            {!isDesktop && (
              <View
                style={{
                  width: 36,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: colors.border,
                  alignSelf: 'center',
                  marginBottom: spacing.sm,
                }}
              />
            )}

            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm, flexShrink: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flex: 1, minWidth: 0, paddingRight: spacing.xs }}>
                <Ionicons name="shield-half" size={22} color={colors.critical} />
                <AppText variant={isDesktop ? 'h2' : 'h3'} weight="bold" style={{ flexShrink: 1 }}>
                  Moderation Enforcement Action 
                </AppText>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setActionModalReport(null)} hitSlop={8} style={{ padding: 4 }}>
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>

            <ScrollView style={{ flexGrow: 0, flexShrink: 1, minHeight: 0, width: '100%' }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <AppText tone="secondary" variant="bodySmall" style={{ marginBottom: spacing.md }}>
                Select disciplinary penalty for report on {actionModalReport?.targetType}:
              </AppText>

              {(canPermaban
                ? [
                    { id: 'warn' as const, title: 'Official Warning', desc: 'Issue formal warning to user without deleting content.' },
                    { id: 'takedown' as const, title: 'Purge & Take Down Content', desc: 'Immediately remove content and issue community strike.' },
                    { id: 'shadowban' as const, title: '7-Day Account Shadowban', desc: 'Purge content and suppress author visibility for 7 days.' },
                    { id: 'permaban' as const, title: 'Permanent Account Termination', desc: 'Wipe user account and blacklist university email domain.' },
                  ]
                : [
                    { id: 'warn' as const, title: 'Official Warning', desc: 'Issue formal warning to user without deleting content.' },
                    { id: 'takedown' as const, title: 'Purge & Take Down Content', desc: 'Immediately remove content and issue community strike.' },
                    { id: 'mute' as const, title: 'Temporary 24-Hour Mute', desc: 'Restrict author from posting for 24 hours. No account suspension.' },
                    { id: 'escalate' as const, title: 'Escalate to Admin', desc: 'Flag this report for an administrator to apply account-level enforcement.' },
                  ]
              ).map((p) => {
                const isSelected = punishmentType === p.id;
                return (
                  <Pressable
                    key={p.id}
                    onPress={() => setPunishmentType(p.id)}
                    style={{
                      padding: spacing.md,
                      borderRadius: radius.md,
                      backgroundColor: isSelected ? colors.pastelPrimaryBg : colors.surface,
                      borderWidth: 1,
                      borderColor: isSelected ? colors.brandPrimary : colors.border,
                      marginBottom: spacing.xs,
                    }}
                  >
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <AppText weight="bold" tone={isSelected ? 'brand' : 'primary'} variant="bodySmall">
                        {p.title}
                      </AppText>
                      <Ionicons name={isSelected ? 'radio-button-on' : 'radio-button-off'} size={16} color={isSelected ? colors.brandPrimary : colors.textSecondary} />
                    </View>
                    <AppText tone="secondary" variant="caption" style={{ marginTop: 2 }}>
                      {p.desc}
                    </AppText>
                  </Pressable>
                );
              })}

              <View style={{ marginTop: spacing.xs }}>
                <AppTextField
                  label="Admin Audit Justification (Optional)"
                  placeholder="e.g. Violates section 4.2 anti-harassment policy."
                  value={adminModNote}
                  onChangeText={setAdminModNote}
                />
              </View>
            </ScrollView>

            <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md, flexShrink: 0 }}>
              <View style={{ flex: 1 }}>
                <AppButton label="Cancel" variant="ghost" onPress={() => setActionModalReport(null)} disabled={applyingPenalty} fullWidth />
              </View>
              <View style={{ flex: 2 }}>
                <AppButton label="Apply Penalty & Log Audit" onPress={handleConfirmTakedown} loading={applyingPenalty} fullWidth />
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}
