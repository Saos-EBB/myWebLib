-- kernel.current_user_id() liest den User der laufenden Transaktion
-- EXECUTE bleibt bei PUBLIC: liest nur app.user_id, das ModuleDb.tx() selbst per SET LOCAL setzt.
CREATE FUNCTION kernel.current_user_id() RETURNS uuid
    LANGUAGE sql
    STABLE
AS $$
    SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;
