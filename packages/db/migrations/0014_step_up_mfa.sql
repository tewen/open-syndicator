-- Step-up with a second factor (TOTP or passkey), tracked separately from any step-up.
-- Money movement and bank changes need this; a password re-check alone sets only step_up_at.
ALTER TABLE sessions ADD COLUMN step_up_mfa_at timestamptz;
