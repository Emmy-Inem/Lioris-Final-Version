import React, { useState } from 'react';
import { FlatList, Pressable, TextInput, View } from 'react-native';
import Animated, { FadeOut, LinearTransition } from 'react-native-reanimated';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useSegments } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { ScreenContainer } from './ScreenContainer';
import { AppHeader } from './AppHeader';
import { AppText } from './AppText';
import { ConversationRow } from './ConversationRow';
import { ChatThread } from './ChatThread';
import { SolidCard } from './SolidCard';
import { NewChatModal } from './NewChatModal';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { useAuth } from '@/auth/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { useRealtimeChannel } from '@/realtime/useRealtimeChannel';
import { listConversations, archiveConversation, getOrCreateConversationWithUser, UserToMessage } from '@/api/messaging';
import { getMyProfile, markVerificationPending } from '@/api/profile';
import { submitVerificationRequest } from '@/api/verification';
import { isUnverifiedPersonalUser } from '@/utils/verificationGate';
import { VerificationRequiredGate } from './VerificationRequiredGate';
import { ApplyForVerificationModal } from './ApplyForVerificationModal';
import { ErrorStateView } from './ErrorStateView';
import { queryErrorMode } from '@/utils/queryError';
import { UNREAD_COUNTS_KEY } from '@/api/unreadCounts';
import { getFriendlyErrorMessage } from '@/utils/errors';

