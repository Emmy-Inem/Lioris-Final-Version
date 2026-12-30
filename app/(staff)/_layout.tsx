import React from 'react';
import { View } from 'react-native';
import { Redirect, Tabs, useSegments } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { RoleGate } from '@/auth/RoleGate';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { DesktopShell } from '@/components/desktop/DesktopShell';
import { FloatingLiquidGlassTabBar, FloatingLiquidGlassTabBarView } from '@/components/FloatingLiquidGlassTabBar';
import { BlurredTabsHost } from '@/components/BlurredTabsHost';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { AppText } from '@/components/AppText';
import { AppButton } from '@/components/AppButton';
import { useAuth } from '@/auth/AuthContext';

/** The module (admin feature flag) behind each staff route. A disabled module must not be reachable by link. */
const ROUTE_FLAG: Record<string, string> = {
  announcements: 'campus_announcements',
  forum: 'discussion_workspaces',
  post: 'discussion_workspaces',
  'events-list': 'campus_events',
  events: 'campus_events',
  messages: 'e2ee_messaging',
};

export default function StaffLayout() {
 const { colors } = useTheme();
 const { isDesktop } = useResponsive();
 const { isFeatureEnabled } = useFeatureFlags();
 const { logout } = useAuth();
 const segments = useSegments();

 if (!isFeatureEnabled('staff_role')) {
   return (
     <RoleGate allow="staff">
       <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12, backgroundColor: colors.background }}>
         <Ionicons name="construct-outline" size={40} color={colors.textSecondary} />
         <AppText variant="h2" weight="bold" style={{ marginTop: 4, textAlign: 'center' }}>
           Staff portal temporarily unavailable
         </AppText>
         <AppText tone="secondary" style={{ maxWidth: 520, textAlign: 'center' }}>
           Faculty tools are paused by a platform administrator. Your account and data remain safe; please try again later.
         </AppText>
         <View style={{ marginTop: 8 }}>
           <AppButton label="Sign out" variant="secondary" onPress={() => void logout()} />
         </View>
       </View>
     </RoleGate>
   );
 }

 // Hiding a tab only hid the button: notification links, search results and typed URLs still opened the module.
 const routeFlag = ROUTE_FLAG[String((segments as string[])[1] ?? '')];
 if (routeFlag && !isFeatureEnabled(routeFlag as any)) {
   return <Redirect href="/(staff)/dashboard" />;
 }

 const tabsContent = (
 <BlurredTabsHost renderTabBar={(p, t) => <FloatingLiquidGlassTabBarView {...p} blurTarget={t} />}>
    <Tabs
      backBehavior="history"
 tabBar={(props) => <FloatingLiquidGlassTabBar {...props} />}
 screenOptions={{
 headerShown: false,
 tabBarStyle: isDesktop
 ? { display: 'none' }
 : {
 position: 'absolute',
 backgroundColor: 'transparent',
 borderTopWidth: 0,
 elevation: 0,
 height: 0,
 },
 tabBarActiveTintColor: colors.brandPrimary,
 tabBarInactiveTintColor: colors.tabInactive,
 tabBarLabelStyle: {
 fontSize: 11,
 fontWeight: '600',
 },
 }}
 >
  <Tabs.Screen
    name="dashboard"
    options={{
      title: 'Home',
      tabBarIcon: ({ focused, size }) => (
        <TabIcon name={focused ? 'home' : 'home-outline'} focused={focused} size={size} />
      ),
    }}
  />
  <Tabs.Screen
    name="announcements"
    options={{
      href: isFeatureEnabled('campus_announcements') ? undefined : null,
      title: 'Broadcasts',
      tabBarIcon: ({ focused, size }) => (
        <TabIcon name={focused ? 'megaphone' : 'megaphone-outline'} focused={focused} size={size} />
      ),
    }}
  />
  <Tabs.Screen
    name="moderation"
    options={{
      title: 'Moderation',
      tabBarIcon: ({ focused, size }) => (
        <TabIcon name={focused ? 'shield' : 'shield-outline'} focused={focused} size={size} />
      ),
    }}
  />
  <Tabs.Screen
    name="events-list"
    options={{
      href: isFeatureEnabled('campus_events') ? undefined : null,
      title: 'Events',
      tabBarIcon: ({ focused, size }) => (
        <TabIcon name={focused ? 'calendar' : 'calendar-outline'} focused={focused} size={size} />
      ),
    }}
  />
  <Tabs.Screen
    name="forum"
    options={{
      href: isFeatureEnabled('discussion_workspaces') ? undefined : null,
      title: 'Forum',
      tabBarIcon: ({ focused, size }) => (
        <TabIcon name={focused ? 'chatbubbles' : 'chatbubbles-outline'} focused={focused} size={size} />
      ),
    }}
  />
  <Tabs.Screen
    name="analytics"
    options={{
      title: 'Analytics',
      tabBarIcon: ({ focused, size }) => (
        <TabIcon name={focused ? 'bar-chart' : 'bar-chart-outline'} focused={focused} size={size} />
      ),
    }}
  />

  {/* Reachable via header avatar / dashboard quick links, not bottom tabs. */}
  <Tabs.Screen name="events" options={{ href: null }} />
  <Tabs.Screen name="profile" options={{ href: null }} />
  <Tabs.Screen name="saved" options={{ href: null }} />
  <Tabs.Screen name="notifications" options={{ href: null }} />
  <Tabs.Screen name="search" options={{ href: null }} />
  <Tabs.Screen name="settings" options={{ href: null }} />
  <Tabs.Screen name="messages" options={{ href: null }} />
  <Tabs.Screen name="post/[id]" options={{ href: null }} />
  </Tabs>
</BlurredTabsHost>
 );

 return (
 <RoleGate allow="staff">
 {isDesktop ? <DesktopShell>{tabsContent}</DesktopShell> : tabsContent}
 </RoleGate>
 );
}

function TabIcon({ name, focused, size }: { name: keyof typeof Ionicons.glyphMap; focused: boolean; size: number }) {
 const { colors } = useTheme();
 return (
 <View
 style={{
 width: 38,
 height: 38,
 borderRadius: 19,
 backgroundColor: focused ? colors.pastelPrimaryBg : 'transparent',
 alignItems: 'center',
 justifyContent: 'center',
 }}
 >
 <Ionicons name={name} size={size - 1} color={focused ? colors.brandPrimary : colors.tabInactive} />
 </View>
 );
}
