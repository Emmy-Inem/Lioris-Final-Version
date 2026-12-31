import { JobListing } from './types';
import { supabase } from './supabase';
import { listSavedItemIds } from './bookmarks';
import { getSessionUser } from '../auth/tokenStorage';
import { generateUUID } from '../utils/uuid';
import { isUserBlocked, isUserMuted } from './connections';
import { getInstitutionForEmail } from './institutions';
import { assertSafeHttpUrl, sanitizeHttpUrl } from '../utils/safeUrl';
import { inferWorkplaceType, inferExperienceLevel } from '../utils/careerFilters';
import { getFriendlyErrorMessage, isMinorRestrictedError } from '../utils/errors';
import { registerSessionCacheClearer } from '../utils/sessionCaches';

export { inferWorkplaceType, inferExperienceLevel };

export interface JobsQuery {
  q?: string;
  type?: JobListing['type'];
  workplaceType?: 'Remote' | 'Hybrid' | 'On-site';
  experienceLevel?: 'Entry level' | 'Mid-Senior level' | 'Executive';
  datePosted?: 'all' | 'past24h' | 'pastWeek' | 'pastMonth';
  savedOnly?: boolean;
  campusCode?: string;
}

// Jobs this session has *successfully* written to Supabase, kept here only
// so they render instantly before the next refetch. There are no bundled
// fixtures: getLocalPool() below holds nothing but those own creations.
let locallyCreatedJobs: JobListing[] = [];

// Sign-out / account switch: the previous account's postings must not be merged into the next account's board.
registerSessionCacheClearer('jobs', () => {
  locallyCreatedJobs = [];
});

function getLocalPool(): JobListing[] {
  return [...locallyCreatedJobs];
}

/** Shared row->JobListing mapping, used by listJobs/listMyJobs/listPendingJobs so the shape never drifts between them. */
function mapJobRow(row: any): JobListing {
  return {
    id: row.id,
    title: row.title,
    company: row.company,
    location: row.location,
    type: row.type as JobListing['type'],
    remote: row.is_remote ?? false,
    workplaceType: inferWorkplaceType(row),
    experienceLevel: inferExperienceLevel(row),
    // A bad stored link (e.g. javascript:) must never reach an opener.
    applyUrl: sanitizeHttpUrl(row.apply_url) ?? '',
    acceptsInAppApplications: row.accepts_in_app_applications ?? false,
    applicationsCount: row.applications_count ?? 0,
    isApproved: row.is_approved ?? true,
    rejectionReason: row.rejection_reason ?? null,
    postedByName: row.poster?.full_name || row.posted_by_name || 'Alumni Network',
    posterId: row.poster_id,
    createdAt: row.created_at,
    description: row.description || '',
    salary: row.salary || undefined,
    campusCode: row.campus_code || 'GLOBAL',
    expiresAt: row.expires_at || undefined,
    isClosed: row.is_closed ?? false,
  };
}

function filterJobs(pool: JobListing[], query: JobsQuery): JobListing[] {
  let results = pool.filter((j) => !isUserBlocked((j as any).posterId) && !isUserMuted((j as any).posterId));
  if (query.type) results = results.filter((j) => j.type === query.type);
  if (query.workplaceType) results = results.filter((j) => j.workplaceType === query.workplaceType);
  if (query.experienceLevel) results = results.filter((j) => j.experienceLevel === query.experienceLevel);
  if (query.savedOnly) results = results.filter((j) => j.isSaved === true);
  if (query.datePosted && query.datePosted !== 'all') {
    const now = Date.now();
    const maxAgeMs =
      query.datePosted === 'past24h'
        ? 24 * 60 * 60 * 1000
        : query.datePosted === 'pastWeek'
        ? 7 * 24 * 60 * 60 * 1000
        : 30 * 24 * 60 * 60 * 1000;
    results = results.filter((j) => now - new Date(j.createdAt).getTime() <= maxAgeMs);
  }
  if (query.campusCode && query.campusCode !== 'GLOBAL') {
    results = results.filter((j) => !j.campusCode || j.campusCode === 'GLOBAL' || j.campusCode === query.campusCode);
  }
  if (query.q) {
    const q = query.q.toLowerCase();
    results = results.filter(
      (j) =>
        j.title.toLowerCase().includes(q) ||
        j.company.toLowerCase().includes(q) ||
        j.location.toLowerCase().includes(q) ||
        (j.description && j.description.toLowerCase().includes(q)) ||
        j.postedByName.toLowerCase().includes(q),
    );
  }
  return results;
}

