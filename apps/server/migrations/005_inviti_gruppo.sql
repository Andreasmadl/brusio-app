-- Inviti personali o di gruppo, e con quale invito è entrato ognuno (11/12/2026)
ALTER TABLE invites ADD COLUMN kind TEXT NOT NULL DEFAULT 'personale' CHECK (kind IN ('personale','gruppo'));
ALTER TABLE users ADD COLUMN invite_id TEXT REFERENCES invites(id) ON DELETE SET NULL;
