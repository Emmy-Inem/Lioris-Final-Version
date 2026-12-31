import * as Linking from 'expo-linking';
import { Platform } from 'react-native';
import { Post, PostPoll, PostStatus, PostVisibilityScope } from './types';
import { supabase } from './supabase';
import { listSavedItemIds } from './bookmarks';
import { isUserBlocked, isUserMuted } from './connections';
import { getInstitutionForEmail } from './institutions';
import { createNotification } from './notifications';
import { getSessionUser } from '../auth/tokenStorage';
import { generateUUID } from '../utils/uuid';
import { escapePostgrestLike } from '../utils/postgrest';
import { assertSafeHttpUrl } from '../utils/safeUrl';
import { isBotPost, isBotVisibilityEnabled } from '../utils/botVisibility';
import { isSuperAdminIdentity, resolveCampusReadScope } from '../utils/campusAccess';
import { getOwnProfileRow } from './profile';
import { isPermissionRefusal, refusalMessage } from '../utils/permissionErrors';
import { primeSignedUrls } from './signedUrls';
import { uploadMediaFile } from './storage';
import { pageMayHaveMore } from '../utils/pagination';
import { extractMentionHandles } from '../utils/mentions';

// Posts this session has *successfully* written to Supabase, kept here
// only so they render instantly before the next refetch (and so
// update/delete on this session's own posts can find them locally). Never
// seeded with fixtures: the member's own just-created posts are the only
// thing that is ever merged into a feed on top of what the database returned.
let locallyCreatedPosts: Post[] = [];

/** Sign-out / account switch: nothing created in the previous session may appear for the next account. */
export function clearPostsSessionCache(): void {
  locallyCreatedPosts = [];
  for (const key of Object.keys(locallyCreatedComments)) delete locallyCreatedComments[key];
}

/**
 * PostgREST fails the *entire* query when an embedded relationship is
 * missing (PGRST200), not just the embed - so a single absent table used
 * to blank the whole feed instead of costing us one column. Degrade
 * through progressively simpler selects so the posts themselves still
 * load when the author join or the likes join isn't resolvable.
 */
const POST_SELECT_LADDER = [
  '*, profiles:author_id(full_name, role, avatar_url, campus_code, verification_status), post_likes(user_id)',
  '*, profiles:author_id(full_name, role, avatar_url, campus_code, verification_status)',
  '*',
] as const;

/** True for the PostgREST errors that mean "this embed can't be resolved". */
function isMissingRelationshipError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === 'PGRST200' ||
    error.code === 'PGRST204' ||
    /schema cache|relationship|does not exist/i.test(error.message ?? '')
  );
}

async function selectPostsWithFallback(
  build: (select: string) => any,
): Promise<{ rows: any[]; degraded: boolean }> {
  let lastError: any = null;

  for (let i = 0; i < POST_SELECT_LADDER.length; i++) {
    const { data, error } = await build(POST_SELECT_LADDER[i]);
    if (!error) return { rows: data ?? [], degraded: i > 0 };

    lastError = error;
    if (!isMissingRelationshipError(error)) break;

    console.warn(
      `[Posts] Select "${POST_SELECT_LADDER[i]}" rejected (${error.code}: ${error.message}); retrying with a simpler projection.`,
    );
  }

  throw lastError;
}

// ---------------------------------------------------------------------------
// Shared helpers (auth, polls, reposts/bookmarks decoration)
// ---------------------------------------------------------------------------

/** The signed-in user's id, falling back to the stored session when offline. */
async function currentUserId(): Promise<string | undefined> {
  try {
    // getSession() reads the stored session; getUser() was a network round trip on every call.
    const { data } = await supabase.auth.getSession();
    if (data?.session?.user?.id) return data.session.user.id;
  } catch {
    // fall through to the stored session below
  }
  try {
    const stored = await getSessionUser();
    return stored?.id ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Turns a stored poll_data blob into a PostPoll for ONE viewer.
 *
 * `isVotedByMe` is per-viewer and is deliberately NOT read out of the blob. It
 * used to be stored there, which meant every viewer saw whoever-voted-last's
 * selection as their own and one person changing their vote changed it on
 * everybody's screen. It now comes from the viewer's own post_poll_votes row
 * (`myOptionId`); any flag left in the stored JSON is discarded here, and the
 * database strips it on write anyway (trg_strip_poll_is_voted_by_me).
 *
 * The per-option `votes` and `totalVotes` numbers stay in the blob, but they
 * are maintained by a trigger on post_poll_votes - the client only ever reads
 * them. `closesAt` absent (legacy polls) = never closes.
 */
function decoratePoll(raw: any, myOptionId?: string | null): PostPoll | undefined {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.options)) return undefined;
  const closesAt: string | undefined = raw.closesAt || undefined;
  const options = raw.options.map((o: any) => ({
    id: o.id,
    label: o.label,
    votes: o.votes || 0,
    isVotedByMe: !!myOptionId && o.id === myOptionId,
  }));
  return {
    ...raw,
    options,
    totalVotes: raw.totalVotes ?? options.reduce((n: number, o: any) => n + (o.votes || 0), 0),
    closesAt,
    isClosed: !!closesAt && new Date(closesAt).getTime() <= Date.now(),
  } as PostPoll;
}

function isPollClosed(poll: { closesAt?: string } | null | undefined): boolean {
  return !!poll?.closesAt && new Date(poll.closesAt).getTime() <= Date.now();
}

/** The caller's own poll choices for a page of posts, in one query. */
async function myPollVotes(postIds: string[], viewerId: string): Promise<Map<string, string>> {
  const withPolls = postIds.filter(Boolean);
  if (withPolls.length === 0) return new Map();
  try {
    const { data, error } = await supabase
      .from('post_poll_votes')
      .select('post_id, option_id')
      .eq('user_id', viewerId)
      .in('post_id', withPolls);
    if (error) throw error;
    return new Map((data ?? []).map((r: any) => [r.post_id as string, r.option_id as string]));
  } catch (err) {
    console.warn('[Posts] Could not read poll votes:', err);
    return new Map();
  }
}

/**
 * Fills in isRepostedByMe / isBookmarkedByMe, and each poll's per-viewer
 * isVotedByMe, for a whole page of posts with exactly THREE queries - never
 * one per card. A failure here is never fatal: the flags stay false and the
 * buttons render in their neutral state.
 */
async function decorateViewerState(posts: Post[], viewerId?: string): Promise<Post[]> {
  if (!viewerId || posts.length === 0) return posts;
  const ids = Array.from(new Set(posts.map((p) => p.id)));
  const pollIds = posts.filter((p) => p.poll).map((p) => p.id);

  const [repostedIds, bookmarkedIds, pollVotes] = await Promise.all([
    (async () => {
      try {
        const { data, error } = await supabase
          .from('post_reposts')
          .select('post_id')
          .eq('user_id', viewerId)
          .in('post_id', ids);
        if (error) throw error;
        return new Set((data ?? []).map((r: any) => r.post_id as string));
      } catch (err) {
        console.warn('[Posts] Could not read repost state:', err);
        return new Set<string>();
      }
    })(),
    listSavedItemIds('post', ids).catch(() => new Set<string>()),
    myPollVotes(pollIds, viewerId),
  ]);

  return posts.map((p) => ({
    ...p,
    isRepostedByMe: repostedIds.has(p.id),
    isBookmarkedByMe: bookmarkedIds.has(p.id),
    // Re-derive the poll for THIS viewer from their own vote row.
    poll: p.poll ? decoratePoll(p.poll, pollVotes.get(p.id) ?? null) : p.poll,
  }));
}

/**
 * pg_cron is NOT enabled on production yet, so nothing server-side flips a due
 * scheduled post to published (see supabase_posts_features_2026.md). This is
 * the fallback: whenever the author lists their own posts we publish THEIR OWN
 * due rows with a normal authenticated UPDATE, which the existing author
 * UPDATE policy already allows. It is one cheap indexed update, it never
 * touches anyone else's rows, and callers must not await it on the hot path -
 * a failure is logged and ignored.
 */