export async function listJobs(query: JobsQuery = {}): Promise<JobListing[]> {
 try {
 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 let userCampus = query.campusCode;
 let userRole = 'student';

 if (authData?.user?.id) {
 const { data: prof } = await supabase.from('profiles').select('campus_code, role').eq('id', authData.user.id).maybeSingle();
 if (prof?.campus_code && !userCampus) userCampus = prof.campus_code;
 if (prof?.role) userRole = prof.role;
 }

 if (!userCampus && authData?.user?.email) {
   // Domain match, not substring. The previous chain mis-assigned campuses
      // (`includes('oau')` claimed joaustin@unilag.edu.ng for OAU) and hardcoded
      // demo names above the real domain. Every demo account is @ui.edu.ng, so
      // plain domain matching already covers them.
      userCampus = getInstitutionForEmail(authData.user.email)?.code;
 }

 const isStaffOrAdmin = userRole === 'admin' || userRole === 'staff';

 // No .eq('is_approved', true) here any more: RLS itself now decides visibility
 // (approved postings to everyone in scope, plus a poster's own row regardless
 // of status, plus staff/admin see everything) - see 20261001000000_workflow_gaps.sql.
 // Filtering client-side instead lets a poster see their own pending posting.
 // Filter in the database where it is simple, so the page is not capped on rows the client throws away:
 // open (not closed), not expired, and approved or the viewer's own posting. (The client-side filters below
 // stay as defence in depth.)
 let req = supabase
 .from('jobs')
 .select('*, poster:profiles!jobs_poster_id_fkey(full_name, role, avatar_url, campus_code)')
 .eq('is_closed', false)
 .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
 .order('created_at', { ascending: false });
 if (authData?.user?.id && /^[0-9a-f-]{36}$/i.test(authData.user.id)) {
 req = req.or(`is_approved.eq.true,poster_id.eq.${authData.user.id}`);
 } else {
 req = req.eq('is_approved', true);
 }

 if (query.type) {
 req = req.eq('type', query.type);
 }

 const { data, error } = await req;
 if (error) throw error;

 const dbJobs: JobListing[] = (data ?? [])
 .filter((row: any) => !isUserBlocked(row.poster_id) && !isUserMuted(row.poster_id))
 // This is the normal browse feed, not the moderation queue: an unapproved
 // posting only belongs here for its own poster, checking on its review status -
 // never mixed into anyone else's feed just because they happen to be staff/admin.
 .filter((row: any) => row.is_approved === true || row.poster_id === authData?.user?.id)
 // A closed or expired posting is stale - it never belongs in the main
 // browse feed, even for its own poster (they manage it from "My Postings"
 // instead). closeJob() always hides it regardless of expires_at.
 .filter((row: any) => row.is_closed !== true && (!row.expires_at || new Date(row.expires_at).getTime() > Date.now()))
    .filter((row: any) => {
      if (isStaffOrAdmin && (!query.campusCode || query.campusCode === 'ALL')) return true;
      const targetCampus = (userCampus || 'GLOBAL').toUpperCase();
      if (targetCampus === 'ALL') return true;
      const rowCampus = (row.campus_code || 'GLOBAL').toUpperCase();
      if (targetCampus === 'GLOBAL') {
        return rowCampus === 'GLOBAL' || !!row.is_remote;
      }
      return rowCampus === targetCampus || rowCampus === 'GLOBAL' || !!row.is_remote;
    })
 .map(mapJobRow);

 // Merge unique - local pool only ever contributes this session's own
 // just-created jobs.
 const merged = [...dbJobs];
 const scopedQuery = { ...query, campusCode: isStaffOrAdmin && !query.campusCode ? undefined : userCampus };
 for (const item of getLocalPool()) {
 if (!merged.some((j) => j.id === item.id) && !isUserBlocked((item as any).posterId) && !isUserMuted((item as any).posterId)) {
 merged.push(item);
 }
 }

 try {
   const jobIds = merged.map((j) => j.id);
   const savedIds = await listSavedItemIds('job', jobIds);
   for (const j of merged) {
     j.isSaved = savedIds.has(j.id);
   }
 } catch {
   // best effort for saved decoration
 }

 return filterJobs(merged, scopedQuery);
 } catch (err) {
 // A real failure is rethrown: showing only this session's local pool as if it were the whole board made
 // "the query failed" look identical to "there are no jobs". Callers render an error state with Retry.
 console.warn('[Jobs] Supabase listJobs error:', err);
 throw new Error('Could not load opportunities. Please check your connection and try again.');
 }
}

