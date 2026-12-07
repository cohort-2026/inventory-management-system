-- F15-B: invitation-only onboarding database foundation.
-- Target: Supabase PostgreSQL public schema verified 2026-12-07.
-- Run ONCE in Supabase SQL Editor; application deployment is separate.
-- Additive only: existing users, credentials, sessions and F12 records are untouched.
BEGIN;

CREATE TABLE public.user_invitations (
    invitation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email varchar(320) NOT NULL,
    role_id uuid NOT NULL REFERENCES public.roles(role_id) ON DELETE RESTRICT,
    home_location_id uuid REFERENCES public.locations(location_id) ON DELETE RESTRICT,
    token_hash bytea NOT NULL UNIQUE,
    issued_by uuid NOT NULL REFERENCES public.users(user_id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    accepted_at timestamptz,
    accepted_user_id uuid UNIQUE REFERENCES public.users(user_id) ON DELETE RESTRICT,
    revoked_at timestamptz,
    revoked_by uuid REFERENCES public.users(user_id) ON DELETE RESTRICT,
    revoke_reason text,
    resend_count integer NOT NULL DEFAULT 0,
    delivery_status varchar(16) NOT NULL DEFAULT 'PENDING',
    send_attempt_count integer NOT NULL DEFAULT 0,
    last_send_attempt_at timestamptz,
    sent_at timestamptz,
    last_delivery_error text,
    CONSTRAINT f15_inv_email_valid CHECK (
        email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 320
        AND position('@' IN email) > 1
    ),
    CONSTRAINT f15_inv_token_digest_length CHECK (octet_length(token_hash) = 32),
    CONSTRAINT f15_inv_expiry CHECK (expires_at > created_at),
    CONSTRAINT f15_inv_accepted_consistency CHECK (
        (accepted_at IS NULL) = (accepted_user_id IS NULL)
        AND (accepted_at IS NULL OR accepted_at >= created_at)
    ),
    CONSTRAINT f15_inv_revocation_consistency CHECK (
        (revoked_at IS NULL) = (revoked_by IS NULL)
        AND (revoked_at IS NULL OR revoked_at >= created_at)
    ),
    CONSTRAINT f15_inv_no_accept_after_revoke CHECK (
        NOT (accepted_at IS NOT NULL AND revoked_at IS NOT NULL)
    ),
    CONSTRAINT f15_inv_resend_nonnegative CHECK (resend_count >= 0),
    CONSTRAINT f15_inv_attempts_nonnegative CHECK (send_attempt_count >= 0),
    CONSTRAINT f15_inv_delivery_status CHECK (
        delivery_status IN ('PENDING', 'SENDING', 'SENT', 'FAILED')
    ),
    CONSTRAINT f15_inv_sent_at_consistency CHECK (
        delivery_status <> 'SENT' OR sent_at IS NOT NULL
    ),
    CONSTRAINT f15_inv_revoke_reason_nonempty CHECK (
        revoke_reason IS NULL OR length(btrim(revoke_reason)) > 0
    )
);

-- A user can have expired/revoked invitation history; app layer serializes issuance
-- per normalized email and rejects other currently valid invitations.
-- Do not use a partial unique index with now() in its predicate (not immutable).
CREATE INDEX f15_inv_email_state_idx
    ON public.user_invitations (email, created_at DESC)
    WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX f15_inv_expiry_idx
    ON public.user_invitations (expires_at)
    WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX f15_inv_role_idx ON public.user_invitations (role_id);
CREATE INDEX f15_inv_location_idx ON public.user_invitations (home_location_id)
    WHERE home_location_id IS NOT NULL;
CREATE INDEX f15_inv_issuer_idx ON public.user_invitations (issued_by, created_at DESC);

CREATE TRIGGER f15_user_invitations_updated_at
BEFORE UPDATE ON public.user_invitations
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.user_access_events (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type varchar(40) NOT NULL,
    actor_user_id uuid REFERENCES public.users(user_id) ON DELETE RESTRICT,
    target_user_id uuid REFERENCES public.users(user_id) ON DELETE RESTRICT,
    invitation_id uuid REFERENCES public.user_invitations(invitation_id) ON DELETE RESTRICT,
    detail text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT f15_event_known_type CHECK (event_type IN (
        'INVITATION_ISSUED', 'INVITATION_RESENT', 'INVITATION_REVOKED',
        'INVITATION_ACCEPTED', 'INVITATION_DELIVERY_FAILED',
        'USER_DEACTIVATED', 'USER_REACTIVATED'
    )),
    CONSTRAINT f15_event_subject CHECK (
        invitation_id IS NOT NULL OR target_user_id IS NOT NULL
    ),
    CONSTRAINT f15_event_detail_nonempty CHECK (
        detail IS NULL OR length(btrim(detail)) > 0
    )
);
CREATE INDEX f15_access_events_created_idx ON public.user_access_events (created_at DESC);
CREATE INDEX f15_access_events_target_idx ON public.user_access_events (target_user_id, created_at DESC)
    WHERE target_user_id IS NOT NULL;
CREATE INDEX f15_access_events_inv_idx ON public.user_access_events (invitation_id, created_at DESC)
    WHERE invitation_id IS NOT NULL;

-- Existing app uses server-side direct PostgreSQL access. No anonymous client
-- access is granted; no policies mean Supabase anon/authenticated cannot read.
ALTER TABLE public.user_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_access_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_invitations, public.user_access_events FROM PUBLIC, anon, authenticated;

COMMIT;
