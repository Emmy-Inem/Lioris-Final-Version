import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import * as Clipboard from 'expo-clipboard';
import { router, useSegments } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery, useQueryClient } from'@tanstack/react-query';
import { SolidCard } from'./SolidCard';
import { AppText } from'./AppText';
import { Avatar } from'./Avatar';
import { Badge } from'./Badge';
import { VerifiedBadge } from './VerifiedBadge';
import { AppTextField } from'./AppTextField';
import { AppButton } from'./AppButton';
import { ActionSheetModal } from'./ActionSheetModal';
import { ImageViewerModal } from'./ImageViewerModal';
import { UserProfileModal } from'./UserProfileModal';
import { VisibilityBadge } from'./VisibilityBadge';
import { EditPostModal } from'./EditPostModal';
import { useTheme } from'@/theme/ThemeProvider';
import { useAuth } from'@/auth/AuthContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { Post } from'@/api/types';
import { togglePostLike, voteOnPoll, deletePost, updatePost, extractMentionHandles, buildPostShareUrl } from'@/api/posts';
import { toggleSavedItem, SAVED_ITEMS_KEY, isItemSavedSync, subscribeSavedItems } from '@/api/bookmarks';
import { resolvePostMentionsBatched } from '@/api/mentionResolver';
import { useSignedUrl } from '@/api/signedUrls';
import { submitReport } from '@/api/moderation';
import { haptics } from'@/utils/haptics';
import { getFriendlyErrorMessage } from '@/utils/errors';
import { lookupMention } from '@/utils/mentions';

/** Every cache that can show a post: the feed, the profile's "Authored" list and the saved list. */
async function invalidatePostCaches(queryClient: ReturnType<typeof useQueryClient>, postId?: string) {
 await Promise.all([
 queryClient.invalidateQueries({ queryKey: ['feed'] }),
 queryClient.invalidateQueries({ queryKey: ['my-posts'] }),
 queryClient.invalidateQueries({ queryKey: ['my-drafts'] }),
 queryClient.invalidateQueries({ queryKey: ['my-scheduled'] }),
 queryClient.invalidateQueries({ queryKey: ['profile'] }),
 postId ? queryClient.invalidateQueries({ queryKey: ['post', postId] }) : Promise.resolve(),
 ]);
}

/** "Closes in 3h" / "Poll closed" for a poll's closesAt timestamp. */
function pollClosingLabel(closesAt?: string, isClosed?: boolean) {
 if (!closesAt) return isClosed ? 'Poll closed' : 'Active poll';
 const ms = new Date(closesAt).getTime() - Date.now();
 if (Number.isNaN(ms)) return isClosed ? 'Poll closed' : 'Active poll';
 if (ms <= 0) return 'Poll closed';
 const minutes = Math.floor(ms / 60000);
 if (minutes < 60) return `Closes in ${Math.max(1, minutes)}m`;
 const hours = Math.floor(minutes / 60);
 if (hours < 24) return `Closes in ${hours}h`;
 return `Closes in ${Math.floor(hours / 24)}d`;
}

function isPollClosed(poll?: { closesAt?: string; isClosed?: boolean } | null) {
 if (!poll) return false;
 if (poll.isClosed) return true;
 if (!poll.closesAt) return false;
 const t = new Date(poll.closesAt).getTime();
 return !Number.isNaN(t) && t <= Date.now();
}

const STOCK_IMAGES: Record<string, any> = {
 event_tech_hackathon: require('../../assets/images/event_tech_hackathon.jpg'),
 event_academic_symposium: require('../../assets/images/event_academic_symposium.jpg'),
 campus_students_photo: require('../../assets/images/campus_students_photo.jpg'),
 campus_library_study: require('../../assets/images/campus_library_study.jpg'),
 student_rep_group: require('../../assets/images/student_rep_group.jpg'),
 hero_student_3d: require('../../assets/images/hero_student_3d.jpg'),
};

function PostImageItem({
  path,
  style,
  onPress,
  children,
  alt = 'Image attached to this post',
}: {
  path: string;
  style?: any;
  /** Text alternative for the picture (web alt / native accessibility label). */
  alt?: string;
  onPress?: () => void;
  children?: React.ReactNode;
}) {
  const stockSource = STOCK_IMAGES[path];
  const { url, loading } = useSignedUrl('campus-media', stockSource ? null : path);
  const source = stockSource || (url ? { uri: url } : null);

  if (!source && !loading) return null;

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={[{ position: 'relative', overflow: 'hidden', backgroundColor: 'rgba(0,0,0,0.05)' }, style]}
    >
      {source ? (
        <Image source={source} accessibilityLabel={alt} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} recyclingKey={path} cachePolicy="memory-disk" />
      ) : loading ? (
        <View style={[StyleSheet.absoluteFill, { justifyContent: 'center', alignItems: 'center' }]}>
          <ActivityIndicator size="small" color="#999999" />
        </View>
      ) : null}
      {children}
    </Pressable>
  );
}

