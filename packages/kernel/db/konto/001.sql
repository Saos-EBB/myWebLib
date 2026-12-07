-- Nutzer und Sitzungen (Kernel besitzt users, Handoff k05)
CREATE TABLE nutzer (
    id       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- getrimmt und klein geschrieben, sonst findet „Anna@X.at“ das Konto nicht
    email    text        NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
    name     text        NOT NULL DEFAULT '',
    -- scrypt$N$salt$hash; NULL = Konto ohne Passwort (z. B. nur Passkey)
    passwort text,
    erstellt timestamptz NOT NULL DEFAULT now()
);

-- Im Cookie steht der Token, hier nur sein SHA-256: wer die Tabelle liest, kann keine Sitzung übernehmen.
CREATE TABLE sitzungen (
    token_hash bytea       PRIMARY KEY CHECK (length(token_hash) = 32),
    nutzer_id  uuid        NOT NULL REFERENCES nutzer (id) ON DELETE CASCADE,
    erstellt   timestamptz NOT NULL DEFAULT now(),
    ablauf     timestamptz NOT NULL
);
CREATE INDEX sitzungen_nutzer ON sitzungen (nutzer_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON nutzer, sitzungen TO konto;
