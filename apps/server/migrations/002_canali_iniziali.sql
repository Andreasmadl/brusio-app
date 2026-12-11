-- Canali di partenza (si possono rinominare/aggiungere dal pannello admin, fase 4)
INSERT INTO channels (id, name, position, created_at) VALUES
  ('generale', 'Generale', 1, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('partita1', 'Partita 1', 2, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('partita2', 'Partita 2', 3, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('afk', 'AFK', 4, CAST(strftime('%s','now') AS INTEGER) * 1000);
