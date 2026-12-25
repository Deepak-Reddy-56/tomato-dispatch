-- Require a fresh login on upgrade; pre-existing JWTs expire within five minutes.
DELETE FROM account_sessions;
ALTER TABLE account_credentials
    ADD COLUMN age_confirmed_at timestamptz,
    ADD COLUMN age_policy_version text,
    ADD COLUMN mfa_generation integer NOT NULL DEFAULT 0;
ALTER TABLE account_credentials ADD CHECK (
    (age_confirmed_at IS NULL) = (age_policy_version IS NULL)
);
ALTER TABLE account_sessions ADD COLUMN session_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;
CREATE TABLE account_refresh_history (
    token_hash text PRIMARY KEY,
    session_id uuid NOT NULL REFERENCES account_sessions(session_id) ON DELETE CASCADE
);
CREATE TABLE account_passkeys (
    credential_id text PRIMARY KEY,
    actor_id uuid NOT NULL UNIQUE REFERENCES account_credentials(actor_id) ON DELETE CASCADE,
    public_key bytea NOT NULL,
    counter bigint NOT NULL CHECK (counter >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE account_enrollment (
    actor_id uuid PRIMARY KEY REFERENCES account_credentials(actor_id) ON DELETE CASCADE,
    token_hash text NOT NULL,
    expires_at timestamptz NOT NULL
);
