-- Einmal als Superuser in einer leeren DB ausführen (Compose: docker-entrypoint-initdb.d, CI: psql).
--   psql -v ON_ERROR_STOP=1 -v migrator_pw=… -v kernel_pw=… -d <db> -f init.sql
-- Passwörter nur als psql-Variablen, nie per String-Bau im Shell-Skript.
-- Modul-Rollen heißen wie das Modul, darum eine Postgres-Instanz pro Kunde (wie heute in den Compose-Stacks).
CREATE ROLE mylib_migrator LOGIN CREATEROLE NOINHERIT PASSWORD :'migrator_pw';
CREATE ROLE mylib_kernel LOGIN NOINHERIT PASSWORD :'kernel_pw';
SELECT format('ALTER DATABASE %I OWNER TO mylib_migrator', current_database()) \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO mylib_kernel', current_database()) \gexec
REVOKE ALL ON SCHEMA public FROM PUBLIC;
-- Queue und Cron (pg-boss) gehören dem Kernel; Module kommen nur über den Kernel an Jobs (Handoff k04).
CREATE SCHEMA kernel_queue AUTHORIZATION mylib_kernel;
