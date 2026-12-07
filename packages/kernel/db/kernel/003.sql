-- kernel.mail_outbox und kernel.mail_einreihen(): Mails landen in der Transaktion des Moduls, gleicher Schlüssel = einmal (k10)
CREATE TABLE kernel.mail_outbox (
    id bigserial PRIMARY KEY,
    modul text NOT NULL,
    schluessel text NOT NULL,
    vorlage text NOT NULL,
    an text NOT NULL,
    daten jsonb NOT NULL,
    status text NOT NULL DEFAULT 'wartet' CHECK (status IN ('wartet', 'gesendet', 'tot')),
    versuche int NOT NULL DEFAULT 0,
    naechster timestamptz NOT NULL DEFAULT now(),
    fehler text,
    erstellt timestamptz NOT NULL DEFAULT now(),
    gesendet timestamptz,
    UNIQUE (modul, schluessel)
);
CREATE INDEX mail_outbox_wartet ON kernel.mail_outbox (naechster) WHERE status = 'wartet';
-- UPDATE: Status setzen; SELECT … FOR UPDATE SKIP LOCKED. DELETE: Aufräumen alter, gesendeter Zeilen.
GRANT SELECT, UPDATE, DELETE ON kernel.mail_outbox TO mylib_kernel;

-- Modul = session_user (Rolle mail_eingang → Modul mail-eingang). Liefert false, wenn der Schlüssel schon da ist.
-- EXECUTE bekommt jede Modul-Rolle vom Migrator (setUpModule), PUBLIC nicht.
CREATE FUNCTION kernel.mail_einreihen(p_schluessel text, p_vorlage text, p_an text, p_daten jsonb) RETURNS boolean
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    n int;
BEGIN
    IF p_schluessel = '' OR length(p_schluessel) > 200 THEN
        RAISE EXCEPTION 'Schlüssel ungültig' USING ERRCODE = '22023';
    END IF;
    INSERT INTO kernel.mail_outbox (modul, schluessel, vorlage, an, daten)
        VALUES (replace(session_user, '_', '-'), p_schluessel, p_vorlage, p_an, p_daten)
        ON CONFLICT (modul, schluessel) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN PERFORM pg_notify('kernel_mail', ''); END IF;
    RETURN n > 0;
END
$$;
REVOKE ALL ON FUNCTION kernel.mail_einreihen(text, text, text, jsonb) FROM PUBLIC;
