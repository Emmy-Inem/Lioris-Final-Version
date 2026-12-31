import { AlumniDirectoryEntry, Connection, IncomingConnectionRequest } from'./types';
import { createNotification } from'./notifications';
import { supabase } from './supabase';
import { assertUuid, escapePostgrestLike } from '../utils/postgrest';



export interface DirectorySearchQuery {
  q?: string;
  graduationYear?: number;
  department?: string;
  industry?: string;
  company?: string;
  campusCode?: string;
  /**
   * Which roles to include. Defaults to alumni only, which is what the
   * alumni directory wants. Onboarding's "connect with peers and alumni"
   * step passes the wider set so students actually see their classmates.
   */
  roles?: Array<'student' | 'alumni' | 'staff' | 'admin'>;
}



// Backs the alumni directory search described in PRD Section 6.2 /
// Section 16 (Search Specifications).
export async function searchAlumniDirectory(
  query: DirectorySearchQuery = {},
): Promise<AlumniDirectoryEntry[]> {
  try {
    let q = supabase
      .from('profiles')
      .select('id, full_name, department, bio, avatar_url, role, graduation_year, industry, company, directory_hide_company, campus_code')
      .eq('directory_discoverable', true);

    if (query.roles && query.roles.length > 0) {
      q = q.in('role', query.roles);
    } else {
      // profiles.role is a Postgres enum (user_role_type), which has no ILIKE operator -
      // the previous ilike('%alumni%') made every default directory search error out
      // and silently return an empty list.
      q = q.eq('role', 'alumni');
    }

    // Never suggest people to themselves.
    const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
    const currentUserId = authData?.user?.id;
    if (currentUserId) {
      q = q.neq('id', currentUserId);
    }

    if (query.campusCode && query.campusCode !== 'ALL' && query.campusCode !== 'GLOBAL') {
      q = q.eq('campus_code', query.campusCode);
    }
    if (query.q) {
      q = q.ilike('full_name', `%${escapePostgrestLike(query.q)}%`);
    }
    if (query.department) {
      q = q.eq('department', query.department);
    }
    if (query.graduationYear) {
      q = q.eq('graduation_year', query.graduationYear);
    }
    if (query.industry) {
      q = q.eq('industry', query.industry);
    }
    if (query.company) {
      q = q.ilike('company', `%${escapePostgrestLike(query.company)}%`);
    }

    const { data, error } = await q.limit(20);
    // A failed search throws (the directory shows an error with Retry); only a successful, empty answer is "no alumni".
    if (error) throw error;
    if (!data) return [];

    const statusByUser = new Map<string, 'none' | 'pending' | 'accepted'>();
    if (currentUserId && data.length > 0) {
      try {
        const ids = data.map((p: any) => p.id);
        const [outgoing, incoming] = await Promise.all([
          supabase
            .from('connections')
            .select('recipient_id, status')
            .eq('requester_id', currentUserId)
            .in('recipient_id', ids),
          supabase
            .from('connections')
            .select('requester_id, status')
            .eq('recipient_id', currentUserId)
            .in('requester_id', ids),
        ]);
        for (const row of outgoing.data ?? []) {
          if (row.status === 'accepted') statusByUser.set(row.recipient_id, 'accepted');
          else if (row.status === 'pending') statusByUser.set(row.recipient_id, 'pending');
        }
        for (const row of incoming.data ?? []) {
          if (row.status === 'accepted') statusByUser.set(row.requester_id, 'accepted');
          else if (row.status === 'pending' && statusByUser.get(row.requester_id) !== 'accepted') {
            statusByUser.set(row.requester_id, 'pending');
          }
        }
      } catch {
        // ignore
      }
    }

    return data.map((p: any) => ({
      id: p.id,
      fullName: p.full_name || 'Alumni Member',
      department: p.department || 'Alumni Network',
      bio: p.bio || '',
      graduationYear: p.graduation_year ?? null,
      industry: p.industry ?? null,
      company: p.directory_hide_company ? null : (p.company ?? null),
      avatarUrl: p.avatar_url || null,
      connectionStatus: statusByUser.get(p.id) ?? ('none' as const),
    }));
  } catch (err) {
    console.warn('[Connections] searchAlumniDirectory failed:', err);
    throw err;
  }
}

import { generateUUID } from '../utils/uuid';
import { getSessionUser } from '../auth/tokenStorage';
import { createUserIdSet } from '../utils/userIdSet';

