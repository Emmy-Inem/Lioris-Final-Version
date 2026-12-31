// Mirrors PRD Section 14 (Data Models). Kept intentionally close to the
// server shapes so API responses can be typed without a mapping layer.

export type UserRole = 'student' | 'alumni' | 'staff' | 'admin';
export type AdminRoleType = 'super_admin' | 'campus_admin';

export interface UserProfile {
 id: string;
 fullName: string;
 username: string;
 email: string;
 userType: UserRole;
 adminRole?: AdminRoleType | null;
 graduationYear?: number | null;
 connectionsCount?: number;
 bio?: string | null;
 department?: string | null;
 faculty?: string | null;
 academicLevel?: string | null;
 interests?: string[];
 /** Alumni professional details - shown in the directory, editable in Settings. */
 industry?: string | null;
 company?: string | null;
 jobTitle?: string | null;
 location?: string | null;
 /** Shown on the directory/connections profile view; distinct from MentorProfile.linkedinUrl (mentor-only). */
 linkedinUrl?: string | null;
 institutionName?: string;
 institutionCode?: string;
 avatarUrl?: string | null;
 coverUrl?: string | null;
 /** Storage path in the private `resumes` bucket; resolve with signedUrls.ts before rendering/opening. */
 resumeUrl?: string | null;
 isVerified: boolean;
 isCampusAmbassador?: boolean;
 /**
 * 'verified' = blue tick shown on profile. Auto-set at registration
 * for matching university emails; otherwise starts'none'and only
 * becomes'verified'after a submitted document is approved (see
 * src/api/verification.ts). isVerified is kept in sync with this as
 * a convenience for existing UI checks.
 */
 verificationStatus: 'none' | 'pending' | 'verified';
 // Gamification - ported from the reference app's UserProfile entity
 // (xp/level/reputationScore/trustLevel/streakDays).
 xp?: number;
 level?: number;
 reputationScore?: number;
 trustLevel?: number;
 streakDays?: number;
 postsCount?: number;
 resourcesCount?: number;
 eventsCount?: number;
 badgesCount?: number;
 followersCount?: number;
 followingCount?: number;
}

export interface AuthSession {
 accessToken: string;
 refreshToken: string;
 user: Pick<UserProfile, 'id' | 'fullName'> & { role: UserRole; email?: string };
}

export type PostVisibilityScope = 'global' | 'alumni' | 'staff' | 'student';

export interface PostPollOption {
 id: string;
 label: string;
 votes: number;
 isVotedByMe?: boolean;
}

export interface PostPoll {
 question: string;
 options: PostPollOption[];
 totalVotes: number;
 expiresIn?: string;
 /** ISO timestamp when voting closes. Undefined = never closes (legacy rows). Persisted inside posts.poll_data. */
 closesAt?: string;
 /** Derived client-side from closesAt; true once voting is over. Never persisted. */
 isClosed?: boolean;
}

/**
 * 'draft' and 'scheduled' rows are invisible to everyone but their author
 * (and admins/staff) - enforced by RLS, see supabase_posts_features_2026.sql.
 */
export type PostStatus = 'published' | 'draft' | 'scheduled';

