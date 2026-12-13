-- Volume di ogni suono (13/12/2026): 1 = come livellato al caricamento. Si applica in riproduzione, il file non si ritocca.
ALTER TABLE sounds ADD COLUMN volume REAL NOT NULL DEFAULT 1;
