import { Report } from './types';
import { supabase } from './supabase';
import { getSessionUser } from '../auth/tokenStorage';
import { recordAuditLogEntry } from './auditLog';
import { createNotification } from './notifications';
import { generateUUID } from '../utils/uuid';
import { registerSessionCacheClearer } from '../utils/sessionCaches';

// Reports this session has *successfully* written to Supabase, kept here
// only so they render instantly before the next refetch. Never mixed with
// mockData.ts fixtures - those only come from getMockPool() below, and
// only while the admin's "Mock Data Visibility" toggle is on.
let locallyCreatedReports: Report[] = [];

// Sign-out / account switch: reports filed by the previous account must not be merged into the next account's list.
registerSessionCacheClearer('moderation-reports', () => {
  locallyCreatedReports = [];
});



export interface ReportsQuery {
 status?: Report['status'];
 targetType?: Report['targetType'];
 /** Scopes to one launch institution */
 institutionCode?: string;
}

// GET /reports?status=&targetType=&institutionCode=
export async function listReports(query: ReportsQuery = {}): Promise<Report[]> {
 let queryBuilder = supabase.from('moderation_queue').select('*').order('created_at', { ascending: false });

 if (query.institutionCode) {
 queryBuilder = queryBuilder.eq('campus_code', query.institutionCode);
 }
 if (query.status) {
 if (query.status === 'open') {
 queryBuilder = queryBuilder.eq('status', 'pending');
 } else if (query.status === 'resolved') {
 queryBuilder = queryBuilder.eq('status', 'approved');
 } else if (query.status === 'dismissed') {
 queryBuilder = queryBuilder.eq('status', 'rejected');
 }
 }
 if (query.targetType) {
 const dbType =
   query.targetType === 'message'
     ? 'comment'
     : query.targetType === 'user'
     ? 'user_profile'
     : query.targetType;
 queryBuilder = queryBuilder.eq('item_type', dbType);
 }

 const { data, error } = await queryBuilder;
 if (error) throw error;

 const dbReports: Report[] = (data ?? []).map((row: any) => ({
 id: row.id,
 reporterId: row.reporter_id || 'unknown',
 targetType: (
   row.item_type === 'comment'
     ? 'message'
     : row.item_type === 'user_profile'
     ? 'user'
     : row.item_type
 ) as Report['targetType'],
 targetId: row.item_id,
 reason: row.reason,
 status: (row.status === 'approved' ? 'resolved' : row.status === 'rejected' ? 'dismissed' : 'open') as Report['status'],
 assignedAdminId: row.assigned_admin_id,
 createdAt: row.created_at,
 institutionCode: row.campus_code,
 }));

 // Merge unique - local pool only ever contributes this session's own
 // just-submitted reports (always) plus seed fixtures (only when the
 // admin mock-data toggle is on).
 const merged = [...dbReports];
  for (const m of [...locallyCreatedReports]) {
 if (!merged.some((r) => r.id === m.id)) {
 merged.push(m);
 }
 }
 return merged;
}

// Best-effort lookup of the user an enforcement decision actually lands on
// (the content/account owner), never the reporter. Mirrors the same
// post/event/user target resolution the moderation queue UI uses, so it
// works purely from data already on the report row - no UI wiring needed.
async function resolveActionedUserId(target: Report): Promise<string | null> {
 try {
 if (target.targetType === 'user') {
 return target.targetId && target.targetId !== 'unknown' ? target.targetId : null;
 }
 if (target.targetType === 'post') {
 const { data } = await supabase.from('posts').select('author_id').eq('id', target.targetId).maybeSingle();
 return data?.author_id ?? null;
 }
 if (target.targetType === 'event') {
 const { data } = await supabase.from('events').select('creator_id').eq('id', target.targetId).maybeSingle();
 return data?.creator_id ?? null;
 }
 if (target.targetType === 'marketplace_listing') {
 const { data } = await supabase.from('marketplace_listings').select('seller_id').eq('id', target.targetId).maybeSingle();
 return data?.seller_id ?? null;
 }
 if (target.targetType === 'job') {
 const { data } = await supabase.from('jobs').select('poster_id').eq('id', target.targetId).maybeSingle();
 return data?.poster_id ?? null;
 }
 if (target.targetType === 'pod_post') {
 const { data } = await supabase.from('study_group_posts').select('author_id').eq('id', target.targetId).maybeSingle();
 return data?.author_id ?? null;
 }
 if (target.targetType === 'message') {
 const { data } = await supabase.from('chat_messages').select('sender_id').eq('id', target.targetId).maybeSingle();
 return data?.sender_id ?? null;
 }
 } catch {
 // Notifying the actioned user is best-effort - never let a lookup
 // failure here block the moderation decision itself.
 }
 return null;
}

