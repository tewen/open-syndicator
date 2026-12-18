-- Auth support (PLT-02).
-- TOTP replay protection: the last accepted time step may not be used again.
ALTER TABLE users ADD COLUMN totp_last_step bigint;
-- Pending TOTP secret during enrollment (encrypted); promoted to totp_secret_enc on first valid code.
ALTER TABLE users ADD COLUMN totp_pending_secret_enc bytea;
-- WebAuthn user handle (random, not the user id) per the WebAuthn privacy guidance.
ALTER TABLE users ADD COLUMN webauthn_user_handle bytea NOT NULL DEFAULT (uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()));
-- Session kinds: 'pending_mfa' sessions can only complete MFA; 'full' sessions can use the app.
ALTER TABLE sessions ADD COLUMN kind text NOT NULL DEFAULT 'full' CHECK (kind IN ('pending_mfa', 'full'));
ALTER TABLE sessions ADD COLUMN idle_timeout_seconds integer NOT NULL DEFAULT 1800;