export interface Post {
 id: string;
 authorId: string;
 authorName: string;
 authorAvatarUrl?: string | null;
 authorRole: UserRole;
 authorTrustLevel?: number;
 authorVerified?: boolean;
 title: string;
 content: string;
 category: string;
 visibilityScope: PostVisibilityScope;
 /** Institution-scope badge (Campus/Global/Private) - orthogonal to visibilityScope's audience targeting. */
 scopeVisibility?: 'campus' | 'global' | 'private';
 /** Which launch university this post belongs to when scopeVisibility is'campus'. Omitted entirely for'global'posts - that's what makes them visible across every university. */
 institutionCode?: string;
 imageUrl?: string | null;
 /** Up to 4 images (posts.image_urls). When absent, falls back to a 1-element array from imageUrl for older rows - see mapPostRow. */
 imageUrls?: string[];
 videoUrl?: string | null;
 pollQuestion?: string | null;
 poll?: PostPoll | null;
 likesCount: number;
 commentsCount: number;
 /** Mirrors posts.reposts_count. */
 repostsCount: number;
 isLikedByMe?: boolean;
 isPinned?: boolean;
 createdAt: string;
 /** Collected in PublishThreadModal's checkbox but previously never stored anywhere - now backs a"Sponsored"badge on PostCard. */
 sponsored?: boolean;
 /** Free-text course codes (e.g. "CSC 301, MTH 101") collected in PublishThreadModal's"Course Tags"field - previously discarded, now shown on PostCard. */
 courseTags?: string;
 /** "Thread"vs"Rapid-Fire Conversation"toggle in PublishThreadModal - previously collected but discarded. Stored as metadata only; doesn't change posting behavior, just shown as a small tag on PostCard. */
 postFormat?: 'Thread' | 'Rapid-Fire Conversation';
 /** Mirrors posts.status. Undefined is treated as 'published' (rows written before the column existed). */
 status?: PostStatus;
 /** ISO; only meaningful when status === 'scheduled'. Mirrors posts.scheduled_at. */
 scheduledAt?: string;
 /** Mirrors a post_reposts row for the signed-in viewer. */
 isRepostedByMe?: boolean;
 /** Mirrors a saved_items row of kind 'post' for the signed-in viewer. */
 isBookmarkedByMe?: boolean;
 /** Set only on rows returned because the viewer reposted them (profile feed). */
 repostOf?: { originalPostId: string; repostedAt: string };
}

export type EventCategory =
 | 'academic'
 | 'career'
 | 'alumni'
 | 'student'
 | 'seminar'
 | 'workshop';

export interface EventAgendaItem {
  time: string;
  title: string;
  speaker?: string;
  description?: string;
}

export interface EventAttendeeInfo {
  userId: string;
  fullName: string;
  name?: string;
  avatarUrl?: string | null;
  role?: string;
  matricNumber?: string;
  department?: string;
  registeredAt: string;
  ticketCode?: string;
 checkedInAt?: string | null;
 purchaseConfirmedAt?: string | null;
}

export type PaymentMethod = 'online' | 'at_venue' | 'both';

export interface CampusEvent {
 id: string;
 organizerId: string;
 organizerName?: string;
 title: string;
 description: string;
 category: EventCategory;
 location: string;
 visibilityScope: 'global' | 'campus' | 'student' | 'alumni';
 startAt: string;
 endAt: string;
 capacity?: number | null;
 rsvpCount: number;
 isRsvpd?: boolean;
 approvalStatus?: 'pending' | 'approved' | 'rejected';
 /** True once the event's own status (not approval) is 'cancelled' - distinct from approvalStatus, which also maps a never-approved submission to 'rejected'. */
 isCancelled?: boolean;
 cancellationReason?: string | null;
 attendeeNames?: string[];
 sponsored?: boolean;
 isSpotlight?: boolean;
 coverImageUrl?: string | null;
 venueType?: 'physical' | 'virtual' | 'external';
 virtualLink?: string | null;
 ticketPrice?: number;
 /** Paid events are discovery + referral only: Lioris never takes the payment (see docs/operations/paid-events.md). */
 ticketType?: 'free' | 'paid';
 paymentMethod?: PaymentMethod | null;
 /** The organiser will hold a place for people who reserve (pay-at-venue events). */
 reservationHeld?: boolean;
 bookingDeadline?: string | null;
 paymentReviewStatus?: 'not_required' | 'pending' | 'approved' | 'rejected';
 paymentReviewNote?: string | null;
 speakers?: { name: string; title: string }[];
 targetCohort?: string;
 rsvpDeadline?: string;
 campusCode?: string;
 agenda?: EventAgendaItem[];
 isVenueVerified?: boolean;
 venueCoordinates?: { latitude: number; longitude: number };
}

export type ConnectionStatus = 'none' | 'pending' | 'accepted' | 'declined' | 'blocked';

export interface Connection {
 id: string;
 requesterId: string;
 recipientId: string;
 status: ConnectionStatus;
 createdAt: string;
 respondedAt?: string | null;
}

// Display-friendly shape for the incoming-requests inbox - Connection
// itself only carries IDs, not enough to render a request card.
export interface IncomingConnectionRequest {
 id: string;
 requesterId: string;
 requesterName: string;
 requesterAvatarUrl?: string | null;
 requesterHeadline?: string | null;
 createdAt: string;
}

