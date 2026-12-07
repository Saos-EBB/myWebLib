-- Erinnerungen: je Termin Abstände vor dem Beginn, daraus fällige Zeitpunkte
ALTER TABLE termine ADD COLUMN erinnerungen jsonb NOT NULL DEFAULT '[]';

CREATE TABLE erinnerungen (
    termin_id uuid        NOT NULL REFERENCES termine (id) ON DELETE CASCADE,
    faellig   timestamptz NOT NULL,
    -- gesetzt im selben UPDATE, das das Event schreibt: so geht jede Erinnerung genau einmal raus
    gesendet  timestamptz,
    PRIMARY KEY (termin_id, faellig)
);
CREATE INDEX erinnerungen_offen ON erinnerungen (faellig) WHERE gesendet IS NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON erinnerungen TO kalender;
