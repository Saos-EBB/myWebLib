-- kernel.audit: append-only Protokoll für Admin-Eingriffe und sicherheitsrelevante Ereignisse (k07)
CREATE TABLE kernel.audit (
    id bigserial PRIMARY KEY,
    zeit timestamptz NOT NULL DEFAULT now(),
    -- Modul-Rolle, die geschrieben hat (session_user), nicht vom Aufrufer wählbar.
    modul text NOT NULL,
    -- Handelnder Nutzer aus der Transaktion des Moduls (kernel.current_user_id()), null bei System-Aktionen.
    akteur uuid,
    aktion text NOT NULL CHECK (aktion ~ '^[a-z][a-z0-9_]{0,62}$'),
    ziel text CHECK (length(ziel) <= 200),
    grund text CHECK (length(grund) <= 500),
    details jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_zeit ON kernel.audit (zeit DESC);
CREATE INDEX audit_ziel ON kernel.audit (ziel, zeit DESC);
CREATE INDEX audit_akteur ON kernel.audit (akteur, zeit DESC);

-- Append-only für alle Rollen, auch den Eigentümer: UPDATE, DELETE und TRUNCATE werfen.
CREATE FUNCTION kernel.audit_unveraenderlich() RETURNS trigger
    LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'kernel.audit ist append-only (% verboten)', TG_OP USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER audit_kein_update_delete BEFORE UPDATE OR DELETE ON kernel.audit
    FOR EACH ROW EXECUTE FUNCTION kernel.audit_unveraenderlich();
CREATE TRIGGER audit_kein_truncate BEFORE TRUNCATE ON kernel.audit
    FOR EACH STATEMENT EXECUTE FUNCTION kernel.audit_unveraenderlich();

-- Module schreiben nur über diese Funktion: modul und akteur setzt sie selbst.
-- EXECUTE bekommt jede Modul-Rolle vom Migrator (setUpModule), PUBLIC nicht.
CREATE FUNCTION kernel.audit_log(p_aktion text, p_ziel text, p_grund text, p_details jsonb) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    INSERT INTO kernel.audit (modul, akteur, aktion, ziel, grund, details)
    VALUES (session_user, nullif(current_setting('app.user_id', true), '')::uuid, p_aktion, p_ziel, p_grund,
            coalesce(p_details, '{}'::jsonb));
END
$$;
REVOKE ALL ON FUNCTION kernel.audit_log(text, text, text, jsonb) FROM PUBLIC;
-- Lesen nur der Kernel (Admin-Ansicht, k07 Schritt 2).
GRANT SELECT ON kernel.audit TO mylib_kernel;