/** Report['targetType'] -> the moderation_queue.item_type enum value it was actually filed under (mirrors submitReport's own mapping). */
const TARGET_TYPE_TO_DB_ITEM_TYPE: Record<Report['targetType'], string> = {
 post: 'post',
 pod_post: 'pod_post',
 message: 'comment',
 event: 'event',
 user: 'user_profile',
 marketplace_listing: 'marketplace_listing',
 job: 'job',
};

/**
 * How many OTHER reports (across any content type - a post, a listing, a job...)
 * target content authored by the same person as this one, so the moderation
 * queue can flag a repeat offender instead of reviewing every report in
 * isolation. Resolves the content's author server-side (get_report_count_for_author
 * RPC, admin/staff-only) - never guesses from client data. Best-effort: a
 * failed lookup renders no chip rather than blocking the report card.
 */
export async function getOtherReportCountForAuthor(report: Report): Promise<number> {
 try {
 const dbItemType = TARGET_TYPE_TO_DB_ITEM_TYPE[report.targetType] ?? report.targetType;
 const { data, error } = await supabase.rpc('get_report_count_for_author', {
 p_item_type: dbItemType,
 p_item_id: report.targetId,
 p_exclude_report_id: report.id,
 });
 if (error) throw error;
 return typeof data === 'number' ? data : 0;
 } catch (err) {
 console.warn('[Moderation] getOtherReportCountForAuthor failed:', err);
 return 0;
 }
}

/**
 * Same repeat-offender count as getOtherReportCountForAuthor above, but
 * keyed directly by user id for callers that already have one (the admin
 * user directory's identity panel) instead of a Report row. Unlike the
 * per-card chip above it throws on failure. 'user_profile'
 * matches the moderation_queue.item_type a user-targeted report is filed
 * under (see submitReport/TARGET_TYPE_TO_DB_ITEM_TYPE above) - the RPC then
 * resolves it straight back to p_item_id, no author lookup needed.
 */
export async function getReportCountForUser(userId: string): Promise<number> {
 const { data, error } = await supabase.rpc('get_report_count_for_author', {
 p_item_type: 'user_profile',
 p_item_id: userId,
 });
 // Throws on failure: the caller shows "history unavailable" instead of silently reading it as "no other reports".
 if (error) throw error;
 return typeof data === 'number' ? data : 0;
}

const TARGET_TYPE_LABEL: Record<Report['targetType'], string> = {
 post: 'post',
 pod_post: 'study pod post',
 message: 'message',
 event: 'event',
 user: 'account',
 marketplace_listing: 'marketplace listing',
 job: 'job posting',
};

/**
 * Thrown by resolveReport() when the report's `status` is no longer
 * `pending` by the time this admin's update reaches the database - i.e.
 * another admin already resolved or dismissed it first. Lets callers (e.g.
 * ModerationQueue) show a friendly "someone else already handled this"
 * message and refresh, instead of either silently double-processing the
 * report or surfacing a generic save failure.
 */
export class ReportAlreadyHandledError extends Error {
 constructor(message = 'This report was already handled by another admin.') {
 super(message);
 this.name = 'ReportAlreadyHandledError';
 }
}

export interface ResolveReportOptions {
  contentRemoved?: boolean;
  sanction?: 'warn' | 'takedown' | 'mute' | 'escalate' | 'shadowban' | 'permaban';
}

export async function applyModerationSanction(
  targetUserId: string,
  sanction: 'warn' | 'mute' | 'shadowban' | 'permaban',
  reason: string,
): Promise<void> {
  const { error } = await supabase.rpc('admin_apply_moderation_sanction', {
    p_target_user_id: targetUserId,
    p_sanction: sanction,
    p_reason: reason,
  });
  if (error) {
    console.warn('[Moderation] admin_apply_moderation_sanction failed:', error.message);
    throw new Error(error.message || 'Could not apply moderation sanction.');
  }
}

export async function escalateReport(id: string, notes?: string): Promise<void> {
  const { error } = await supabase.rpc('escalate_moderation_report', {
    p_report_id: id,
    p_note: notes || null,
  });
  if (error) {
    if (/already been resolved/i.test(error.message)) {
      throw new ReportAlreadyHandledError();
    }
    console.warn('[Moderation] escalate_moderation_report failed:', error.message);
    throw new Error(error.message || 'Could not escalate this report.');
  }
}

