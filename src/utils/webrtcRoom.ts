const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const SCOPED_WEBRTC_ROOM_RE =
  /^(dm|channel|mentorship):[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/i;

/**
 * Generates a deterministic room name matching public.can_access_webrtc_topic():
 *   webrtc:(dm|channel|mentorship):<uuid>
 */
export function buildCallRoomName(conversationId: string, scope: 'dm' | 'channel' | 'mentorship' = 'dm'): string {
  const trimmed = conversationId.trim();
  if (SCOPED_WEBRTC_ROOM_RE.test(trimmed)) return trimmed.toLowerCase();
  if (UUID_RE.test(trimmed)) return `${scope}:${trimmed.toLowerCase()}`;
  const clean = trimmed.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
  return `${scope}:${clean || 'campus-room'}`;
}

/**
 * Signaling channel name derived identically on both platforms.
 * Preserves `dm:<uuid>`, `channel:<uuid>`, and `mentorship:<uuid>` colons required by
 * `public.can_access_webrtc_topic(p_topic)`.
 */
export function buildSignalingChannelName(roomName: string): string {
  const trimmed = roomName.trim();
  if (SCOPED_WEBRTC_ROOM_RE.test(trimmed)) {
    return `webrtc:${trimmed.toLowerCase()}`;
  }
  return `webrtc:${trimmed.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}
