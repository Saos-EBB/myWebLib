-- Urteils-Cache fürs Einstufen: nur der SHA-256 aus Modell, Kategorien und Text, nie der Text selbst
CREATE TABLE urteile_cache (
    schluessel bytea       PRIMARY KEY CHECK (length(schluessel) = 32),
    label      text        NOT NULL,
    zeit       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX urteile_cache_zeit ON urteile_cache (zeit);

GRANT SELECT, INSERT, UPDATE, DELETE ON urteile_cache TO llm;