export interface CreateJobQuestionInput {
  text: string;
  type: 'text' | 'yes_no';
  required: boolean;
}

export interface CreateJobPayload {
  title: string;
  company: string;
  location: string;
  type: JobListing['type'];
  remote?: boolean;
  workplaceType?: 'Remote' | 'Hybrid' | 'On-site';
  experienceLevel?: 'Entry level' | 'Mid-Senior level' | 'Executive';
  /** External apply link. Optional when acceptsInAppApplications is true. */
  applyUrl?: string;
  /** Accept CV + screening-question applications inside Lioris. Defaults to true. */
  acceptsInAppApplications?: boolean;
  questions?: CreateJobQuestionInput[];
  salary?: string;
  description?: string;
  campusCode?: string;
}

/**
 * Throws if the Supabase insert fails or there's no authenticated poster,
 * instead of quietly returning a fabricated "success" job. Callers must
 * catch this and show a real error - see CreateJobModal.
 */
export async function createJob(payload: CreateJobPayload): Promise<JobListing> {
  const acceptsInApp = payload.acceptsInAppApplications ?? true;
  const applyUrl = payload.applyUrl?.trim() ? assertSafeHttpUrl(payload.applyUrl, 'The apply link') : '';
  if (!acceptsInApp && !applyUrl) {
    throw new Error('Add an external apply link, or turn on in-app applications.');
  }
  const jobId = generateUUID();
  const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
  let realPosterId = authData?.user?.id;
  const sessionUser = await getSessionUser();

  if (!realPosterId && sessionUser?.id) {
    realPosterId = sessionUser.id;
  }

  if (!realPosterId) {
    throw new Error('You need to be signed in to post an opportunity.');
  }

  let profileRow: { full_name?: string | null; campus_code?: string | null } | null = null;
  try {
    const { data } = await supabase.from('profiles').select('full_name, campus_code').eq('id', realPosterId).maybeSingle();
    profileRow = data;
  } catch {
    // ignore
  }

  const posterName = profileRow?.full_name || sessionUser?.fullName || authData?.user?.user_metadata?.full_name || 'Alumni Member';
  const campusCode = payload.campusCode || profileRow?.campus_code || (sessionUser as any)?.campusCode || 'GLOBAL';

  const isRemote = payload.remote ?? payload.workplaceType === 'Remote';

  const { error } = await supabase.from('jobs').insert({
    id: jobId,
    poster_id: realPosterId,
    campus_code: campusCode,
    title: payload.title,
    company: payload.company,
    location: payload.location,
    type: payload.type,
    is_remote: isRemote,
    apply_url: applyUrl || null,
    accepts_in_app_applications: acceptsInApp,
    salary: payload.salary || null,
    description: payload.description || null,
    posted_by_name: posterName,
  });

  if (error) {
    console.warn('[Jobs] Supabase insert error:', error.message);
    // A limited minor account is told why (and what unlocks it) instead of being asked to retry.
    if (isMinorRestrictedError(error)) throw new Error(getFriendlyErrorMessage(error));
    throw new Error('Could not publish this opportunity. Please try again.');
  }

  const questions = (payload.questions ?? []).filter((q) => q.text.trim());
  if (acceptsInApp && questions.length > 0) {
    const { error: qError } = await supabase.from('job_questions').insert(
      questions.map((q, i) => ({
        job_id: jobId,
        question_text: q.text.trim(),
        question_type: q.type,
        is_required: q.required,
        order_index: i,
      })),
    );
    // Non-fatal: the job itself is already live; a poster can add questions later.
    if (qError) console.warn('[Jobs] Could not save screening questions:', qError.message);
  }

  const created: JobListing = {
    id: jobId,
    title: payload.title,
    company: payload.company,
    location: payload.location,
    type: payload.type,
    remote: isRemote,
    workplaceType: payload.workplaceType ?? (isRemote ? 'Remote' : 'On-site'),
    experienceLevel: payload.experienceLevel ?? 'Entry level',
    salary: payload.salary,
    description: payload.description,
    applyUrl,
    acceptsInAppApplications: acceptsInApp,
    applicationsCount: 0,
    // Optimistic placeholder only - the moderation trigger decides the real
    // value server-side (false for a non-staff/admin poster), and the next
    // listJobs() refetch replaces this local entry with the DB row.
    isApproved: true,
    postedByName: posterName,
    campusCode,
    createdAt: new Date().toISOString(),
  };

  locallyCreatedJobs = [created, ...locallyCreatedJobs];
  return created;
}

