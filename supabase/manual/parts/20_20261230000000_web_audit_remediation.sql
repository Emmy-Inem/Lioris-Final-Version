-- LIORIS manual SQL, part 20 of 20: 20261230000000_web_audit_remediation.sql
-- Paste this whole file into the Supabase SQL editor and Run. Parts must be run in order; the guard below
-- stops this part if an earlier one is missing. Safe to run twice.
SET lock_timeout = '8s';
SET statement_timeout = '180s';

CREATE TABLE IF NOT EXISTS public._manual_migration_log (
  version    text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public._manual_migration_log ENABLE ROW LEVEL SECURITY;


-- ########## 20261230000000_web_audit_remediation.sql ##########
-- ============================================================================================================
-- 20261230000000_web_audit_remediation.sql
--
-- Web & Backend Security Audit Remediation:
--   1. Suspended secondary Super Admins can no longer retain database super-admin RLS authority or
--      self-unsuspend via PostgREST (`auth_is_super_admin` + `prevent_profile_role_escalation`).
--   2. `prevent_profile_role_escalation` restores confirmed-email verification for the root bootstrap
--      account and enforces `NOT is_suspended`, `deactivated_at IS NULL`, and `admin_aal2_ok()` on
--      scoped admin/staff callers.
--   3. `set_campus_ambassador_status` enforces `NOT is_suspended`, `deactivated_at IS NULL`, and
--      `admin_aal2_ok()` on non-super callers.
--   4. `can_read_resource_object` authorizes Study Pod shared attachments (`study_group_posts.file_path`)
--      for active pod members/campus admins and Mentorship proposal documents (`mentorships.document_url`)
--      for the student and mentor.
--   5. `can_read_media_object` removes the blanket same-campus/GLOBAL bypass and enforces entity visibility
--      (published + audience_scope on posts, non-pending events, non-removed marketplace listings,
--      approved giving campaigns, limited-minor privacy on profiles, and comment images).
--   6. `can_insert_notification` blocks unsolicited adult <-> limited-minor peer notifications.
--   7. Adds `post_comments.image_url` so real uploaded comment photos persist in the database.
--
-- Idempotent (CREATE OR REPLACE / ADD COLUMN IF NOT EXISTS). Safe to run inside one transaction.
-- ============================================================================================================
BEGIN;
DO $chain$ BEGIN IF NOT EXISTS (SELECT 1 FROM public._manual_migration_log WHERE version = '20261115000000') THEN RAISE EXCEPTION 'Stopped: migration 20261115000000 has not been applied. Fix it and re-run this whole file.'; END IF; END $chain$;

DO $do$
BEGIN
  IF to_regprocedure('public.auth_campus_access()') IS NULL
     OR to_regprocedure('public.auth_profile_role()') IS NULL
     OR to_regprocedure('public.admin_aal2_ok()') IS NULL
     OR to_regprocedure('lioris_internal.is_minor_raw(uuid)') IS NULL
     OR to_regprocedure('lioris_internal.is_limited_minor_raw(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Earlier migrations are missing. Apply migrations through 20261115000000_security_audit_round6.sql first.';
  END IF;
END
$do$;

-- ============================================================================================================
-- 1. auth_is_super_admin(): suspended secondary Super Admins lose super-admin authority
-- ============================================================================================================
CREATE OR REPLACE FUNCTION public.auth_is_super_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT (
    COALESCE((
      SELECT (
        p.role::text = 'admin'
        AND p.admin_role = 'super_admin'
        AND NOT COALESCE(p.is_suspended, false)
        AND p.deactivated_at IS NULL
      )
      FROM public.profiles p
      WHERE p.id = auth.uid()
    ), false)
    OR EXISTS (
      SELECT 1 FROM auth.users u
      WHERE u.id = auth.uid()
        AND u.email_confirmed_at IS NOT NULL
        AND LOWER(COALESCE(u.email, '')) = 'inememmanuel@gmail.com'
    )
  ) AND public.admin_aal2_ok();
$$;

-- ============================================================================================================
-- 2. prevent_profile_role_escalation(): confirmed-email root check + suspended/AAL2 guard
-- ============================================================================================================
CREATE OR REPLACE FUNCTION public.prevent_profile_role_escalation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_caller_role text;
  v_caller_campus text;
  v_caller_suspended boolean;
  v_caller_deactivated timestamptz;
  v_scoped boolean;
  v_ambassador_transition boolean;
BEGIN
  IF v_uid IS NULL OR auth.role() = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- Active, non-suspended, AAL2-satisfied Super Admin (or confirmed root account) passes through.
  IF public.auth_is_super_admin() THEN
    RETURN NEW;
  END IF;

  IF OLD.admin_role = 'super_admin'
     OR LOWER(COALESCE(OLD.email, '')) = 'inememmanuel@gmail.com' THEN
    NEW.role := OLD.role;
    NEW.admin_role := OLD.admin_role;
    NEW.campus_code := OLD.campus_code;
    NEW.is_suspended := OLD.is_suspended;
    NEW.suspension_reason := OLD.suspension_reason;
    NEW.muted_until := OLD.muted_until;
    NEW.trust_score := OLD.trust_score;
    NEW.verification_status := OLD.verification_status;
    NEW.is_campus_ambassador := OLD.is_campus_ambassador;
    NEW.is_bot := OLD.is_bot;
    NEW.email := OLD.email;
    RETURN NEW;
  END IF;

  SELECT LOWER(COALESCE(p.role::text, '')),
         NULLIF(p.campus_code, ''),
         COALESCE(p.is_suspended, false),
         p.deactivated_at
    INTO v_caller_role, v_caller_campus, v_caller_suspended, v_caller_deactivated
  FROM public.profiles p WHERE p.id = v_uid;

  v_scoped := v_caller_role IN ('admin', 'staff')
              AND NOT COALESCE(v_caller_suspended, false)
              AND v_caller_deactivated IS NULL
              AND public.admin_aal2_ok()
              AND v_caller_campus IS NOT NULL AND v_caller_campus <> 'GLOBAL'
              AND v_uid <> OLD.id AND OLD.campus_code = v_caller_campus;

  v_ambassador_transition := v_scoped AND (
    (OLD.role::text = 'student' AND COALESCE(OLD.is_campus_ambassador, false) = false
      AND NEW.role::text = 'admin' AND COALESCE(NEW.admin_role, '') = 'campus_admin'
      AND COALESCE(NEW.is_campus_ambassador, false) = true)
    OR
    (OLD.role::text = 'admin' AND COALESCE(OLD.admin_role, '') = 'campus_admin'
      AND COALESCE(OLD.is_campus_ambassador, false) = true
      AND NEW.role::text = 'student' AND NEW.admin_role IS NULL
      AND COALESCE(NEW.is_campus_ambassador, false) = false)
  );

  IF v_ambassador_transition THEN
    IF NOT public.has_role_permission('can_manage_roles') THEN
      RAISE EXCEPTION 'permission_denied: campus role management is disabled';
    END IF;
    NEW.campus_code := OLD.campus_code;
    NEW.is_suspended := OLD.is_suspended;
    NEW.suspension_reason := OLD.suspension_reason;
    NEW.muted_until := OLD.muted_until;
    NEW.trust_score := OLD.trust_score;
    NEW.is_bot := OLD.is_bot;
    NEW.email := OLD.email;
    RETURN NEW;
  END IF;

  IF v_scoped AND v_caller_role = 'admin' THEN
    IF OLD.role::text = 'admin' OR NEW.role::text = 'admin' OR NEW.admin_role IS DISTINCT FROM OLD.admin_role THEN
      NEW.role := OLD.role;
      NEW.admin_role := OLD.admin_role;
      NEW.campus_code := OLD.campus_code;
      NEW.is_suspended := OLD.is_suspended;
      NEW.suspension_reason := OLD.suspension_reason;
      NEW.muted_until := OLD.muted_until;
      NEW.trust_score := OLD.trust_score;
      NEW.verification_status := OLD.verification_status;
      NEW.is_campus_ambassador := OLD.is_campus_ambassador;
      NEW.is_bot := OLD.is_bot;
      NEW.email := OLD.email;
      RETURN NEW;
    END IF;

    IF NEW.role IS DISTINCT FROM OLD.role AND NOT public.has_role_permission('can_manage_roles') THEN
      NEW.role := OLD.role;
    END IF;
    NEW.is_campus_ambassador := OLD.is_campus_ambassador;
    NEW.campus_code := OLD.campus_code;
    NEW.is_bot := OLD.is_bot;
    NEW.email := OLD.email;
    RETURN NEW;
  END IF;

  IF v_scoped AND v_caller_role = 'staff' THEN
    IF OLD.role::text IN ('admin', 'staff') THEN
      NEW.role := OLD.role;
      NEW.admin_role := OLD.admin_role;
      NEW.campus_code := OLD.campus_code;
      NEW.is_suspended := OLD.is_suspended;
      NEW.suspension_reason := OLD.suspension_reason;
      NEW.muted_until := OLD.muted_until;
      NEW.trust_score := OLD.trust_score;
      NEW.verification_status := OLD.verification_status;
      NEW.is_campus_ambassador := OLD.is_campus_ambassador;
      NEW.is_bot := OLD.is_bot;
      NEW.email := OLD.email;
      RETURN NEW;
    END IF;
    NEW.role := OLD.role;
    NEW.admin_role := OLD.admin_role;
    NEW.campus_code := OLD.campus_code;
    NEW.trust_score := OLD.trust_score;
    NEW.is_campus_ambassador := OLD.is_campus_ambassador;
    NEW.is_bot := OLD.is_bot;
    NEW.email := OLD.email;
    RETURN NEW;
  END IF;

  NEW.role := OLD.role;
  NEW.admin_role := OLD.admin_role;
  NEW.verification_status := OLD.verification_status;
  NEW.is_suspended := OLD.is_suspended;
  NEW.suspension_reason := OLD.suspension_reason;
  NEW.muted_until := OLD.muted_until;
  NEW.trust_score := OLD.trust_score;
  NEW.campus_code := OLD.campus_code;
  NEW.is_campus_ambassador := OLD.is_campus_ambassador;
  NEW.is_bot := OLD.is_bot;
  NEW.email := OLD.email;
  RETURN NEW;
END;
$$;

-- ============================================================================================================
-- 3. set_campus_ambassador_status(): block suspended/deactivated/AAL1 callers
-- ============================================================================================================
CREATE OR REPLACE FUNCTION public.set_campus_ambassador_status(p_user_id uuid, p_is_ambassador boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_actor_campus text;
  v_actor_suspended boolean;
  v_actor_deactivated timestamptz;
  v_target public.profiles%ROWTYPE;
  v_super boolean;
BEGIN
  IF v_actor IS NULL AND auth.role() <> 'service_role' THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF p_user_id IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;
  IF v_actor = p_user_id THEN RAISE EXCEPTION 'conflict_of_interest: ambassadors cannot change their own appointment'; END IF;

  v_super := auth.role() = 'service_role' OR public.auth_is_super_admin();
  IF NOT v_super THEN
    SELECT LOWER(COALESCE(role::text, '')), NULLIF(campus_code, ''),
           COALESCE(is_suspended, false), deactivated_at
      INTO v_actor_role, v_actor_campus, v_actor_suspended, v_actor_deactivated
      FROM public.profiles WHERE id = v_actor;
    IF v_actor_role NOT IN ('admin', 'staff') THEN RAISE EXCEPTION 'admin_required'; END IF;
    IF v_actor_suspended OR v_actor_deactivated IS NOT NULL THEN
      RAISE EXCEPTION 'account_suspended: suspended accounts cannot manage roles';
    END IF;
    IF NOT public.admin_aal2_ok() THEN
      RAISE EXCEPTION 'mfa_required: two-factor authentication is required for this action';
    END IF;
    IF v_actor_campus IS NULL OR v_actor_campus = 'GLOBAL' THEN RAISE EXCEPTION 'campus_assignment_required'; END IF;
    IF NOT public.has_role_permission('can_manage_roles') THEN
      RAISE EXCEPTION 'permission_denied: campus role management is disabled';
    END IF;
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'user_not_found'; END IF;
  IF v_target.campus_code IS NULL OR v_target.campus_code = 'GLOBAL'
     OR NOT EXISTS (
       SELECT 1 FROM public.campuses c
        WHERE c.code = v_target.campus_code AND c.is_active = true
     ) THEN
    RAISE EXCEPTION 'invalid_target_campus: a Campus Ambassador must belong to an active campus';
  END IF;
  IF NOT v_super AND v_target.campus_code IS DISTINCT FROM v_actor_campus THEN
    RAISE EXCEPTION 'unauthorized_campus_scope: you can only manage ambassadors in your own campus';
  END IF;
  IF p_is_ambassador AND (v_target.role::text <> 'student' OR COALESCE(v_target.is_suspended, false)) THEN
    RAISE EXCEPTION 'invalid_target: only active student accounts can be appointed';
  END IF;
  IF p_is_ambassador AND (lioris_internal.is_minor_raw(p_user_id) OR COALESCE(v_target.is_bot, false)
                          OR v_target.deactivated_at IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_target: members under 18, bot and deactivated accounts cannot be appointed';
  END IF;
  IF NOT p_is_ambassador AND NOT (
    v_target.role::text = 'admin' AND v_target.admin_role = 'campus_admin' AND COALESCE(v_target.is_campus_ambassador, false)
  ) THEN
    RAISE EXCEPTION 'invalid_target: that account is not an active Campus Ambassador';
  END IF;

  IF p_is_ambassador THEN
    UPDATE public.profiles
       SET role = 'admin', admin_role = 'campus_admin', is_campus_ambassador = true,
           verification_status = 'verified', onboarding_complete = true, updated_at = now()
     WHERE id = p_user_id;
  ELSE
    UPDATE public.profiles
       SET role = 'student', admin_role = NULL, is_campus_ambassador = false, updated_at = now()
     WHERE id = p_user_id;
  END IF;

  INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
  VALUES (v_actor, 'campus_ambassador_updated', 'user', p_user_id,
          jsonb_build_object('summary', CASE WHEN p_is_ambassador THEN 'Campus Ambassador appointed with campus-admin authority' ELSE 'Campus Ambassador authority revoked' END,
                             'targetCampus', v_target.campus_code, 'campusAuthority', p_is_ambassador));
END;
$$;

REVOKE ALL ON FUNCTION public.set_campus_ambassador_status(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_campus_ambassador_status(uuid, boolean) TO authenticated, service_role;

-- ============================================================================================================
-- 4. post_comments.image_url column for real comment photo persistence
-- ============================================================================================================
ALTER TABLE public.post_comments
  ADD COLUMN IF NOT EXISTS image_url text;

-- ============================================================================================================
-- 5. can_read_resource_object(): authorize Study Pod files and Mentorship proposal documents
-- ============================================================================================================
CREATE OR REPLACE FUNCTION public.can_read_resource_object(p_name text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    split_part(p_name, '/', 1) = auth.uid()::text
    OR public.auth_is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.resources r
      WHERE public.resource_object_path(r.file_url) = p_name
        AND (
          public.can_admin_campus(r.campus_code)
          OR (public.resource_visible_to_me(r.uploader_id, r.campus_code, r.is_approved)
              AND public.has_role_permission('can_download_resources'))
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public.chat_messages cm
      JOIN public.chat_channel_members mem ON mem.channel_id = cm.channel_id
      WHERE mem.user_id = auth.uid()
        AND cm.media_url IS NOT NULL
        AND (cm.media_url = p_name
             OR right(split_part(cm.media_url, '?', 1), length(p_name) + 1) = '/' || p_name)
    )
    -- Study Pod shared files: readable by active members of that pod or campus admins of that pod's campus.
    OR EXISTS (
      SELECT 1
      FROM public.study_group_posts sgp
      JOIN public.study_groups sg ON sg.id = sgp.group_id
      WHERE sgp.file_path IS NOT NULL
        AND (sgp.file_path = p_name
             OR public.resource_object_path(sgp.file_path) = p_name)
        AND (
          public.can_admin_campus(sg.campus_code)
          OR EXISTS (
            SELECT 1 FROM public.study_group_members sgm
            WHERE sgm.group_id = sgp.group_id
              AND sgm.user_id = auth.uid()
              AND sgm.status = 'active'
          )
        )
    )
    -- Mentorship proposal / CV documents: readable by the student and assigned mentor.
    OR EXISTS (
      SELECT 1
      FROM public.mentorships ms
      WHERE ms.document_url IS NOT NULL
        AND (ms.student_id = auth.uid() OR ms.mentor_id = auth.uid())
        AND (ms.document_url = p_name
             OR public.resource_object_path(ms.document_url) = p_name
             OR right(split_part(ms.document_url, '?', 1), length(p_name) + 1) = '/' || p_name)
    )
  );
$$;
REVOKE ALL ON FUNCTION public.can_read_resource_object(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_resource_object(text) TO authenticated, service_role;

-- ============================================================================================================
-- 6. can_read_media_object(): remove blanket campus/GLOBAL bypass & enforce entity visibility
-- ============================================================================================================
CREATE OR REPLACE FUNCTION public.can_read_media_object(p_name text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid    uuid := auth.uid();
  v_owner  text;
  v_role   text;
BEGIN
  IF v_uid IS NULL THEN RETURN false; END IF;
  IF split_part(p_name, '/', 1) = v_uid::text THEN RETURN true; END IF;
  IF public.auth_is_super_admin() THEN RETURN true; END IF;

  v_owner := public.storage_owner_campus(p_name);
  IF v_owner IS NOT NULL AND public.can_admin_campus(v_owner) THEN
    RETURN true;
  END IF;

  v_role := public.auth_profile_role();

  -- Profile banners and avatars: respect suspension and limited-minor privacy
  IF EXISTS (
    SELECT 1 FROM public.profiles pr
    WHERE (
      public.media_ref_matches(pr.banner_url, p_name)
      OR public.media_ref_matches(pr.avatar_url, p_name)
    )
    AND NOT COALESCE(pr.is_suspended, false)
    AND (
      NOT lioris_internal.is_limited_minor_raw(pr.id)
      OR lioris_internal.is_minor_raw(v_uid)
      OR public.can_admin_campus(pr.campus_code)
    )
  ) THEN
    RETURN true;
  END IF;

  -- Posts media: published + audience_scope + campus wall
  IF EXISTS (
    SELECT 1 FROM public.posts p
    WHERE (
      p.author_id = v_uid
      OR v_role IN ('admin', 'staff')
      OR (
        COALESCE(p.status::text, 'published') = 'published'
        AND (p.audience_scope IS NULL OR p.audience_scope = 'global' OR p.audience_scope = v_role)
        AND (
          p.visibility_scope = 'global'
          OR p.campus_code IS NULL
          OR p.campus_code = 'GLOBAL'
          OR p.campus_code = public.auth_campus_access()
        )
      )
    )
    AND (
      public.media_ref_matches(p.image_url, p_name)
      OR public.media_ref_matches(p.video_url, p_name)
      OR EXISTS (
        SELECT 1 FROM unnest(COALESCE(p.image_urls, ARRAY[]::text[])) u
        WHERE public.media_ref_matches(u, p_name)
      )
    )
  ) THEN
    RETURN true;
  END IF;

  -- Post comments media: readable when the parent post is visible
  IF EXISTS (
    SELECT 1 FROM public.post_comments pc
    JOIN public.posts p ON p.id = pc.post_id
    WHERE pc.image_url IS NOT NULL
      AND public.media_ref_matches(pc.image_url, p_name)
      AND (
        p.author_id = v_uid
        OR pc.author_id = v_uid
        OR v_role IN ('admin', 'staff')
        OR (
          COALESCE(p.status::text, 'published') = 'published'
          AND (p.audience_scope IS NULL OR p.audience_scope = 'global' OR p.audience_scope = v_role)
          AND (
            p.visibility_scope = 'global'
            OR p.campus_code IS NULL
            OR p.campus_code = 'GLOBAL'
            OR p.campus_code = public.auth_campus_access()
          )
        )
      )
  ) THEN
    RETURN true;
  END IF;

  -- Events banner: exclude pending_approval for regular members
  IF EXISTS (
    SELECT 1 FROM public.events e
    WHERE public.media_ref_matches(e.banner_url, p_name)
      AND (
        e.creator_id = v_uid
        OR v_role IN ('admin', 'staff')
        OR (
          e.status IS DISTINCT FROM 'pending_approval'
          AND (
            e.visibility_scope = 'global'
            OR e.campus_code IS NULL
            OR e.campus_code = 'GLOBAL'
            OR e.campus_code = public.auth_campus_access()
          )
        )
      )
  ) THEN
    RETURN true;
  END IF;

  -- Marketplace listings: exclude admin-removed listings
  IF EXISTS (
    SELECT 1 FROM public.marketplace_listings m
    WHERE (
      m.seller_id = v_uid
      OR v_role IN ('admin', 'staff')
      OR (
        NOT COALESCE(m.is_removed, false)
        AND (
          m.campus_code IS NULL
          OR m.campus_code = 'GLOBAL'
          OR m.campus_code = public.auth_campus_access()
        )
      )
    )
    AND (
      public.media_ref_matches(m.image_url, p_name)
      OR public.media_ref_matches(m.image_path, p_name)
      OR EXISTS (
        SELECT 1 FROM unnest(COALESCE(m.image_paths, ARRAY[]::text[])) u
        WHERE public.media_ref_matches(u, p_name)
      )
    )
  ) THEN
    RETURN true;
  END IF;

  -- Giving campaigns: only approved campaigns for non-owners/non-admins
  IF EXISTS (
    SELECT 1 FROM public.giving_campaigns g
    WHERE public.media_ref_matches(g.cover_image_url, p_name)
      AND (
        g.creator_id = v_uid
        OR v_role IN ('admin', 'staff')
        OR g.review_status = 'approved'
      )
  ) THEN
    RETURN true;
  END IF;

  -- Chat messages in channels the viewer belongs to
  IF EXISTS (
    SELECT 1 FROM public.chat_messages cm
    JOIN public.chat_channel_members mem ON mem.channel_id = cm.channel_id
    WHERE mem.user_id = v_uid AND public.media_ref_matches(cm.media_url, p_name)
  ) THEN
    RETURN true;
  END IF;

  -- Unreferenced GLOBAL-member uploads (e.g. platform/shared assets) remain readable only when not
  -- attached to a restricted/unpublished/removed entity or a hidden limited minor.
  IF v_owner = 'GLOBAL'
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles pr
       WHERE (public.media_ref_matches(pr.banner_url, p_name) OR public.media_ref_matches(pr.avatar_url, p_name))
         AND (COALESCE(pr.is_suspended, false) OR (lioris_internal.is_limited_minor_raw(pr.id) AND NOT lioris_internal.is_minor_raw(v_uid)))
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.posts p
       WHERE (public.media_ref_matches(p.image_url, p_name) OR public.media_ref_matches(p.video_url, p_name)
              OR EXISTS (SELECT 1 FROM unnest(COALESCE(p.image_urls, ARRAY[]::text[])) u WHERE public.media_ref_matches(u, p_name)))
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.events e WHERE public.media_ref_matches(e.banner_url, p_name)
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.marketplace_listings m
       WHERE public.media_ref_matches(m.image_url, p_name) OR public.media_ref_matches(m.image_path, p_name)
          OR EXISTS (SELECT 1 FROM unnest(COALESCE(m.image_paths, ARRAY[]::text[])) u WHERE public.media_ref_matches(u, p_name))
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.giving_campaigns g WHERE public.media_ref_matches(g.cover_image_url, p_name)
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.chat_messages cm WHERE public.media_ref_matches(cm.media_url, p_name)
     ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.can_read_media_object(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_media_object(text) TO authenticated, service_role;

-- ============================================================================================================
-- 7. can_insert_notification(): block unsolicited adult <-> limited-minor peer notifications
-- ============================================================================================================
CREATE OR REPLACE FUNCTION public.can_insert_notification(p_recipient uuid, p_sender uuid, p_type text, p_url text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_my_campus text;
  v_rec_campus text;
  v_susp boolean;
BEGIN
  IF pg_trigger_depth() > 0 THEN RETURN true; END IF;
  IF v_uid IS NULL OR p_recipient IS NULL THEN RETURN false; END IF;
  IF p_sender IS NOT NULL AND p_sender <> v_uid THEN RETURN false; END IF;
  IF p_url IS NOT NULL AND NOT (p_url ~ '^/[A-Za-z0-9/_().?=&%#:~@+,-]*$' AND p_url !~ '^//' AND length(p_url) <= 300) THEN
    RETURN false;
  END IF;

  SELECT p.role::text, p.campus_code, COALESCE(p.is_suspended, false) INTO v_role, v_my_campus, v_susp
    FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND OR v_susp THEN RETURN false; END IF;
  SELECT p.campus_code INTO v_rec_campus FROM public.profiles p WHERE p.id = p_recipient;
  IF NOT FOUND THEN RETURN false; END IF;

  IF p_recipient = v_uid THEN RETURN true; END IF;
  IF public.users_have_block(v_uid, p_recipient) THEN RETURN false; END IF;

  IF public.auth_is_super_admin() THEN RETURN true; END IF;

  IF v_role IN ('admin', 'staff') AND v_my_campus IS NOT NULL AND v_my_campus <> 'GLOBAL'
     AND (v_rec_campus = v_my_campus OR v_rec_campus = 'GLOBAL') AND public.admin_aal2_ok() THEN
    RETURN true;
  END IF;

  -- Limited-minor protection: adults cannot send unsolicited peer notifications to limited minors (and vice versa).
  IF (lioris_internal.is_limited_minor_raw(p_recipient) AND NOT lioris_internal.is_minor_raw(v_uid))
     OR (lioris_internal.is_limited_minor_raw(v_uid) AND NOT lioris_internal.is_minor_raw(p_recipient)) THEN
    RETURN false;
  END IF;

  -- peer notifications
  IF p_type IS NULL OR p_type NOT IN ('message', 'system') THEN RETURN false; END IF;
  IF v_my_campus IS NOT DISTINCT FROM v_rec_campus OR v_my_campus = 'GLOBAL' OR v_rec_campus = 'GLOBAL' THEN RETURN true; END IF;
  RETURN EXISTS (SELECT 1 FROM public.chat_channel_members a JOIN public.chat_channel_members b ON a.channel_id = b.channel_id
                  WHERE a.user_id = v_uid AND b.user_id = p_recipient)
      OR EXISTS (SELECT 1 FROM public.connections c
                  WHERE (c.requester_id = v_uid AND c.recipient_id = p_recipient)
                     OR (c.requester_id = p_recipient AND c.recipient_id = v_uid));
END;
$$;

INSERT INTO public._manual_migration_log (version) VALUES ('20261230000000') ON CONFLICT (version) DO NOTHING;
COMMIT;

RESET lock_timeout;
RESET statement_timeout;
