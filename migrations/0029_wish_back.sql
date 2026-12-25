-- 0029: wish-back. A recipient can answer a delivered note with a short
-- wish that carries their name (unlike an anonymous reply). One wish per
-- note, ever; a wish the AI rejects is refunded so it can be retried.
ALTER TABLE notes ADD COLUMN wish_back_at TEXT;