// POST /connections - PRD Section 15.3
export async function sendConnectionRequest(recipientId: string): Promise<Connection> {
 const connId = generateUUID();
 let senderId = 'me';
 let senderName = 'A campus member';

 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 if (authData?.user?.id) {
 senderId = authData.user.id;
 } else {
 const stored = await getSessionUser();
 if (stored?.id) senderId = stored.id;
 }

 if (!senderId || senderId === 'me') {
 throw new Error('Could not identify the current user to send this connection request.');
 }
 if (senderId === recipientId) {
 throw new Error('You cannot send a connection request to yourself.');
 }

 const { data: profile } = await supabase.from('profiles').select('full_name').eq('id', senderId).maybeSingle();
 if (profile?.full_name) {
 senderName = profile.full_name;
 }

 // If the other person already sent *us* a pending request, accept it
 // directly rather than creating a second, independent pending row for the
 // same pair - the DB also enforces this as a backstop (a partial unique
 // index on the unordered pair, see the connections_and_blocking_security
 // migration), but auto-accepting here gives a much better result than
 // surfacing that constraint violation to the user.
 const { data: reverseRow } = await supabase
 .from('connections')
 .select('id, status')
 .eq('requester_id', recipientId)
 .eq('recipient_id', senderId)
 .maybeSingle();

 if (reverseRow?.status === 'pending') {
 const { data: updated, error: updateError } = await supabase
 .from('connections')
 .update({ status: 'accepted', updated_at: new Date().toISOString() })
 .eq('id', reverseRow.id)
 .select('id, requester_id, recipient_id, status, created_at')
 .maybeSingle();

 if (updateError || !updated) {
 console.warn('[Connections] Auto-accept reverse request error:', updateError?.message);
 throw updateError || new Error('Could not accept the existing connection request.');
 }

 createNotification({
 recipientId,
 type: 'system',
 title: 'Connection accepted',
 body: `${senderName} accepted your connection request - start a conversation!`,
 deepLinkPath: '/messages',
 });

 return {
 id: updated.id,
 requesterId: updated.requester_id,
 recipientId: updated.recipient_id,
 status: 'accepted',
 createdAt: updated.created_at,
 respondedAt: new Date().toISOString(),
 };
 }

 if (reverseRow?.status === 'accepted') {
 // Already connected - nothing to do.
 return {
 id: reverseRow.id,
 requesterId: recipientId,
 recipientId: senderId,
 status: 'accepted',
 createdAt: new Date().toISOString(),
 };
 }

 const { error } = await supabase.from('connections').upsert({
 id: connId,
 requester_id: senderId,
 recipient_id: recipientId,
 status: 'pending',
 }, { onConflict: 'requester_id,recipient_id' });
 if (error) {
 console.warn('[Connections] Send connection request Supabase error:', error.message);
 throw error;
 }

 const created: Connection = {
 id: connId,
 requesterId: senderId,
 recipientId,
 status: 'pending',
 createdAt: new Date().toISOString(),
 };

 createNotification({
 recipientId,
 type: 'message',
 title: 'New connection request',
 body: `${senderName} wants to connect with you.`,
 deepLinkPath: '/notifications',
 });

 return created;
}

export async function respondToConnectionRequest(
 connectionId: string,
 action: 'accept' | 'decline',
): Promise<Connection> {
 let responderName = 'A colleague';

 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 const currentUserId = authData?.user?.id;
 if (currentUserId) {
 const { data: profile } = await supabase.from('profiles').select('full_name').eq('id', currentUserId).maybeSingle();
 if (profile?.full_name) responderName = profile.full_name;
 }

 const { data: connRow, error } = await supabase
 .from('connections')
 .update({
 status: action === 'accept' ? 'accepted' : 'declined',
 updated_at: new Date().toISOString(),
 })
 .eq('id', connectionId)
 .select('requester_id')
 .maybeSingle();

 if (error) {
 console.warn('[Connections] Update connection error:', error.message);
 throw error;
 }
 if (!connRow?.requester_id) {
 // RLS ("Recipient can respond to connection requests") silently drops the
 // UPDATE instead of erroring when the caller isn't the pending request's
 // recipient - that includes the requester trying to self-accept/decline
 // their own request. Either way, nothing was changed.
 throw new Error('Could not find a pending connection request you can respond to.');
 }
 const realRequesterId = connRow.requester_id;

 if (action === 'accept') {
 createNotification({
 recipientId: realRequesterId,
 type: 'system',
 title: 'Connection accepted',
 body: `${responderName} accepted your connection request - start a conversation!`,
 deepLinkPath: '/messages',
 });
 }

 return {
 id: connectionId,
 requesterId: realRequesterId,
 recipientId: 'me',
 status: action === 'accept' ? 'accepted' : 'declined',
 createdAt: new Date().toISOString(),
 respondedAt: new Date().toISOString(),
 };
}