export interface AlumniDirectoryEntry {
 id: string;
 fullName: string;
 graduationYear?: number | null;
 department?: string | null;
 bio?: string | null;
 industry?: string | null;
 company?: string | null;
 avatarUrl?: string | null;
 connectionStatus: ConnectionStatus;
}

export type MessageStatus = 'sent' | 'delivered' | 'read' | 'failed';

export interface Message {
 id: string;
 conversationId: string;
 senderId: string;
 content: string;
 messageType: 'text' | 'system';
 status: MessageStatus;
 sentAt: string;
 deliveredAt?: string | null;
 readAt?: string | null;
}

export interface Conversation {
 id: string;
 participantId: string; // the other participant, from the current user's POV
 participantName: string;
 participantAvatarUrl?: string | null;
 participantDepartment?: string | null;
 participantRole?: string | null;
 isOnline?: boolean;
 lastMessageAt?: string | null;
 lastMessagePreview?: string | null;
 unreadCount: number;
}

export type NotificationType =
 | 'announcement'
 | 'system_announcement'
 | 'event'
 | 'message'
 | 'moderation'
 | 'system';

export interface AppNotification {
 id: string;
 type: NotificationType;
 title: string;
 body: string;
 channel: 'in_app' | 'push' | 'email';
 deliveryStatus: 'pending' | 'delivered' | 'failed';
 openedAt?: string | null;
 createdAt: string;
 deepLinkPath?: string | null;
}

export type MentorSessionMode = 'video' | 'chat' | 'in_person';

/** What a mentor offers (mentor_profiles) joined with who they are (profiles) and how they are rated. */
export interface MentorProfile {
  id: string;
  fullName: string;
  avatarUrl?: string | null;
  department?: string;
  campusCode?: string;
  headline?: string;
  about?: string;
  jobTitle?: string;
  company?: string;
  yearsExperience?: number | null;
  expertiseTags: string[];
  industries: string[];
  sessionModes: MentorSessionMode[];
  /** { days: ['mon','wed'], window: 'evenings', timezone: 'Africa/Lagos', notes: '...' } */
  availability: MentorAvailability;
  linkedinUrl?: string | null;
  isAccepting: boolean;
  maxMentees: number;
  activeMentees: number;
  openSlots: number;
  completedCount: number;
  avgRating: number | null;
  ratingCount: number;
  /** How well the mentor lines up with the signed-in student (interests, department, campus). */
  matchScore: number;
  /** The signed-in student's open request to this mentor, if any. */
  myRequestStatus?: 'pending' | 'active' | null;
}

export interface MentorAvailability {
  days?: Array<'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'>;
  window?: 'mornings' | 'afternoons' | 'evenings' | 'weekends' | 'flexible';
  timezone?: string;
  notes?: string;
}

/** The signed-in mentor's own editable profile. */
export interface MyMentorProfile {
  userId: string;
  headline: string;
  about: string;
  jobTitle: string;
  company: string;
  yearsExperience: number | null;
  expertise: string[];
  industries: string[];
  sessionModes: MentorSessionMode[];
  availability: MentorAvailability;
  linkedinUrl: string;
  isAccepting: boolean;
  maxMentees: number;
}

export type MentorshipStatus = 'pending' | 'active' | 'completed' | 'declined' | 'withdrawn' | 'ended';

export interface Mentorship {
  id: string;
  studentId: string;
  studentName?: string | null;
  studentDepartment?: string | null;
  studentAvatarUrl?: string | null;
  mentorId: string;
  mentorName: string;
  mentorAvatarUrl?: string | null;
  mentorHeadline?: string | null;
  status: MentorshipStatus;
  focusArea?: string | null;
  academicLevel?: string | null;
  pitch?: string | null;
  goals?: string | null;
  cadence?: string | null;
  planOutline?: string | null;
  documentUrl?: string | null;
  documentName?: string | null;
  declineReason?: string | null;
  endReason?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  lastActivityAt?: string | null;
  createdAt?: string | null;
}

