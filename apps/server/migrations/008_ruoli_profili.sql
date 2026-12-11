-- Permessi in stile Discord (12/12/2026): ruoli con colore, ordine e permessi; più ruoli per persona;
-- eccezioni per canale (ruolo o persona: consenti/nega). I gruppi vecchi (users.grp) diventano ruoli
-- al primo avvio (perms.ts → seedRoles), poi users.grp non si usa più.
CREATE TABLE roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  position INTEGER NOT NULL,
  hoist INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  perms TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);
CREATE TABLE channel_overrides (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('role', 'user')),
  target_id TEXT NOT NULL,
  allow TEXT NOT NULL DEFAULT '[]',
  deny TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (channel_id, kind, target_id)
);
ALTER TABLE channels ADD COLUMN user_limit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channels ADD COLUMN status TEXT;
ALTER TABLE invites ADD COLUMN role_id TEXT;
-- profilo e stato
ALTER TABLE users ADD COLUMN bio TEXT;
ALTER TABLE users ADD COLUMN pronouns TEXT;
ALTER TABLE users ADD COLUMN banner_color TEXT;
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'idle', 'dnd', 'invisible'));
ALTER TABLE users ADD COLUMN custom_status TEXT;
ALTER TABLE users ADD COLUMN custom_emoji TEXT;