// PATCH /reports/{id}
export async function resolveReport(
  id: string,
  action: 'resolved' | 'dismissed',
  notes?: string,
  options?: ResolveReportOptions,
): Promise<Report> {
  async function logDecision(target: Report) {
    await recordAuditLogEntry({
      action: action === 'resolved' ? 'report_resolved' : 'report_dismissed',
      summary: `${action === 'resolved' ? 'Resolved' : 'Dismissed'} a report on a ${target.targetType} (${target.reason})`,
      targetType: 'report',
      targetId: target.id,
      reason: notes,
      institutionCode: target.institutionCode,
    });
    createNotification({
      recipientId: target.reporterId,
      type: 'moderation',
      title: action === 'resolved' ? 'Your report was actioned' : 'Your report was reviewed',
      body:
        action === 'resolved'
          ? `Thanks for the report - we took action on the ${target.targetType} you flagged.`
          : `We reviewed the ${target.targetType} you reported and didn't find a policy violation this time.`,
      deepLinkPath: '/dashboard',
    });

    // Fairness/transparency: also tell the person the decision actually
    // landed on that something changed, so content disappearing or an
    // account changing doesn't come out of nowhere. Reports stay anonymous -
    // this never mentions the reporter, only the outcome + reason category.
    // Note: if applyModerationSanction was already called for warn/mute/shadowban/permaban,
    // the RPC itself notified the user of the account sanction; here we only notify about
    // content removal when contentRemoved !== false and no duplicate account-only notification is needed.
    if (action === 'resolved') {
      const actionedUserId = await resolveActionedUserId(target);
      if (actionedUserId && actionedUserId !== target.reporterId) {
        const label = TARGET_TYPE_LABEL[target.targetType] ?? target.targetType;
        const removedContent = options?.contentRemoved ?? (options?.sanction !== 'warn' && options?.sanction !== 'mute');
        if (target.targetType !== 'user' && removedContent) {
          createNotification({
            recipientId: actionedUserId,
            type: 'moderation',
            title: `Your ${label} was removed`,
            body: `Your ${label} was removed for violating community guidelines (reason: ${target.reason}). If you believe this was a mistake, contact support.`,
            deepLinkPath: '/settings',
          });
        } else if (target.targetType === 'user' && !options?.sanction) {
          createNotification({
            recipientId: actionedUserId,
            type: 'moderation',
            title: 'Your account has been actioned by campus moderation',
            body: `Campus moderation has taken action on your account for violating community guidelines (reason: ${target.reason}). Contact support if you believe this is an error.`,
            deepLinkPath: '/settings',
          });
        }
      }
    }
  }

 // Fetch the full row up front - update() below only echoes back the
 // columns it writes, and the vast majority of reports resolved through
 // the admin queue were never created this session (so the local cache
 // fallback below has nothing for them). Without this, both the reporter
 // notification above and the actioned-user notification would silently
 // operate on a fabricated "unknown" target for every real report.
 let dbRow: any = null;
 try {
 const { data } = await supabase.from('moderation_queue').select('*').eq('id', id).maybeSingle();
 dbRow = data;
 } catch {
 // fall back to local cache / fabricated defaults below
 }

 try {
 const dbStatus = action === 'resolved' ? 'approved' : 'rejected';
 const { data: authData } = await supabase.auth.getUser();
 const adminId = authData?.user?.id || (await getSessionUser())?.id;

 // The `.eq('status', 'pending')` guard makes this update a single atomic
 // check-and-set: it only ever touches the row if it is still awaiting a
 // decision. Without it, two admins opening the same report at once could
 // both "successfully" resolve/dismiss it - the second write would just
 // silently overwrite the first admin's decision. `.select('id')` lets us
 // tell the two outcomes apart: 0 rows back means some other write already
 // moved this report off `pending` between our fetch above and this update.
 const { data: updatedRows, error } = await supabase
 .from('moderation_queue')
 .update({
 status: dbStatus,
 assigned_admin_id: adminId || null,
 action_taken: notes || action,
 resolved_at: new Date().toISOString(),
 })
 .eq('id', id)
 .eq('status', 'pending')
 .select('id');
 if (error) throw error;
 if (!updatedRows || updatedRows.length === 0) {
 throw new ReportAlreadyHandledError();
 }
 } catch (err) {
 if (err instanceof ReportAlreadyHandledError) throw err;
 console.warn('[Moderation] Failed to update supabase report:', err);
 throw new Error('Could not save this moderation decision. Please try again.');
 }

 let updated: Report | undefined;
 locallyCreatedReports = locallyCreatedReports.map((r) => {
 if (r.id !== id) return r;
 updated = { ...r, status: action };
 return updated;
 });

 const fromDb: Report | null = dbRow
 ? {
 id: dbRow.id,
 reporterId: dbRow.reporter_id || 'unknown',
 targetType: (
   dbRow.item_type === 'comment'
     ? 'message'
     : dbRow.item_type === 'user_profile'
     ? 'user'
     : dbRow.item_type
 ) as Report['targetType'],
 targetId: dbRow.item_id,
 reason: dbRow.reason,
 status: action,
 assignedAdminId: dbRow.assigned_admin_id,
 createdAt: dbRow.created_at,
 institutionCode: dbRow.campus_code,
 }
 : null;

 const result: Report =
 fromDb ??
 updated ?? {
 id,
 reporterId: 'unknown',
 targetType: 'post',
 targetId: 'unknown',
 reason: notes ?? '',
 status: action,
 createdAt: new Date().toISOString(),
 };
 await logDecision(result);
 return result;
}

