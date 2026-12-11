-- Wissen (A6): Dokumente und Chunks für Frage-Antwort. Keine Spalte `mandant`: Trennung pro Instanz.
-- Die Extension `vector` legt ein Superuser an (sql/superuser.sql), der Migrator darf das nicht.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    RAISE EXCEPTION 'Extension vector fehlt: sql/superuser.sql als Superuser ausführen';
  END IF;
END $$;
-- Typ und Operatoren von vector liegen in public
GRANT USAGE ON SCHEMA public TO wissen;

CREATE TABLE dokument (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    titel      text        NOT NULL CHECK (length(titel) BETWEEN 1 AND 200),
    -- Nutzer-ID aus dem Kernel, kein Fremdschlüssel über Schemas
    besitzer   uuid        NOT NULL,
    freigabe   boolean     NOT NULL DEFAULT false,
    quelle     text        NOT NULL CHECK (quelle IN ('upload','text')),
    upload_id  uuid        UNIQUE,
    status     text        NOT NULL DEFAULT 'neu' CHECK (status IN ('neu','fertig','fehler')),
    erstellt   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dokument_besitzer ON dokument (besitzer);

CREATE TABLE chunk (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    dokument_id uuid        NOT NULL REFERENCES dokument (id) ON DELETE CASCADE,
    nr          integer     NOT NULL,
    text        text        NOT NULL,
    -- NULL, bis der Job das Embedding geschrieben hat
    embedding   public.vector(1024),
    tsv         tsvector    GENERATED ALWAYS AS (to_tsvector('german', text)) STORED,
    UNIQUE (dokument_id, nr)
);
CREATE INDEX chunk_embedding ON chunk USING hnsw (embedding public.vector_cosine_ops);
CREATE INDEX chunk_tsv ON chunk USING gin (tsv);

GRANT SELECT, INSERT, UPDATE, DELETE ON dokument, chunk TO wissen;