async function publishOwnDueScheduledPosts(userId: string): Promise<number> {
  try {
    const { data, error } = await supabase
      .from('posts')
      .update({ status: 'published', created_at: new Date().toISOString() })
      .eq('author_id', userId)
      .eq('status', 'scheduled')
      .lte('scheduled_at', new Date().toISOString())
      .select('id');
    if (error) throw error;
    return data?.length ?? 0;
  } catch (err) {
    console.warn('[Posts] Could not publish due scheduled posts:', err);
    return 0;
  }
}

/** One row -> one Post. Used by every list so the shapes cannot drift apart. */
function mapPostRow(row: any, viewerId?: string): Post {
  const isGlobal = row.visibility_scope === 'global' || row.campus_code === 'GLOBAL';
  const poll = decoratePoll(row.poll_data);
  // image_urls is the new source of truth; older rows (or a deployed table
  // that predates it, see OPTIONAL_POST_COLUMNS) only ever had image_url.
  const imageUrls: string[] | undefined = Array.isArray(row.image_urls) && row.image_urls.length > 0
    ? row.image_urls
    : row.image_url
    ? [row.image_url]
    : undefined;
  return {
    id: row.id,
    authorId: row.author_id,
    authorName: row.profiles?.full_name || row.author_name || 'Campus Student',
    authorRole: (row.profiles?.role || row.author_role || 'student') as any,
    authorVerified: row.profiles?.verification_status === 'verified' || row.profiles?.role === 'admin',
    authorAvatarUrl: row.profiles?.avatar_url || null,
    title: row.title,
    content: row.content,
    category: row.category || 'General',
    // Audience comes from audience_scope; visibility_scope is the institution
    // axis and belongs to scopeVisibility below.
    visibilityScope: (row.audience_scope as any) || 'global',
    scopeVisibility: isGlobal ? 'global' : 'campus',
    institutionCode: isGlobal ? undefined : row.campus_code,
    likesCount: row.likes_count || 0,
    commentsCount: row.comments_count || 0,
    repostsCount: row.reposts_count || 0,
    isLikedByMe: viewerId ? (row.post_likes ?? []).some((l: any) => l.user_id === viewerId) : false,
    isPinned: !!row.is_pinned,
    createdAt: row.created_at,
    imageUrl: row.image_url,
    imageUrls,
    videoUrl: row.video_url,
    courseTags: row.course_tags || undefined,
    poll,
    pollQuestion: poll?.question,
    status: (row.status as PostStatus) || 'published',
    scheduledAt: row.scheduled_at || undefined,
  };
}

export interface FeedQuery {
 scope?: PostVisibilityScope;
 category?: string;
 q?: string;
 /** The viewing user's own institution - enforces the hard rule that campus-scoped posts from OTHER universities are never shown, regardless of viewScope. */
 viewerInstitutionCode?: string;
 /**
  * The Global/My Campus toggle.
  * 'campus' (default) = the viewer's OWN campus posts only, no global ones.
  * 'global' = the viewer's own campus posts PLUS global (cross-university) ones.
  * Either way a campus post from ANOTHER university is never shown.
  */
 viewScope?: 'campus' | 'global';
  /** Verified super-admin-only: include campus-scoped threads from every institution. */
  includeAllCampuses?: boolean;
  /** Show the local pool (this session's own just-created posts) instead of throwing when the request fails. Signed-out previews always do. */
  allowOffline?: boolean;
  showBots?: boolean;
  /** Internal: the viewer's id, so their own posts are never filtered out of their feed. */
  viewerId?: string;
  /**
   * 0-based page past the first. Only takes effect when `pageSize` is also
   * given - omitting both preserves the previous unbounded fetch for callers
   * that aren't paginating (e.g. the community-stats pool), matching the
   * `page`/`pageSize` convention in `src/api/resources.ts`.
   */
  page?: number;
  /** Rows per page from the database, before client-side filtering. Omit for an unbounded fetch. */
  pageSize?: number;
}

function filterPosts(pool: Post[], query: FeedQuery): Post[] {
  let results = pool.filter((p) => !isUserBlocked(p.authorId) && !isUserMuted(p.authorId));

  const shouldFilterBots = query.showBots === false || (!query.showBots && !isBotVisibilityEnabled());
  if (shouldFilterBots) {
    results = results.filter((p) => !isBotPost(p));
  }

  // Non-published rows (drafts, scheduled) never belong in a feed. RLS already
  // hides other people's; this also hides the author's own from their feed.
  results = results.filter((p) => (p.status ?? 'published') === 'published');

  // Institution scoping. The product rule:
  //   'campus' (default) -> the viewer's OWN campus posts ONLY (no global ones)
  //   'global'           -> the viewer's own campus posts PLUS global ones
  // and in BOTH modes a campus post belonging to another university is never
  // shown. This used to be the other way round: 'global' showed only global
  // posts, and 'campus' mixed campus with global - so "My Campus" was full of
  // cross-university chatter and "Global" hid the user's own campus entirely.
  const viewerCode = query.viewerInstitutionCode?.toUpperCase();
  const isGlobalPost = (p: Post) => p.scopeVisibility === 'global' || !p.institutionCode || p.institutionCode === 'GLOBAL';
  // A viewer's own post always stays in their feed: publishing to "All Universities" while looking at My Campus
  // used to make the thread vanish ("Thread published" and nothing there).
  const isOwnCampusPost = (p: Post) =>
    (!!query.viewerId && p.authorId === query.viewerId) ||
    (!!viewerCode && !!p.institutionCode && p.institutionCode.toUpperCase() === viewerCode);

  if (query.includeAllCampuses) {
    // Super-admin authorization is established inside listFeedPosts before
    // this flag can reach the filter. Campus/global badges remain on every
    // post so the combined network is still attributable.
  } else if (query.viewScope === 'global') {
    // Own campus + global. Without a known viewer campus we can only be sure
    // about the global ones, so those are all that is shown.
    results = results.filter((p) => isGlobalPost(p) || isOwnCampusPost(p));
  } else if (viewerCode) {
    results = results.filter((p) => isOwnCampusPost(p));
  } else {
    // Unknown identity/campus must fail closed. Without this branch a failed
    // profile lookup made the campus feed include every institution.
    results = results.filter((p) => isGlobalPost(p));
  }

  // 'global' is the broadest portal scope (staff/alumni/admin forum routes all
  // pass scope="global") and is meant to mean "no audience restriction - show
  // every thread regardless of who it targets." The old
  // `p.visibilityScope === query.scope || p.visibilityScope === 'global'` check
  // collapses to just "=== 'global'" when query.scope IS 'global', which
  // inverted that intent: it hid every thread posted with the composer's
  // default "My Campus" audience (audience_scope 'student') from the staff,
  // alumni, and admin Forum views entirely - those roles could only ever see
  // threads explicitly marked "All Universities," while students saw
  // everything. That's most of the real content in the demo data.
  if (query.scope && query.scope !== 'global') {
    results = results.filter((p) => p.visibilityScope === query.scope || p.visibilityScope === 'global');
  }
  if (query.category) {
    results = results.filter((p) => p.category.toLowerCase() === query.category!.toLowerCase());
  }
  if (query.q) {
    const q = query.q.toLowerCase();
    results = results.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.content.toLowerCase().includes(q) ||
        p.authorName.toLowerCase().includes(q),
    );
  }
  return results;
}

const DEFAULT_FEED_PAGE_SIZE = 100;

export interface FeedPage {
  posts: Post[];
  /** False only when the database itself ran out of rows (not when client-side filters emptied the page). */
  hasMore: boolean;
}

export async function listFeedPosts(query: FeedQuery = {}): Promise<Post[]> {
  return (await loadFeedPage(query)).posts;
}

/** One page for the infinite feed: the posts plus whether the database may hold more after this page. */
export async function listFeedPostsPage(query: FeedQuery = {}): Promise<FeedPage> {
  const { posts, rowCount } = await loadFeedPage(query);
  return { posts, hasMore: pageMayHaveMore(rowCount, query.pageSize ?? DEFAULT_FEED_PAGE_SIZE) };
}

