-- Nome e immagine del gruppo (es. «Mangal Brothers») e immagine per ogni canale (11/12/2026).
-- Le immagini sono WebP 256×256 in data/avatars/<sha256>.webp, come le foto profilo.
CREATE TABLE app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);
ALTER TABLE channels ADD COLUMN icon TEXT;
