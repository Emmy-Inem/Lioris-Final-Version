import React, { useState } from 'react';
import { View, Pressable, ScrollView, StyleSheet } from 'react-native';
import { router, usePathname } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';
import { useTheme } from '@/theme/ThemeProvider';
import { useAuth } from '@/auth/AuthContext';
import { useFeatureFlags, FeatureKey } from '@/context/FeatureFlagsContext';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { LiorisLogo } from '@/components/LiorisLogo';
import { getMyProfile } from '@/api/profile';
import { useUnreadCounts } from '@/hooks/useUnreadCounts';
import { useCampusScope } from '@/hooks/useCampusScope';
import { ChangeWorkspaceScopeModal } from '@/components/ChangeWorkspaceScopeModal';
import { getInstitutionByCode } from '@/api/institutions';
import { isSuperAdminIdentity } from '@/utils/campusAccess';

interface NavItem {
 id: string;
 label: string;
 href: string;
 icon: keyof typeof Ionicons.glyphMap;
 badgeCount?: number;
 /** Other pathnames (without group segments) that belong to this item, e.g. the sub-pages of an admin group. */
 match?: string[];
}

export function DesktopSidebar() {
 const { colors, isDark, toggleTheme, radius } = useTheme();
 const { user, logout } = useAuth();
 const { isFeatureEnabled } = useFeatureFlags();
 const pathname = usePathname();
 const [collapsed, setCollapsed] = useState(false);
 const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
 const { scope, setScope, activeCampusCode, homeInstitutionCode } = useCampusScope();

 const { data: profile } = useQuery({
 queryKey: ['profile', 'me', user?.id],
 queryFn: () => getMyProfile(user!),
 enabled: !!user,
 });

 // Shared head-count query (same cache entry as the headers); no conversation / notification lists downloaded.
 const unread = useUnreadCounts();
 const unreadMessagesCount = unread.messages;
 const unreadNotificationsCount = unread.notifications;

 const role = user?.role || 'student';
 const isAmbassadorWorkspace = user?.workspaceMode === 'ambassador' && user?.isCampusAmbassador === true;

  const rawAmbassadorNavItems: (NavItem & { flagKey?: FeatureKey })[] = [
    { id: 'home', label: 'Campus Overview', href: '/(admin)/dashboard', icon: 'grid-outline', match: ['/dashboard'] },
    { id: 'people', label: 'Campus Members', href: '/(admin)/user-directory', icon: 'people-outline', match: ['/user-directory', '/verification-requests', '/support-desk', '/minors-consent'] },
    { id: 'content', label: 'Campus Content', href: '/(admin)/content-desk', icon: 'layers-outline', match: ['/content-desk', '/announcements', '/forum', '/events-list', '/events'] },
    { id: 'announcements', label: 'Campus Announcements', href: '/(admin)/announcements', icon: 'megaphone-outline', flagKey: 'campus_announcements' },
    { id: 'safety', label: 'Safety & Moderation', href: '/(admin)/moderation-queue', icon: 'shield-checkmark-outline', match: ['/moderation-queue', '/takedown-requests', '/audit-logs'] },
    { id: 'analytics', label: 'Campus Analytics', href: '/(admin)/analytics', icon: 'analytics-outline', match: ['/analytics'] },
    { id: 'messages', label: 'Messages', href: '/(admin)/messages', icon: 'chatbubble-ellipses-outline', badgeCount: unreadMessagesCount, flagKey: 'e2ee_messaging' },
    { id: 'notifications', label: 'Notifications', href: '/(admin)/notifications', icon: 'notifications-outline', badgeCount: unreadNotificationsCount },
    { id: 'settings', label: 'Settings', href: '/(admin)/settings', icon: 'settings-outline', match: ['/settings', '/profile'] },
    { id: 'student', label: 'Return to Student Portal', href: '/(ambassador)/student-portal', icon: 'swap-horizontal' },
  ];
  const ambassadorNavItems = rawAmbassadorNavItems.filter((item) => (item.flagKey ? isFeatureEnabled(item.flagKey) : true));

  const rawStudentNavItems: (NavItem & { flagKey?: FeatureKey })[] = [
    { id: 'home', label: 'Dashboard', href: '/(student)/dashboard', icon: 'home' },
    { id: 'forum', label: 'Forum', href: '/(student)/feed', icon: 'chatbubbles', flagKey: 'discussion_workspaces' },
    { id: 'events', label: 'Events Hub', href: '/(student)/events-list', icon: 'calendar', flagKey: 'campus_events' },
    { id: 'resources', label: 'Resources Library', href: '/(student)/resources', icon: 'folder-open', flagKey: 'academic_resources' },
    { id: 'marketplace', label: 'Marketplace', href: '/(student)/marketplace', icon: 'cart', flagKey: 'marketplace' },
    { id: 'mentorship', label: 'Mentorship Hub', href: '/(student)/mentorship', icon: 'people', flagKey: 'alumni_mentorship' },
    { id: 'study-groups', label: 'Study Groups', href: '/(student)/study-groups', icon: 'school', flagKey: 'study_groups' },
    { id: 'calendar', label: 'Calendar & Schedule', href: '/(student)/calendar', icon: 'calendar-outline', flagKey: 'utility_cards' },
    { id: 'messages', label: 'Messages', href: '/(student)/messages', icon: 'chatbubble-ellipses', badgeCount: unreadMessagesCount, flagKey: 'e2ee_messaging' },
    { id: 'notifications', label: 'Notifications', href: '/(student)/notifications', icon: 'notifications', badgeCount: unreadNotificationsCount },
    { id: 'saved', label: 'Saved Items', href: '/(student)/saved', icon: 'bookmark' },
    { id: 'profile', label: 'My Academic Profile', href: '/(student)/profile', icon: 'person' },
    { id: 'settings', label: 'Settings & Security', href: '/(student)/settings', icon: 'settings' },
  ];

  const rawAlumniNavItems: (NavItem & { flagKey?: FeatureKey })[] = [
    { id: 'home', label: 'Alumni Home', href: '/(alumni)/dashboard', icon: 'home' },
    { id: 'jobs', label: 'Career Board & Jobs', href: '/(alumni)/jobs', icon: 'briefcase', flagKey: 'career_page' },
    { id: 'mentorship', label: 'Mentor Students', href: '/(alumni)/mentorship', icon: 'ribbon', flagKey: 'alumni_mentorship' },
    { id: 'events', label: 'Alumni Events', href: '/(alumni)/events-list', icon: 'calendar', flagKey: 'campus_events' },
    { id: 'forum', label: 'Global Forum', href: '/(alumni)/forum', icon: 'chatbubbles', flagKey: 'discussion_workspaces' },
    { id: 'network', label: 'Alumni Network', href: '/(alumni)/network', icon: 'people', flagKey: 'alumni_network' },
    { id: 'connections', label: 'Connection Requests', href: '/(alumni)/connection-requests', icon: 'person-add', flagKey: 'alumni_network' },
    { id: 'messages', label: 'Messages', href: '/(alumni)/messages', icon: 'chatbubble-ellipses', badgeCount: unreadMessagesCount, flagKey: 'e2ee_messaging' },
    { id: 'notifications', label: 'Notifications', href: '/(alumni)/notifications', icon: 'notifications', badgeCount: unreadNotificationsCount },
    { id: 'saved', label: 'Saved Items', href: '/(alumni)/saved', icon: 'bookmark' },
    { id: 'profile', label: 'My Alumni Profile', href: '/(alumni)/profile', icon: 'person' },
    { id: 'settings', label: 'Settings', href: '/(alumni)/settings', icon: 'settings' },
  ];

  const studentNavItems = rawStudentNavItems.filter((item) => (item.flagKey ? isFeatureEnabled(item.flagKey) : true));
  const alumniNavItems = rawAlumniNavItems.filter((item) => (item.flagKey ? isFeatureEnabled(item.flagKey) : true));

  const rawStaffNavItems: (NavItem & { flagKey?: FeatureKey })[] = [
    { id: 'home', label: 'Staff Console', href: '/(staff)/dashboard', icon: 'home' },
    { id: 'announcements', label: 'Broadcasts', href: '/(staff)/announcements', icon: 'megaphone', flagKey: 'campus_announcements' },
    { id: 'moderation', label: 'Moderation Desk', href: '/(staff)/moderation', icon: 'shield-checkmark' },
    { id: 'events', label: 'Campus Events', href: '/(staff)/events-list', icon: 'calendar', flagKey: 'campus_events' },
    { id: 'forum', label: 'Faculty Forum', href: '/(staff)/forum', icon: 'chatbubbles', flagKey: 'discussion_workspaces' },
    { id: 'messages', label: 'Direct Messages', href: '/(staff)/messages', icon: 'chatbubble-ellipses', badgeCount: unreadMessagesCount, flagKey: 'e2ee_messaging' },
    { id: 'notifications', label: 'Staff Alerts', href: '/(staff)/notifications', icon: 'notifications', badgeCount: unreadNotificationsCount },
    { id: 'saved', label: 'Saved Items', href: '/(staff)/saved', icon: 'bookmark' },
    { id: 'profile', label: 'Faculty Profile', href: '/(staff)/profile', icon: 'person' },
    { id: 'settings', label: 'Console Settings', href: '/(staff)/settings', icon: 'settings' },
  ];

  const staffNavItems = rawStaffNavItems.filter((item) => (item.flagKey ? isFeatureEnabled(item.flagKey) : true));

  const isSuperAdmin = isSuperAdminIdentity(user);
  const rawAdminNavItems: (NavItem & { flagKey?: FeatureKey; superAdminOnly?: boolean })[] = [
    { id: 'home', label: 'Overview', href: '/(admin)/dashboard', icon: 'grid', match: ['/dashboard'] },
    { id: 'people', label: 'People', href: '/(admin)/user-directory', icon: 'people', match: ['/user-directory', '/verification-requests', '/support-desk', '/minors-consent'] },
    { id: 'content', label: 'Content', href: '/(admin)/content-desk', icon: 'layers', match: ['/content-desk', '/announcements', '/forum', '/events-list', '/events'] },
    { id: 'safety', label: 'Safety', href: '/(admin)/moderation-queue', icon: 'shield-checkmark', match: ['/moderation-queue', '/takedown-requests', '/audit-logs'] },
    { id: 'platform', label: 'Platform', href: '/(admin)/platform-config', icon: 'settings', match: ['/platform-config', '/feature-controls', '/role-permissions', '/super-admin-config', '/system-health', '/analytics'], superAdminOnly: true },
    { id: 'messages', label: 'Messages', href: '/(admin)/messages', icon: 'chatbubble-ellipses', badgeCount: unreadMessagesCount, flagKey: 'e2ee_messaging' },
    { id: 'notifications', label: 'Alerts', href: '/(admin)/notifications', icon: 'notifications', badgeCount: unreadNotificationsCount },
    { id: 'saved', label: 'Saved Items', href: '/(admin)/saved', icon: 'bookmark' },
    { id: 'settings', label: 'Settings', href: '/(admin)/settings', icon: 'settings-outline', match: ['/settings', '/profile'] },
  ];

  const adminNavItems = rawAdminNavItems.filter((item) => {
    if (item.superAdminOnly && !isSuperAdmin) return false;
    return item.flagKey ? isFeatureEnabled(item.flagKey) : true;
  });

  const navItems: (NavItem & { flagKey?: FeatureKey })[] =
    isAmbassadorWorkspace
      ? ambassadorNavItems
      : role === 'admin'
      ? adminNavItems
      : role === 'staff' && isFeatureEnabled('staff_role')
      ? staffNavItems
      : role === 'alumni'
      ? alumniNavItems
      : studentNavItems;

  const campusName = activeCampusCode
    ? getInstitutionByCode(activeCampusCode)?.name || activeCampusCode
    : isSuperAdmin
      ? 'All Campuses (Global)'
      : profile?.institutionName && profile.institutionCode !== 'GLOBAL'
        ? profile.institutionName
        : 'Campus';

  return (
    <View
      role="navigation"
      accessibilityLabel="Main navigation"
      style={[
        styles.sidebar,
        {
          width: collapsed ? 72 : 256,
          minWidth: collapsed ? 72 : 256,
          maxWidth: collapsed ? 72 : 256,
          backgroundColor: isDark ? 'rgba(10, 19, 38, 0.95)' : '#FFFFFF',
          borderRightColor: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.08)',
        },
      ]}
    >
      {/* Brand & Logo Header */}
      <View style={[styles.brandHeader, { paddingHorizontal: collapsed ? 10 : 14 }]}>
 <View style={[styles.logoRow, { justifyContent: collapsed ? 'center' : 'space-between' }]}>
        <Pressable
          onPress={() => router.push(isAmbassadorWorkspace ? ('/(admin)/dashboard' as any) : role === 'admin' ? ('/(admin)/dashboard' as any) : (`/(${role})/dashboard` as any))}
          accessibilityRole="link"
          accessibilityLabel="Lioris Campus Network home"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
 <LiorisLogo size={36} variant="symbol" />
 {!collapsed && (
 <View>
 <LiorisLogo size={18} variant="wordmark" />
 <AppText variant="caption" tone="secondary" style={{ marginTop: 2, fontSize: 11 }}>
 Campus Network
 </AppText>
 </View>
 )}
 </Pressable>

 <Pressable
 onPress={() => setCollapsed(!collapsed)}
 accessibilityRole="button"
 accessibilityLabel={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
 accessibilityState={{ expanded: !collapsed }}
 aria-expanded={!collapsed}
 style={({ hovered }: any) => [
 styles.collapseBtn,
 {
 backgroundColor: hovered
 ? isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)'
 : 'transparent',
 },
 ]}
 >
 <Ionicons
 name={collapsed ? 'chevron-forward' : 'chevron-back'}
 size={18}
 color={isDark ? '#94A3B8' : '#64748B'}
 />
 </Pressable>
 </View>

 {/* Active Campus Scope Pill & Scope Switcher */}
 {!collapsed && (
 <View style={{ gap: 6, marginTop: 4 }}>
 <Pressable
 onPress={user?.actualRole === 'admin' && user?.isSuperAdmin ? () => setWorkspaceModalOpen(true) : undefined}
 accessibilityRole={user?.actualRole === 'admin' && user?.isSuperAdmin ? 'button' : undefined}
 accessibilityLabel={user?.actualRole === 'admin' && user?.isSuperAdmin ? `${campusName}, switch campus network` : undefined}
 style={[
 styles.campusPill,
 {
 backgroundColor: isDark ? 'rgba(255, 255, 255, 0.05)' : '#F8FAFC',
 borderColor: isDark ? 'rgba(255, 255, 255, 0.08)' : '#E2E8F0',
 },
 ]}
 >
 <View style={styles.activeDot} />
 <AppText variant="caption" weight="semiBold" style={{ flex: 1, fontSize: 11 }}>
 {campusName}
 </AppText>
 {user?.actualRole === 'admin' && user?.isSuperAdmin && <Ionicons name="swap-horizontal" size={13} color={colors.textSecondary} />}
 </Pressable>
 </View>
 )}
 </View>



      {/* Navigation List */}
      <ScrollView
        showsVerticalScrollIndicator={true}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        style={{
          flex: 1,
          minHeight: 0,
          width: '100%',
        }}
        contentContainerStyle={{
          paddingVertical: 6,
          paddingHorizontal: collapsed ? 6 : 8,
          flexGrow: 1,
        }}
      >
        {!collapsed && (
          <AppText
            variant="caption"
            weight="bold"
            tone="secondary"
            style={{
              paddingHorizontal: 10,
              marginBottom: 4,
              marginTop: 2,
              textTransform: 'uppercase',
              fontSize: 10,
              letterSpacing: 0.8,
            }}
          >
            Navigation
          </AppText>
        )}

        {navItems.map((item) => {
          const stripGroups = (p: string) => p.replace(/\/\([^)]+\)/g, '') || '/';
          const target = stripGroups(item.href);
          const isActive = [target, ...(item.match ?? [])].some((path) => pathname === path || pathname.startsWith(`${path}/`));
          return (
            <Pressable
              key={item.id}
              onPress={() => router.push(item.href as any)}
              accessibilityRole="link"
              accessibilityLabel={item.label}
              accessibilityState={{ selected: isActive }}
              aria-current={isActive ? 'page' : undefined}
              style={({ hovered }: any) => [
                styles.navButton,
                {
                  justifyContent: collapsed ? 'center' : 'flex-start',
                  paddingHorizontal: collapsed ? 0 : 10,
                  paddingVertical: collapsed ? 10 : 7,
                  backgroundColor: isActive
                    ? colors.brandPrimary
                    : hovered
                    ? isDark
                      ? 'rgba(255, 255, 255, 0.08)'
                      : 'rgba(0, 0, 0, 0.05)'
                    : 'transparent',
                  borderRadius: radius.md,
                },
              ]}
            >
              <View style={{ position: 'relative', flexShrink: 0 }}>
                <Ionicons
                  name={item.icon}
                  size={18}
                  color={isActive ? colors.onBrand : isDark ? '#94A3B8' : '#64748B'}
                />
                {collapsed && item.badgeCount && item.badgeCount > 0 ? (
                  <View style={styles.miniBadgeDot} />
                ) : null}
              </View>

              {!collapsed && (
                <AppText
                  weight={isActive ? 'bold' : 'medium'}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 13,
                    color: isActive ? colors.onBrand : isDark ? '#E2E8F0' : '#1E293B',
                  }}
                >
                  {item.label}
                </AppText>
              )}

              {!collapsed && item.badgeCount && item.badgeCount > 0 ? (
                <View
                  style={[
                    styles.badge,
                    {
                      backgroundColor: isActive ? colors.onBrand : colors.brandPrimary,
                      flexShrink: 0,
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    weight="bold"
                    style={{
                      color: isActive ? colors.brandPrimary : colors.onBrand,
                      fontSize: 10,
                    }}
                  >
                    {item.badgeCount > 99 ? '99+' : item.badgeCount}
                  </AppText>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>

      {/* User Profile Footer */}
      <View
        style={[
          styles.footer,
          {
            flexDirection: collapsed ? 'column' : 'row',
            alignItems: 'center',
            gap: collapsed ? 8 : 4,
            padding: collapsed ? 8 : 10,
            borderTopColor: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.08)',
            flexShrink: 0,
          },
        ]}
      >
        <Pressable
          onPress={() => router.push(isAmbassadorWorkspace ? ('/(admin)/profile' as any) : (`/(${role})/profile` as any))}
          accessibilityRole="link"
          // Expanded, the card shows the name, role and department, which already name the link (Label in Name);
          // collapsed, only the avatar shows, so it needs its own label.
          accessibilityLabel={collapsed ? `Open profile for ${user?.fullName || 'your account'}` : undefined}
          style={[styles.userCard, { justifyContent: collapsed ? 'center' : 'flex-start' }]}
        >
          <Avatar
            name={user?.fullName || 'User'}
            uri={profile?.avatarUrl}
            size={collapsed ? 32 : 36}
          />
          {!collapsed && (
            <View style={{ flex: 1, marginLeft: 8, minWidth: 0 }}>
              <AppText variant="bodySmall" weight="bold" style={{ fontSize: 12.5, lineHeight: 16 }}>
                {user?.fullName || 'Campus Member'}
              </AppText>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 }}>
                <View
                  style={{
                    paddingHorizontal: 5,
                    paddingVertical: 1,
                    borderRadius: 4,
                    backgroundColor: colors.divider,
                    flexShrink: 0,
                  }}
                >
                  <AppText
                    variant="caption"
                    weight="bold"
                    style={{ fontSize: 9, textTransform: 'capitalize', color: colors.textPrimary }}
                  >
                    {isAmbassadorWorkspace ? 'Ambassador' : role}
                  </AppText>
                </View>
                <AppText variant="caption" style={{ fontSize: 10.5, flex: 1, minWidth: 0, color: colors.textPrimary }}>
                  {profile?.department || 'Member'}
                </AppText>
              </View>
            </View>
          )}
        </Pressable>

        <View style={[styles.footerControls, { flexDirection: collapsed ? 'column' : 'row', flexShrink: 0 }]}>
          <Pressable
            onPress={toggleTheme}
            accessibilityRole="button"
            accessibilityLabel="Toggle Theme"
            style={({ hovered }: any) => [
              styles.iconBtn,
              {
                backgroundColor: hovered
                  ? isDark
                    ? 'rgba(255,255,255,0.1)'
                    : 'rgba(0,0,0,0.06)'
                  : 'transparent',
              },
            ]}
          >
            <Ionicons
              name={isDark ? 'sunny' : 'moon'}
              size={16}
              color={isDark ? '#FCD34D' : '#475569'}
            />
          </Pressable>

          <Pressable
            onPress={async () => {
              await logout();
              router.replace('/(auth)/login');
            }}
            accessibilityRole="button"
            accessibilityLabel="Log out"
            style={({ hovered }: any) => [
              styles.iconBtn,
              {
                backgroundColor: hovered
                  ? 'rgba(239, 68, 68, 0.12)'
                  : 'transparent',
              },
            ]}
          >
            <Ionicons name="log-out-outline" size={16} color="#EF4444" />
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
    </View>
  );
}

const styles = StyleSheet.create({
  sidebar: {
    height: '100%',
    maxHeight: '100%',
    minHeight: 0,
    flexShrink: 0,
    borderRightWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  },
  brandHeader: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(150, 150, 150, 0.12)',
    flexShrink: 0,
  },
  logoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
  },
  collapseBtn: {
    width: 28,
    height: 28,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  campusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 2,
  },
  activeDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#10B981',
  },
  navButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginVertical: 1,
  },
  badge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 18,
  },
  miniBadgeDot: {
    position: 'absolute',
    top: -2,
    right: -2,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#EF4444',
    borderWidth: 1,
    borderColor: '#FFFFFF',
  },
  footer: {
    borderTopWidth: 1,
    justifyContent: 'space-between',
    flexShrink: 0,
  },
  userCard: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
  },
  footerControls: {
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
  },
  iconBtn: {
    width: 28,
    height: 28,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
