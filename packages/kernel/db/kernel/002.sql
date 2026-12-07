-- kernel.outbox und kernel.sende_event(): Events landen in der Transaktion des Moduls, der Kernel verteilt sie nach dem Commit
CREATE TABLE kernel.outbox (
    id bigserial PRIMARY KEY,
    name text NOT NULL,
    daten jsonb NOT NULL,
    erstellt timestamptz NOT NULL DEFAULT now()
);
GRANT USAGE ON SCHEMA kernel TO mylib_kernel;
-- UPDATE nur, weil SELECT … FOR UPDATE SKIP LOCKED es verlangt.
GRANT SELECT, UPDATE, DELETE ON kernel.outbox TO mylib_kernel;

-- Ein Modul darf nur Events mit eigenem Präfix senden: session_user ist die Modul-Rolle (mail_eingang für mail-eingang.*).
-- EXECUTE bekommt jede Modul-Rolle vom Migrator (setUpModule), PUBLIC nicht.
CREATE FUNCTION kernel.sende_event(p_name text, p_daten jsonb) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF p_name !~ '^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$' THEN
        RAISE EXCEPTION 'Eventname ungültig: %', p_name USING ERRCODE = '22023';
    END IF;
    IF replace(split_part(p_name, '.', 1), '-', '_') <> session_user THEN
        RAISE EXCEPTION 'Rolle % darf Event % nicht senden', session_user, p_name USING ERRCODE = '42501';
    END IF;
    INSERT INTO kernel.outbox (name, daten) VALUES (p_name, p_daten);
    PERFORM pg_notify('kernel_outbox', '');
END
$$;
REVOKE ALL ON FUNCTION kernel.sende_event(text, jsonb) FROM PUBLIC;