// Incoming connection requests inbox - PRD Section 13.1
export async function listIncomingConnectionRequests(): Promise<IncomingConnectionRequest[]> {
 try {
 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 let currentUserId = authData?.user?.id;
 if (!currentUserId) {
 const stored = await getSessionUser();
 if (stored?.id) currentUserId = stored.id;
 }

 if (currentUserId) {
 const { data, error } = await supabase
 .from('connections')
 .select('*, requester:profiles!connections_requester_id_fkey(full_name, role, department, avatar_url, campus_code)')
 .eq('recipient_id', currentUserId)
 .eq('status', 'pending');

 if (error) throw error;
 return (data ?? []).map((row: any) => ({
 id: row.id,
 requesterId: row.requester_id,
 requesterName: row.requester?.full_name || 'Campus Student',
 requesterAvatarUrl: row.requester?.avatar_url || null,
 requesterHeadline: row.requester?.department || 'Verified Member',
 createdAt: row.created_at,
 }));
 }
 } catch (err) {
 // A failed load must read as an error with Retry, not as "no pending requests".
 console.warn('[Connections] listIncomingConnectionRequests failed:', err);
 throw err;
 }

 return [];
}

export interface SuggestedConnection {
 id: string;
 name: string;
 avatarUrl?: string | null;
 roleLabel: 'Staff' | 'Student' | 'Alumni';
 department: string;
 level: number;
}

export async function listSuggestedConnections(): Promise<SuggestedConnection[]> {
 try {
 // get_suggested_connections() is a SECURITY DEFINER RPC (see the
 // connections_and_blocking_security migration) - it excludes anyone
 // blocked in EITHER direction, muted by the current user, or already
 // connected/pending with them. A plain client-side `profiles.select()`
 // cannot do the "blocked by them" half of that: user_blocks' RLS only
 // lets a user see their own outgoing blocks, never an incoming one.
 const { data, error } = await supabase.rpc('get_suggested_connections', { p_limit: 10 });
 if (error) throw error;
 return (data ?? []).map((p: any) => ({
 id: p.id,
 name: p.full_name || 'Campus Peer',
 avatarUrl: p.avatar_url || null,
 roleLabel: (p.role === 'admin' || p.role === 'staff') ? 'Staff' : p.role === 'alumni' ? 'Alumni' : 'Student',
 department: p.department || 'Academic Department',
 level: p.level || 300,
 }));
 } catch (err) {
 // Rethrown: "could not load suggestions" must not read as "nobody to suggest".
 console.warn('[Connections] Supabase suggestions error:', err);
 throw err;
 }
}

// User Safety & Content Filtering - Persists user blocking to Supabase & active session
const blockedUserIdsState = createUserIdSet();

/** Forget the previous account's blocks and mutes (sign-out / account switch). */
export function clearBlockedAndMuted(): void {
 blockedUserIdsState.clear();
 mutedUserIdsState.clear();
}

export function getBlockedUserIds(): string[] {
 return blockedUserIdsState.values();
}

export async function loadBlockedUserIds(): Promise<string[]> {
 const load = blockedUserIdsState.beginLoad();
 try {
 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 if (authData?.user?.id) {
 const { data, error } = await supabase
 .from('user_blocks')
 .select('blocked_id')
 .eq('blocker_id', authData.user.id);
 if (!error && data) {
 // Replaces the list (so an unblock made elsewhere takes effect) and is ignored when the account changed
 // while the request was running.
 blockedUserIdsState.applyLoad(load, data.map((row: any) => row.blocked_id));
 }
 }
 } catch {
 // fallback
 } finally {
 blockedUserIdsState.abortLoad(load);
 }
 return blockedUserIdsState.values();
}

export function isUserBlocked(userId?: string | null): boolean {
 if (!userId) return false;
 return blockedUserIdsState.has(userId);
}

export async function blockUser(userId: string, userName?: string): Promise<void> {
 const wasBlocked = blockedUserIdsState.has(userId);
 blockedUserIdsState.add(userId);
 try {
 const { data: authData } = await supabase.auth.getSession();
 const myId = authData?.session?.user?.id || (await getSessionUser())?.id;
 if (!myId) throw new Error('You must be signed in to block a user.');
 const { error } = await supabase.from('user_blocks').upsert({
 blocker_id: myId,
 blocked_id: userId,
 });
 if (error) throw error;
 const { recordAuditLogEntry } = await import('./auditLog');
 await recordAuditLogEntry({
 action: 'user_blocked',
 summary: `Blocked user ${userName || userId}. Content from this user is hidden from your feed and events.`,
 targetType: 'user',
 targetId: userId,
 }).catch(() => {});
 } catch (err) {
 if (!wasBlocked) blockedUserIdsState.remove(userId);
 console.warn('[Connections] Block user backend error:', err);
 throw err;
 }
}