async function loadFeedPage(query: FeedQuery): Promise<{ posts: Post[]; rowCount: number }> {
  let viewerInstitutionCode: string | undefined;
  let includeAllCampuses = false;
  let hadSession = false;
  try {
    // getSession() is local; getUser() was a network round trip on every feed load.
    const { data: sessionData } = await supabase.auth.getSession();
    const authData = { user: sessionData?.session?.user ?? null };
    const stored = await getSessionUser();
    const viewerId = authData?.user?.id;
    hadSession = !!viewerId;
    let profile: any = null;
    if (viewerId) {
      const { data } = await supabase
        .from('profiles')
        .select('role, admin_role, campus_code')
        .eq('id', viewerId)
        .maybeSingle();
      profile = data;
    }
    const identity = {
      role: profile?.role || stored?.actualRole || authData?.user?.user_metadata?.role,
      adminRole: profile?.admin_role || stored?.adminRole || authData?.user?.user_metadata?.admin_role,
      campusCode:
        profile?.campus_code ||
        stored?.campusCode || authData?.user?.user_metadata?.campus_code ||
        (authData?.user?.email ? getInstitutionForEmail(authData.user.email)?.code : undefined),
      email: authData?.user?.email || stored?.email,
    };
    const resolvedCampus = resolveCampusReadScope(identity, query.viewerInstitutionCode);
    includeAllCampuses = isSuperAdminIdentity(identity) && (query.includeAllCampuses === true || resolvedCampus === 'ALL');
    viewerInstitutionCode = includeAllCampuses || resolvedCampus === 'GLOBAL' ? undefined : resolvedCampus;

    const { rows } = await selectPostsWithFallback((select) => {
      // `id` breaks ties between posts created in the same instant: without it offset pages can repeat or skip rows.
      let dbQuery = supabase.from('posts').select(select).order('created_at', { ascending: false }).order('id', { ascending: false });
      if (query.category) {
        dbQuery = dbQuery.ilike('category', `%${escapePostgrestLike(query.category)}%`);
      }
      // Only the viewer's own like row is needed to know "did I like it?" (the counter is a column). Embedding every
      // liker of every post made a page of 1000 posts carry tens of thousands of rows.
      if (viewerId && select.includes('post_likes')) {
        dbQuery = dbQuery.eq('post_likes.user_id', viewerId);
      }
      // Narrow by campus IN THE DATABASE. RLS lets a student read their campus plus every campus's global posts, and
      // this used to fetch a full page of all of it and throw most away in the browser - so "My Campus" pages came
      // back short and the list stopped early. Codes are alphanumeric, so they are safe inside the filter string.
      if (!includeAllCampuses) {
        const code = viewerInstitutionCode && /^[A-Za-z0-9_-]{1,32}$/.test(viewerInstitutionCode) ? viewerInstitutionCode : undefined;
        const own = viewerId ? `,author_id.eq.${viewerId}` : '';
        // Campus codes are stored upper-case. `.eq` on the upper-cased code, never `.ilike`: `_` is an ilike wildcard.
        const campusEq = code ? code.toUpperCase() : undefined;
        if (query.viewScope === 'global') {
          dbQuery = dbQuery.or(`${campusEq ? `campus_code.eq.${campusEq},` : ''}campus_code.eq.GLOBAL,campus_code.is.null,visibility_scope.eq.global${own}`);
        } else if (campusEq) {
          dbQuery = dbQuery.or(`campus_code.eq.${campusEq}${own}`);
        } else {
          dbQuery = dbQuery.or(`campus_code.eq.GLOBAL,campus_code.is.null,visibility_scope.eq.global${own}`);
        }
      }
      // Search is applied in the database too: filtering only the newest page client-side meant older posts could
      // never be found. filterPosts() still runs afterwards as a second pass (it also matches the author's name).
      const searchTerm = query.q ? escapePostgrestLike(query.q).replace(/[*]/g, ' ').replace(/\s+/g, ' ').trim() : '';
      if (searchTerm) {
        dbQuery = dbQuery.or(`title.ilike.%${searchTerm}%,content.ilike.%${searchTerm}%`);
      }
      // No caller gets an unbounded feed: without a page size the query used to return up to 1000 posts.
      const pageSize = query.pageSize ?? DEFAULT_FEED_PAGE_SIZE;
      const page = Math.max(0, query.page ?? 0);
      const offset = page * pageSize;
      dbQuery = dbQuery.range(offset, offset + pageSize - 1);
      return dbQuery;
    });

    const dbPosts: Post[] = rows.map((row: any) => mapPostRow(row, viewerId));

    // Merge unique - local pool only ever contributes this session's own
    // just-created posts. Only on the first page: they're always the
    // newest posts, so they would otherwise be re-shown at the top of every
    // later page too.
    const isFirstPage = (query.page ?? 0) === 0;
    const merged = [...dbPosts];
    if (isFirstPage) {
      for (const p of locallyCreatedPosts) {
        if (!merged.some((m) => m.id === p.id)) {
          merged.push(p);
        }
      }
    }
    // Drafts/scheduled rows are dropped by filterPosts (the author's own come
    // back from the database; everyone else's are already hidden by RLS).
    const visible = filterPosts(merged, { ...query, viewerInstitutionCode, includeAllCampuses, viewerId });
    const decorated = await decorateViewerState(visible, viewerId);
    const mediaToPrime: string[] = [];
    for (const p of decorated) {
      if (p.imageUrl) mediaToPrime.push(p.imageUrl);
      if (p.imageUrls) mediaToPrime.push(...p.imageUrls);
    }
    if (mediaToPrime.length > 0) {
      void primeSignedUrls('campus-media', mediaToPrime);
    }
    return { posts: decorated, rowCount: rows.length };
  } catch (err) {
    // A real failure must reach React Query (error state + retry) instead of coming back as a successful, cached
    // feed. The local pool is only for signed-out previews or an explicit allowOffline.
    if (hadSession && !query.allowOffline) throw err;
    console.warn('[Posts] listFeedPosts failed, showing local pool only:', err);
    const isFirstPage = (query.page ?? 0) === 0;
    return {
      posts: filterPosts(isFirstPage ? [...locallyCreatedPosts] : [], {
        ...query,
        viewerInstitutionCode,
        includeAllCampuses,
      }),
      rowCount: 0,
    };
  }
}

const PROFILE_POST_SELECT =
  '*, profiles:author_id(full_name, role, avatar_url, campus_code, verification_status), post_likes(user_id)';

/**
 * A profile's posts: the published posts they authored UNION the posts they
 * reposted (those carry `repostOf`). Drafts and scheduled posts are never
 * included - they have their own screens.
 *
 * Reposts were invisible here before, because there was no post_reposts table:
 * a repost only bumped a counter, so it never showed up anywhere.
 */
export async function listMyPosts(userId?: string): Promise<Post[]> {
  const targetUid = userId || (await currentUserId());
  const viewerId = await currentUserId();

  try {
    if (targetUid) {
      // pg_cron fallback - only ever touches the caller's own rows, and is
      // deliberately not awaited so it cannot slow the profile down.
      if (viewerId && targetUid === viewerId) void publishOwnDueScheduledPosts(viewerId);

      const [authoredRes, repostRes] = await Promise.all([
        supabase
          .from('posts')
          .select(PROFILE_POST_SELECT)
          .eq('author_id', targetUid)
          .order('created_at', { ascending: false }),
        supabase
          .from('post_reposts')
          .select('post_id, created_at')
          .eq('user_id', targetUid)
          .order('created_at', { ascending: false }),
      ]);

      if (authoredRes.error) throw authoredRes.error;

      const authored: Post[] = (authoredRes.data ?? [])
        .map((row: any) => mapPostRow(row, viewerId))
        .filter((p) => (p.status ?? 'published') === 'published');

      let reposted: Post[] = [];
      if (repostRes.error) {
        // post_reposts missing (migration not applied yet) - authored posts
        // still render instead of the whole profile going blank.
        console.warn('[Posts] Could not read reposts for this profile:', repostRes.error.message);
      } else if ((repostRes.data ?? []).length > 0) {
        const repostedAtById = new Map<string, string>();
        for (const r of repostRes.data as any[]) repostedAtById.set(r.post_id, r.created_at);
        const ids = Array.from(repostedAtById.keys());

        // One query for every reposted post, not one per repost.
        const { data: originals, error: originalsError } = await supabase
          .from('posts')
          .select(PROFILE_POST_SELECT)
          .in('id', ids);
        if (originalsError) throw originalsError;

        reposted = (originals ?? [])
          .map((row: any) => mapPostRow(row, viewerId))
          .filter((p) => (p.status ?? 'published') === 'published')
          // A repost of your own post would otherwise appear twice.
          .filter((p) => !authored.some((a) => a.id === p.id))
          .map((p) => ({
            ...p,
            repostOf: { originalPostId: p.id, repostedAt: repostedAtById.get(p.id) as string },
          }));
      }

      // Ordered by the timestamp that matters for each row: when it was
      // reposted for a repost, when it was written for an authored post.
      const merged = [...authored, ...reposted].sort(
        (a, b) =>
          new Date(b.repostOf?.repostedAt || b.createdAt).getTime() -
          new Date(a.repostOf?.repostedAt || a.createdAt).getTime(),
      );

      const decorated = await decorateViewerState(merged, viewerId);
      const mediaToPrime: string[] = [];
      for (const p of decorated) {
        if (p.imageUrl) mediaToPrime.push(p.imageUrl);
        if (p.imageUrls) mediaToPrime.push(...p.imageUrls);
      }
      if (mediaToPrime.length > 0) {
        void primeSignedUrls('campus-media', mediaToPrime);
      }
      return decorated;
    }
  } catch (err) {
    // A failed load must reach the screen as an error with Retry, not as "no posts yet".
    console.warn('[Posts] listMyPosts error:', err);
    throw err;
  }

  return [...locallyCreatedPosts].filter(
    (p) =>
      p.authorId === 'me' ||
      p.authorId === 'student-me' ||
      p.authorId === userId ||
      p.authorName === 'You' ||
      p.authorId === 'my-post-1' ||
      p.authorId === 'my-post-2',
  );
}

