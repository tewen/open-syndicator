-- Tracking tokens act as bearer tokens for unsubscribe: use fully random v4 UUIDs (122 random
-- bits) rather than time-ordered v7, which exposes the send time and has fewer random bits.
ALTER TABLE communication_recipients ALTER COLUMN tracking_token SET DEFAULT gen_random_uuid();
