# @mylib/modul-inhalte

Seiten aus Blöcken. Handoff: `docs/kernel/module/inhalte.md`. Stand: Schritt 1 (Manifest, Tabelle, Block-Schemas, Speichern).

- Manifest: `src/index.ts` (`export default defineModul`). Schema/Rolle `inhalte`, Migrationen in `sql/`, Recht `inhalte.bearbeiten`, Event `inhalte.seite_geaendert { pfad, version, veroeffentlicht }`.
- Block = `{ typ: "inhalte.<name>", daten }`, das Format der Block-Registry (`packages/web/src/bloecke.tsx`, f02). Typen (`src/bloecke.ts`, ein zod-Schema je Typ für `daten`, alle `strict`): `inhalte.text`, `inhalte.bild`, `inhalte.galerie`, `inhalte.speisekarte`, `inhalte.buehne3d`. Neuer Typ = neues Schema in `BLOCK_SCHEMAS` + Beispiel im Test. `bloeckeSchema(erlaubt)` lehnt unbekannte und vom Mandanten nicht erlaubte Typen mit Fehler am Feld `typ` ab, Datenfehler unter `daten.…`.
- Bilder: `src` nur Pfad unter `/` oder `https://…/`, ohne Anführungszeichen und `<>` (landet später im SSR-HTML).
- Config (`tenant.module.inhalte`): `startseite` (Standard `start`), `bloecke` (volle Typnamen, Standard alle).
- Routen: `PUT /api/inhalte/seiten/:pfad` (anlegen/ersetzen, Version +1, Event in derselben tx), `GET /api/inhalte/admin/seiten` und `…/:pfad` (auch Unveröffentlichtes). Alle mit `inhalte.bearbeiten`.
- `pfad` ist ein Segment `^[a-z0-9][a-z0-9-]{0,79}$` (Router kennt keine mehrteiligen Parameter).
- Keine Personendaten (`daten: "keine"`), darum kein `export`/`loeschen`.
- Tests: `npm test -w module/inhalte`, gegen Postgres mit `KERNEL_TEST_PG` (nutzt `@mylib/kernel/dist/testdb`).

Noch nicht:
- `nutzt: ["medien"]`: der Kernel lehnt unbekannte Namen in `nutzt` ab, kommt sobald `medien` gemergt ist.
- `hoert: studio.freigegeben`: studio ist Welle 2 und nicht bestätigt.
- `ctx.audit` (k07) für Änderungen: eigener PR nach k07.
- Schritt 2 (öffentlich lesen, SSR, Sitemap): der Kernel erlaubt Routen nur unter `/api/inhalte` und `/inhalte`; SSR auf `/<pfad>` und `/sitemap.xml` braucht eine Kernel-Entscheidung oder ein Caddy-Rewrite.