/** Own rows with the given status, newest first. Never another user's (RLS agrees). */
async function listOwnPostsWithStatus(status: PostStatus, orderColumn: string): Promise<Post[]> {
  const uid = await currentUserId();
  if (!uid) return [];

  try {
    const { data, error } = await supabase
      .from('posts')
      .select(PROFILE_POST_SELECT)
      .eq('author_id', uid)
      .eq('status', status)
      .order(orderColumn, { ascending: false });
    if (error) throw error;
    return (data ?? []).map((row: any) => mapPostRow(row, uid));
  } catch (err) {
    // Rethrown so the list shows an error with Retry instead of an empty "nothing here" state.
    console.warn(`[Posts] list ${status} posts failed:`, err);
    throw err;
  }
}

/** The signed-in user's own drafts, newest first. */
export async function listMyDrafts(): Promise<Post[]> {
  return await listOwnPostsWithStatus('draft', 'created_at');
}

/**
 * The signed-in user's own scheduled posts that have not gone live yet.
 * Due rows are published first (the pg_cron fallback), so a post whose time
 * has passed moves to the profile instead of sitting here forever.
 */
export async function listMyScheduled(): Promise<Post[]> {
  const uid = await currentUserId();
  if (uid) await publishOwnDueScheduledPosts(uid);
  return await listOwnPostsWithStatus('scheduled', 'scheduled_at');
}

/** Turns a draft/scheduled post into a live post immediately. */
export async function publishDraft(postId: string): Promise<Post> {
  const uid = await currentUserId();
  if (!uid) throw new Error('You need to be signed in to publish this post.');

  const { data, error } = await supabase
    .from('posts')
    .update({ status: 'published', scheduled_at: null, created_at: new Date().toISOString() })
    .eq('id', postId)
    .eq('author_id', uid)
    .select(PROFILE_POST_SELECT)
    .maybeSingle();

  if (error) {
    console.warn('[Posts] publishDraft error:', error.message);
    throw new Error('Could not publish this post. Please try again.');
  }
  if (!data) throw new Error('That post could not be found, or it is not yours to publish.');

  const published = mapPostRow(data, uid);
  locallyCreatedPosts = locallyCreatedPosts.map((p) => (p.id === postId ? published : p));
  return published;
}

/** Reschedules a scheduled post (also re-schedules a draft). */
export async function reschedulePost(postId: string, scheduledAt: string): Promise<Post> {
  const uid = await currentUserId();
  if (!uid) throw new Error('You need to be signed in to reschedule this post.');

  const when = assertValidScheduledAt(scheduledAt);

  const { data, error } = await supabase
    .from('posts')
    .update({ status: 'scheduled', scheduled_at: when })
    .eq('id', postId)
    .eq('author_id', uid)
    .select(PROFILE_POST_SELECT)
    .maybeSingle();

  if (error) {
    console.warn('[Posts] reschedulePost error:', error.message);
    throw new Error('Could not reschedule this post. Please try again.');
  }
  if (!data) throw new Error('That post could not be found, or it is not yours to reschedule.');

  const updated = mapPostRow(data, uid);
  locallyCreatedPosts = locallyCreatedPosts.map((p) => (p.id === postId ? updated : p));
  return updated;
}

export async function getPost(id: string): Promise<Post | null> {
  const local = locallyCreatedPosts.find((p) => p.id === id);

  try {
    const viewerId = await currentUserId();

    const { rows } = await selectPostsWithFallback((select) =>
      supabase.from('posts').select(select).eq('id', id)
    );

    const data = rows[0];
    if (!data) return local || null;

    const post = mapPostRow(data, viewerId);
    // Unpublished rows are author-only. RLS already refuses them to everyone
    // else, but a deep link to your OWN draft must not pretend it is live.
    const [decorated] = await decorateViewerState([post], viewerId);
    const result = decorated ?? post;
    const mediaToPrime: string[] = [];
    if (result.imageUrl) mediaToPrime.push(result.imageUrl);
    if (result.imageUrls) mediaToPrime.push(...result.imageUrls);
    if (mediaToPrime.length > 0) {
      void primeSignedUrls('campus-media', mediaToPrime);
    }
    return result;
  } catch (err) {
    console.warn('[Posts] getPost error:', err);
    // A load that failed is an error the screen can show with a retry, not "this post does not exist" - unless this
    // session created the post and still has it.
    if (local) return local;
    throw err;
  }
}

export interface CreatePostPayload {
 title: string;
 content: string;
 category: string;
 visibilityScope: PostVisibilityScope;
 scopeVisibility?: 'campus' | 'global';
 authorInstitutionCode?: string;
 sponsored?: boolean;
 isPinned?: boolean;
 courseTags?: string;
 postFormat?: 'Thread' | 'Rapid-Fire Conversation';
 imageUrl?: string;
 /** Up to 4 images. When set, takes priority over imageUrl - the first entry is also written to imageUrl for backward compat. */
 imageUrls?: string[];
 videoUrl?: string;
 poll?: any;
 pollQuestion?: string;
 /** Poll options when the composer builds the poll from scratch (instead of passing `poll`). */
 pollOptions?: string[];
 /** 1..720 (30 days). Default 24. Ignored when there is no poll. */
 pollDurationHours?: number;
 /** Default 'published'. */
 status?: PostStatus;
 /** ISO; required when status === 'scheduled', must be in the future. */
 scheduledAt?: string;
}

/** Scheduling window: far enough out that the user can still cancel, not so far it is forgotten. */
const MIN_SCHEDULE_MINUTES = 5;
const MAX_SCHEDULE_DAYS = 90;
const MIN_POLL_HOURS = 1;
const MAX_POLL_HOURS = 720;
const DEFAULT_POLL_HOURS = 24;

/** Returns the normalised ISO string, or throws a message the UI can show as-is. */
function assertValidScheduledAt(scheduledAt: string | undefined): string {
  const when = scheduledAt ? new Date(scheduledAt) : null;
  if (!when || Number.isNaN(when.getTime())) {
    throw new Error('Pick a date and time to schedule this post.');
  }
  const minutesAway = (when.getTime() - Date.now()) / 60000;
  if (minutesAway < MIN_SCHEDULE_MINUTES) {
    throw new Error(`Scheduled posts must be at least ${MIN_SCHEDULE_MINUTES} minutes in the future.`);
  }
  if (minutesAway > MAX_SCHEDULE_DAYS * 24 * 60) {
    throw new Error(`You can only schedule up to ${MAX_SCHEDULE_DAYS} days ahead.`);
  }
  return when.toISOString();
}