export type MentorshipSessionStatus = 'proposed' | 'confirmed' | 'declined' | 'cancelled' | 'completed';

export interface MentorshipSession {
  id: string;
  mentorshipId: string;
  proposedBy: string;
  scheduledAt: string;
  durationMinutes: number;
  mode: MentorSessionMode;
  location?: string | null;
  agenda?: string | null;
  status: MentorshipSessionStatus;
  decisionNote?: string | null;
  outcomeNotes?: string | null;
}

export interface MentorshipGoal {
  id: string;
  mentorshipId: string;
  title: string;
  dueDate?: string | null;
  isDone: boolean;
  doneAt?: string | null;
  createdBy: string;
}

export interface MentorshipUpdate {
  id: string;
  mentorshipId: string;
  authorId: string;
  authorName?: string | null;
  kind: 'note' | 'progress' | 'resource';
  body: string;
  linkUrl?: string | null;
  createdAt: string;
}

export interface MentorshipFeedback {
  mentorshipId: string;
  fromUser: string;
  toUser: string;
  rating: number;
  comment?: string | null;
  createdAt: string;
  fromName?: string | null;
}

export type ReportStatus = 'open' | 'under_review' | 'resolved' | 'dismissed';

export interface Report {
 id: string;
 reporterId: string;
 targetType: 'post' | 'message' | 'user' | 'event' | 'pod_post' | 'marketplace_listing' | 'job';
 targetId: string;
 reason: string;
 status: ReportStatus;
 assignedAdminId?: string | null;
 createdAt: string;
 /** Which launch institution this report originated from - backs the Staff/Admin moderation scoping distinction. */
 institutionCode?: string;
}

export type AuditLogAction =
 | 'report_resolved'
 | 'report_dismissed'
 | 'event_approved'
 | 'event_approval_revoked'
 | 'event_cancelled'
 | 'event_purged'
 | 'event_updated'
 | 'institution_updated'
 | 'institution_deactivated'
 | 'institution_reactivated'
 | 'event_spotlight_enabled'
 | 'event_spotlight_disabled'
 | 'event_payment_approved'
 | 'event_payment_rejected'
 | 'event_link_checked'
 | 'event_partnership_updated'
 | 'verification_approved'
 | 'verification_rejected'
 | 'community_approved'
 | 'community_rejected'
 | 'community_deleted'
 | 'escrow_funds_released'
 | 'impersonation_started'
 | 'impersonation_ended'
 | 'user_blocked'
 | 'user_suspended'
 | 'user_unsuspended'
 | 'user_role_changed'
 | 'campus_ambassador_updated'
 | 'user_account_deleted'
 | 'user_force_signed_out'
 | 'feature_flag_toggled'
 | 'portal_link_created'
 | 'portal_link_updated'
 | 'portal_link_deleted'
 | 'institution_provisioned'
 | 'institution_deleted'
 | 'platform_config_updated'
 | 'domain_authority_updated'
 | 'tenant_toggles_updated'
 | 'xp_multiplier_updated'
 | 'level_badges_updated'
 | 'seasonal_leaderboard_deployed'
 | 'escrow_config_updated'
 | 'toxicity_thresholds_deployed'
 | 'storage_quotas_enforced'
 | 'global_push_broadcast'
 | 'maintenance_mode_toggled'
 | 'item_moderated'
 | 'policy_updated'
 | 'support_ticket_updated'
 | 'support_ticket_resolved'
 | 'system_cleanup_executed'
 | 'profile_updated'
 | 'giving_campaign_approved'
 | 'giving_campaign_rejected'
 | 'giving_campaign_total_updated'
 | 'giving_total_confirmed'
 | 'user_verified'
 | 'broadcast_sent'
 | 'announcement_updated'
 | 'announcement_deleted'
 | 'rate_limit_exceeded';

export interface AuditLogEntry {
 id: string;
 actorId: string;
 actorName: string;
 actorRole: UserRole;
 action: AuditLogAction;
 summary: string;
 targetType: 'report' | 'event' | 'verification_request' | 'user' | 'escrow' | 'post' | 'community' | 'resource' | 'platform_config' | 'notifications' | 'portal_link' | 'institution' | 'support_ticket' | 'system' | 'job' | 'giving_campaign' | 'marketplace_listing' | 'pod_post' | 'announcement';
 targetId: string;
 reason?: string;
 institutionCode?: string;
 createdAt: string;
}

