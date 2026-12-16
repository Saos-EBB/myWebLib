-- Läuft NICHT über den Migrator, sondern einmalig als Superuser (nach db/init.sql). PostGIS ist nicht „trusted“.
-- Im Schema public: das Modul bekommt in 001.sql USAGE darauf.
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA public;