/**
 * Every job the signed-in user has posted, any review/closed/expiry status -
 * backs the "My Postings" view. Throws on a real Supabase error instead of
 * quietly returning [] - a poster with postings that failed to load must not
 * see the same "nothing here" empty state as a poster with none at all.
 */
export async function listMyJobs(): Promise<JobListing[]> {
  const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
  const uid = authData?.user?.id;
  if (!uid) return [];
  const { data, error } = await supabase
    .from('jobs')
    .select('*, poster:profiles!jobs_poster_id_fkey(full_name)')
    .eq('poster_id', uid)
    .order('created_at', { ascending: false });
  if (error) {
    console.warn('[Jobs] listMyJobs error:', error.message);
    throw new Error('Could not load your postings. Please try again.');
  }
  return (data ?? []).map(mapJobRow);
}

export interface UpdateJobPayload {
  title?: string;
  company?: string;
  location?: string;
  type?: JobListing['type'];
  remote?: boolean;
  applyUrl?: string;
  acceptsInAppApplications?: boolean;
  salary?: string;
  description?: string;
}

/**
 * Edits an existing posting in place. RLS already restricts this to the
 * poster (and staff/admin) - see "Posters, admins and staff can update jobs"
 * in supabase_schema.sql. Moderation fields (is_approved/approved_by/
 * approved_at/rejection_reason) are untouched here and cannot be forged by a
 * non-staff poster anyway - enforce_job_moderation() pins them to their
 * previous value on any UPDATE from a non-admin/staff caller.
 */
export async function updateJob(jobId: string, payload: UpdateJobPayload): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (payload.title !== undefined) patch.title = payload.title;
  if (payload.company !== undefined) patch.company = payload.company;
  if (payload.location !== undefined) patch.location = payload.location;
  if (payload.type !== undefined) patch.type = payload.type;
  if (payload.remote !== undefined) patch.is_remote = payload.remote;
  if (payload.acceptsInAppApplications !== undefined) patch.accepts_in_app_applications = payload.acceptsInAppApplications;
  if (payload.salary !== undefined) patch.salary = payload.salary || null;
  if (payload.description !== undefined) patch.description = payload.description || null;
  if (payload.applyUrl !== undefined) {
    const applyUrl = payload.applyUrl.trim() ? assertSafeHttpUrl(payload.applyUrl, 'The apply link') : '';
    patch.apply_url = applyUrl || null;
  }

  // Caller (CreateJobModal's edit mode) always sends the full current state,
  // not a sparse patch, so this mirrors createJob's own guard rather than
  // trying to reconstruct "what would the row look like after this partial
  // update" - the DB's jobs_has_an_apply_path CHECK is the final backstop.
  if (payload.acceptsInAppApplications === false && !payload.applyUrl?.trim()) {
    throw new Error('Add an external apply link, or turn on in-app applications.');
  }

  const { data, error } = await supabase.from('jobs').update(patch).eq('id', jobId).select('id');
  if (error) {
    if (/jobs_has_an_apply_path/i.test(error.message)) {
      throw new Error('Add an external apply link, or turn on in-app applications.');
    }
    console.warn('[Jobs] updateJob error:', error.message);
    throw new Error('Could not update this posting. Please try again.');
  }
  if (!data || data.length === 0) {
    throw new Error('Could not update this posting: it was not found, or you do not have permission to edit it.');
  }
}

/** Soft-closes a posting: hides it from the browse feed immediately, regardless of expires_at, without deleting its history (applicants, applications_count). */
export async function closeJob(jobId: string): Promise<void> {
  const { data, error } = await supabase.from('jobs').update({ is_closed: true }).eq('id', jobId).select('id');
  if (error) {
    console.warn('[Jobs] closeJob error:', error.message);
    throw new Error('Could not close this posting. Please try again.');
  }
  if (!data || data.length === 0) {
    throw new Error('Could not close this posting: it was not found, or you do not have permission to update it.');
  }
}