export type AnnouncementPriority = 'normal' | 'high' | 'critical';

export interface Announcement {
 id: string;
 authorId: string;
 authorName: string;
 campusCode?: string;
 title: string;
 content: string;
 audienceScope: 'global' | 'student' | 'alumni' | 'staff';
 priority: AnnouncementPriority;
 publishedAt: string;
 expiresAt?: string | null;
}

export interface MarketplaceListing {
 id: string;
 title: string;
 description: string;
 price: string;
 condition: 'New' | 'Like New' | 'Fair';
 category: 'Electronics' | 'Books/Academic' | 'Furniture/Room Accessories';
 /**
  * A bare Supabase Storage path in the private `campus-media` bucket (or,
  * for a legacy/external link, a plain http(s) URL) - never render this
  * directly. Resolve it to a real URL at render time with
  * `useSignedUrl('campus-media', imageUrl)` from src/api/signedUrls.ts, the
  * same pattern ChatThread.tsx/PodSpace.tsx use for their private media.
  */
 imageUrl?: string | null;
 /** Up to 4 photos; imageUrl mirrors the first entry for back-compat readers. */
 imageUrls?: string[] | null;
 sellerName: string;
 sellerAvatarUrl?: string | null;
 sellerId: string;
 sellerTrustLevel: number;
 sellerVerified?: boolean;
 createdAt: string;
 /** ISO timestamp. Listings past this are excluded from the default browse/search. */
 expiresAt?: string | null;
 /** Soft takedown by an admin/staff moderator (takedownListing) - excluded from the public browse feed but still visible, with its reason, in the seller's own "My Listings". */
 isRemoved?: boolean;
 isSold?: boolean;
 takedownReason?: string | null;
}

export interface JobListing {
  id: string;
  title: string;
  company: string;
  location: string;
  type: 'Full-time' | 'Part-time' | 'Internship' | 'Contract';
  remote: boolean;
  /** Empty when the job only accepts in-app applications. */
  applyUrl: string;
  /** Whether candidates can apply inside Lioris (CV + screening questions), independent of applyUrl. */
  acceptsInAppApplications: boolean;
  /** How many people have applied in-app. Only meaningful when acceptsInAppApplications is true. */
  applicationsCount: number;
  /** False while a non-staff/admin posting awaits moderation - only the poster (and staff/admin) can see it at all. */
  isApproved: boolean;
  /** Set by an admin/staff rejectJob() call; null once approved or never reviewed. Lets "My Postings" show the poster *why* it was rejected, not just "not approved". */
  rejectionReason?: string | null;
  postedByName: string;
  posterId?: string;
  createdAt: string;
  campusCode?: string;
  salary?: string;
  description?: string;
  workplaceType?: 'Remote' | 'Hybrid' | 'On-site';
  experienceLevel?: 'Entry level' | 'Mid-Senior level' | 'Executive';
  industry?: string;
  isSaved?: boolean;
  /** ISO date the posting stops showing in the main browse feed. Defaults to 45 days after posting. */
  expiresAt?: string;
  /** Soft-closed by the poster (closeJob) - hidden from the browse feed regardless of expiresAt, but still visible in "My Postings". */
  isClosed?: boolean;
}

/** A poster-defined screening question attached to a job posting. */
export interface JobQuestion {
  id: string;
  jobId: string;
  questionText: string;
  questionType: 'text' | 'yes_no';
  isRequired: boolean;
  orderIndex: number;
}

export type JobApplicationStatus = 'applied' | 'reviewed' | 'interview' | 'rejected' | 'hired';

