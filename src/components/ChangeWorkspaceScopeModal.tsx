import React, { useEffect, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, View, Platform, KeyboardAvoidingView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppText } from './AppText';
import { AppTextField } from './AppTextField';
import { AppButton } from './AppButton';
import { SolidCard } from './SolidCard';
import { useTheme } from '@/theme/ThemeProvider';
import { useAuth } from '@/auth/AuthContext';
import { useResponsive } from '@/hooks/useResponsive';
import { useViewScope } from '@/hooks/useViewScope';
import { LAUNCH_INSTITUTIONS, createInstitution, listCampuses } from '@/api/institutions';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';

interface ChangeWorkspaceScopeModalProps {
  visible: boolean;
  onClose: () => void;
  homeInstitution: string;
  homeInstitutionCode?: string;
  scope: 'campus' | 'global';
  onSelectScope: (scope: 'campus' | 'global') => void;
}

export function ChangeWorkspaceScopeModal({
  visible,
  onClose,
  homeInstitution,
  homeInstitutionCode,
  scope,
  onSelectScope,
}: ChangeWorkspaceScopeModalProps) {
  const { colors, spacing, radius, setCustomAccent } = useTheme();
  const { isDesktop } = useResponsive();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { activeCampusCode, setActiveCampusCode } = useViewScope();
  const { isFeatureEnabled } = useFeatureFlags();
  const globalWorkspaceEnabled = isFeatureEnabled('global_workspace');
  // Keep this available while a real admin is previewing the student or
  // alumni workspace. `role` is the previewed role; `actualRole` is the
  // database-verified account role and cannot be changed by the preview tool.
  const isAdmin = user?.actualRole === 'admin' && user?.isSuperAdmin === true;

  // Guest explored campuses list (exclude home institution and global)
  const cleanHomeCode = (homeInstitutionCode && homeInstitutionCode !== 'GLOBAL') ? homeInstitutionCode : '';
  const cleanHomeName = (homeInstitution && !homeInstitution.includes('Global')) ? homeInstitution : 'Campus Network';

  const [guestWorkspaces, setGuestWorkspaces] = useState<{ code: string; name: string; description: string }[]>(
    LAUNCH_INSTITUTIONS.filter((inst) => (isAdmin ? true : inst.code !== cleanHomeCode) && inst.code !== 'GLOBAL').map((inst) => ({
      code: inst.code,
      name: inst.name,
      description: `${inst.shortName} Campus Community`,
    })),
  );

  // New custom campus modal state
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newCampusName, setNewCampusName] = useState('');
  const [newCampusCode, setNewCampusCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!visible || !isAdmin) return;
    listCampuses().then((campuses) => {
      setGuestWorkspaces(
        campuses
          .filter((inst) => inst.isActive !== false && (isAdmin ? true : inst.code !== cleanHomeCode) && inst.code !== 'GLOBAL')
          .map((inst) => ({
            code: inst.code,
            name: inst.name,
            description: `${inst.shortName || inst.code} Campus Community`,
          })),
      );
    }).catch(() => {});
  }, [visible, isAdmin, cleanHomeCode]);

  async function handleAddCustomWorkspace() {
    if (!newCampusName.trim() || !newCampusCode.trim()) return;
    const code = newCampusCode.trim().toUpperCase();
    const name = newCampusName.trim();
    setIsSubmitting(true);
    try {
      // No email domain is invented here (the old code guessed CODE.edu.ng, which could verify the wrong people).
      // Set the real domains, colour and portal links under Admin > Platform > Campuses.
      await createInstitution({ code, name, shortName: code, location: 'Nigeria' });
      setGuestWorkspaces((prev) => [...prev, { code, name, description: `${code} Campus Community` }]);
      setNewCampusName('');
      setNewCampusCode('');
      setCreateModalOpen(false);
      Alert.alert('Campus added', `${name} (${code}) is now active. Add its email domains under Admin > Platform > Campuses so its students are verified automatically.`);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to add institution node.');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View accessibilityViewIsModal
        style={{
          flex: 1,
          backgroundColor: 'rgba(0,0,0,0.6)',
          justifyContent: isDesktop ? 'center' : 'flex-end',
          alignItems: isDesktop ? 'center' : 'stretch',
          padding: isDesktop ? spacing.lg : 0,
        }}
      >
        <Pressable style={{ position: 'absolute', inset: 0 }} onPress={onClose} accessible={false} />
        <View
          style={{
            backgroundColor: colors.surface,
            borderRadius: isDesktop ? 24 : undefined,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            padding: spacing.lg,
            paddingBottom: isDesktop ? spacing.lg : Math.max(insets.bottom, spacing.md),
            maxHeight: '85%',
            maxWidth: 560,
            width: '100%',
            alignSelf: 'center',
          }}
        >
 <View style={{ alignItems: 'center', marginBottom: spacing.md }}>
 <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border }} />
 </View>

 <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.xs }}>
 <Ionicons name="globe" size={20} color={colors.textSecondary} />
 <AppText variant="h2" weight="bold">
 Change Campus Scope
 </AppText>
 </View>
 <AppText tone="secondary" style={{ marginBottom: spacing.lg }}>
 Select your current viewing scope. Highlight regional cross-university feeds or
 filter strictly for your local campus.
 </AppText>

 <ScrollView style={{ flex: 1, width: '100%' }} showsVerticalScrollIndicator={false}>
 <ScopeOption
 icon="school"
 title={isAdmin ? 'All Campus Networks' : 'My Campus Network'}
 subtitle={isAdmin ? 'Resources, events and discussions from every campus' : `${cleanHomeName} (${cleanHomeCode})`}
 selected={scope === 'campus' && (isAdmin ? (!activeCampusCode || activeCampusCode === 'ALL') : (!activeCampusCode || activeCampusCode === cleanHomeCode))}
 onPress={() => {
 setActiveCampusCode(undefined);
 setCustomAccent(null);
 onSelectScope('campus');
 onClose();
 }}
 />
 {globalWorkspaceEnabled ? <ScopeOption
 icon="globe-outline"title="All Lioris Global Feed"subtitle="See posts and announcements cross-country"selected={scope === 'global'}
 onPress={() => {
 setCustomAccent(null);
 onSelectScope('global');
 onClose();
 }}
 /> : null}

 {/* Admin-Only: Explore and Switch to Other Campus Workspaces */}
 {isAdmin ? (
 <>
 <View style={{ height: 1, backgroundColor: colors.divider, marginVertical: spacing.lg }} />

 <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm }}>
 <AppText variant="caption"weight="bold"tone="secondary"style={{ letterSpacing: 1 }}>
 EXPLORE OTHER CAMPUSES
 </AppText>
 <View style={{ backgroundColor: '#DC2626', paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.pill }}>
 <AppText variant="caption"weight="bold"tone="inverse"style={{ fontSize: 9 }}>
 ADMIN ONLY
 </AppText>
 </View>
 </View>

 {guestWorkspaces.map((w) => {
 const isCurrentCampus = scope === 'campus' && activeCampusCode === w.code;
 return (
 <Pressable
 key={w.code}
 onPress={() => {
 setActiveCampusCode(w.code);
 setCustomAccent(null);
 onSelectScope('campus');
 onClose();
 Alert.alert('Campus Switched', `Active campus switched to ${w.name} (${w.code}). Theme palette updated.`);
 }}
 style={{
 flexDirection: 'row',
 alignItems: 'center',
 gap: spacing.md,
 backgroundColor: isCurrentCampus ? colors.pastelPrimaryBg : colors.divider,
 borderRadius: radius.md,
 padding: spacing.md,
 marginBottom: spacing.sm,
 borderWidth: isCurrentCampus ? 1.5 : 0,
 borderColor: colors.brandPrimary,
 }}
 >
 <Ionicons name="school-outline"size={20} color={isCurrentCampus ? colors.brandPrimary : colors.textSecondary} />
 <View style={{ flex: 1 }}>
 <AppText weight="bold"variant="bodySmall"tone={isCurrentCampus ? 'brand' : 'primary'}>
 {w.name} ({w.code})
 </AppText>
 <AppText tone="secondary"variant="caption">
 {w.description}
 </AppText>
 </View>
 <Ionicons name={isCurrentCampus ? 'checkmark-circle' : 'chevron-forward'} size={18} color={isCurrentCampus ? colors.brandPrimary : colors.textSecondary} />
 </Pressable>
 );
 })}

 <View style={{ marginTop: spacing.md, marginBottom: spacing.lg }}>
 <AppButton
 label="+ Add Campus Network"variant="secondary"onPress={() => setCreateModalOpen(true)}
 fullWidth
 />
 </View>
 </>
 ) : null}
 </ScrollView>
 </View>

        {/* Create Custom Workspace Dialog Overlay (No nested native Modal) */}
        {createModalOpen && (
          <View
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: 'rgba(0,0,0,0.6)',
              alignItems: 'center',
              justifyContent: 'center',
              padding: spacing.md,
              zIndex: 50,
            }}
          >
            <KeyboardAvoidingView
              behavior={Platform.OS === 'ios' ? 'padding' : undefined}
              style={{ width: '100%', maxWidth: 420 }}
            >
              <SolidCard style={{ width: '100%' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm }}>
                  <AppText variant="h3" weight="bold">
                    Add Campus Network
                  </AppText>
                  <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setCreateModalOpen(false)} hitSlop={8}>
                    <Ionicons name="close" size={20} color={colors.textSecondary} />
                  </Pressable>
                </View>
                <AppText tone="secondary" variant="bodySmall" style={{ marginBottom: spacing.md }}>
                  Add a partner university or regional campus hub to explore student groups and events.
                </AppText>
                <AppTextField
                  label="Campus Name"
                  placeholder="e.g. Obafemi Awolowo University"
                  value={newCampusName}
                  onChangeText={setNewCampusName}
                />
                <AppTextField
                  label="Campus Acronym / Code"
                  placeholder="e.g. OAU"
                  value={newCampusCode}
                  onChangeText={setNewCampusCode}
                  autoCapitalize="characters"
                />
                <View style={{ flexDirection: 'row', gap: spacing.sm, justifyContent: 'flex-end', marginTop: spacing.md }}>
                  <AppButton label="Cancel" variant="ghost" onPress={() => setCreateModalOpen(false)} />
                  <AppButton
                    label="Add Campus Network"
                    loading={isSubmitting}
                    disabled={!newCampusName.trim() || !newCampusCode.trim() || isSubmitting}
                    onPress={handleAddCustomWorkspace}
                  />
                </View>
              </SolidCard>
            </KeyboardAvoidingView>
          </View>
        )}
      </View>
    </Modal>
  );
}

function ScopeOption({
 icon,
 title,
 subtitle,
 selected,
 onPress,
}: {
 icon: keyof typeof Ionicons.glyphMap;
 title: string;
 subtitle: string;
 selected: boolean;
 onPress: () => void;
}) {
 const { colors, spacing, radius } = useTheme();
 return (
 <Pressable
 onPress={onPress}
 accessibilityRole="radio"accessibilityState={{ checked: selected }} aria-checked={selected}
 accessibilityLabel={`${title}, ${subtitle}`}
 >
 <View
 style={{
 flexDirection: 'row',
 alignItems: 'center',
 gap: spacing.md,
 backgroundColor: selected ? colors.pastelPrimaryBg : colors.divider,
 borderRadius: radius.md,
 padding: spacing.md,
 marginBottom: spacing.sm,
 }}
 >
 <Ionicons name={icon} size={20} color={selected ? colors.brandPrimary : colors.textSecondary} />
 <View style={{ flex: 1 }}>
 <AppText weight="bold"tone={selected ? 'brand' : 'primary'}>
 {title}
 </AppText>
 <AppText tone="secondary"variant="caption">
 {subtitle}
 </AppText>
 </View>
 </View>
 </Pressable>
 );
}
