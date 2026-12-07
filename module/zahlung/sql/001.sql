-- Zahlungen mit Anbieter fake (zahlung Schritt 1)
CREATE TABLE zahlungen (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Kennung des Aufrufers (z. B. Bestellnummer). Personenbezug liegt beim Aufrufer, nicht hier.
    referenz    text        NOT NULL CHECK (length(referenz) BETWEEN 1 AND 200),
    betrag_cent integer     NOT NULL CHECK (betrag_cent > 0),
    waehrung    char(3)     NOT NULL CHECK (waehrung ~ '^[A-Z]{3}$'),
    anbieter    text        NOT NULL CHECK (anbieter IN ('fake', 'stripe')),
    status      text        NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'bezahlt', 'fehlgeschlagen')),
    erstellt    timestamptz NOT NULL DEFAULT now(),
    geaendert   timestamptz NOT NULL DEFAULT now()
);
-- Höchstens eine offene oder bezahlte Zahlung je Referenz: doppeltes Starten liefert dieselbe, nach Fehlschlag geht eine neue.
CREATE UNIQUE INDEX zahlungen_referenz_aktiv ON zahlungen (referenz) WHERE status IN ('offen', 'bezahlt');

GRANT SELECT, INSERT, UPDATE ON zahlungen TO zahlung;
