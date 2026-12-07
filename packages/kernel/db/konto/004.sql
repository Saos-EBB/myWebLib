-- Passkeys (WebAuthn): öffentliche Schlüssel und einmalige Challenges
-- Zufällige WebAuthn-Nutzer-ID statt der Mail: sie liegt im Gerät des Nutzers. Gesetzt beim ersten Passkey.
ALTER TABLE nutzer ADD COLUMN webauthn_id bytea UNIQUE CHECK (length(webauthn_id) = 32);

CREATE TABLE passkeys (
    id         text        PRIMARY KEY,           -- credential.id (base64url)
    nutzer_id  uuid        NOT NULL REFERENCES nutzer (id) ON DELETE CASCADE,
    public_key bytea       NOT NULL,
    zaehler    bigint      NOT NULL DEFAULT 0,
    transports text[]      NOT NULL DEFAULT '{}',
    name       text        NOT NULL DEFAULT 'Passkey',
    erstellt   timestamptz NOT NULL DEFAULT now(),
    benutzt    timestamptz
);
CREATE INDEX passkeys_nutzer ON passkeys (nutzer_id);

-- Challenge gilt einmal, für einen Zweck, kurz. Registrieren: für den angemeldeten Nutzer.
CREATE TABLE webauthn_challenges (
    challenge text        PRIMARY KEY,
    zweck     text        NOT NULL CHECK (zweck IN ('registrieren', 'anmelden')),
    nutzer_id uuid        REFERENCES nutzer (id) ON DELETE CASCADE,
    ablauf    timestamptz NOT NULL
);

GRANT SELECT, INSERT, UPDATE, DELETE ON passkeys, webauthn_challenges TO konto;
