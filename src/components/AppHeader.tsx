import React, { useState } from'react';
import { Alert, Platform, Pressable, StyleSheet, View } from'react-native';
import { BlurView } from 'expo-blur';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useSegments } from'expo-router';
import { useQuery } from'@tanstack/react-query';
import { AppText } from'./AppText';
import { Avatar } from'./Avatar';
import { LiorisLogo } from'./LiorisLogo';
import { useTheme } from'@/theme/ThemeProvider';
import { useAuth } from'@/auth/AuthContext';
import { useUnreadCounts } from '@/hooks/useUnreadCounts';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { getMyProfile } from '@/api/profile';
import { useResponsive } from '@/hooks/useResponsive';
import { useCampusScope } from '@/hooks/useCampusScope';
import { getInstitutionByCode } from '@/api/institutions';
import { haptics } from '@/utils/haptics';
import { ChangeWorkspaceScopeModal } from './ChangeWorkspaceScopeModal';

function IOSHeaderGlass({ isDark }: { isDark: boolean }) {
  if (Platform.OS !== 'ios') return null;
  return (
    <BlurView
      pointerEvents="none"
      intensity={72}
      tint={isDark ? 'systemThinMaterialDark' : 'systemUltraThinMaterialLight'}
      style={[StyleSheet.absoluteFill, { borderRadius: 16 }]}
    />
  );
}

