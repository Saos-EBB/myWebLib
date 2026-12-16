# @mylib/modul-inhalte

Seiten aus Blöcken. Handoff: `docs/kernel/module/inhalte.md`. Stand: Schritt 1 (Manifest, Tabelle, Block-Schemas, Speichern), Schritt 3 (Block-Renderer), Schritt 4 (Umwandlung aus client.json).

- Manifest: `src/index.ts` (`export default defineModul`). Schema/Rolle `inhalte`, Migrationen in `sql/`, Recht `inhalte.bearbeiten`, Event `inhalte.seite_geaendert { pfad, version, veroeffentlicht }`.
- Block = `{ typ: "inhalte.<name>", daten }`, das Format der Block-Registry (`packages/web/src/bloecke.tsx`, f02). Typen (`src/bloecke.ts`, ein zod-Schema je Typ für `daten`, alle `strict`): `inhalte.text`, `inhalte.bild`, `inhalte.galerie`, `inhalte.speisekarte`, `inhalte.buehne3d` (Schritte mit `hinweis`/`liste`/`fakten`), `inhalte.fakten`. Neuer Typ = neues Schema in `BLOCK_SCHEMAS` + Beispiel im Test. `bloeckeSchema(erlaubt)` lehnt unbekannte und vom Mandanten nicht erlaubte Typen mit Fehler am Feld `typ` ab, Datenfehler unter `daten.…`.
- Bilder: `src` nur Pfad unter `/` oder `https://…/`, ohne Anführungszeichen und `<>` (landet später im SSR-HTML).
- Config (`tenant.module.inhalte`): `startseite` (Standard `start`), `bloecke` (volle Typnamen, Standard alle).
- Routen: `PUT /api/inhalte/seiten/:pfad` (anlegen/ersetzen, Version +1, Event und Audit `seite_gespeichert` in derselben tx), `GET /api/inhalte/admin/seiten` und `…/:pfad` (auch Unveröffentlichtes). Alle mit `inhalte.bearbeiten`.
- Renderer (`ui/bloecke.tsx`, `ui.bloecke` im Manifest): ein `BlockDef` je Typ für die Block-Registry aus f02. Test prüft: für jeden Backend-Typ genau ein Renderer. CSS in `css/inhalte.css`, nur Tokens (Token-Lint läuft in `npm test`); die App bindet sie ein.
- UI wird mit `tsconfig.ui.json` (jsx, DOM) geprüft und nach `dist/ui` gebaut, Tests mit `react-dom/server`.
- 3D-Bühne: das Modul rendert nur Canvas (`data-szene`, `aria-label`) und Schritte (`data-schritt`). Die Szene ist Mandanten-Code und wird von der App angehängt; sie setzt `data-bereit` am Block, sonst ist der Canvas versteckt und nur der Text sichtbar.
- `seiteAusClient(client)` (`src/aus-client.ts`): S1/S2-`client.json` → Seiten-Daten für `PUT`. Story → 3D-Bühne (Szene = slug), `specs` → Fakten, `end` → Text. Kaufen/Optionen, Produkt, Fußzeile, Fotobühne, Abschnitte (Speisekarte/Galerie) kommen in `ausgelassen`. Geprüft an halde und werkraum.
- `pfad` ist ein Segment `^[a-z0-9][a-z0-9-]{0,79}$` (Router kennt keine mehrteiligen Parameter).
- Ports (für `studio`, Rechte prüft der Aufrufer): `bloecke_schema {}` → `{ typen: [{ typ, titel, schema }] }` (JSON-Schema je erlaubtem Typ aus `config.bloecke`), `bloecke_pruefen { bloecke }` → `{ ok: true } | { ok: false, fehler: [{ pfad, meldung }] }` (gleiche Prüfung und Pfade wie der PUT, `pruefeBloecke`), `seiten {}` → `[{ pfad, titel, veroeffentlicht, version }]`, `seite_lesen { pfad }` → Seite oder `null`.
- Hört `studio.freigegeben { art: "seite", pfad, version, titel, beschreibung, bloecke }`: prüft mit `bloeckeSchema(config.bloecke)`, Upsert mit `veroeffentlicht = true`, `inhalte.seite_geaendert`, Audit `seite_gespeichert` (`details.quelle: "studio"`). Idempotent: sind Titel, Beschreibung, Blöcke und `veroeffentlicht` schon gleich, passiert nichts (Vergleich in der DB). Ungültig: `log warn` und Audit `freigabe_abgelehnt` (Grund ohne Inhalt), kein throw, damit nichts wiederholt wird.
- Keine Personendaten (`daten: "keine"`), darum kein `export`/`loeschen`.
- Tests: `npm test -w module/inhalte`, gegen Postgres mit `KERNEL_TEST_PG` (nutzt `@mylib/kernel/dist/testdb`).

Noch nicht:
- Speisekarte ohne Filter (Kategorie/Allergen wie S1-Pizzeria), Hero mit Fotos als eigener Block: wenn ein Mandant es braucht.
- `nutzt: ["medien"]`: der Kernel lehnt unbekannte Namen in `nutzt` ab, kommt sobald `medien` gemergt ist.
- Schritt 2 (öffentlich lesen, SSR, Sitemap): der Kernel erlaubt Routen nur unter `/api/inhalte` und `/inhalte`; SSR auf `/<pfad>` und `/sitemap.xml` braucht eine Kernel-Entscheidung oder ein Caddy-Rewrite.
- Port `suchindex` (für `suche`, Vertrag in `module/suche/AGENTS.md`): liefert nur veröffentlichte Seiten als `{ refId: pfad, titel, text, pfad: "/<pfad>", sichtbarkeit: "oeffentlich", besitzer: null }`. `text` = Beschreibung + Lesetext der Blöcke (`src/suchtext.ts`, reine Funktion). Mit `id` eine Seite (sonst `[]`), ohne `id` seitenweise (200) mit `nach`/`weiter`. Keine Migration, kein neues Event.
