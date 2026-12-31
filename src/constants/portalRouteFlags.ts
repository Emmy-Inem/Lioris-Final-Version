import type { FeatureKey } from '@/context/FeatureFlagsContext';

/**
 * Shared route-segment -> feature-flag guard table used across portal `_layout.tsx` files
 * so every role (including ambassador) enforces the same killswitches when routes are opened via deep link.
 */
export const PORTAL_ROUTE_FLAGS: Record<string, FeatureKey> = {
  feed: 'discussion_workspaces',
  forum: 'discussion_workspaces',
  discussions: 'discussion_workspaces',
  post: 'discussion_workspaces',
  events: 'campus_events',
  'events-list': 'campus_events',
  calendar: 'utility_cards',
  resources: 'academic_resources',
  'study-groups': 'study_groups',
  pod: 'study_groups',
  marketplace: 'marketplace',
  'marketplace-mine': 'marketplace',
  messages: 'e2ee_messaging',
  jobs: 'career_page',
  mentorship: 'alumni_mentorship',
  'mentorship-space': 'alumni_mentorship',
  network: 'alumni_network',
  giving: 'donations',
  announcements: 'campus_announcements',
};