export function AppHeader() {
  const { colors, spacing, isDark } = useTheme();
  const { isDesktop } = useResponsive();
  const { isFeatureEnabled } = useFeatureFlags();
  const { user, enterAmbassadorWorkspace, exitAmbassadorWorkspace } = useAuth();
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);

 const segments = useSegments();
 const roleGroup = String(segments[0] || '(student)');

  // One shared head-count query for both badges (no notification / conversation lists downloaded).
  const unread = useUnreadCounts();
  const unreadCount = unread.notifications;

  const messagingEnabled = isFeatureEnabled('e2ee_messaging');
  const unreadMessagesCount = messagingEnabled ? unread.messages : 0;

 const { data: profile } = useQuery({
 queryKey: ['profile', 'me', user?.id],
 queryFn: () => getMyProfile(user!),
 enabled: !!user,
 });

  // Only an admin can pick a non-home campus via "Explore Other Campus
  // Workspaces" (ChangeWorkspaceScopeModal), and it's persisted across app
  // restarts with no indicator anywhere else - every screen that filters by
  // campus (feed, events, resources, marketplace, ...) silently narrows to
  // that campus's own content, which can look like the whole app is broken
  // if you forget you switched. This banner is the one place it's always
  // visible, since AppHeader renders on every mobile screen.
  const { scope, setScope, activeCampusCode, homeInstitutionCode, setActiveCampusCode } = useCampusScope();
  const canSwitchCampus = user?.actualRole === 'admin' && user?.isSuperAdmin === true;
  const isExploringOtherCampus = canSwitchCampus && !!activeCampusCode && activeCampusCode !== 'ALL' && activeCampusCode !== 'GLOBAL' && activeCampusCode !== homeInstitutionCode;
  const exploringInstitutionName = isExploringOtherCampus
    ? getInstitutionByCode(activeCampusCode!)?.name ?? activeCampusCode
    : null;

  if (isDesktop) return null;

  return (
    <>
    {isExploringOtherCampus && (
      <Pressable
        onPress={() => {
          haptics.light();
          setActiveCampusCode(undefined);
        }}
        accessibilityRole="button"
        accessibilityLabel={`Exploring ${exploringInstitutionName}'s workspace. Tap to return to your own campus.`}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.sm,
          backgroundColor: isDark ? 'rgba(240, 138, 46, 0.18)' : 'rgba(240, 138, 46, 0.12)',
          borderRadius: 10,
          paddingVertical: 6,
          paddingHorizontal: spacing.sm,
          marginBottom: spacing.xs,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
          <Ionicons name="school-outline" size={13} color={colors.brandAccent} />
          <AppText variant="caption" weight="bold" style={{ color: colors.brandAccent, flexShrink: 1 }} numberOfLines={1}>
            Exploring {exploringInstitutionName} - not your campus
          </AppText>
        </View>
        <AppText variant="caption" weight="bold" style={{ color: colors.brandAccent, flexShrink: 0 }}>
          Return
        </AppText>
      </Pressable>
    )}
    <View
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingTop: spacing.xs,
          paddingBottom: spacing.sm,
          zIndex: 10,
        },
      ]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0, overflow: 'hidden' }}>
        <LiorisLogo size={26} variant="symbol" />
        <View style={{ marginLeft: 3 }}>
          <LiorisLogo size={18} variant="wordmark" />
        </View>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 }}>
        {user?.isCampusAmbassador && (
          <Pressable
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={user.workspaceMode === 'ambassador' ? 'Return to Student Portal' : 'Open Campus Ambassador Console'}
            onPress={async () => {
              haptics.light();
              try {
                if (user.workspaceMode === 'ambassador') {
                  await exitAmbassadorWorkspace();
                  router.replace('/(student)/dashboard' as any);
                } else {
                  await enterAmbassadorWorkspace();
                  router.push('/(admin)/dashboard' as any);
                }
              } catch (error: any) {
                haptics.error();
                Alert.alert('Ambassador access unavailable', error?.message || 'Your appointment could not be verified.');
              }
            }}
            style={{
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: user.workspaceMode === 'ambassador' ? colors.brandPrimary : colors.pastelPrimaryBg,
              borderWidth: 1,
              borderColor: user.workspaceMode === 'ambassador' ? colors.brandPrimary : colors.border,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name={user.workspaceMode === 'ambassador' ? 'swap-horizontal' : 'star'} size={16} color={user.workspaceMode === 'ambassador' ? colors.onBrand : colors.brandPrimary} />
          </Pressable>
        )}
        {canSwitchCampus && (roleGroup === '(student)' || roleGroup === '(alumni)') && (
          <Pressable
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Switch campus workspace"
            onPress={() => {
              haptics.light();
              setWorkspaceModalOpen(true);
            }}
            style={{
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: isExploringOtherCampus ? colors.brandPrimary : colors.surface,
              borderWidth: 1,
              borderColor: isExploringOtherCampus ? colors.brandPrimary : colors.border,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <IOSHeaderGlass isDark={isDark} />
            <Ionicons name="school-outline" size={17} color={isExploringOtherCampus ? colors.onBrand : colors.textPrimary} />
          </Pressable>
        )}
        {/* Direct Messages Button */}
        {messagingEnabled && (
          <Pressable
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={unreadMessagesCount > 0 ? `Messages, ${unreadMessagesCount} unread` : 'Messages'}
            onPress={() => {
              haptics.light();
              router.push(`/${roleGroup}/messages` as any);
            }}
            style={[
              {
                width: 32,
                height: 32,
                borderRadius: 16,
                backgroundColor: Platform.OS === 'ios'
                  ? isDark ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.16)'
                  : isDark ? 'rgba(30, 41, 59, 0.70)' : 'rgba(255, 255, 255, 0.75)',
                borderWidth: 1,
                borderColor: isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.08)',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative',
              },
              Platform.OS === 'web' &&
                ({
                  backdropFilter: 'blur(16px)',
                  WebkitBackdropFilter: 'blur(16px)',
                  boxShadow: isDark
                    ? 'none'
                    : 'inset 0 1px 1px #fff',
                } as any),
            ]}
          >
            <IOSHeaderGlass isDark={isDark} />
            <Ionicons name="chatbubble-ellipses-outline" size={17} color={colors.textPrimary} />
            {unreadMessagesCount > 0 && (
              <View
                style={{
                  position: 'absolute',
                  top: -2,
                  right: -2,
                  minWidth: 14,
                  height: 14,
                  borderRadius: 7,
                  backgroundColor: colors.brandPrimary,
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 2,
                  borderWidth: 1.5,
                  borderColor: colors.surface,
                }}
              >
                <AppText
                  variant="caption"
                  weight="bold"
                  tone="onBrand"
                  style={{ fontSize: 8, lineHeight: 10 }}
                >
                  {unreadMessagesCount > 9 ? '9+' : unreadMessagesCount}
                </AppText>
              </View>
            )}
          </Pressable>
        )}

        {/* Saved / Bookmarks Button */}
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Saved items"
          onPress={() => {
            haptics.light();
            router.push(`/${roleGroup}/saved` as any);
          }}
          style={[
            {
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: Platform.OS === 'ios'
                ? isDark ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.16)'
                : isDark ? 'rgba(30, 41, 59, 0.70)' : 'rgba(255, 255, 255, 0.75)',
              borderWidth: 1,
              borderColor: isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.08)',
              alignItems: 'center',
              justifyContent: 'center',
            },
            Platform.OS === 'web' &&
              ({
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
                boxShadow: isDark ? 'none' : 'inset 0 1px 1px #fff',
              } as any),
          ]}
        >
          <IOSHeaderGlass isDark={isDark} />
          <Ionicons name="bookmark-outline" size={17} color={colors.textPrimary} />
        </Pressable>

        {/* Global Search Button */}
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Search"
          onPress={() => {
            haptics.light();
            router.push(`/${roleGroup}/search` as any);
          }}
          style={[
            {
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: Platform.OS === 'ios'
                ? isDark ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.16)'
                : isDark ? 'rgba(30, 41, 59, 0.70)' : 'rgba(255, 255, 255, 0.75)',
              borderWidth: 1,
              borderColor: isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.08)',
              alignItems: 'center',
              justifyContent: 'center',
            },
            Platform.OS === 'web' &&
              ({
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
                boxShadow: isDark
                  ? 'none'
                  : 'inset 0 1px 1px #fff',
              } as any),
          ]}
        >
          <IOSHeaderGlass isDark={isDark} />
          <Ionicons name="search" size={17} color={colors.textPrimary} />
        </Pressable>

        {/* Notifications Bell Button */}
        <Pressable
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
          onPress={() => {
            haptics.light();
            router.push(`/${roleGroup}/notifications` as any);
          }}
          style={[
            {
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: Platform.OS === 'ios'
                ? isDark ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.16)'
                : isDark ? 'rgba(30, 41, 59, 0.70)' : 'rgba(255, 255, 255, 0.75)',
              borderWidth: 1,
              borderColor: isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.08)',
              alignItems: 'center',
              justifyContent: 'center',
            },
            Platform.OS === 'web' &&
              ({
                backdropFilter: 'blur(16px)',
                WebkitBackdropFilter: 'blur(16px)',
                boxShadow: isDark
                  ? 'none'
                  : 'inset 0 1px 1px #fff',
              } as any),
          ]}
        >
          <IOSHeaderGlass isDark={isDark} />
          <View>
            <Ionicons name="notifications-outline" size={17} color={colors.textPrimary} />
            {unreadCount > 0 ? (
              <View
                style={{
                  position: 'absolute',
                  top: -3,
                  right: -3,
                  minWidth: 14,
                  height: 14,
                  borderRadius: 7,
                  backgroundColor: colors.critical,
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 3,
                  // Android: smaller badge pushed off the bell with a ring, so it neither covers the icon nor clips.
                  ...(Platform.OS === 'android'
                    ? {
                        top: -6,
                        right: -8,
                        minWidth: 15,
                        height: 15,
                        borderRadius: 7.5,
                        paddingHorizontal: 2,
                        borderWidth: 1.5,
                        borderColor: isDark ? '#0F172A' : '#FFFFFF',
                      }
                    : null),
                }}
              >
                <AppText
                  style={{
                    fontSize: 9,
                    color: '#FFFFFF',
                    // Android adds font padding that pushes the digit off-centre inside the badge.
                    ...(Platform.OS === 'android'
                      ? ({ lineHeight: 11, includeFontPadding: false, textAlignVertical: 'center' } as any)
                      : null),
                  }}
                  weight="bold"
                >
                  {Platform.OS === 'android' && unreadCount > 9 ? '9+' : unreadCount}
                </AppText>
              </View>
            ) : null}
          </View>
        </Pressable>

        {/* Profile Avatar Pill */}
        <Pressable
          onPress={() => {
            haptics.light();
            router.push(`/${roleGroup}/profile` as any);
          }}
          accessibilityRole="button"
          accessibilityLabel="Open profile"
          style={{ marginLeft: 2 }}
        >
          <Avatar name={user?.fullName ?? 'You'} uri={profile?.avatarUrl ?? user?.avatarUrl} size={32} />
        </Pressable>
      </View>
 </View>
    <ChangeWorkspaceScopeModal
      visible={workspaceModalOpen}
      onClose={() => setWorkspaceModalOpen(false)}
      homeInstitution={profile?.institutionName || 'My Campus'}
      homeInstitutionCode={homeInstitutionCode}
      scope={scope}
      onSelectScope={setScope}
    />
 </>
 );
}
