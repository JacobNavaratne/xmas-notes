-- 0027: anonymous reply-back. A reply is a normal note routed through the
-- same review pipeline, with reply_to pointing at the delivered note it
-- answers. Replies are always anonymous in both directions, and the reply's
-- delivery DM says "in reply to a note you sent" instead of naming anyone.
ALTER TABLE notes ADD COLUMN reply_to INTEGER;