function timeAgo(iso: string) {
 const diffMs = Date.now() - new Date(iso).getTime();
 const hours = Math.floor(diffMs / (1000 * 60 * 60));
 if (hours < 1) return'Just now';
 if (hours < 24) return `${hours}h ago`;
 return `${Math.floor(hours / 24)}d ago`;
}

// Splits body text on @mention/#hashtag tokens so they can be rendered as
// nested, individually-tappable AppText runs inside one clamped parent Text
// (plain Pressables here would break inline/numberOfLines text flow).
const CONTENT_TOKEN_SPLIT = /(@[a-zA-Z0-9_.]{2,40}|#[a-zA-Z0-9_]{2,40})/g;
const MENTION_TOKEN = /^@[a-zA-Z0-9_.]{2,40}$/;
const HASHTAG_TOKEN = /^#[a-zA-Z0-9_]{2,40}$/;

interface PostCardProps {
  post: Post;
  /** True when this session's user created, or was appointed to moderate, this post's community - see CommunityFeedScreen's myManagedCategories. Grants the same pin/remove controls as admin/staff, scoped to this one community. */
  canModerateCommunity?: boolean;
  /** Keep the originating campus visible in the super-admin all-campus network. */
  forceScopeBadge?: boolean;
}

export const PostCard = React.memo(function PostCard({ post, canModerateCommunity = false, forceScopeBadge = false }: PostCardProps) {
 const { colors, spacing, radius } = useTheme();
 const insets = useSafeAreaInsets();
 const { user } = useAuth();
 const segments = useSegments();
 const roleGroup = segments[0] ?? '(student)';
 const queryClient = useQueryClient();
 const { isFeatureEnabled } = useFeatureFlags();
 // The University / Global tag only means something while the forum can show more than one
 // audience; with the Global toggle off every thread is campus-only, so the tag is just noise.
 const showScopeBadge = forceScopeBadge || (isFeatureEnabled('global_workspace') && isFeatureEnabled('forum_global_scope'));

 const [liked, setLiked] = useState(!!post.isLikedByMe);
 const likeBusy = useRef(false);
 useEffect(() => {
 if (likeBusy.current) return;
 setLiked(!!post.isLikedByMe);
 setLikesCount(post.likesCount);
 }, [post.isLikedByMe, post.likesCount]);
 const [likesCount, setLikesCount] = useState(post.likesCount);
 const [bookmarked, setBookmarked] = useState(!!post.isBookmarkedByMe);
 const [savingBookmark, setSavingBookmark] = useState(false);
 const [menuOpen, setMenuOpen] = useState(false);
 const [deleting, setDeleting] = useState(false);
 const [editOpen, setEditOpen] = useState(false);

 React.useEffect(() => {
    setBookmarked(isItemSavedSync('post', post.id) || !!post.isBookmarkedByMe);
    const unsubscribe = subscribeSavedItems(() => {
      setBookmarked(isItemSavedSync('post', post.id));
    });
    return unsubscribe;
  }, [post.id, post.isBookmarkedByMe]);

 // Full screen image lightbox
 const [lightboxOpen, setLightboxOpen] = useState(false);
 const [lightboxMedia, setLightboxMedia] = useState<string | null>(null);
 const [lightboxCaption, setLightboxCaption] = useState<string | undefined>(undefined);

 // User Profile Inspector Modal
 const [inspectUser, setInspectUser] = useState<{ id: string; name: string; role: any; avatarUrl?: string | null; isVerified?: boolean } | null>(null);

 // @mentions found in this post's content, resolved to a profile when one exists
 // (profiles.username - see resolvePostMentions for why) so they can render as
 // tappable brand-colored text instead of plain "@handle".
 const mentionHandles = React.useMemo(() => extractMentionHandles(post.content), [post.content]);
 const { data: resolvedMentions } = useQuery({
   queryKey: ['post-mentions', mentionHandles, post.institutionCode],
   // Batched: every card of a page shares one lookup instead of querying profiles once per post.
   queryFn: () => resolvePostMentionsBatched(mentionHandles, post.institutionCode),
   enabled: mentionHandles.length > 0,
   staleTime: 5 * 60_000,
 });
 const mentionByHandle = React.useMemo(() => {
   const map = new Map<string, { id: string; fullName: string }>();
   for (const u of resolvedMentions ?? []) map.set(u.username.toLowerCase(), u);
   return map;
 }, [resolvedMentions]);

 function renderContent(content: string) {
   return content.split(CONTENT_TOKEN_SPLIT).map((part, i) => {
     if (MENTION_TOKEN.test(part)) {
       const match = lookupMention(mentionByHandle, part);
       if (!match) return part;
       return (
         <AppText
           key={i}
           weight="bold"
           tone="brand"
           accessibilityLabel={`View ${match.fullName}'s profile`}
           onPress={() => {
             haptics.light();
             setInspectUser({ id: match.id, name: match.fullName, role: 'student' });
           }}
         >
           {part}
         </AppText>
       );
     }
     if (HASHTAG_TOKEN.test(part)) {
       return (
         <AppText
           key={i}
           weight="bold"
           tone="brand"
           accessibilityLabel={`Search posts tagged ${part}`}
           onPress={() => {
             haptics.light();
             router.push({ pathname: `/${roleGroup}/search` as any, params: { q: part.slice(1) } });
           }}
         >
           {part}
         </AppText>
       );
     }
     return part;
   });
 }

 // Poll state
 const [poll, setPoll] = useState(post.poll);
 useEffect(() => {
   setPoll(post.poll);
 }, [post.poll]);
 const pollClosed = isPollClosed(poll);

 // Report state
 const [reportOpen, setReportOpen] = useState(false);
 const [reportReason, setReportReason] = useState('');
 const [reportError, setReportError] = useState<string | null>(null);
 const [reportSubmitting, setReportSubmitting] = useState(false);

 const isGlobalPost = post.visibilityScope === 'global' || post.scopeVisibility === 'global';
 const isAuthor = Boolean(
   user?.id &&
     (post.authorId === user.id ||
       post.authorId === 'student-me' ||
       post.authorId === 'me' ||
       post.authorName === 'You'),
 );
 const isPlatformModerator = user?.role === 'admin' || user?.role === 'staff';
 const canModerate = isPlatformModerator || canModerateCommunity;

 async function handleToggleLike() {
 if (likeBusy.current) return; // a fast double tap must not send the same write twice
 likeBusy.current = true;
 haptics.light();
 const next = !liked;
 const nextCount = Math.max(0, likesCount + (next ? 1 : -1));
 setLiked(next);
 setLikesCount(nextCount);
 try {
 await togglePostLike(post.id, next);
 // Keep the cached feed/detail in step: otherwise a row that scrolls off-screen and back remounts from
 // stale props and shows the old heart and count.
 const patch = { isLikedByMe: next, likesCount: nextCount };
 queryClient.setQueriesData({ queryKey: ['feed'] }, (old: any) => {
 if (!old) return old;
 const fix = (p: any) => (p?.id === post.id ? { ...p, ...patch } : p);
 if (Array.isArray(old)) return old.map(fix);
 if (old.pages) {
   return {
     ...old,
     pages: old.pages.map((page: any) =>
       Array.isArray(page)
         ? page.map(fix)
         : page?.posts && Array.isArray(page.posts)
         ? { ...page, posts: page.posts.map(fix) }
         : page
     ),
   };
 }
 return old;
 });
 queryClient.setQueryData(['post', post.id], (old: any) => (old && old.id === post.id ? { ...old, ...patch } : old));
 } catch (err: any) {
 setLiked(!next);
 setLikesCount((prev) => prev + (next ? -1 : 1));
 haptics.error();
 Alert.alert('Could not update', getFriendlyErrorMessage(err, 'Could not mark this thread as helpful. Please try again.'));
 } finally {
 likeBusy.current = false;
 }
 }

 /**
  * Voting again on another option moves the vote; voting on your current option clears it.
  * The optimistic update mirrors that, and any refusal from the server (closed poll, etc.)
  * rolls back and shows the message voteOnPoll threw.
  */
 async function handleVote(optionId: string) {
 if (!poll || pollClosed) return;
 haptics.medium();

 const previous = poll;
 const current = poll.options.find((o) => o.isVotedByMe);
 const clearing = current?.id === optionId;

 const nextOptions = poll.options.map((opt) => {
 const wasMine = !!opt.isVotedByMe;
 const willBeMine = !clearing && opt.id === optionId;
 const delta = (willBeMine ? 1 : 0) - (wasMine ? 1 : 0);
 return { ...opt, votes: Math.max(0, opt.votes + delta), isVotedByMe: willBeMine };
 });
 const totalDelta = (clearing ? -1 : current ? 0 : 1);
 setPoll({ ...poll, options: nextOptions, totalVotes: Math.max(0, poll.totalVotes + totalDelta) });

 try {
 const serverPoll = await voteOnPoll(post.id, optionId);
 if (serverPoll && typeof serverPoll === 'object' && 'options' in serverPoll) {
 setPoll(serverPoll as typeof poll);
 }
 queryClient.invalidateQueries({ queryKey: ['feed'] });
 queryClient.invalidateQueries({ queryKey: ['post', post.id] });
 } catch (err: any) {
 setPoll(previous);
 haptics.error();
 Alert.alert('Vote not counted', getFriendlyErrorMessage(err, 'Could not record your vote. Please try again.'));
 }
 }

 /** Saves/unsaves this post into the one shared saved_items store. */
 async function handleToggleBookmark() {
    if (savingBookmark) return;
    haptics.light();
    const next = !bookmarked;
    setBookmarked(next);
    setSavingBookmark(true);
    try {
      await toggleSavedItem('post', post.id, next, {
        title: post.title,
        subtitle: `${post.authorName} • c/${post.category ? post.category.toLowerCase().replace(/\s+/g, '') : 'campus'}`,
      });
      queryClient.setQueriesData({ queryKey: ['feed'] }, (old: any) => {
        if (!old) return old;
        if (Array.isArray(old)) {
          return old.map((p: any) => (p.id === post.id ? { ...p, isBookmarkedByMe: next } : p));
        }
        if (old.pages) {
          return {
            ...old,
            pages: old.pages.map((page: any) =>
              Array.isArray(page)
                ? page.map((p: any) => (p.id === post.id ? { ...p, isBookmarkedByMe: next } : p))
                : page?.posts && Array.isArray(page.posts)
                ? { ...page, posts: page.posts.map((p: any) => (p.id === post.id ? { ...p, isBookmarkedByMe: next } : p)) }
                : page
            ),
          };
        }
        return old;
      });
      queryClient.setQueryData(['post', post.id], (old: any) => {
        if (!old) return old;
        return { ...old, isBookmarkedByMe: next };
      });
      await queryClient.invalidateQueries({ queryKey: SAVED_ITEMS_KEY() });
      await queryClient.invalidateQueries({ queryKey: SAVED_ITEMS_KEY('post') });
    } catch (err: any) {
      setBookmarked(!next);
      haptics.error();
      Alert.alert(next ? 'Could not save' : 'Could not remove', getFriendlyErrorMessage(err, 'Please try again.'));
    } finally {
      setSavingBookmark(false);
    }
  }

 /**
  * deletePost throws when the database refused the delete, so nothing is removed
  * optimistically - the row only disappears once the server confirmed it.
  */
 async function handleDelete(moderation: boolean) {
 if (deleting) return;
 setDeleting(true);
 try {
 await deletePost(post.id);
 await invalidatePostCaches(queryClient, post.id);
 haptics.medium();
 Alert.alert(
 moderation ? 'Post Removed' : 'Post Deleted',
 moderation ? 'The thread was removed by moderator action.' : 'Your thread has been removed from the feed and your profile.',
 );
 } catch (err: any) {
 haptics.error();
 Alert.alert('Delete failed', getFriendlyErrorMessage(err, 'The post could not be deleted. Please try again.'));
 } finally {
 setDeleting(false);
 }
 }

 function confirmDelete(moderation: boolean) {
 Alert.alert(
 moderation ? 'Takedown Post' : 'Delete Your Post',
 moderation
 ? 'Are you sure you want to remove this thread from the community feed? This action is logged.'
 : 'Are you sure you want to delete this thread? This cannot be undone.',
 [
 { text: 'Cancel', style: 'cancel' },
 {
 text: moderation ? 'Takedown & Delete' : 'Delete Post',
 style: 'destructive',
 onPress: () => { handleDelete(moderation); },
 },
 ],
 );
 }

 function openAuthorProfile() {
 haptics.light();
 setInspectUser({ id: post.authorId, name: post.authorName, role: post.authorRole, avatarUrl: post.authorAvatarUrl, isVerified: post.authorVerified });
 }

 function handleOpenDedicatedPost() {
 haptics.light();
 router.push(`/${roleGroup}/post/${post.id}` as any);
 }

 async function handleCopyLink() {
 setMenuOpen(false);
 await Clipboard.setStringAsync(buildPostShareUrl(roleGroup, post.id));
 haptics.light();
 Alert.alert('Link Copied', 'Thread URL copied to clipboard.');
 }

  const mediaList = (post.imageUrls && post.imageUrls.length > 0)
    ? post.imageUrls.filter(Boolean)
    : (post.imageUrl ? [post.imageUrl] : []);

  const isVideoPost = !!post.videoUrl;

 return (
 <SolidCard frosted radius={20} style={{ marginBottom: spacing.md }}>
 {/* Header Row: Author Avatar (Tap to View Profile) & Menu */}
 <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: spacing.xs }}>
 {/* The verified badge is a SIBLING of the author buttons (never nested inside one: a button inside a button is
 invalid HTML and fails axe nested-interactive). The avatar and the meta line are tappable duplicates of the
 name button, hidden from keyboard/screen readers, so the whole header still opens the profile. */}
 <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center', flex: 1, minWidth: 0 }}>
 <Pressable
 accessible={false}
 focusable={false}
 importantForAccessibility="no"
 onPress={openAuthorProfile}
 >
 <Avatar name={post.authorName} uri={post.authorAvatarUrl} size={44} role={post.authorRole} />
 </Pressable>
 <View style={{ flex: 1, minWidth: 0 }}>
    {/* Row 1: Name · Verified badge · Role */}
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`View ${post.authorName}'s profile`}
        onPress={openAuthorProfile}
        style={{ flexShrink: 1 }}
      >
        <AppText weight="bold" variant="bodySmall">
          {post.authorName}
        </AppText>
      </Pressable>
      {post.authorVerified || post.authorRole === 'admin' ? (
        <VerifiedBadge size={14} role={post.authorRole} name={post.authorName} />
      ) : null}
      
    </View>
    {/* Row 2: Channel · Pinned · Time — all inline on one line */}
    <Pressable
    accessible={false}
    focusable={false}
    importantForAccessibility="no"
    onPress={openAuthorProfile}
    >
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 1, flexWrap: 'wrap' }}>
      <AppText tone="brand" variant="caption" weight="bold" style={{ fontSize: 10.5, flexShrink: 0 }}>
        c/{post.category ? post.category.toLowerCase().replace(/\s+/g, '') : 'campus'}
      </AppText>
      {post.isPinned ? (
        <>
          <Ionicons name="pin" size={10} color={colors.textSecondary} />
          <AppText tone="secondary" variant="caption" weight="bold" style={{ fontSize: 10.5, flexShrink: 0 }}>
            Pinned
          </AppText>
        </>
      ) : null}
      <AppText tone="secondary" variant="caption" style={{ fontSize: 11, flexShrink: 0 }}>
        • {timeAgo(post.createdAt)}
      </AppText>
    </View>
    </Pressable>
  </View>
 </View>

 <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 }}>
 {showScopeBadge ? (
 <VisibilityBadge
 visibility={isGlobalPost ? 'global' : 'campus'}
 campusCode={post.institutionCode}
 subtle
 />
 ) : null}

 <Pressable
 onPress={() => setMenuOpen(true)}
 hitSlop={8}
 accessibilityRole="button"accessibilityLabel="Post options"style={{ padding: 4 }}
 >
 <Ionicons name="ellipsis-horizontal"size={18} color={colors.textSecondary} />
 </Pressable>
 </View>
 </View>

 {/* Thread Title & Content (Tap to Open Full Screen Post) */}
 <Pressable onPress={handleOpenDedicatedPost} style={{ marginTop: spacing.xs, marginBottom: spacing.sm }}>
 <AppText weight="bold" style={{ fontSize: 15, lineHeight: 20, marginBottom: 4, flexShrink: 1 }}>
 {post.title}
 </AppText>
 {/* The body is the ONE clamped field left: this is a dense feed row and tapping
     the card opens the full thread, where the text is shown in full. */}
 <AppText tone="primary" variant="bodySmall" numberOfLines={4} style={{ lineHeight: 20, fontSize: 13, flexShrink: 1 }}>
 {renderContent(post.content)}
 </AppText>
 </Pressable>

  {/* Attached Media / Image / Video (Tap to Expand in Fullscreen Lightbox) */}
  {mediaList.length > 1 ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: spacing.sm, borderRadius: 16, overflow: 'hidden' }}>
      {mediaList.slice(0, 4).map((url, index) => (
        <PostImageItem
          key={url + index}
          path={url}
          alt={`Photo ${index + 1} of ${mediaList.length} attached to ${post.authorName}'s post`}
          style={{ width: '49.5%', height: mediaList.length <= 2 ? 200 : 99 }}
          onPress={() => {
            haptics.light();
            setLightboxMedia(url);
            setLightboxCaption(post.title);
            setLightboxOpen(true);
          }}
        />
      ))}
    </View>
  ) : mediaList.length === 1 ? (
    <PostImageItem
      path={mediaList[0]}
      alt={isVideoPost ? `Video thumbnail for ${post.authorName}'s post` : `Image attached to ${post.authorName}'s post`}
      style={{ width: '100%', height: 200, borderRadius: 16, marginBottom: spacing.sm }}
      onPress={() => {
        haptics.light();
        setLightboxMedia(mediaList[0]);
        setLightboxCaption(post.title);
        setLightboxOpen(true);
      }}
    >
      {/* Video Play Overlay */}
      {isVideoPost ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: 'rgba(0,0,0,0.7)', alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#FFFFFF' }}>
            <Ionicons name="play" size={24} color="#FFFFFF" style={{ marginLeft: 3 }} />
          </View>
          <View style={{ position: 'absolute', bottom: 8, left: 8, backgroundColor: 'rgba(0,0,0,0.75)', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Ionicons name="videocam" size={12} color="#FFFFFF" />
            <AppText variant="caption" weight="bold" tone="inverse" style={{ fontSize: 11 }}>Video</AppText>
          </View>
        </View>
      ) : null}
    </PostImageItem>
  ) : null}

 {/* Interactive Poll Section */}
 {poll ? (
 <View
 style={{
 backgroundColor: colors.divider,
 borderRadius: radius.md,
 padding: spacing.md,
 marginBottom: spacing.sm,
 borderWidth: 1,
 borderColor: colors.border,
 }}
 >
 <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: spacing.sm }}>
 <Ionicons name="bar-chart-outline"size={16} color={colors.textSecondary} style={{ marginTop: 2 }} />
 <AppText weight="bold"variant="bodySmall"style={{ flex: 1, flexShrink: 1 }}>
 {poll.question}
 </AppText>
 </View>

 {poll.options.map((opt) => {
 const hasVotedAny = poll.options.some((o) => o.isVotedByMe);
 const percentage = poll.totalVotes > 0 ? Math.round((opt.votes / poll.totalVotes) * 100) : 0;
 return (
 <Pressable
 key={opt.id}
 onPress={() => handleVote(opt.id)}
 disabled={pollClosed}
 accessibilityRole="button"
 accessibilityState={{ selected: !!opt.isVotedByMe, disabled: pollClosed }}
 aria-pressed={!!opt.isVotedByMe}
 aria-disabled={pollClosed}
 accessibilityLabel={opt.isVotedByMe ? `${opt.label}, your vote. Tap to remove it.` : `Vote for ${opt.label}`}
 style={{
 position: 'relative',
 backgroundColor: colors.surface,
 borderRadius: radius.md,
 paddingVertical: 10,
 paddingHorizontal: spacing.md,
 marginBottom: 6,
 borderWidth: 1,
 borderColor: opt.isVotedByMe ? colors.brandPrimary : colors.border,
 overflow: 'hidden',
 }}
 >
 {hasVotedAny || pollClosed ? (
 <View
 style={{
 position: 'absolute',
 top: 0,
 bottom: 0,
 left: 0,
 width: `${percentage}%`,
 backgroundColor: opt.isVotedByMe ? `${colors.brandPrimary}25` : `${colors.border}40`,
 }}
 />
 ) : null}

 <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', zIndex: 2 }}>
 <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flex: 1 }}>
 <Ionicons
 name={opt.isVotedByMe ? 'checkmark-circle' : 'ellipse-outline'}
 size={16}
 color={opt.isVotedByMe ? colors.brandPrimary : colors.textSecondary}
 />
 <AppText
 weight={opt.isVotedByMe ? 'bold' : 'medium'}
 variant="bodySmall"tone={opt.isVotedByMe ? 'brand' : 'primary'}
 style={{ flex: 1, flexShrink: 1 }}
 >
 {opt.label}
 </AppText>
 </View>
 {hasVotedAny || pollClosed ? (
 <AppText weight="bold"variant="caption"tone={opt.isVotedByMe ? 'brand' : 'secondary'}>
 {percentage}% ({opt.votes})
 </AppText>
 ) : null}
 </View>
 </Pressable>
 );
 })}

 <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, gap: 8, flexWrap: 'wrap' }}>
 <AppText tone="secondary"variant="caption"style={{ flexShrink: 1 }}>
 {poll.totalVotes} {poll.totalVotes === 1 ? 'vote' : 'votes'} • {pollClosingLabel(poll.closesAt, poll.isClosed)}
 </AppText>
 {poll.options.some((o) => o.isVotedByMe) ? (
 <AppText tone="brand"variant="caption"weight="bold"style={{ flexShrink: 1 }}>
 {pollClosed ? 'You voted' : 'Voted - tap another option to change, or tap yours to undo'}
 </AppText>
 ) : pollClosed ? (
 <AppText tone="secondary"variant="caption"weight="bold"style={{ flexShrink: 1 }}>
 Voting has ended
 </AppText>
 ) : null}
 </View>
 </View>
 ) : null}

 {/* Course Tags / Meta Badges */}
 {post.courseTags ? (
 <View style={{ flexDirection: 'row', gap: 6, marginBottom: spacing.sm, flexWrap: 'wrap' }}>
 <View style={{ backgroundColor: colors.divider, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3 }}>
 <AppText variant="caption"weight="bold"tone="secondary">
 {post.courseTags}
 </AppText>
 </View>
 {post.sponsored ? <Badge label="Sponsored"tone="accent" /> : null}
 </View>
 ) : null}

 {/* Academic discussion actions */}
 <View
 style={{
 flexDirection: 'row',
 alignItems: 'center',
 justifyContent: 'space-between',
 marginTop: spacing.xs,
 paddingTop: spacing.xs,
 borderTopWidth: 1,
 borderTopColor: colors.divider,
 }}
 >
 {/* Mark as helpful */}
 <Pressable
 onPress={handleToggleLike}
 accessibilityRole="button"accessibilityLabel={liked ? 'Remove helpful mark' : 'Mark thread as helpful'}
 accessibilityState={{ selected: liked }}
 aria-pressed={liked}
 style={{
 flexDirection: 'row',
 alignItems: 'center',
 gap: 6,
 paddingHorizontal: spacing.sm,
 paddingVertical: 6,
 }}
 >
 <Ionicons name={liked ? 'bulb' : 'bulb-outline'} size={18} color={liked ? colors.brandPrimary : colors.textSecondary} />
 <AppText variant="bodySmall"weight={liked ? 'bold' : 'medium'} style={{ color: liked ? colors.brandPrimary : colors.textSecondary }}>
 {likesCount > 0 ? `${likesCount} helpful` : 'Helpful'}
 </AppText>
 </Pressable>

 {/* Reply / Comment Button (Opens Dedicated Full Screen Post Thread) */}
 <Pressable
 onPress={handleOpenDedicatedPost}
 accessibilityRole="button"accessibilityLabel="Open full screen thread"style={{
 flexDirection: 'row',
 alignItems: 'center',
 gap: 6,
 paddingHorizontal: spacing.sm,
 paddingVertical: 6,
 }}
 >
 <Ionicons name="chatbubble-outline"size={17} color={colors.textSecondary} />
 <AppText variant="bodySmall"tone="secondary"weight="medium">
 {post.commentsCount ?? 0}
 </AppText>
 </Pressable>

 {/* Bookmark Pill */}
 <Pressable
 onPress={handleToggleBookmark}
 disabled={savingBookmark}
 accessibilityRole="button"accessibilityLabel={bookmarked ? 'Remove from saved items' : 'Save this post'}
 accessibilityState={{ selected: bookmarked }} aria-pressed={bookmarked} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.sm, paddingVertical: 6 }}
 >
 <Ionicons name={bookmarked ? 'bookmark' : 'bookmark-outline'} size={17} color={bookmarked ? colors.brandPrimary : colors.textSecondary} />
 <AppText variant="bodySmall"tone={bookmarked ? 'brand' : 'secondary'} weight={bookmarked ? 'bold' : 'regular'}>
 {bookmarked ? 'Saved' : 'Save'}
 </AppText>
 </Pressable>
 </View>

 {/* Action Sheet Menu Modal */}
      {menuOpen && (
 <ActionSheetModal visible={menuOpen} onClose={() => setMenuOpen(false)}>
 <Pressable
 onPress={handleCopyLink}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm }}
 >
 <Ionicons name="link-outline"size={18} color={colors.textPrimary} />
 <AppText weight="medium">Copy Discussion Link</AppText>
 </Pressable>

 {/* Author Edit / Delete Thread Controls */}
 {isAuthor && !canModerate && (
 <>
 <View style={{ height: 1, backgroundColor: colors.divider, marginVertical: spacing.xs }} />
 <Pressable
 onPress={() => {
 setMenuOpen(false);
 setEditOpen(true);
 }}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, minHeight: 44 }}
 >
 <Ionicons name="create-outline" size={18} color={colors.textPrimary} />
 <AppText weight="medium">Edit Post</AppText>
 </Pressable>
 <Pressable
 onPress={() => {
 setMenuOpen(false);
 confirmDelete(false);
 }}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, minHeight: 44 }}
 >
 <Ionicons name="trash-outline" size={18} color={colors.critical} />
 <AppText style={{ color: colors.critical, flexShrink: 1 }} weight="bold">Delete My Post</AppText>
 </Pressable>
 </>
 )}

 {/* Moderation controls: platform admin/staff everywhere, or a community's own creator/moderator scoped to just that community's posts */}
 {canModerate && (
 <>
 <View style={{ height: 1, backgroundColor: colors.divider, marginVertical: spacing.xs }} />
 <AppText variant="caption"weight="bold"tone="secondary"style={{ letterSpacing: 0.5, marginVertical: 2 }}>
 {isPlatformModerator ? 'MODERATOR CONTROLS' : 'COMMUNITY MANAGER CONTROLS'}
 </AppText>

 <Pressable
 onPress={async () => {
 setMenuOpen(false);
 try {
 await updatePost(post.id, { isPinned: !post.isPinned });
 await invalidatePostCaches(queryClient, post.id);
 Alert.alert('Moderation Action', post.isPinned ? 'Thread unpinned.' : 'Thread pinned as an official announcement.');
 } catch (err: any) {
 haptics.error();
 Alert.alert('Action failed', getFriendlyErrorMessage(err, 'Could not update this thread. Please try again.'));
 }
 }}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm }}
 >
 <Ionicons name="pin-outline"size={18} color={colors.textPrimary} />
 <AppText weight="medium">{post.isPinned ? 'Unpin Announcement' : 'Pin as Announcement'}</AppText>
 </Pressable>

 <Pressable
 onPress={() => {
 setMenuOpen(false);
 confirmDelete(true);
 }}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, minHeight: 44 }}
 >
 <Ionicons name="trash-outline"size={18} color={colors.critical} />
 <AppText style={{ color: colors.critical, flexShrink: 1 }} weight="bold">Takedown & Delete Thread</AppText>
 </Pressable>
 <View style={{ height: 1, backgroundColor: colors.divider, marginVertical: spacing.xs }} />
 </>
 )}

 <Pressable
 onPress={() => {
 setMenuOpen(false);
 setReportOpen(true);
 }}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm }}
 >
 <Ionicons name="flag-outline" size={18} color={colors.critical} />
 <AppText style={{ color: colors.critical }} weight="medium">Report Thread to Moderation</AppText>
 </Pressable>

 <Pressable
 onPress={async () => {
 setMenuOpen(false);
 const { muteUser } = await import('@/api/connections');
 await muteUser(post.authorId, post.authorName);
 await queryClient.invalidateQueries({ queryKey: ['feed'] });
 haptics.light();
 Alert.alert('User Muted', `You will no longer see posts from ${post.authorName}. They can still message you and won't be notified.`);
 }}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm }}
 >
 <Ionicons name="volume-mute-outline" size={18} color={colors.textPrimary} />
 <AppText weight="medium">Mute {post.authorName}</AppText>
 </Pressable>

 <Pressable
 onPress={() => {
 setMenuOpen(false);
 Alert.alert(
 `Block ${post.authorName}?`,
 `You will no longer see posts, comments, or events from ${post.authorName}. This decision is saved for your session.`,
 [
 { text: 'Cancel', style: 'cancel' },
 {
 text: 'Block User',
 style: 'destructive',
 onPress: async () => {
 const { blockUser } = await import('@/api/connections');
 await blockUser(post.authorId, post.authorName);
 await queryClient.invalidateQueries({ queryKey: ['feed'] });
 haptics.medium();
 Alert.alert('User Blocked', `Content from ${post.authorName} has been hidden from your feed.`);
 },
 },
 ]
 );
 }}
 style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm }}
 >
 <Ionicons name="ban-outline" size={18} color={colors.critical} />
 <AppText style={{ color: colors.critical }} weight="medium">Block {post.authorName}</AppText>
 </Pressable>
 </ActionSheetModal>
      )}

      {/* Report Modal */}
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
                  Report Policy Violation
                </AppText>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setReportOpen(false)} hitSlop={8} style={{ padding: 4 }}>
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </Pressable>
            </View>
            <AppText tone="secondary" variant="bodySmall" style={{ marginBottom: spacing.md }}>
              Describe how this post violates the Campus Honor Code or Academic Integrity policies.
            </AppText>
            <AppTextField
              label="Reason for Flag"
              placeholder="e.g. Harassment, unauthorized exam paper..."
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
                loading={reportSubmitting}
                onPress={async () => {
                  if (reportSubmitting) return;
                  if (!reportReason.trim()) {
                    setReportError('Tell moderators what is wrong with this post.');
                    return;
                  }
                  setReportSubmitting(true);
                  try {
                    await submitReport({
                      targetType: 'post',
                      targetId: post.id,
                      institutionCode: post.institutionCode || (post as any).campusCode || undefined,
                      reason: reportReason.trim(),
                    });
                    setReportOpen(false);
                    setReportReason('');
                    Alert.alert('Report Dispatched', 'Campus moderators have been notified.');
                  } catch (err: any) {
                    Alert.alert('Report Failed', getFriendlyErrorMessage(err, 'Could not submit your report. Please try again.'));
                  } finally {
                    setReportSubmitting(false);
                  }
                }}
              />
            </View>
          </SolidCard>
        </KeyboardAvoidingView>
      </Modal>
      )}

 {/* User Profile Modal Inspector */}
 {inspectUser ? (
 <UserProfileModal
 visible={!!inspectUser}
 onClose={() => setInspectUser(null)}
 userId={inspectUser.id}
 userName={inspectUser.name}
 userRole={inspectUser.role}
 userAvatarUrl={inspectUser.avatarUrl}
 isVerified={inspectUser.isVerified}
 />
 ) : null}

 {/* Author Edit Post Modal */}
 {editOpen && (
 <EditPostModal
 visible={editOpen}
 post={post}
 onClose={() => setEditOpen(false)}
 onSaved={async () => {
 setEditOpen(false);
 await invalidatePostCaches(queryClient, post.id);
 haptics.success();
 Alert.alert('Post Updated', 'Your changes have been saved.');
 }}
 />
 )}

 {/* Full-Screen Image / Media Lightbox Modal */}
      {lightboxOpen && (
 <ImageViewerModal
 visible={lightboxOpen}
 onClose={() => setLightboxOpen(false)}
 imageSource={lightboxMedia}
 caption={lightboxCaption}
 />
      )}
 </SolidCard>
 );
});
