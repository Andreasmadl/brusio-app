-- Gruppi di permessi e accesso con PIN (11/12/2026)
-- «grp» sostituisce «role» (che resta solo per compatibilità: admin/member)
ALTER TABLE users ADD COLUMN grp TEXT NOT NULL DEFAULT 'amici'
  CHECK (grp IN ('admin','moderatore','amici','ospiti','indesiderati'));
UPDATE users SET grp = 'admin' WHERE role = 'admin';

-- permessi cambiati dall'admin rispetto a quelli di partenza (valore JSON: true/false o numero)
CREATE TABLE group_permissions (
  grp   TEXT NOT NULL,
  perm  TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (grp, perm)
);

-- PIN (scrypt) per chi non vuole la passkey; blocco dopo troppi errori
ALTER TABLE users ADD COLUMN pin_hash TEXT;
ALTER TABLE users ADD COLUMN pin_failed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN pin_locked_until INTEGER;

-- gruppo in cui entra chi usa l'invito
ALTER TABLE invites ADD COLUMN grp TEXT NOT NULL DEFAULT 'amici'
  CHECK (grp IN ('moderatore','amici','ospiti','indesiderati'));
