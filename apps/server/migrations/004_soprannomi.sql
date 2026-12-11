-- Soprannomi personali (11/12/2026): owner vede target con questo nome; nessun altro lo vede.
CREATE TABLE nicknames (
  owner_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nickname  TEXT NOT NULL,
  PRIMARY KEY (owner_id, target_id)
);
