import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { AppButton } from './AppButton';
import { AppText } from './AppText';
import { AppTextField } from './AppTextField';
import { DepartmentPicker } from './DepartmentPicker';
import { useTheme } from '@/theme/ThemeProvider';
import { useAuth } from '@/auth/AuthContext';
import { useToast } from '@/context/ToastContext';
import { updateMyProfile } from '@/api/profile';
import { UserProfile } from '@/api/types';
import { PROFILE_ACADEMIC_LEVELS } from '@/constants/academicLevels';
import { getFriendlyErrorMessage } from '@/utils/errors';

export interface EditProfileModalProps {
  visible: boolean;
  profile: UserProfile | null | undefined;
  onClose: () => void;
  onSaved?: () => void;
}

/**
 * Shared Edit Profile modal used by both ProfileScreenBase and SettingsScreenBase,
 * keeping validation, role-aware academic/career fields, and inline error feedback in sync.
 */
export function EditProfileModal({ visible, profile, onClose, onSaved }: EditProfileModalProps) {
  const { colors, spacing, radius } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [department, setDepartment] = useState('');
  const [bio, setBio] = useState('');
  const [graduationYear, setGraduationYear] = useState('');
  const [academicLevel, setAcademicLevel] = useState<string>('100L');
  const [industry, setIndustry] = useState('');
  const [company, setCompany] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [location, setLocation] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [interests, setInterests] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSuperAdmin = user?.actualRole === 'admin' && user?.isSuperAdmin === true;
  const showAcademicLevel = user?.role !== 'alumni' && user?.role !== 'staff';
  const showCareerFields = isSuperAdmin || user?.role === 'alumni' || user?.role === 'staff';

  useEffect(() => {
    if (!visible || !profile) return;
    setFullName(profile.fullName || user?.fullName || '');
    setUsername(profile.username || user?.fullName?.toLowerCase().replace(/[^a-z0-9]+/g, '.') || '');
    setDepartment(profile.department ?? '');
    setBio(profile.bio ?? '');
    setGraduationYear(profile.graduationYear ? String(profile.graduationYear) : '');
    setAcademicLevel(profile.academicLevel || '100L');
    setIndustry(profile.industry ?? '');
    setCompany(profile.company ?? '');
    setJobTitle(profile.jobTitle ?? '');
    setLocation(profile.location ?? '');
    setLinkedinUrl(profile.linkedinUrl ?? '');
    setInterests((profile.interests ?? []).join(', '));
    setError(null);
  }, [visible, profile, user?.fullName]);

  async function handleSave() {
    if (!user) return;
    const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9._]/g, '');
    if (!fullName.trim()) {
      setError('Full Name cannot be blank.');
      return;
    }
    if (cleanUsername.length < 3) {
      setError('Username must be at least 3 characters (lowercase letters, numbers, dots, underscores).');
      return;
    }
    const trimmedLinkedin = linkedinUrl.trim();
    if (trimmedLinkedin && !/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\//i.test(trimmedLinkedin)) {
      setError('Please enter a full LinkedIn profile URL, e.g. https://www.linkedin.com/in/yourname');
      return;
    }
    const trimmedYear = graduationYear.trim();
    const parsedYear = trimmedYear ? Number(trimmedYear) : null;
    if (trimmedYear && (!Number.isInteger(parsedYear) || parsedYear! < 1950 || parsedYear! > 2100)) {
      setError('Graduation year must be a valid 4-digit year between 1950 and 2100.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const interestsArray = interests
        .split(',')
        .map((i) => i.trim())
        .filter(Boolean);

      await updateMyProfile(user.id, {
        fullName: fullName.trim(),
        username: cleanUsername,
        department: department.trim(),
        bio: bio.trim(),
        linkedinUrl: trimmedLinkedin || null,
        interests: interestsArray,
        graduationYear: parsedYear,
        ...(showAcademicLevel ? { academicLevel } : {}),
        ...(showCareerFields
          ? {
              industry: industry.trim() || null,
              company: company.trim() || null,
              jobTitle: jobTitle.trim() || null,
              location: location.trim() || null,
            }
          : {}),
      });

      await queryClient.invalidateQueries({ queryKey: ['profile'] });
      onClose();
      onSaved?.();
      toast.success('Profile details updated.');
    } catch (err: any) {
      setError(getFriendlyErrorMessage(err, 'Could not update profile details.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        accessibilityViewIsModal
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{
          flex: 1,
          backgroundColor: 'rgba(0,0,0,0.6)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: spacing.md,
          paddingBottom: Math.max(insets.bottom, 16),
        }}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={{
            backgroundColor: colors.surface,
            borderRadius: 20,
            padding: spacing.lg,
            width: '100%',
            maxWidth: 480,
            gap: spacing.md,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <Ionicons name="person-outline" size={20} color={colors.brandPrimary} />
              <AppText variant="h3" weight="bold">
                Edit Profile Details
              </AppText>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              onPress={onClose}
              hitSlop={8}
              style={{ padding: 4 }}
            >
              <Ionicons name="close" size={20} color={colors.textSecondary} />
            </Pressable>
          </View>

          {error ? (
            <AppText style={{ color: '#EF4444', fontSize: 12, lineHeight: 16 }}>
              {error}
            </AppText>
          ) : null}

          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ maxHeight: 400 }}>
            <View style={{ gap: spacing.sm }}>
              <AppTextField
                label="Full Name"
                value={fullName}
                onChangeText={setFullName}
                placeholder="e.g. Adeyemi John"
              />
              <AppTextField
                label="Username"
                value={username}
                onChangeText={(t) => setUsername(t.toLowerCase().replace(/[^a-z0-9._]/g, ''))}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="e.g. adeyemi.dev"
                helperText="Only lowercase letters, numbers, dots, and underscores."
              />
              <DepartmentPicker value={department || null} onChange={setDepartment} />
              <AppTextField
                label="Academic Bio"
                value={bio}
                onChangeText={setBio}
                multiline
                numberOfLines={3}
                placeholder="Tell classmates about your academic focus or projects..."
              />
              <AppTextField
                label="Skills & Interests (comma-separated)"
                value={interests}
                onChangeText={setInterests}
                placeholder="e.g. Machine Learning, Python, Robotics, Chess"
              />
              <AppTextField
                label="LinkedIn URL"
                value={linkedinUrl}
                onChangeText={setLinkedinUrl}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                placeholder="https://www.linkedin.com/in/yourname"
                helperText="Optional. Shown on your public profile and in directory listings."
              />
              {showAcademicLevel ? (
                <>
                  <AppText variant="caption" weight="bold" tone="brand" style={{ letterSpacing: 0.8, marginTop: spacing.xs }}>
                    ACADEMIC PROGRESSION
                  </AppText>
                  <View style={{ marginBottom: spacing.xs }}>
                    <AppText variant="caption" weight="medium" tone="secondary" style={{ marginBottom: 6 }}>
                      Programme & Academic Standing
                    </AppText>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 2 }}>
                      {PROFILE_ACADEMIC_LEVELS.map((lvl) => {
                        const isSelected = academicLevel === lvl;
                        return (
                          <Pressable
                            key={lvl}
                            accessibilityRole="button"
                            accessibilityLabel={`Set academic level to ${lvl}`}
                            accessibilityState={{ selected: isSelected }}
                            aria-pressed={isSelected}
                            onPress={() => setAcademicLevel(lvl)}
                            style={{
                              paddingHorizontal: 12,
                              paddingVertical: 6,
                              borderRadius: radius.pill,
                              borderWidth: 1,
                              borderColor: isSelected ? colors.brandPrimary : colors.border,
                              backgroundColor: isSelected ? colors.pastelPrimaryBg : colors.surface,
                            }}
                          >
                            <AppText
                              variant="caption"
                              weight={isSelected ? 'bold' : 'regular'}
                              tone={isSelected ? 'brand' : 'secondary'}
                            >
                              {lvl}
                            </AppText>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                  <AppTextField
                    label="Graduation Year"
                    value={graduationYear}
                    onChangeText={(t) => setGraduationYear(t.replace(/[^0-9]/g, '').slice(0, 4))}
                    placeholder="e.g. 2026"
                    keyboardType="numeric"
                  />
                </>
              ) : null}
              {showCareerFields ? (
                <>
                  <AppText variant="caption" weight="bold" tone="brand" style={{ letterSpacing: 0.8, marginTop: spacing.xs }}>
                    PROFESSIONAL DETAILS
                  </AppText>
                  {!showAcademicLevel ? (
                    <AppTextField
                      label="Graduation Year"
                      value={graduationYear}
                      onChangeText={(t) => setGraduationYear(t.replace(/[^0-9]/g, '').slice(0, 4))}
                      placeholder="e.g. 2021"
                      keyboardType="numeric"
                    />
                  ) : null}
                  <AppTextField
                    label="Industry"
                    value={industry}
                    onChangeText={setIndustry}
                    placeholder="e.g. Software & Technology"
                  />
                  <AppTextField
                    label="Company / Organization"
                    value={company}
                    onChangeText={setCompany}
                    placeholder="e.g. Paystack, UI Faculty"
                  />
                  <AppTextField
                    label="Job Title"
                    value={jobTitle}
                    onChangeText={setJobTitle}
                    placeholder="e.g. Software Engineer"
                  />
                  <AppTextField
                    label="Location"
                    value={location}
                    onChangeText={setLocation}
                    placeholder="e.g. Lagos, Nigeria"
                  />
                </>
              ) : null}
            </View>
          </ScrollView>

          <View style={{ flexDirection: 'row', gap: spacing.sm, justifyContent: 'flex-end', paddingTop: spacing.xs }}>
            <AppButton label="Cancel" variant="ghost" onPress={onClose} />
            <AppButton
              label="Save Changes"
              loading={saving}
              disabled={!fullName.trim() || username.trim().length < 3}
              onPress={handleSave}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