export function MessagesListScreen() {
  const { colors, spacing, radius, isDark } = useTheme();
  const { isDesktop } = useResponsive();
  const { isFeatureEnabled } = useFeatureFlags();
  const { user } = useAuth();
  const toast = useToast();
  const segments = useSegments();
  const roleGroup = segments[0] || '(student)';
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [newChatModalOpen, setNewChatModalOpen] = useState(false);
  const [verificationModalOpen, setVerificationModalOpen] = useState(false);
  useRealtimeChannel();

  const { data: profile } = useQuery({
    queryKey: ['profile', 'me', user?.id],
    queryFn: () => getMyProfile(user!),
    enabled: !!user,
  });
  const isRestrictedGuest = isUnverifiedPersonalUser(profile);

  async function handleSubmitVerification(data: {
    institutionClaimed: string;
    documentType: any;
    documentReference?: string;
    documentPhotoUri?: string | null;
    photoBlob?: Blob;
  }) {
    if (!user) return;
    try {
      await submitVerificationRequest({
        userId: user.id,
        applicantName: profile?.fullName ?? user.fullName,
        documentType: data.documentType,
        documentReference: data.documentReference,
        institutionClaimed: data.institutionClaimed,
        documentPhotoUri: data.documentPhotoUri,
        photoBlob: data.photoBlob,
      });
      markVerificationPending(user.id);
      await queryClient.invalidateQueries({ queryKey: ['profile'] });
      setVerificationModalOpen(false);
      toast.success('Verification submitted! Campus moderators are reviewing your credentials.');
    } catch (err: any) {
      toast.error(err?.message || 'Could not submit verification request. Please try again.');
    }
  }

  const messagingEnabled = isFeatureEnabled('e2ee_messaging');

  const { data: conversations, isLoading, isError: conversationsFailed, error: conversationsError, refetch: refetchConversations } = useQuery({
    queryKey: ['conversations'],
    queryFn: listConversations,
    enabled: !isRestrictedGuest,
  });
  // A failed load must not read as "No Conversations Found": show the error, or a notice above the cached list.
  const conversationsErrorMode = queryErrorMode({ isError: conversationsFailed, data: conversations });

  async function handleArchive(id: string) {
    try {
      await archiveConversation(id);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: UNREAD_COUNTS_KEY });
    } catch (err: any) {
      toast.error(getFriendlyErrorMessage(err, 'Could not archive conversation.'));
    }
  }

  async function handleStartNewChat(targetUser: UserToMessage) {
    setNewChatModalOpen(false);
    try {
      const conv = await getOrCreateConversationWithUser(targetUser.id, targetUser.fullName, targetUser.avatarUrl);
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      if (isDesktop) {
        setSelectedConversationId(conv.id);
      } else {
        router.push(`/${roleGroup}/messages/${conv.id}` as any);
      }
    } catch (err: any) {
      toast.error(getFriendlyErrorMessage(err, 'Could not start a conversation with this member.'));
    }
  }

  const filtered = (conversations ?? []).filter((c) => {
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      if (!c.participantName.toLowerCase().includes(q) && !(c.lastMessagePreview ?? '').toLowerCase().includes(q)) {
        return false;
      }
    }
    if (filter === 'unread') return c.unreadCount > 0;
    return true;
  });

  const activeSelectedId = selectedConversationId ?? (filtered.length > 0 ? filtered[0].id : null);

  if (!messagingEnabled) {
    return (
      <ScreenContainer glow={false} fluidWidth={isDesktop}>
        {!isDesktop && <AppHeader />}
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, minHeight: 400 }}>
          <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.04)', alignItems: 'center', justifyContent: 'center', marginBottom: spacing.md }}>
            <Ionicons name="chatbubble-ellipses-outline" size={32} color={colors.textSecondary} />
          </View>
          <AppText variant="h2" weight="bold" style={{ textAlign: 'center', marginBottom: spacing.xs }}>
            Direct Messaging Disabled
          </AppText>
          <AppText tone="secondary" style={{ textAlign: 'center', maxWidth: 420, lineHeight: 20 }}>
            Direct chat and messaging have been temporarily disabled by campus administration. Please check back later or use forum discussions.
          </AppText>
        </View>
      </ScreenContainer>
    );
  }

  if (isRestrictedGuest) {
    return (
      <ScreenContainer glow={false} fluidWidth={isDesktop}>
        {!isDesktop && <AppHeader />}
        <View style={{ flex: 1, padding: spacing.lg, justifyContent: 'center', alignItems: 'center', minHeight: 400 }}>
          <VerificationRequiredGate
            campusCode={profile?.institutionCode}
            featureName="chat"
            onStartVerification={() => setVerificationModalOpen(true)}
          />
        </View>
        <ApplyForVerificationModal
          visible={verificationModalOpen}
          onClose={() => setVerificationModalOpen(false)}
          onSubmit={handleSubmitVerification}
          defaultInstitution={profile?.institutionCode}
        />
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer glow={false} fluidWidth={isDesktop}>
      {isDesktop ? (
        <View style={{ flexDirection: 'row', flex: 1, height: '100%', gap: 20, paddingTop: spacing.sm, paddingBottom: 20 }}>
          {/* Left Pane: Conversations List */}
          <View
            style={{
              width: 380,
              backgroundColor: colors.surface,
              borderRadius: radius.xl,
              borderWidth: 1,
              borderColor: colors.border,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {/* Header & Search */}
            <View style={{ padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.divider }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.xs }}>
                <AppText variant="h2" weight="bold">
                  Messages
                </AppText>
                <Pressable
                  onPress={() => setNewChatModalOpen(true)}
                  hitSlop={8}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    backgroundColor: colors.brandPrimary,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: radius.pill,
                  }}
                >
                  <Ionicons name="create-outline" size={15} color={colors.onBrand} />
                  <AppText variant="caption" weight="bold" tone="onBrand">
                    New Chat
                  </AppText>
                </Pressable>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.sm,
                  backgroundColor: isDark ? 'rgba(255, 255, 255, 0.06)' : '#F1F5F9',
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: colors.border,
                  paddingHorizontal: spacing.sm,
                  height: 38,
                  marginTop: spacing.xs,
                }}
              >
                <Ionicons name="search" size={16} color={colors.textSecondary} />
                <TextInput accessibilityLabel="Search chats"
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder="Search chats..."
                  placeholderTextColor={colors.textSecondary}
                  style={{ flex: 1, color: colors.textPrimary, fontSize: 13, outlineStyle: 'none' as any }}
                />
                {searchQuery ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Clear" onPress={() => setSearchQuery('')} hitSlop={8}>
                    <Ionicons name="close-circle" size={16} color={colors.textSecondary} />
                  </Pressable>
                ) : null}
              </View>
            </View>

            {conversationsErrorMode === 'inline' && (
              <ErrorStateView
                compact
                subject="conversations"
                title="Couldn't refresh conversations"
                error={conversationsError}
                onRetry={refetchConversations}
                style={{ marginBottom: spacing.sm }}
              />
            )}
            {/* List */}
            <FlatList
              data={filtered}
              keyExtractor={(item) => item.id}
              showsVerticalScrollIndicator={false}
              initialNumToRender={10}
              maxToRenderPerBatch={10}
              renderItem={({ item }) => (
                <ConversationRow
                  conversation={item}
                  onArchive={() => handleArchive(item.id)}
                  onSelect={(id) => setSelectedConversationId(id)}
                  isSelected={activeSelectedId === item.id}
                />
              )}
              ListEmptyComponent={
                conversationsErrorMode === 'blocking' ? (
                  <ErrorStateView subject="conversations" error={conversationsError} onRetry={refetchConversations} />
                ) : !isLoading ? (
                  <View style={{ alignItems: 'center', paddingVertical: spacing.xl, paddingHorizontal: spacing.md }}>
                    <Ionicons name="chatbubbles-outline" size={36} color={colors.textSecondary} />
                    <AppText variant="bodySmall" weight="bold" style={{ marginTop: spacing.sm }}>
                      No Conversations Found
                    </AppText>
                    <Pressable
                      onPress={() => setNewChatModalOpen(true)}
                      style={{
                        marginTop: spacing.md,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        backgroundColor: colors.pastelPrimaryBg,
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: radius.pill,
                      }}
                    >
                      <Ionicons name="add" size={16} color={colors.brandPrimary} />
                      <AppText variant="caption" weight="bold" tone="brand">
                        Start New Chat
                      </AppText>
                    </Pressable>
                  </View>
                ) : null
              }
            />
          </View>

          {/* Right Pane: Active Chat Conversation */}
          <View
            style={{
              flex: 1,
              backgroundColor: colors.surface,
              borderRadius: radius.xl,
              borderWidth: 1,
              borderColor: colors.border,
              overflow: 'hidden',
            }}
          >
            {activeSelectedId ? (
              <ChatThread conversationId={activeSelectedId} />
            ) : (
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl }}>
                <View
                  style={{
                    marginBottom: spacing.md,
                  }}
                >
                  <Ionicons name="chatbubble-ellipses-outline" size={48} color={colors.textSecondary} />
                </View>
                <AppText variant="h3" weight="bold" style={{ marginBottom: spacing.xs }}>
                  Your Academic Inbox
                </AppText>
                <AppText tone="secondary" variant="bodySmall" style={{ textAlign: 'center', maxWidth: 360, marginBottom: spacing.lg }}>
                  Select a conversation on the left to review chat history, share study attachments, and collaborate with your peers.
                </AppText>
                <Pressable
                  onPress={() => setNewChatModalOpen(true)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    backgroundColor: colors.brandPrimary,
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderRadius: radius.pill,
                  }}
                >
                  <Ionicons name="create-outline" size={16} color={colors.onBrand} />
                  <AppText variant="bodySmall" weight="bold" tone="onBrand">
                    Start a New Conversation
                  </AppText>
                </Pressable>
              </View>
            )}
          </View>
        </View>
      ) : (
        /* Mobile View */
        <>
          <AppHeader />

          {/* Screen Title & Action */}
          <View style={{ marginTop: spacing.sm, marginBottom: spacing.md }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
              <AppText weight="bold" style={{ fontSize: 20, lineHeight: 26 }}>
                Messages
              </AppText>
              <Pressable
                onPress={() => setNewChatModalOpen(true)}
                hitSlop={8}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  backgroundColor: colors.brandPrimary,
                  paddingHorizontal: 13,
                  paddingVertical: 7,
                  borderRadius: radius.pill,
                  flexShrink: 0,
                }}
              >
                <Ionicons name="create-outline" size={15} color={colors.onBrand} />
                <AppText variant="caption" weight="bold" tone="onBrand" style={{ fontSize: 11.5 }}>
                  New Chat
                </AppText>
              </Pressable>
            </View>
            <AppText tone="secondary" variant="bodySmall" numberOfLines={2} style={{ fontSize: 11.5, lineHeight: 16, marginTop: 2 }}>
              Classmates, mentors & campus peers
            </AppText>
          </View>

          {/* Search Input Bar */}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
              backgroundColor: colors.surface,
              borderRadius: radius.pill,
              borderWidth: 1,
              borderColor: colors.border,
              paddingHorizontal: spacing.md,
              height: 42,
              marginBottom: spacing.sm,
            }}
          >
            <Ionicons name="search" size={16} color={colors.textSecondary} />
            <TextInput accessibilityLabel="Search conversations"
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search conversations..."
              placeholderTextColor={colors.textSecondary}
              style={{ flex: 1, color: colors.textPrimary, fontSize: 13 }}
            />
            {searchQuery ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear" onPress={() => setSearchQuery('')} hitSlop={8}>
                <Ionicons name="close-circle" size={16} color={colors.textSecondary} />
              </Pressable>
            ) : null}
          </View>

          {/* Filter Tabs: All vs Unread */}
          <View
            style={{
              flexDirection: 'row',
              backgroundColor: colors.surface,
              borderRadius: radius.pill,
              padding: 4,
              marginBottom: spacing.md,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            {(['all', 'unread'] as const).map((tab) => {
              const selected = filter === tab;
              return (
                <Pressable
                  key={tab}
                  onPress={() => setFilter(tab)}
                  style={{
                    flex: 1,
                    paddingVertical: 8,
                    borderRadius: radius.pill,
                    alignItems: 'center',
                    backgroundColor: selected ? colors.brandPrimary : 'transparent',
                  }}
                >
                  <AppText variant="bodySmall" weight="bold" tone={selected ? 'onBrand' : 'secondary'}>
                    {tab === 'all' ? 'All Messages' : 'Unread'}
                  </AppText>
                </Pressable>
              );
            })}
          </View>

          {/* Conversation List */}
          {conversationsErrorMode === 'inline' && (
            <ErrorStateView
              compact
              subject="conversations"
              title="Couldn't refresh conversations"
              error={conversationsError}
              onRetry={refetchConversations}
              style={{ marginBottom: spacing.sm }}
            />
          )}
          <SolidCard radius={20} style={{ padding: spacing.xs, flex: 1 }}>
            <FlatList
              data={filtered}
              keyExtractor={(item) => item.id}
              showsVerticalScrollIndicator={false}
              initialNumToRender={10}
              maxToRenderPerBatch={10}
              contentContainerStyle={{ paddingBottom: 24, flexGrow: 1 }}
              renderItem={({ item }) => (
                <Animated.View layout={LinearTransition} exiting={FadeOut.duration(200)}>
                  <ConversationRow conversation={item} onArchive={() => handleArchive(item.id)} />
                </Animated.View>
              )}
              ListEmptyComponent={
                conversationsErrorMode === 'blocking' ? (
                  <ErrorStateView subject="conversations" error={conversationsError} onRetry={refetchConversations} />
                ) : !isLoading ? (
                  <View style={{ alignItems: 'center', justifyContent: 'center', paddingVertical: spacing.xxl, paddingHorizontal: spacing.md, flex: 1 }}>
                    <View
                      style={{
                        marginBottom: spacing.md,
                      }}
                    >
                      <Ionicons name="chatbubbles-outline" size={44} color={colors.textSecondary} />
                    </View>
                    <AppText variant="h3" weight="bold" style={{ marginBottom: spacing.xs, textAlign: 'center' }}>
                      No Conversations Yet
                    </AppText>
                    <AppText tone="secondary" variant="bodySmall" style={{ textAlign: 'center', paddingHorizontal: spacing.md, marginBottom: spacing.lg }}>
                      Start direct chats with students, mentors, or campus representatives.
                    </AppText>
                    <Pressable
                      onPress={() => setNewChatModalOpen(true)}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                        backgroundColor: colors.brandPrimary,
                        paddingHorizontal: spacing.lg,
                        paddingVertical: 11,
                        borderRadius: radius.pill,
                      }}
                    >
                      <Ionicons name="create-outline" size={17} color={colors.onBrand} />
                      <AppText weight="bold" tone="onBrand" variant="bodySmall">
                        Start a Conversation
                      </AppText>
                    </Pressable>
                  </View>
                ) : null
              }
            />
          </SolidCard>
        </>
      )}

      {/* New Chat Modal */}
      <NewChatModal
        visible={newChatModalOpen}
        onClose={() => setNewChatModalOpen(false)}
        onSelectUser={handleStartNewChat}
      />
    </ScreenContainer>
  );
}