/** Reopens a previously closed posting (does not touch expires_at). */
export async function reopenJob(jobId: string): Promise<void> {
  const { data, error } = await supabase.from('jobs').update({ is_closed: false }).eq('id', jobId).select('id');
  if (error) {
    console.warn('[Jobs] reopenJob error:', error.message);
    throw new Error('Could not reopen this posting. Please try again.');
  }
  if (!data || data.length === 0) {
    throw new Error('Could not reopen this posting: it was not found, or you do not have permission to update it.');
  }
}

/** Permanently deletes a posting (and, via ON DELETE CASCADE, its questions and applications). RLS-enforced to the poster (and staff/admin). */
export async function deleteJob(jobId: string): Promise<void> {
  const { data, error } = await supabase.from('jobs').delete().eq('id', jobId).select('id');
  if (error) {
    console.warn('[Jobs] deleteJob error:', error.message);
    throw new Error('Could not delete this posting. Please try again.');
  }
  if (!data || data.length === 0) {
    throw new Error('Could not delete this posting: it was not found, or you do not have permission to delete it.');
  }
  locallyCreatedJobs = locallyCreatedJobs.filter((j) => j.id !== jobId);
}

// --- Admin moderation ---

/**
 * Every job awaiting review - admin/staff only (RLS-enforced). Throws on a
 * real Supabase error instead of quietly returning [] - the moderation queue
 * must never render "all caught up" when the fetch itself actually failed.
 */
export async function listPendingJobs(): Promise<JobListing[]> {
  const { data, error } = await supabase
    .from('jobs')
    .select('*, poster:profiles!jobs_poster_id_fkey(full_name)')
    .eq('is_approved', false)
    // A rejected posting carries rejected_at and leaves the queue; it comes back only when its poster
    // edits it (the moderation trigger clears rejected_at on a resubmission).
    .is('rejected_at', null)
    .order('created_at', { ascending: true });
  if (error) {
    console.warn('[Jobs] listPendingJobs error:', error.message);
    throw new Error('Could not load pending postings. Please try again.');
  }
  return (data ?? []).map(mapJobRow);
}

export async function approveJob(id: string): Promise<void> {
  const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
  const { data, error } = await supabase
    .from('jobs')
    .update({ is_approved: true, approved_by: authData?.user?.id ?? null, approved_at: new Date().toISOString(), rejection_reason: null, rejected_at: null })
    .eq('id', id)
    .select('id, poster_id, title')
    .maybeSingle();
  if (error) {
    console.warn('[Jobs] approveJob error:', error.message);
    throw new Error('Could not approve this posting. Please try again.');
  }
  if (!data) {
    throw new Error('Could not approve this posting: it was not found, or you do not have permission to moderate it.');
  }
  if (data.poster_id) {
    try {
      const { createNotification } = await import('./notifications');
      await createNotification({
        recipientId: data.poster_id,
        type: 'system',
        title: 'Job posting approved!',
        body: `Your opportunity "${data.title || 'your job listing'}" has been approved and is now live on the career board.`,
        deepLinkPath: '/jobs',
      });
    } catch (err) {
      console.warn('[Jobs] approveJob notification failed:', err);
    }
  }
}

export async function rejectJob(id: string, reason?: string): Promise<void> {
  const cleanReason = reason || 'Did not meet posting standards.';
  const { data, error } = await supabase
    .from('jobs')
    .update({ is_approved: false, rejection_reason: cleanReason, rejected_at: new Date().toISOString(), approved_by: null, approved_at: null })
    .eq('id', id)
    .select('id, poster_id, title')
    .maybeSingle();
  if (error) {
    console.warn('[Jobs] rejectJob error:', error.message);
    throw new Error('Could not reject this posting. Please try again.');
  }
  if (!data) {
    throw new Error('Could not reject this posting: it was not found, or you do not have permission to moderate it.');
  }

  // Tell the poster why - a bare "not approved" with no reason and no
  // notification left them with zero visibility into what to fix. Best-effort:
  // the rejection itself must not fail just because the notification write did.
  if (data?.poster_id) {
    try {
      const { createNotification } = await import('./notifications');
      await createNotification({
        recipientId: data.poster_id,
        type: 'moderation',
        title: 'Job posting rejected',
        body: `Your posting "${data.title || 'your job listing'}" was not approved. Reason: ${cleanReason}`,
        deepLinkPath: '/jobs',
      });
    } catch (err) {
      console.warn('[Jobs] rejectJob notification failed:', err);
    }
  }
}