/** Builds the poll blob that goes into posts.poll_data, including `closesAt`. */
function buildPollData(payload: CreatePostPayload): PostPoll | null {
  const provided = payload.poll && typeof payload.poll === 'object' ? payload.poll : null;
  const labels = (payload.pollOptions ?? [])
    .map((o) => (typeof o === 'string' ? o.trim() : ''))
    .filter(Boolean);
  const question = payload.pollQuestion?.trim() || provided?.question?.trim();

  if (!provided && (!question || labels.length < 2)) return null;

  const hours = Math.min(
    MAX_POLL_HOURS,
    Math.max(MIN_POLL_HOURS, Math.round(payload.pollDurationHours ?? DEFAULT_POLL_HOURS)),
  );
  const options =
    provided?.options?.length
      ? provided.options.map((o: any, i: number) => ({
          id: o.id || `opt-${i + 1}`,
          label: o.label ?? String(o),
          votes: o.votes || 0,
        }))
      : labels.map((label, i) => ({ id: `opt-${i + 1}`, label, votes: 0 }));

  return {
    question: question || provided?.question || '',
    options,
    totalVotes: options.reduce((n: number, o: any) => n + (o.votes || 0), 0),
    // Stored inside poll_data - there is no poll_closes_at column, see
    // supabase_posts_features_2026.md.
    closesAt: provided?.closesAt || new Date(Date.now() + hours * 3600_000).toISOString(),
  };
}

/** Columns we'd like to write but can live without if the table predates them. */
const OPTIONAL_POST_COLUMNS = new Set([
  'campus_code',
  'visibility_scope',
  'audience_scope',
  'category',
  'video_url',
  'image_url',
  'image_urls',
  'poll_data',
  // Added by supabase_posts_features_2026.sql. Dropping them on an
  // un-migrated database turns a draft into a normal post rather than
  // losing the user's writing entirely.
  'status',
  'scheduled_at',
]);

/**
 * Inserts a post, dropping optional columns the deployed table doesn't have
 * yet rather than losing the whole post to one unknown column. Required
 * columns (author_id, content, ...) are never dropped - if one of those is
 * rejected the error is returned so the caller still fails loudly.
 */
async function insertPostRow(row: Record<string, unknown>): Promise<{ message: string } | null> {
  const attempt = { ...row };

  // Bounded by the number of optional columns, so this always terminates.
  for (let i = 0; i <= OPTIONAL_POST_COLUMNS.size; i++) {
    const { error } = await supabase.from('posts').insert(attempt);
    if (!error) return null;

    const missingColumn = error.message.match(/'([a-z_]+)' column/i)?.[1];
    if (!missingColumn || !OPTIONAL_POST_COLUMNS.has(missingColumn) || !(missingColumn in attempt)) {
      return error;
    }

    console.warn(
      `[Posts] posts.${missingColumn} missing on the deployed table; retrying insert without it. ` +
        'Run supabase_migration_align.sql + supabase_schema.sql to restore full fidelity.',
    );
    delete attempt[missingColumn];
  }

  return { message: 'Post insert failed after dropping every optional column.' };
}

/**
 * Throws if there's no authenticated author or the Supabase insert fails,
 * instead of quietly reporting a thread as published when it was never
 * actually saved. Callers must catch this and show a real error.
 */
export async function createPost(payload: CreatePostPayload): Promise<Post> {
 const { authorInstitutionCode, scopeVisibility, pollOptions: _pollOptions, pollDurationHours: _pollDurationHours, ...rest } = payload;
 const postId = generateUUID();
 const now = new Date().toISOString();

 // Validate the schedule BEFORE uploading media, so a bad date does not cost
 // the user an upload. status defaults to 'published'.
 const status: PostStatus = payload.status || 'published';
 const scheduledAt = status === 'scheduled' ? assertValidScheduledAt(payload.scheduledAt) : null;
 const pollData = buildPollData(payload);

 let permanentImageUrl: string | undefined = payload.imageUrl;
 let permanentImageUrls: string[] | undefined;
 let permanentVideoUrl: string | undefined = payload.videoUrl;

 // Media references are validated (safe http(s), the bundled `asset:` scheme,
 // or an on-device file that is uploaded). Upload/validation failures throw.
 const rawImageUrls = (payload.imageUrls ?? []).slice(0, 4).filter(Boolean);
 if (rawImageUrls.length > 0) {
 const { resolveMediaUrl } = await import('./storage');
 permanentImageUrls = await Promise.all(rawImageUrls.map((u) => resolveMediaUrl(u, 'feed', { allowAsset: true })));
 // The first image also goes into the legacy singular column, so older
 // readers of image_url (and this same row before this feature existed)
 // never see a gallery post as having no image at all.
 permanentImageUrl = permanentImageUrls[0];
 } else if (payload.imageUrl) {
 const { resolveMediaUrl } = await import('./storage');
 permanentImageUrl = await resolveMediaUrl(payload.imageUrl, 'feed', { allowAsset: true });
 }

 if (payload.videoUrl) {
 const { resolveMediaUrl } = await import('./storage');
 permanentVideoUrl = await resolveMediaUrl(payload.videoUrl, 'videos');
 }

 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 let authorId = authData?.user?.id;
 let authorName = authData?.user?.user_metadata?.full_name;
 let authorRole = authData?.user?.user_metadata?.role;
 let authorCampus = authorInstitutionCode;

 if (!authorId) {
 const stored = await getSessionUser();
 if (stored?.id) {
 authorId = stored.id;
 authorName = stored.fullName || authorName;
 authorRole = stored.role || authorRole;
 }
 }

 if (!authorId) {
 throw new Error('You need to be signed in to post to the forum.');
 }

 authorName = authorName || 'Campus Student';
 authorRole = authorRole || 'student';

  let authorAvatarUrl: string | null = authData?.user?.user_metadata?.avatar_url || null;
  const profile = await getOwnProfileRow(authorId);

  if (profile?.is_suspended) {
    throw new Error('Your account is currently suspended from posting content.');
  }

  const isPrivilegedUser =
    authorRole === 'admin' ||
    authorRole === 'staff' ||
    profile?.role === 'admin' ||
    profile?.role === 'staff' ||
    isSuperAdminIdentity({ email: profile?.email || authData?.user?.email, adminRole: (profile as any)?.admin_role });
  const isVerified = isPrivilegedUser || profile?.verification_status === 'verified';
  if (!isVerified) {
    throw new Error('Only verified student accounts can publish forum posts and threads. Please verify your student status.');
  }

  if (profile?.avatar_url) authorAvatarUrl = profile.avatar_url;
  if (!authorCampus) {
    authorCampus = profile?.campus_code || 'GLOBAL';
  }
  // The profiles table, not client-supplied auth metadata, is the source of
  // truth for the author's real role (e.g. the "Staff Advisor" badge on
  // their threads).
  authorRole = profile?.role || authorRole;

 const isExplicitlyGlobal = scopeVisibility === 'global' || payload.visibilityScope === 'global';
 const campusCode = authorCampus || 'GLOBAL';
 const finalVisibilityScope = isExplicitlyGlobal ? 'global' : 'campus';

 const error = await insertPostRow({
 id: postId,
 author_id: authorId,
 campus_code: campusCode,
 title: payload.title,
 content: payload.content,
 category: payload.category || 'General',
 // Two orthogonal axes, two columns. visibility_scope is the institution
 // axis ('campus' | 'global'); audience_scope is who the post targets.
 // Writing the institution value into the audience column is what used to
 // make every new post invisible in the feed.
 visibility_scope: finalVisibilityScope,
 audience_scope: payload.visibilityScope || 'global',
 image_url: permanentImageUrl || null,
 image_urls: permanentImageUrls && permanentImageUrls.length > 0 ? permanentImageUrls : null,
 video_url: permanentVideoUrl || null,
 poll_data: pollData,
 is_pinned: payload.isPinned || false,
 status,
 scheduled_at: scheduledAt,
 });

 if (error) {
 console.warn('[Posts] Supabase create post error:', error.message);
 if (isPermissionRefusal(error)) throw new Error(refusalMessage('Posting'));
 throw new Error(
 status === 'draft' ? 'Could not save your draft. Please try again.' : 'Could not publish your post. Please try again.',
 );
 }

 const created: Post = {
 id: postId,
 authorId,
 authorName,
 authorRole: authorRole as any,
 authorAvatarUrl: authorAvatarUrl || null,
 likesCount: 0,
 commentsCount: 0,
 repostsCount: 0,
 isLikedByMe: false,
 createdAt: now,
 scopeVisibility: finalVisibilityScope,
 institutionCode: isExplicitlyGlobal ? undefined : campusCode,
 ...rest,
 imageUrl: permanentImageUrl,
 imageUrls: permanentImageUrls,
 videoUrl: permanentVideoUrl,
 status,
 scheduledAt: scheduledAt || undefined,
 poll: pollData ? decoratePoll(pollData) : undefined,
 pollQuestion: pollData?.question,
 isRepostedByMe: false,
 isBookmarkedByMe: false,
 };

 // Only a live post belongs in the session's "show it instantly" pool - a
 // draft or a scheduled post must not appear in the feed before its time.
 if (status === 'published') {
 locallyCreatedPosts = [created, ...locallyCreatedPosts];
 }
 return created;
}