export async function unblockUser(userId: string): Promise<void> {
 const wasBlocked = blockedUserIdsState.has(userId);
 blockedUserIdsState.remove(userId);
 try {
 const { data: authData } = await supabase.auth.getSession();
 const myId = authData?.session?.user?.id || (await getSessionUser())?.id;
 if (!myId) throw new Error('You must be signed in to unblock a user.');
 const { error } = await supabase
 .from('user_blocks')
 .delete()
 .eq('blocker_id', myId)
 .eq('blocked_id', userId);
 if (error) throw error;
 } catch (err) {
 if (wasBlocked) blockedUserIdsState.add(userId);
 console.warn('[Connections] Unblock user backend error:', err);
 throw err;
 }
}

// Mute: a lighter option than block - hides their posts/listings/jobs/events/
// resources from your feeds, but never affects messaging (they can still
// message you, and you can still message them). Deliberately not threaded
// into src/api/messaging.ts for that reason.
const mutedUserIdsState = createUserIdSet();

export function isUserMuted(userId?: string | null): boolean {
 if (!userId) return false;
 return mutedUserIdsState.has(userId);
}

export async function loadMutedUserIds(): Promise<string[]> {
 const load = mutedUserIdsState.beginLoad();
 try {
 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 if (authData?.user?.id) {
 const { data, error } = await supabase
 .from('user_mutes')
 .select('muted_id')
 .eq('muter_id', authData.user.id);
 if (!error && data) {
 mutedUserIdsState.applyLoad(load, data.map((row: any) => row.muted_id));
 }
 }
 } catch {
 // fallback
 } finally {
 mutedUserIdsState.abortLoad(load);
 }
 return mutedUserIdsState.values();
}

export async function muteUser(userId: string, _userName?: string): Promise<void> {
 const wasMuted = mutedUserIdsState.has(userId);
 mutedUserIdsState.add(userId);
 try {
 const { data: authData } = await supabase.auth.getSession();
 const myId = authData?.session?.user?.id || (await getSessionUser())?.id;
 if (!myId) throw new Error('You must be signed in to mute a user.');
 const { error } = await supabase.from('user_mutes').upsert({
 muter_id: myId,
 muted_id: userId,
 });
 if (error) throw error;
 } catch (err) {
 if (!wasMuted) mutedUserIdsState.remove(userId);
 console.warn('[Connections] Mute user backend error:', err);
 throw err;
 }
}

export async function unmuteUser(userId: string): Promise<void> {
 const wasMuted = mutedUserIdsState.has(userId);
 mutedUserIdsState.remove(userId);
 try {
 const { data: authData } = await supabase.auth.getSession();
 const myId = authData?.session?.user?.id || (await getSessionUser())?.id;
 if (!myId) throw new Error('You must be signed in to unmute a user.');
 const { error } = await supabase
 .from('user_mutes')
 .delete()
 .eq('muter_id', myId)
 .eq('muted_id', userId);
 if (error) throw error;
 } catch (err) {
 if (wasMuted) mutedUserIdsState.add(userId);
 console.warn('[Connections] Unmute user backend error:', err);
 throw err;
 }
}

export async function checkConnectionStatus(targetUserId: string): Promise<'none' | 'pending' | 'accepted'> {
 try {
 const { data: _sessionData } = await supabase.auth.getSession(); const authData = { user: _sessionData?.session?.user ?? null };
 const myId = authData?.user?.id || (await getSessionUser())?.id;
 if (!myId || myId === targetUserId) return 'none';
 assertUuid(myId, 'user id');
 assertUuid(targetUserId, 'user id');

 const { data, error } = await supabase
 .from('connections')
 .select('status')
 .or(`and(requester_id.eq.${myId},recipient_id.eq.${targetUserId}),and(requester_id.eq.${targetUserId},recipient_id.eq.${myId})`)
 .maybeSingle();

 if (!error && data) {
 return (data.status as any) || 'pending';
 }
 } catch {}
 return 'none';
}

export async function deleteConnection(targetUserId: string): Promise<void> {
 const { data: authData } = await supabase.auth.getSession();
 const myId = authData?.session?.user?.id || (await getSessionUser())?.id;
 if (!myId) throw new Error('You must be signed in to remove a connection.');
 assertUuid(myId, 'user id');
 assertUuid(targetUserId, 'user id');

 const { error } = await supabase
 .from('connections')
 .delete()
 .or(`and(requester_id.eq.${myId},recipient_id.eq.${targetUserId}),and(requester_id.eq.${targetUserId},recipient_id.eq.${myId})`);
 if (error) {
 console.warn('[Connections] Delete connection error:', error);
 throw error;
 }
}
