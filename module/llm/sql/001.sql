-- Aufrufe ans Modell: nur Metadaten, nie Prompt oder Antwort (Handoff module/llm)
CREATE TABLE aufrufe (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    zeit        timestamptz NOT NULL DEFAULT now(),
    zweck       text        NOT NULL CHECK (zweck IN ('einstufen', 'erzeugen')),
    modell      text        NOT NULL,
    dauer_ms    integer     NOT NULL CHECK (dauer_ms >= 0),
    tokens_ein  integer,
    tokens_aus  integer,
    ok          boolean     NOT NULL
);
CREATE INDEX aufrufe_zeit ON aufrufe (zeit);

GRANT SELECT, INSERT, DELETE ON aufrufe TO llm;