/**
 * Marks a post helpful / not helpful. THROWS when the database refuses, so the card can roll back its
 * optimistic heart (it used to log and carry on, leaving the UI and the database disagreeing). A duplicate
 * insert (23505: already liked from another tab/device) is the state we wanted, so it counts as success.
 */
export async function togglePostLike(postId: string, liked: boolean): Promise<void> {
 locallyCreatedPosts = locallyCreatedPosts.map((p) =>
 p.id === postId ? { ...p, isLikedByMe: liked, likesCount: Math.max(0, p.likesCount + (liked ? 1 : -1)) } : p,
 );

 const { data: sessionData } = await supabase.auth.getSession();
 const userId = sessionData?.session?.user?.id;
 if (!userId) return;
 if (liked) {
 const { error } = await supabase.from('post_likes').insert({ post_id: postId, user_id: userId });
 if (error && (error as { code?: string }).code !== '23505') {
 console.warn('[Posts] Like persistence error:', error.message);
 throw new Error('Could not mark this post as helpful. Check your connection and try again.');
 }
 } else {
 const { error } = await supabase.from('post_likes').delete().eq('post_id', postId).eq('user_id', userId);
 if (error) {
 console.warn('[Posts] Unlike error:', error.message);
 throw new Error('Could not remove your mark. Check your connection and try again.');
 }
 }
}

/**
 * Writes or removes the caller's row in post_reposts and returns the state the
 * post ended in. posts.reposts_count is maintained by a database trigger, so
 * the number is always the real number of repost rows and two devices racing
 * cannot drift it.
 *
 * Before post_reposts existed this just incremented the counter, which meant
 * "have I reposted this?" was un-answerable and a repost never showed up on
 * the reposter's own profile.
 *
 * Idempotent: reposting something already reposted (or un-reposting something
 * that was never reposted) is not an error, it just reports the current state.
 */
export async function togglePostRepost(
  postId: string,
  reposted: boolean,
): Promise<{ reposted: boolean; count: number }> {
  const uid = await currentUserId();
  if (!uid) throw new Error('You need to be signed in to repost.');

  locallyCreatedPosts = locallyCreatedPosts.map((p) =>
    p.id === postId
      ? { ...p, isRepostedByMe: reposted, repostsCount: Math.max(0, p.repostsCount + (reposted ? 1 : -1)) }
      : p,
  );

  try {
    if (reposted) {
      const { error } = await supabase
        .from('post_reposts')
        // The unique (post_id, user_id) constraint makes a double tap a no-op
        // instead of a duplicate-key error.
        .upsert({ post_id: postId, user_id: uid }, { onConflict: 'post_id,user_id', ignoreDuplicates: true });
      if (error) throw error;
    } else {
      const { error } = await supabase.from('post_reposts').delete().eq('post_id', postId).eq('user_id', uid);
      if (error) throw error;
    }

    // Read the trigger-maintained counter back rather than guessing it.
    const { data, error: readError } = await supabase
      .from('posts')
      .select('reposts_count')
      .eq('id', postId)
      .maybeSingle();
    if (readError) throw readError;

    const count = Math.max(0, data?.reposts_count ?? 0);
    locallyCreatedPosts = locallyCreatedPosts.map((p) =>
      p.id === postId ? { ...p, isRepostedByMe: reposted, repostsCount: count } : p,
    );
    return { reposted, count };
  } catch (err) {
    console.warn('[Posts] Repost persistence error:', err);
    // Undo the optimistic local move so the UI does not lie.
    locallyCreatedPosts = locallyCreatedPosts.map((p) =>
      p.id === postId
        ? { ...p, isRepostedByMe: !reposted, repostsCount: Math.max(0, p.repostsCount + (reposted ? -1 : 1)) }
        : p,
    );
    throw new Error('Could not update repost. Please try again.');
  }
}

export interface PostComment {
 id: string;
 postId: string;
 authorId?: string;
 authorName: string;
 authorRole: 'student' | 'staff' | 'alumni' | 'admin';
 authorAvatarUrl?: string | null;
 authorDepartment?: string;
 content: string;
 createdAt: string;
 likesCount: number;
 isLikedByMe?: boolean;
 imageUrl?: string | null;
 /** The comment this one replies to, if any. Mirrors post_comments.parent_comment_id; cleared (not cascaded) when the parent is deleted. */
 parentCommentId?: string | null;
}


const locallyCreatedComments: Record<string, PostComment[]> = {};

export async function listPostComments(postId: string): Promise<PostComment[]> {
 try {
 const { data, error } = await supabase
 .from('post_comments')
 .select('*, author:profiles!post_comments_author_id_fkey(full_name, role, department, avatar_url)')
 .eq('post_id', postId)
 .order('created_at', { ascending: true });

 if (error) throw error;

 const commentIds = (data ?? []).map((row: any) => row.id);
 let likedCommentIds = new Set<string>();
 if (commentIds.length > 0) {
 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 const uid = authData?.user?.id;
 if (uid) {
 const { data: myLikes } = await supabase
 .from('post_comment_likes')
 .select('comment_id')
 .eq('user_id', uid)
 .in('comment_id', commentIds);
 likedCommentIds = new Set((myLikes ?? []).map((r: any) => r.comment_id));
 }
 }

 const dbComments: PostComment[] = (data ?? []).map((row: any) => ({
 id: row.id,
 postId: row.post_id,
 authorId: row.author_id,
 authorName: row.author?.full_name || 'Campus Member',
 authorRole: (row.author?.role || 'student') as any,
 authorDepartment: row.author?.department || 'Verified Member',
 authorAvatarUrl: row.author?.avatar_url || null,
 content: row.content,
 createdAt: row.created_at,
 likesCount: row.likes_count || 0,
 isLikedByMe: likedCommentIds.has(row.id),
 imageUrl: row.image_url || null,
 parentCommentId: row.parent_comment_id || null,
 }));

  // Merge unique - local pool only ever contributes this session's own
  // just-created comments.
  const merged = [...dbComments];
  for (const c of [...(locallyCreatedComments[postId] ?? [])]) {
    if (!merged.some((m) => m.id === c.id)) {
      merged.push(c);
    }
  }

  return merged;
  } catch (err) {
    // A failed load is an error the thread can show with a retry, not "no replies yet".
    console.warn('[Posts] listPostComments failed:', err);
    throw err;
  }
}

/**
 * Throws if there's no identifiable author or the Supabase insert fails,
 * instead of quietly showing a comment nobody else will ever see.
 */