/** An in-app application to a job. Only the applicant and the job's poster/admin can see one. */
export interface JobApplication {
  id: string;
  jobId: string;
  applicantId: string;
  status: JobApplicationStatus;
  /** Storage path in the private `resumes` bucket; resolve with signedUrls.ts before rendering/opening. */
  resumeUrl: string | null;
  coverNote: string | null;
  portfolioUrl: string | null;
  /** Keyed by JobQuestion.id. */
  answers: Record<string, string>;
  /**
   * Automatic relevance score (0-100-ish, Postgres full-text rank) between the
   * applicant's profile text (bio/skills/department) and the job's
   * title+description+company, computed once at application time. This is
   * NOT resume-content parsing - there is no text extraction from the
   * uploaded PDF/DOC in this stack, so it reflects profile data only.
   */
  matchScore: number | null;
  createdAt: string;
  reviewedAt: string | null;
  // Denormalised for the applicant's "My Applications" list and the poster's
  // "Applicants" view, so neither screen needs a second round-trip.
  jobTitle?: string;
  company?: string;
  applicantName?: string;
  applicantAvatarUrl?: string;
  applicantDepartment?: string;
}

export type PodRole = 'owner' | 'moderator' | 'member';
export type PodMembershipStatus = 'active' | 'pending' | 'banned';

export interface StudyGroup {
  id: string;
  name: string;
  courseCode: string;
  description: string;
  memberCount: number;
  isPublic: boolean;
  /** True only for an active member (kept for the older card/onboarding code). */
  isJoined: boolean;
  campusCode?: string;
  lastMessageAt?: string | null;
  level?: string | null;
  department?: string | null;
  topics: string[];
  scheduleNote?: string | null;
  goal?: string | null;
  /** Only present for members - hidden from everyone else. */
  meetingLink?: string | null;
  maxMembers?: number | null;
  pendingCount: number;
  creatorId?: string;
  creatorName?: string | null;
  myStatus?: PodMembershipStatus | null;
  myRole?: PodRole | null;
  unreadCount: number;
  nextSessionAt?: string | null;
  createdAt?: string | null;
  isArchived?: boolean;
}

export interface PodMember {
  userId: string;
  fullName: string;
  avatarUrl?: string | null;
  department?: string | null;
  role: PodRole;
  status: PodMembershipStatus;
  joinedAt: string;
  requestedMessage?: string | null;
}

export type PodPostKind = 'discussion' | 'question' | 'announcement' | 'resource';

export interface PodPost {
  id: string;
  groupId: string;
  authorId: string;
  authorName: string;
  authorAvatar?: string | null;
  authorPodRole?: PodRole | null;
  parentId?: string | null;
  kind: PodPostKind;
  title?: string | null;
  body: string;
  linkUrl?: string | null;
  /** A storage path in the private `resources` bucket; resolve with useSignedUrl/resolveMediaUrl before rendering. */
  filePath?: string | null;
  isPinned: boolean;
  isResolved: boolean;
  replyCount: number;
  createdAt: string;
  editedAt?: string | null;
}

export interface PodSession {
  id: string;
  groupId: string;
  title: string;
  scheduledAt: string;
  durationMinutes: number;
  mode: 'online' | 'in_person';
  location?: string | null;
  agenda?: string | null;
  status: 'scheduled' | 'cancelled' | 'done';
  createdBy: string;
  creatorName?: string | null;
  goingCount: number;
  iAmGoing: boolean;
}

export interface Resource {
 id: string;
 title: string;
 courseTitle?: string;
 description: string;
 category: 'Notes' | 'Past Questions' | 'Projects';
 department: string;
 courseCode: string;
 /** Undefined when the stored file has no recorded size. */
 fileSize?: string;
 authorName: string;
 authorId?: string;
 authorRole?: UserRole;
 likesCount: number;
 downloadsCount: number;
 createdAt: string;
 approvalStatus?: 'pending' | 'approved' | 'rejected';
 rejectionReason?: string | null;
 fileUrl?: string | null;
 fileType?: 'PDF' | 'DOCX' | 'ZIP' | 'EPUB' | 'DOC' | 'PPT' | 'XLS' | 'TXT' | 'IMG';
 semester?: 'Harmattan / First' | 'Rain / Second';
 academicLevel?: '100L' | '200L' | '300L' | '400L' | '500L' | 'Postgraduate';
 syllabusTopic?: string;
 campusCode?: string;
 /** Set by listResources() when a rating-aware filter/sort is active (minRating/sortBy); absent otherwise. */
 avgRating?: number;
 ratingCount?: number;
}