/**
 * Throws if there's no identifiable reporter or the Supabase insert fails,
 * instead of quietly returning a fabricated "submitted" report - a report
 * moderators never actually see is worse than an obvious error.
 */
export async function submitReport(payload: {
 targetType: Report['targetType'];
 targetId: string;
 reason: string;
 institutionCode?: string;
}): Promise<Report> {
 const reportId = generateUUID();

 const { data: authData } = await supabase.auth.getUser();
 let reporterId = authData?.user?.id;
 if (!reporterId) {
 const stored = await getSessionUser();
 if (stored?.id) reporterId = stored.id;
 }

 if (!reporterId) {
 throw new Error('You need to be signed in to submit a report.');
 }

  const itemType =
    payload.targetType === 'message'
      ? 'comment'
      : payload.targetType === 'user'
      ? 'user_profile'
      : payload.targetType;

 let targetCampus = payload.institutionCode;
 if (!targetCampus) {
 const { data: profile } = await supabase
 .from('profiles')
 .select('campus_code')
 .eq('id', reporterId)
 .maybeSingle();
 targetCampus = profile?.campus_code || 'GLOBAL';
 }
 if (!targetCampus) targetCampus = 'GLOBAL';

 const { error } = await supabase.from('moderation_queue').insert({
 id: reportId,
 item_type: itemType,
 item_id: payload.targetId,
 reporter_id: reporterId,
 campus_code: targetCampus,
 reason: payload.reason,
 status: 'pending',
 });

 if (error) {
 console.warn('[Moderation] Failed to insert supabase report:', error.message);
 throw new Error('Could not submit your report. Please try again.');
 }

 const created: Report = {
 id: reportId,
 reporterId,
 status: 'open',
 createdAt: new Date().toISOString(),
 ...payload,
 };

 locallyCreatedReports = [created, ...locallyCreatedReports];
 return created;
}

// --- Account suspension (database RPCs: campus scope, hierarchy and audit are enforced there) ---

/** suspend_user_account() / unsuspend_user_account() raise plain sentences - show them, they are meant for the admin. */
function suspensionErrorMessage(message: string | undefined, fallback: string): string {
  const m = (message ?? '').trim();
  return m && m.length < 200 && !/^(PGRST|permission denied|JWT)/i.test(m) ? m : fallback;
}

/** Suspends an account. Throws when the database refuses (scope, hierarchy, last admin...). */
export async function suspendUserAccount(userId: string, reason: string): Promise<void> {
  const cleanReason = reason.trim();
  if (cleanReason.length < 5) throw new Error('A suspension needs a reason (at least 5 characters).');
  const { error } = await supabase.rpc('suspend_user_account', { p_target_user_id: userId, p_reason: cleanReason });
  if (error) {
    console.warn('[Moderation] suspend_user_account failed:', error.message);
    throw new Error(suspensionErrorMessage(error.message, 'Could not suspend this account.'));
  }
}

/** Lifts a suspension via unsuspend_user_account() (campus scoped; only a Super Admin may unsuspend an admin). Audited by the database. */
export async function unsuspendUserAccount(userId: string, reason?: string): Promise<{ changed: boolean }> {
  const { data, error } = await supabase.rpc('unsuspend_user_account', { p_user_id: userId, p_reason: reason?.trim() || null });
  if (error) {
    console.warn('[Moderation] unsuspend_user_account failed:', error.message);
    throw new Error(suspensionErrorMessage(error.message, 'Could not restore this account.'));
  }
  return { changed: (data as { changed?: boolean } | null)?.changed !== false };
}