export async function createPostComment(
 postId: string,
 content: string,
 authorName = 'You',
 authorRole: 'student' | 'staff' | 'alumni' | 'admin' = 'student',
 imageUrl?: string | null,
 parentCommentId?: string | null,
): Promise<PostComment> {
 const commentId = generateUUID();

 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 let authorId = authData?.user?.id;
 if (!authorId) {
 const stored = await getSessionUser();
 if (stored?.id) authorId = stored.id;
 }

 if (!authorId) {
 throw new Error('You need to be signed in to comment.');
 }

 let persistedImageUrl: string | null = imageUrl || null;
 if (persistedImageUrl && (/^(data:|blob:|file:|content:)/i.test(persistedImageUrl))) {
   persistedImageUrl = await uploadMediaFile('campus-media', persistedImageUrl, 'comment_media');
 }

 const trimmedContent = content.trim();
 const safeContent = trimmedContent || (persistedImageUrl ? 'Image' : '');

 const insertPayload: Record<string, unknown> = {
   id: commentId,
   post_id: postId,
   author_id: authorId,
   content: safeContent,
   parent_comment_id: parentCommentId || null,
 };
 if (persistedImageUrl) {
   insertPayload.image_url = persistedImageUrl;
 }

 let { error } = await supabase.from('post_comments').insert(insertPayload);
 // If the new image_url column has not been migrated on the live DB yet, retry without it rather than failing text replies.
 if (error && persistedImageUrl && /image_url/i.test(error.message ?? '')) {
   delete insertPayload.image_url;
   const retry = await supabase.from('post_comments').insert(insertPayload);
   error = retry.error;
 }

 if (error) {
 console.warn('[Posts] Supabase comment insert error:', error.message);
 if (isPermissionRefusal(error)) throw new Error(refusalMessage('Commenting'));
 throw new Error('Could not post your comment. Please try again.');
 }

 const created: PostComment = {
 id: commentId,
 postId,
 authorId,
 authorName,
 authorRole,
 authorDepartment: 'UI Verified',
 content: safeContent,
 createdAt: new Date().toISOString(),
 likesCount: 0,
 isLikedByMe: false,
 imageUrl: persistedImageUrl,
 parentCommentId: parentCommentId || null,
 };
 locallyCreatedComments[postId] = [...(locallyCreatedComments[postId] ?? []), created];
 locallyCreatedPosts = locallyCreatedPosts.map((p) => (p.id === postId ? { ...p, commentsCount: p.commentsCount + 1 } : p));

 return created;
}

/**
 * Callable by the comment's author, an admin, or the post's own community
 * creator/moderator (see the community-moderation migration's post_comments
 * RLS policies) - never gated further client-side than that, since RLS is
 * the real boundary. posts.comments_count follows automatically via
 * trigger_sync_post_comments, the same trigger createPostComment relies on.
 */
export async function deletePostComment(postId: string, commentId: string): Promise<void> {
  const previousComments = locallyCreatedComments[postId];
  locallyCreatedComments[postId] = (previousComments ?? []).filter((c) => c.id !== commentId);

  try {
    // Returning the deleted row is how we know RLS actually let it through:
    // a refused DELETE reports success with zero rows affected.
    const { data, error } = await supabase.from('post_comments').delete().eq('id', commentId).select('id');
    if (error) throw error;

    if (!data || data.length === 0) {
      const { data: still } = await supabase.from('post_comments').select('id').eq('id', commentId).maybeSingle();
      if (still) {
        if (previousComments) locallyCreatedComments[postId] = previousComments;
        throw new Error('This comment could not be deleted. You may not have permission to remove it.');
      }
    }
  } catch (err) {
    if (err instanceof Error && /could not be deleted/.test(err.message)) throw err;
    console.warn('[Posts] deletePostComment error:', err);
    if (previousComments) locallyCreatedComments[postId] = previousComments;
    throw new Error('Could not delete this comment. Please check your connection and try again.');
  }
}

/**
 * Edits a comment's content. Mirrors updatePost's error-handling convention:
 * throws when the Supabase update() call itself errors, AND when it matches
 * zero rows - the latter is how the "Authors, admins and staff can update
 * comments" UPDATE policy's USING clause shows up for someone it doesn't
 * cover (it filters the row out rather than raising a Postgres error), so a
 * silently-ignored edit never gets reported back to the caller as saved.
 */
export async function updatePostComment(commentId: string, content: string): Promise<PostComment> {
  const trimmed = content.trim();
  if (!trimmed) throw new Error('Comment cannot be empty.');

  const { data, error } = await supabase.from('post_comments').update({ content: trimmed }).eq('id', commentId).select('id');
  if (error) {
    console.warn('[Posts] updatePostComment error:', error.message);
    throw new Error('Could not save your changes. Please try again.');
  }
  if (!data || data.length === 0) {
    throw new Error('This comment could not be updated. You may not have permission to edit it.');
  }

  let updated: PostComment | undefined;
  for (const postId of Object.keys(locallyCreatedComments)) {
    locallyCreatedComments[postId] = locallyCreatedComments[postId].map((c) => {
      if (c.id === commentId) {
        updated = { ...c, content: trimmed };
        return updated;
      }
      return c;
    });
  }

  return updated ?? ({ id: commentId, content: trimmed } as PostComment);
}

export async function toggleCommentLike(postId: string, commentId: string, liked: boolean): Promise<void> {
 const current = locallyCreatedComments[postId] ?? [];
 locallyCreatedComments[postId] = current.map((c) =>
 c.id === commentId
 ? { ...c, isLikedByMe: liked, likesCount: Math.max(0, c.likesCount + (liked ? 1 : -1)) }
 : c
 );

 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 const userId = authData?.user?.id;
 if (userId) {
 if (liked) {
 const { error } = await supabase.from('post_comment_likes').insert({ comment_id: commentId, user_id: userId });
 if (error && error.code !== '23505') {
   console.warn('[Posts] Comment like persistence error:', error.message);
   throw error;
 }
 } else {
 const { error } = await supabase.from('post_comment_likes').delete().eq('comment_id', commentId).eq('user_id', userId);
 if (error) {
   console.warn('[Posts] Comment unlike error:', error.message);
   throw error;
 }
 }
 }
}

/**
 * Casts, changes or clears the CALLER's vote and returns the poll as it now
 * stands, with `isVotedByMe` computed for that caller only.
 *
 * - Voting a different option MOVES the count from the old option to the new one.
 * - Voting the option you already picked CLEARS your vote.
 * - A closed poll (`closesAt` in the past) throws a message the UI can show.
 *
 * One row per voter in post_poll_votes, so a vote is now attributable: nobody
 * sees anybody else's selection as their own any more, and changing your vote
 * changes only your own row. Casting is an INSERT, changing is an UPDATE of
 * option_id, clearing is a DELETE - the unique (post_id, user_id) key makes
 * holding two votes impossible.
 *
 * The tallies in poll_data are maintained by a database trigger, so this never
 * writes them: it re-reads them afterwards. That is what makes two devices
 * racing (or a stale client) unable to corrupt the counts. The same rules are
 * enforced server-side too (trg_poll_vote_guard), so the checks below are for
 * a good error message, not for safety.
 */
export async function voteOnPoll(postId: string, optionId: string): Promise<PostPoll> {
  const uid = await currentUserId();
  if (!uid) throw new Error('You need to be signed in to vote.');

  const { data, error } = await supabase.from('posts').select('poll_data').eq('id', postId).maybeSingle();
  if (error) {
    console.warn('[Posts] Poll read error:', error.message);
    throw new Error('Could not record your vote. Please try again.');
  }

  const current = data?.poll_data as PostPoll | null | undefined;
  if (!current || !Array.isArray(current.options)) {
    throw new Error('This poll is no longer available.');
  }
  if (isPollClosed(current)) {
    throw new Error('Voting on this poll has closed.');
  }
  if (!current.options.some((o) => o.id === optionId)) {
    throw new Error('That poll option no longer exists.');
  }

  // What this user picked last time (if anything) - their own row, not a flag
  // shared with every other reader of the post.
  const { data: existing, error: existingError } = await supabase
    .from('post_poll_votes')
    .select('id, option_id')
    .eq('post_id', postId)
    .eq('user_id', uid)
    .maybeSingle();
  if (existingError) {
    console.warn('[Posts] Poll vote read error:', existingError.message);
    throw new Error('Could not record your vote. Please try again.');
  }

  const clearing = existing?.option_id === optionId;

  try {
    if (clearing) {
      const { error: deleteError } = await supabase
        .from('post_poll_votes')
        .delete()
        .eq('post_id', postId)
        .eq('user_id', uid);
      if (deleteError) throw deleteError;
    } else if (existing) {
      const { error: updateError } = await supabase
        .from('post_poll_votes')
        .update({ option_id: optionId, updated_at: new Date().toISOString() })
        .eq('id', existing.id);
      if (updateError) throw updateError;
    } else {
      const { error: insertError } = await supabase
        .from('post_poll_votes')
        .insert({ post_id: postId, user_id: uid, option_id: optionId });
      if (insertError) throw insertError;
    }
  } catch (err: any) {
    console.warn('[Posts] Poll vote persistence error:', err?.message ?? err);
    // The server guard raises this when closesAt passed between the read above
    // and the write - worth reporting honestly rather than as a generic error.
    if (/closed/i.test(err?.message ?? '')) throw new Error('Voting on this poll has closed.');
    throw new Error('Could not record your vote. Please try again.');
  }

  // The trigger has recomputed the tallies; read them back rather than guess.
  const { data: refreshed } = await supabase.from('posts').select('poll_data').eq('id', postId).maybeSingle();
  const decorated =
    decoratePoll(refreshed?.poll_data ?? current, clearing ? null : optionId) ??
    (decoratePoll(current, clearing ? null : optionId) as PostPoll);

  locallyCreatedPosts = locallyCreatedPosts.map((p) => (p.id === postId ? { ...p, poll: decorated } : p));
  return decorated;
}

