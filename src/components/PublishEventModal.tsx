import React, { useEffect, useState } from 'react';
import { Alert, Modal, Platform, Pressable, ScrollView, View, KeyboardAvoidingView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { resizeImageForUpload, resizePickedAsset } from '@/utils/pickImage';
import { useQuery } from '@tanstack/react-query';
import { AppText } from './AppText';
import { AppTextField } from './AppTextField';
import { AppButton } from './AppButton';
import { Badge } from './Badge';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { useAuth } from '@/auth/AuthContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { useCampusScope } from '@/hooks/useCampusScope';
import { createEvent } from '@/api/events';
import { getMyProfile } from '@/api/profile';
import { isUnverifiedPersonalUser } from '@/utils/verificationGate';
import { EventCategory } from '@/api/types';
import { getInstitutionByCode } from '@/api/institutions';
import { VerifiedCampusLocationPicker } from './VerifiedCampusLocationPicker';
import { haptics } from '@/utils/haptics';
import { getFriendlyErrorMessage } from '@/utils/errors';
import { TicketSettingsFields } from '@/components/events/TicketSettingsFields';
import { EMPTY_TICKET_FORM, TicketFormValues, parsePrice, validateTicketForm } from '@/utils/paidEvents';
import { EventCalendarPickerModal, EventClockPickerModal } from '@/components/events/EventDateTimePickerModals';

const EVENT_TYPES = ['Lioris Live Event (In-App)', 'Physical Event', 'External Event'] as const;

const CATEGORY_LABELS: Record<string, EventCategory> = {
  Academic: 'academic',
  Career: 'career',
  Workshop: 'workshop',
  Seminar: 'seminar',
  Social: 'student',
  Alumni: 'alumni',
};
const CATEGORIES = Object.keys(CATEGORY_LABELS) as Array<keyof typeof CATEGORY_LABELS>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const START_TIME_PICKS: Array<{ label: string; value: string }> = [
  { label: '9:00 AM', value: '09:00' },
  { label: '12:00 PM', value: '12:00' },
  { label: '3:00 PM', value: '15:00' },
  { label: '6:00 PM', value: '18:00' },
];

interface PublishEventModalProps {
  visible: boolean;
  onClose: () => void;
  onPublished?: () => void;
  onPublish?: () => void;
  defaultScope?: 'campus' | 'global' | 'alumni' | 'student';
  defaultCategory?: string;
}

const DURATION_PICKS: Array<{ label: string; minutes: number }> = [
  { label: '1 hr', minutes: 60 },
  { label: '1.5 hr', minutes: 90 },
  { label: '2 hr', minutes: 120 },
  { label: '3 hr', minutes: 180 },
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function toDateInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function nextWeekendDate(): Date {
  const d = new Date();
  const day = d.getDay(); // 0 = Sun ... 6 = Sat
  const daysUntilSat = (6 - day + 7) % 7 || 7;
  d.setDate(d.getDate() + daysUntilSat);
  return d;
}

function addMinutesToTime(time: string, minutes: number): string {
  const [h, m] = time.split(':').map(Number);
  const total = (h || 0) * 60 + (m || 0) + minutes;
  const newH = Math.floor(total / 60) % 24;
  const newM = total % 60;
  return `${pad2(newH)}:${pad2(newM)}`;
}

function formatDisplayDate(dateStr: string): string {
  if (!dateStr || !DATE_RE.test(dateStr)) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dateObj = new Date(y, m - 1, d);
  if (isNaN(dateObj.getTime())) return dateStr;
  return dateObj.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatDisplayTime(timeStr: string): string {
  if (!timeStr || !TIME_RE.test(timeStr)) return '';
  const [h, min] = timeStr.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  return `${hour12}:${pad2(min)} ${period}`;
}

function formatHumanEventSchedule(dateStr: string, startStr: string, endStr: string): string | null {
  if (!dateStr || !DATE_RE.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dateObj = new Date(y, m - 1, d);
  if (isNaN(dateObj.getTime())) return null;

  const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'short' });
  const month = dateObj.toLocaleDateString('en-US', { month: 'short' });
  const day = dateObj.getDate();
  const year = dateObj.getFullYear();
  const dateFormatted = `${weekday}, ${month} ${day}, ${year}`;

  if (!startStr || !TIME_RE.test(startStr)) {
    return dateFormatted;
  }

  const formatTimeStr = (t: string) => {
    const [h, min] = t.split(':').map(Number);
    const period = h >= 12 ? 'PM' : 'AM';
    const hour12 = h % 12 || 12;
    return `${hour12}:${pad2(min)} ${period}`;
  };

  const startTimeFormatted = formatTimeStr(startStr);
  if (!endStr || !TIME_RE.test(endStr)) {
    return `${dateFormatted} • Starts at ${startTimeFormatted}`;
  }

  const endTimeFormatted = formatTimeStr(endStr);
  const [sh, sm] = startStr.split(':').map(Number);
  const [eh, em] = endStr.split(':').map(Number);
  const diffMinutes = (eh * 60 + em) - (sh * 60 + sm);
  const durationLabel = diffMinutes > 0
    ? diffMinutes % 60 === 0
      ? ` (${diffMinutes / 60} hr${diffMinutes / 60 > 1 ? 's' : ''})`
      : ` (${(diffMinutes / 60).toFixed(1)} hrs)`
    : '';

  return `${dateFormatted} • ${startTimeFormatted} – ${endTimeFormatted}${durationLabel}`;
}

export function PublishEventModal({
  visible,
  onClose,
  onPublished,
  onPublish,
  defaultScope,
  defaultCategory,
}: PublishEventModalProps) {
  const { colors, spacing, radius, isDark } = useTheme();
  const { isDesktop } = useResponsive();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { campusCode: defaultCampus, homeInstitutionCode } = useCampusScope();
  const { isFeatureEnabled } = useFeatureFlags();
  const { data: profile } = useQuery({
    queryKey: ['profile', user?.id],
    queryFn: () => (user ? getMyProfile(user) : null),
    enabled: !!user?.id,
  });
  // The admin's Global toggle: while it is off there is no "Global network" to publish to.
  const globalAllowed = isFeatureEnabled('global_workspace');

  const isStaffOrAdmin = user?.role === 'admin' || user?.role === 'staff' || user?.actualRole === 'admin';
  const isAlumniHost = defaultScope === 'alumni' || user?.role === 'alumni';

  // Strictly bind to the current workspace's university institution
  const activeCampus = (defaultCampus && defaultCampus !== 'GLOBAL') ? defaultCampus : homeInstitutionCode;
  const institution = activeCampus ? getInstitutionByCode(activeCampus) : undefined;
  const institutionName = institution?.name ?? 'Campus';

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [eventType, setEventType] = useState<(typeof EVENT_TYPES)[number]>('Lioris Live Event (In-App)');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>(
    (defaultCategory as any) || (isAlumniHost ? 'Alumni' : 'Academic')
  );
  const targetCampus = activeCampus;
  const [visibilityScope, setVisibilityScope] = useState<'campus' | 'global'>('campus');
  const [capacity, setCapacity] = useState('');
  const [ticket, setTicket] = useState<TicketFormValues>(EMPTY_TICKET_FORM);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [bannerUri, setBannerUri] = useState<string | null>(null);

  // A 'global' choice made while the toggle was on must not survive the toggle being switched off.
  useEffect(() => {
    if (!globalAllowed && visibilityScope === 'global') setVisibilityScope('campus');
  }, [globalAllowed, visibilityScope]);

  // Date/Time
  const [eventDate, setEventDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [calendarPickerOpen, setCalendarPickerOpen] = useState(false);
  const [timePickerOpen, setTimePickerOpen] = useState(false);
  const [timePickerTarget, setTimePickerTarget] = useState<'start' | 'end'>('start');

  // Venue
  const [location, setLocation] = useState('');
  const [virtualLink, setVirtualLink] = useState('');

  function applyQuickDate(d: Date) {
    setEventDate(toDateInput(d));
    haptics.light();
  }

  function applyQuickStartTime(value: string) {
    setStartTime(value);
    haptics.light();
  }

  function applyQuickDuration(minutes: number) {
    if (!TIME_RE.test(startTime)) {
      setErrorMessage('Pick a start time first, then choose a duration.');
      haptics.error();
      return;
    }
    setEndTime(addMinutesToTime(startTime, minutes));
    haptics.light();
  }

  async function pickBanner() {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.style.display = 'none';
      document.body.appendChild(input);
      const cleanup = () => {
        if (input.parentNode) input.parentNode.removeChild(input);
      };
      input.onchange = (e: Event) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        cleanup();
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async (ev) => {
          const dataUrl = ev.target?.result as string;
          if (dataUrl) {
            setBannerUri(await resizeImageForUpload(dataUrl));
            haptics.light();
          }
        };
        reader.readAsDataURL(file);
      };
      input.addEventListener('cancel', cleanup, { once: true });
      input.click();
      return;
    }

    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Permission Needed', 'Allow photo library access to upload an event banner.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [16, 9],
      quality: 0.8,
    });
    if (!result.canceled && result.assets[0]) {
      const banner = await resizePickedAsset(result.assets[0]);
      setBannerUri(banner.uri);
      haptics.light();
    }
  }

  async function handleHost() {
    setErrorMessage(null);

    if (isUnverifiedPersonalUser(profile)) {
      setErrorMessage('Student verification is required to host campus events.');
      haptics.error();
      return;
    }

    if (!title.trim()) {
      setErrorMessage('Please enter an event title.');
      haptics.error();
      return;
    }

    if (!DATE_RE.test(eventDate)) {
      setErrorMessage('Please pick or enter a valid event date (YYYY-MM-DD).');
      haptics.error();
      return;
    }
    if (!TIME_RE.test(startTime)) {
      setErrorMessage('Please pick or enter a valid start time (HH:MM, 24-hour).');
      haptics.error();
      return;
    }
    if (!TIME_RE.test(endTime)) {
      setErrorMessage('Please pick or enter a valid end time (HH:MM, 24-hour).');
      haptics.error();
      return;
    }

    const startAtDate = new Date(`${eventDate}T${startTime}:00`);
    const endAtDate = new Date(`${eventDate}T${endTime}:00`);
    if (isNaN(startAtDate.getTime()) || isNaN(endAtDate.getTime())) {
      setErrorMessage('That date/time could not be understood. Please double-check it.');
      haptics.error();
      return;
    }
    if (endAtDate <= startAtDate) {
      setErrorMessage('End time must be after the start time.');
      haptics.error();
      return;
    }

    const venueType =
      eventType === 'Lioris Live Event (In-App)'
        ? 'virtual'
        : eventType === 'Physical Event'
        ? 'physical'
        : 'external';

    if (venueType === 'virtual' && !virtualLink.trim()) {
      setErrorMessage('Please add a meeting link for the in-app live event.');
      haptics.error();
      return;
    }
    if (venueType !== 'virtual' && !location.trim()) {
      setErrorMessage('Please enter a location for the event.');
      haptics.error();
      return;
    }

    const ticketProblem = validateTicketForm(ticket, { eventEndAt: endAtDate.toISOString() });
    if (ticketProblem) {
      setErrorMessage(ticketProblem);
      haptics.error();
      return;
    }

    haptics.medium();
    setSubmitting(true);
    try {
      const scope: 'campus' | 'global' = globalAllowed ? visibilityScope : 'campus';
      const finalCampus = scope === 'global' ? 'GLOBAL' : (targetCampus ? targetCampus.toUpperCase() : 'GLOBAL');
      await createEvent({
        title: title.trim(),
        description: description.trim() || 'No description provided.',
        category: CATEGORY_LABELS[category] || 'academic',
        location: venueType === 'virtual' ? 'Lioris Live (In-App)' : location.trim(),
        campusCode: finalCampus,
        visibilityScope: scope,
        startAt: startAtDate.toISOString(),
        endAt: endAtDate.toISOString(),
        imageUrl: bannerUri || null,
        venueType,
        virtualLink: venueType === 'virtual' ? virtualLink.trim() : null,
        capacity: capacity.trim() ? Number(capacity) : null,
        ticketType: ticket.ticketType,
        ticketPrice: ticket.ticketType === 'paid' ? parsePrice(ticket.price) : 0,
        paymentMethod: ticket.ticketType === 'paid' ? ticket.method : null,
        reservationHeld: ticket.ticketType === 'paid' && ticket.method !== 'online' ? ticket.reservationHeld : false,
        bookingDeadline: ticket.ticketType === 'paid' && ticket.bookingDeadline ? ticket.bookingDeadline : null,
        paymentUrl: ticket.ticketType === 'paid' && ticket.method !== 'at_venue' ? ticket.paymentUrl.trim() : null,
        paymentInstructions: ticket.ticketType === 'paid' ? ticket.instructions.trim() : null,
      });
      onPublish?.();
      onPublished?.();
      onClose();
      // Reset form
      setTitle('');
      setDescription('');
      setBannerUri(null);
      setEventDate('');
      setStartTime('');
      setEndTime('');
      setLocation('');
      setVirtualLink('');
      setCapacity('');
      setTicket(EMPTY_TICKET_FORM);
      setErrorMessage(null);
    } catch (err: any) {
      haptics.error();
      setErrorMessage(getFriendlyErrorMessage(err, 'Could not publish event. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Modal visible={visible} transparent={isDesktop} animationType={isDesktop ? 'fade' : 'slide'} onRequestClose={onClose}>
      <KeyboardAvoidingView accessibilityViewIsModal
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{
          flex: 1,
          backgroundColor: isDesktop ? 'rgba(0, 0, 0, 0.65)' : colors.background,
          justifyContent: isDesktop ? 'center' : 'flex-start',
          alignItems: isDesktop ? 'center' : 'stretch',
          paddingTop: isDesktop ? spacing.lg : Math.max(insets.top, 16),
          paddingHorizontal: isDesktop ? spacing.lg : 16,
          paddingBottom: isDesktop ? spacing.lg : Math.max(insets.bottom, 16),
        }}
      >
        <View
          style={{
            flex: isDesktop ? undefined : 1,
            backgroundColor: colors.background,
            width: isDesktop ? '100%' : '100%',
            maxWidth: isDesktop ? 620 : undefined,
            maxHeight: isDesktop ? '92%' : '100%',
            borderRadius: isDesktop ? 24 : 0,
            padding: isDesktop ? spacing.xl : 0,
            borderWidth: isDesktop ? 1 : 0,
            borderColor: isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.08)',
            overflow: 'hidden',
          }}
        >
          <ScrollView
            style={{ flex: 1, width: '100%' }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: isDesktop ? spacing.md : 100 }}
          >
            {/* Modal Header */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md, paddingTop: isDesktop ? 0 : spacing.sm }}>
              <View>
                <AppText variant={isDesktop ? 'h1' : 'h2'} weight="bold">
                  Host Campus Event
                </AppText>
                <AppText tone="secondary" variant="caption">
                  Seminars, hackathons, academic summits & mixers
                </AppText>
              </View>
              <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={24} color={colors.textPrimary} />
              </Pressable>
            </View>

            {/* Role Notice Banner */}
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                backgroundColor: colors.divider,
                borderColor: colors.border,
                borderWidth: 1,
                borderRadius: radius.md,
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm,
                marginBottom: spacing.md,
              }}
            >
              <Ionicons name="information-circle" size={18} color={colors.textSecondary} />
              <AppText variant="caption" style={{ flex: 1, lineHeight: 16 }}>
                {isStaffOrAdmin
                  ? 'Official / Staff Event: submitted for moderation review - approve it from the Events tab once it appears in the queue.'
                  : 'Student Organizer: This event will be submitted for campus moderation review before appearing live.'}
              </AppText>
            </View>

            {/* Title & Description */}
            <AppTextField label="Event Title" placeholder="e.g. AI & Robotics Campus Symposium 2026" value={title} onChangeText={setTitle} />

            <AppTextField
              label="Event Description"
              placeholder="Provide agenda, speakers, eligibility and details..."
              value={description}
              onChangeText={setDescription}
              multiline
              numberOfLines={3}
            />

            {/* Visibility Scope & Campus Selector */}
            {globalAllowed ? (
              <>
            <AppText weight="bold" variant="bodySmall" style={{ marginBottom: spacing.xs, marginTop: spacing.xs }}>
              Audience Scope:
            </AppText>
            <View style={{ flexDirection: 'row', gap: spacing.xs, marginBottom: spacing.sm }}>
              {(['campus', 'global'] as const).map((s) => {
                const selected = visibilityScope === s;
                return (
                  <Pressable
                    key={s}
                    onPress={() => setVisibilityScope(s)}
                    style={{
                      flex: 1,
                      paddingVertical: 8,
                      borderRadius: radius.pill,
                      alignItems: 'center',
                      backgroundColor: selected ? colors.brandPrimary : colors.surface,
                      borderWidth: 1,
                      borderColor: selected ? colors.brandPrimary : colors.border,
                    }}
                  >
                    <AppText variant="caption" weight="bold" tone={selected ? 'onBrand' : 'secondary'}>
                      {s === 'campus' ? 'Campus Specific' : 'Global Network (All Nodes)'}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>
              </>
            ) : null}

            {/* University Workspace Node (Locked to Current Campus) */}
            <View style={{ backgroundColor: colors.divider, borderRadius: radius.md, padding: spacing.sm, marginBottom: spacing.md, borderWidth: 1, borderColor: colors.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name="school" size={15} color={colors.textSecondary} />
                <AppText variant="caption" weight="bold" tone="secondary">
                  Campus Network: {institutionName} ({targetCampus})
                </AppText>
              </View>
              <AppText variant="caption" tone="secondary" style={{ marginTop: 2, fontSize: 11 }}>
                {(globalAllowed ? visibilityScope : 'campus') === 'campus'
                  ? `This event will be published exclusively to verified members of ${institutionName}.`
                  : 'This event will be published across the global university federation.'}
              </AppText>
            </View>

            {/* Event Category */}
            <AppText weight="bold" variant="bodySmall" style={{ marginBottom: spacing.xs, marginTop: spacing.xs }}>
              Event Category:
            </AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: spacing.md }}>
              {CATEGORIES.filter((cat) => {
                // Students should only see campus student categories, not Alumni
                if (!isAlumniHost && !isStaffOrAdmin && cat === 'Alumni') return false;
                return true;
              }).map((cat) => {
                const selected = category === cat;
                return (
                  <Pressable
                    key={cat}
                    onPress={() => setCategory(cat)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    aria-checked={selected}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: radius.pill,
                      backgroundColor: selected ? colors.brandPrimary : colors.surface,
                      borderWidth: 1,
                      borderColor: selected ? colors.brandPrimary : colors.border,
                    }}
                  >
                    <AppText variant="caption" weight="semiBold" tone={selected ? 'onBrand' : 'secondary'}>
                      {cat}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            {/* Event Type & Venue */}
            <AppText weight="bold" variant="bodySmall" style={{ marginBottom: spacing.xs }}>
              Venue Format:
            </AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.md }}>
              {EVENT_TYPES.map((type) => {
                const selected = eventType === type;
                return (
                  <Pressable
                    key={type}
                    onPress={() => setEventType(type)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    aria-checked={selected}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: radius.pill,
                      backgroundColor: selected ? colors.pastelPrimaryBg : 'transparent',
                      borderWidth: 1,
                      borderColor: selected ? colors.brandPrimary : colors.border,
                    }}
                  >
                    <AppText variant="caption" weight="semiBold" tone={selected ? 'brand' : 'secondary'}>
                      {type}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            {eventType === 'Lioris Live Event (In-App)' ? (
              <AppTextField
                label="Virtual Meeting Link (Zoom, Google Meet, Teams)"
                placeholder="https://meet.google.com/xxx-xxxx-xxx or Zoom URL"
                value={virtualLink}
                onChangeText={setVirtualLink}
                autoCapitalize="none"
                autoCorrect={false}
              />
            ) : eventType === 'Physical Event' ? (
              <VerifiedCampusLocationPicker
                campusCode={targetCampus || ''}
                value={location}
                onChangeLocation={(loc) => setLocation(loc)}
                placeholder="Search venues"
              />
            ) : (
              <AppTextField
                label="External Venue Address / URL"
                placeholder="e.g. Landmark Centre, Victoria Island, Lagos"
                value={location}
                onChangeText={setLocation}
              />
            )}

            {/* Date & Time Picker Setup */}
            <AppText weight="bold" variant="bodySmall" style={{ marginBottom: spacing.xs, marginTop: spacing.sm }}>
              Event Date & Schedule:
            </AppText>

            {/* Quick Date Presets */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: spacing.xs }}>
              {[
                { label: 'Today', date: new Date() },
                { label: 'Tomorrow', date: new Date(Date.now() + 86400000) },
                { label: 'This Weekend', date: nextWeekendDate() },
                { label: 'Next Week', date: new Date(Date.now() + 7 * 86400000) },
              ].map((pick) => (
                <Pressable
                  key={pick.label}
                  onPress={() => applyQuickDate(pick.date)}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 5,
                    borderRadius: radius.pill,
                    borderWidth: 1,
                    borderColor: eventDate === toDateInput(pick.date) ? colors.brandPrimary : colors.border,
                    backgroundColor: eventDate === toDateInput(pick.date) ? colors.pastelPrimaryBg : colors.surface,
                  }}
                >
                  <AppText variant="caption" weight="semiBold" tone={eventDate === toDateInput(pick.date) ? 'brand' : 'secondary'}>
                    {pick.label}
                  </AppText>
                </Pressable>
              ))}
            </View>

            {/* Interactive Date Picker Input */}
            <View style={{ marginBottom: spacing.sm }}>
              <AppText variant="caption" weight="semiBold" tone="secondary" style={{ marginBottom: 4 }}>
                Selected Date
              </AppText>
              <Pressable
                onPress={() => {
                  haptics.light();
                  setCalendarPickerOpen(true);
                }}
                accessibilityRole="button"
                accessibilityLabel="Choose event date on calendar"
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  backgroundColor: colors.surface,
                  borderWidth: 1,
                  borderColor: eventDate ? colors.brandPrimary : colors.border,
                  borderRadius: radius.md,
                  paddingHorizontal: spacing.sm,
                  height: 48,
                  gap: spacing.xs,
                }}
              >
                <View
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: radius.sm,
                    backgroundColor: eventDate ? colors.pastelPrimaryBg : colors.surface,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Ionicons name="calendar" size={18} color={eventDate ? colors.brandPrimary : colors.textSecondary} />
                </View>
                <View style={{ flex: 1, justifyContent: 'center' }}>
                  {eventDate ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <AppText variant="bodySmall" weight="bold">
                        {formatDisplayDate(eventDate)}
                      </AppText>
                      <Badge label={eventDate} tone="neutral" />
                    </View>
                  ) : (
                    <AppText variant="bodySmall" tone="secondary">
                      Tap to open interactive calendar...
                    </AppText>
                  )}
                </View>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: radius.pill,
                    backgroundColor: colors.surface,
                    borderWidth: 1,
                    borderColor: colors.border,
                  }}
                >
                  <Ionicons name="calendar-outline" size={14} color={colors.brandPrimary} />
                  <AppText variant="caption" weight="semiBold" tone="brand">
                    {eventDate ? 'Change' : 'Open Calendar'}
                  </AppText>
                </View>
              </Pressable>
            </View>

            {/* Suggested Start Times */}
            <View style={{ marginBottom: spacing.xs }}>
              <AppText variant="caption" weight="medium" tone="secondary" style={{ marginBottom: 4 }}>
                Common Start Times:
              </AppText>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {START_TIME_PICKS.map((tp) => {
                  const selected = startTime === tp.value;
                  return (
                    <Pressable
                      key={tp.label}
                      onPress={() => applyQuickStartTime(tp.value)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: radius.pill,
                        borderWidth: 1,
                        borderColor: selected ? colors.brandPrimary : colors.border,
                        backgroundColor: selected ? colors.pastelPrimaryBg : colors.surface,
                      }}
                    >
                      <AppText
                        variant="caption"
                        weight={selected ? 'bold' : 'medium'}
                        tone={selected ? 'brand' : 'secondary'}
                      >
                        {tp.label}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Start Time & End Time Interactive Pickers */}
            <View style={{ flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.xs }}>
              <View style={{ flex: 1 }}>
                <AppText variant="caption" weight="semiBold" tone="secondary" style={{ marginBottom: 4 }}>
                  Start Time
                </AppText>
                <Pressable
                  onPress={() => {
                    haptics.light();
                    setTimePickerTarget('start');
                    setTimePickerOpen(true);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Choose event start time on clock"
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: colors.surface,
                    borderWidth: 1,
                    borderColor: startTime ? colors.brandPrimary : colors.border,
                    borderRadius: radius.md,
                    paddingHorizontal: spacing.sm,
                    height: 48,
                    gap: spacing.xs,
                  }}
                >
                  <View
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: radius.sm,
                      backgroundColor: startTime ? colors.pastelPrimaryBg : colors.surface,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name="time" size={16} color={startTime ? colors.brandPrimary : colors.textSecondary} />
                  </View>
                  <View style={{ flex: 1, justifyContent: 'center' }}>
                    <AppText
                      variant="bodySmall"
                      weight={startTime ? 'bold' : 'medium'}
                      tone={startTime ? 'primary' : 'secondary'}
                    >
                      {startTime ? formatDisplayTime(startTime) : 'Pick start'}
                    </AppText>
                    {startTime && (
                      <AppText variant="caption" tone="secondary" style={{ fontSize: 10 }}>
                        {startTime} (24h)
                      </AppText>
                    )}
                  </View>
                  <Ionicons name="chevron-down" size={14} color={colors.textSecondary} />
                </Pressable>
              </View>

              <View style={{ flex: 1 }}>
                <AppText variant="caption" weight="semiBold" tone="secondary" style={{ marginBottom: 4 }}>
                  End Time
                </AppText>
                <Pressable
                  onPress={() => {
                    haptics.light();
                    setTimePickerTarget('end');
                    setTimePickerOpen(true);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Choose event end time on clock"
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: colors.surface,
                    borderWidth: 1,
                    borderColor: endTime ? colors.brandPrimary : colors.border,
                    borderRadius: radius.md,
                    paddingHorizontal: spacing.sm,
                    height: 48,
                    gap: spacing.xs,
                  }}
                >
                  <View
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: radius.sm,
                      backgroundColor: endTime ? colors.pastelPrimaryBg : colors.surface,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name="time-outline" size={16} color={endTime ? colors.brandPrimary : colors.textSecondary} />
                  </View>
                  <View style={{ flex: 1, justifyContent: 'center' }}>
                    <AppText
                      variant="bodySmall"
                      weight={endTime ? 'bold' : 'medium'}
                      tone={endTime ? 'primary' : 'secondary'}
                    >
                      {endTime ? formatDisplayTime(endTime) : 'Pick end'}
                    </AppText>
                    {endTime && (
                      <AppText variant="caption" tone="secondary" style={{ fontSize: 10 }}>
                        {endTime} (24h)
                      </AppText>
                    )}
                  </View>
                  <Ionicons name="chevron-down" size={14} color={colors.textSecondary} />
                </Pressable>
              </View>
            </View>

            {/* Quick Duration Preset Chips */}
            <View style={{ marginTop: 2, marginBottom: spacing.xs }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <AppText variant="caption" weight="medium" tone="secondary">
                  Quick Duration (auto-calculates end time):
                </AppText>
                {startTime && endTime && (
                  <Pressable
                    onPress={() => {
                      setStartTime('');
                      setEndTime('');
                      haptics.light();
                    }}
                    hitSlop={8}
                  >
                    <AppText variant="caption" tone="secondary" style={{ fontSize: 11 }}>
                      Clear Times
                    </AppText>
                  </Pressable>
                )}
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {DURATION_PICKS.map((pick) => (
                  <Pressable
                    key={pick.label}
                    onPress={() => applyQuickDuration(pick.minutes)}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      borderRadius: radius.pill,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface,
                    }}
                  >
                    <AppText variant="caption" weight="medium" tone="secondary">
                      +{pick.label}
                    </AppText>
                  </Pressable>
                ))}
              </View>
            </View>

            {/* Live Formatted Schedule Summary Box */}
            {formatHumanEventSchedule(eventDate, startTime, endTime) ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  backgroundColor: colors.pastelPrimaryBg,
                  borderRadius: radius.md,
                  paddingHorizontal: spacing.sm,
                  paddingVertical: spacing.xs + 2,
                  marginTop: spacing.xs,
                  borderWidth: 1,
                  borderColor: `${colors.brandPrimary}40`,
                }}
              >
                <Ionicons name="calendar" size={16} color={colors.brandPrimary} />
                <AppText variant="caption" weight="semiBold" tone="brand" style={{ flex: 1 }}>
                  {formatHumanEventSchedule(eventDate, startTime, endTime)}
                </AppText>
              </View>
            ) : null}

            {/* Capacity */}
            <View style={{ marginTop: spacing.xs }}>
              <AppTextField
                label="Seat Capacity (Optional)"
                placeholder="e.g. 150"
                value={capacity}
                onChangeText={setCapacity}
                keyboardType="numeric"
              />
            </View>

            {/* Tickets: free by default; paid events are discovery + referral (the organiser takes the money) */}
            <TicketSettingsFields
              value={ticket}
              onChange={setTicket}
              eventStartAt={DATE_RE.test(eventDate) && TIME_RE.test(startTime) ? new Date(`${eventDate}T${startTime}:00`) : null}
            />

            {/* Banner Image Picker */}
            <Pressable
              onPress={pickBanner}
              style={{
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.border,
                borderStyle: 'dashed',
                padding: spacing.md,
                alignItems: 'center',
                justifyContent: 'center',
                marginTop: spacing.md,
                marginBottom: spacing.md,
                backgroundColor: colors.surface,
                overflow: 'hidden',
              }}
            >
              {bannerUri ? (
                <Image source={{ uri: bannerUri }} accessibilityLabel="Event banner preview" style={{ width: '100%', height: 140 }} contentFit="cover" transition={200} />
              ) : (
                <>
                  <Ionicons name="cloud-upload" size={24} color={colors.textSecondary} style={{ marginBottom: spacing.xs }} />
                  <AppText weight="semiBold">
                    Upload Event Banner (Optional)
                  </AppText>
                  <AppText tone="secondary" variant="caption">
                    16:9 landscape photo recommended
                  </AppText>
                </>
              )}
            </Pressable>

            <AppText tone="secondary" variant="caption" style={{ marginBottom: spacing.lg }}>
              Once approved, an administrator can feature this event in the top carousel.
            </AppText>
          </ScrollView>

          {/* Error Banner */}
          {errorMessage && (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                backgroundColor: isDark ? 'rgba(239, 68, 68, 0.14)' : '#FEE2E2',
                borderColor: colors.critical,
                borderWidth: 1,
                borderRadius: radius.md,
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm,
                marginBottom: spacing.sm,
              }}
            >
              <Ionicons name="alert-circle" size={18} color={colors.critical} />
              <AppText variant="bodySmall" weight="semiBold" style={{ color: colors.critical, flex: 1 }}>
                {errorMessage}
              </AppText>
            </View>
          )}

          {/* Action Bar */}
          <View style={{ flexDirection: 'row', gap: spacing.sm, justifyContent: 'flex-end', paddingVertical: spacing.sm }}>
            <AppButton label="Cancel" variant="ghost" onPress={onClose} />
            <AppButton label="Submit Event" onPress={handleHost} loading={submitting} />
          </View>
        </View>
      </KeyboardAvoidingView>
      </Modal>

      <EventCalendarPickerModal
        visible={calendarPickerOpen}
        selectedDate={eventDate}
        onSelectDate={(date) => {
          setEventDate(date);
        }}
        onClose={() => setCalendarPickerOpen(false)}
      />

      <EventClockPickerModal
        visible={timePickerOpen}
        title={timePickerTarget === 'start' ? 'Select Start Time' : 'Select End Time'}
        currentTime={timePickerTarget === 'start' ? startTime || '10:00' : endTime || '12:00'}
        onSelectTime={(time) => {
          if (timePickerTarget === 'start') {
            setStartTime(time);
            if (!endTime) {
              setEndTime(addMinutesToTime(time, 120));
            }
          } else {
            setEndTime(time);
          }
        }}
        onSelectPresetRange={(start, end) => {
          setStartTime(start);
          setEndTime(end);
        }}
        onClose={() => setTimePickerOpen(false)}
      />
    </>
  );
}