/**
 * Deletes a post and THROWS when it is still there afterwards.
 *
 * This used to swallow the Supabase error and always return true, so a post
 * the database refused to delete (RLS, a staff member on another campus, an
 * offline device) disappeared from the screen, came back on the next reload,
 * and the user was told it was gone.
 */
export async function deletePost(postId: string): Promise<void> {
  const previousPosts = locallyCreatedPosts;
  const previousComments = locallyCreatedComments[postId];

  // Optimistic: drop it from the in-memory cache so the profile updates
  // immediately. Restored below if the delete turns out not to have happened.
  locallyCreatedPosts = locallyCreatedPosts.filter((p) => p.id !== postId);
  delete locallyCreatedComments[postId];

  const restore = () => {
    locallyCreatedPosts = previousPosts;
    if (previousComments) locallyCreatedComments[postId] = previousComments;
  };

  try {
    // Returning the deleted rows is how we know RLS actually let it through:
    // a refused DELETE reports success with zero rows affected.
    const { data, error } = await supabase.from('posts').delete().eq('id', postId).select('id');
    if (error) throw error;

    if (!data || data.length === 0) {
      // The row may simply have been deleted already (e.g. by another device),
      // which is a success - so check before crying foul.
      const { data: still } = await supabase.from('posts').select('id').eq('id', postId).maybeSingle();
      if (still) {
        restore();
        throw new Error('This post could not be deleted. You may not have permission to remove it.');
      }
    }
  } catch (err) {
    if (err instanceof Error && /could not be deleted/.test(err.message)) throw err;
    console.warn('[Posts] deletePost error:', err);
    restore();
    throw new Error('Could not delete this post. Please check your connection and try again.');
  }
}

/**
 * Persists to Supabase and THROWS when the write did not really happen -
 * either the update() call itself errored, or it matched zero rows. The
 * latter is how a refused write shows up here: the author/admin/staff/
 * community-manager UPDATE policy filters rows via USING, so someone who
 * isn't allowed to edit this post doesn't get a Postgres error, they just
 * silently match nothing (the same trap deletePost/deletePostComment above
 * already guard against with their own "did it actually affect a row?"
 * check).
 *
 * This used to catch+warn the Supabase error and still return a merged
 * object as if the save had gone through, which quietly turned a rejected
 * edit into a lie the UI believed - the thread reverted on the next reload
 * with no indication anything had failed.
 */
export async function updatePost(postId: string, updates: Partial<Post>): Promise<Post> {
 if (updates.imageUrl && !/^asset:/i.test(updates.imageUrl)) assertSafeHttpUrl(updates.imageUrl, 'The image link');

 const dbPayload: any = {};
 if (updates.title) dbPayload.title = updates.title;
 if (updates.content) dbPayload.content = updates.content;
 if (updates.category) dbPayload.category = updates.category;
 if (updates.imageUrl) dbPayload.image_url = updates.imageUrl;
 if (updates.isPinned !== undefined) dbPayload.is_pinned = updates.isPinned;

 if (Object.keys(dbPayload).length > 0) {
 const { data, error } = await supabase.from('posts').update(dbPayload).eq('id', postId).select('id');
 if (error) {
 console.warn('[Posts] Backend updatePost error:', error.message);
 throw new Error('Could not save your changes. Please try again.');
 }
 if (!data || data.length === 0) {
 throw new Error('This post could not be updated. You may not have permission to edit it.');
 }
 }

 let updated: Post | undefined;
 locallyCreatedPosts = locallyCreatedPosts.map((p) => {
 if (p.id === postId) {
 updated = { ...p, ...updates };
 return updated;
 }
 return p;
 });

 if (updated) return updated;

  return { id: postId, ...updates } as Post;
}

/**
 * The shareable deep link for a thread, built the same way getAuthRedirectUrl
 * (src/api/auth.ts) builds every other shareable/redirect link in this app:
 * Linking.createURL on native (resolves to the `lioris://` scheme from
 * app.config.ts), window.location.origin on web.
 */
export function buildPostShareUrl(roleGroup: string, postId: string): string {
  const path = `${roleGroup.replace(/^\//, '')}/post/${postId}`;
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/${path}`;
  }
  return Linking.createURL(path);
}

/** Unique, lower-cased @handles found in a post's content (see utils/mentions.ts for the punctuation / e-mail rules). */
export { extractMentionHandles };

export interface ResolvedMentionUser {
  id: string;
  fullName: string;
  username: string;
}

/**
 * Resolves @handles against profiles.username. That column (not full_name)
 * is what a mention is matched on: it's the only handle in this schema with
 * a uniqueness constraint, so matching on a display name instead would risk
 * pinging the wrong "John Smith". The tradeoff is that username is optional
 * and unset for most accounts (nothing in onboarding prompts for one), so a
 * mention of someone who never chose a username simply resolves to nothing
 * - it still renders, just as plain text (see PostCard/PostDetailScreen).
 *
 * Scoped to the post's own campus plus global profiles, same "own campus or
 * global" rule announcements.ts uses for its audience queries.
 */
export async function resolvePostMentions(
  handles: string[],
  campusCode?: string,
): Promise<ResolvedMentionUser[]> {
  const cleaned = Array.from(new Set(handles.map((h) => h.toLowerCase()))).filter(Boolean);
  if (cleaned.length === 0) return [];

  try {
    let q = supabase.from('profiles').select('id, full_name, username');
    if (campusCode && campusCode !== 'GLOBAL') {
      const safeCampus = escapePostgrestLike(campusCode).replace(/[^A-Za-z0-9_-]/g, '');
      if (safeCampus) q = q.or(`campus_code.eq.${safeCampus},campus_code.eq.GLOBAL`);
    }

    const { data, error } = await q.in('username', cleaned);
    if (error) throw error;

    return (data ?? [])
      .filter((r: any) => !!r.username)
      .map((r: any) => ({ id: r.id, fullName: r.full_name || 'Campus Member', username: r.username as string }));
  } catch (err) {
    console.warn('[Posts] Could not resolve @mentions:', err);
    return [];
  }
}

/**
 * Best-effort: parses @mentions out of a just-created or just-edited post's
 * content and pings each resolved user, skipping the author mentioning
 * themself. Never throws and is never awaited by its callers on the hot
 * path - a failed or slow notification must not undo, or hold up, a post
 * write that already succeeded.
 */
export async function notifyPostMentions(params: {
  postId: string;
  content: string;
  campusCode?: string;
  authorId: string;
  authorName: string;
}): Promise<void> {
  try {
    const handles = extractMentionHandles(params.content);
    if (handles.length === 0) return;

    const matched = await resolvePostMentions(handles, params.campusCode);
    // Skip mentioning yourself, and skip anyone the mentioning user has
    // blocked - matches the same isUserBlocked filter every content feed
    // already applies (see getPostFeed above), so a block can't be
    // sidestepped just by @mentioning the blocked person instead.
    const recipients = matched.filter((u) => u.id !== params.authorId && !isUserBlocked(u.id));
    if (recipients.length === 0) return;

    await Promise.all(
      recipients.map((u) =>
        createNotification({
          type: 'system',
          title: 'You were mentioned',
          body: `${params.authorName} mentioned you in a post.`,
          deepLinkPath: `/(student)/post/${params.postId}`,
          recipientId: u.id,
          senderId: params.authorId,
        }),
      ),
    );
  } catch (err) {
    console.warn('[Posts] notifyPostMentions failed:', err);
  }
}
