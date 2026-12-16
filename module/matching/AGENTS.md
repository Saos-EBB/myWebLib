# @mylib/modul-matching

Entdecken/Swipen, Treffer bei gegenseitigem Like. Spec: `docs/kernel/module/matching.md`, Plan `docs/plan/status/N-matching.md`. Stand: `status: "live"`, `bedarf` gemessen (2026-12-16, `docs/plan/messung.md`).

- Manifest: `src/index.ts`. Schema/Rolle `matching`, `braucht: ["profil"]`, `nutzt: ["orte"]`, keine Rechte, keine Jobs, keine Secrets. Quelle: S4 `modules/core/matching` (Herkunft im Dateikommentar).
- Config (`tenant.module.matching`, strict): `deckGroesse` (1–50, Standard 6), `umkreisKm` (Standard 20, wirkt nur mit `orte`), `skipTage` (Standard 30). Die Standardwerte stammen aus S4, Saos ändert sie je Mandant.
- Tabellen (`sql/001.sql`, Konto-IDs ohne Fremdschlüssel): `kandidaten` (Snapshot aus `profil.geaendert`), `standort` (eigener Ort, `ort_id` ganzzahlig wie bei `orte`), `swipes`, `treffer` (`user_a < user_b`, ein Treffer je Paar), `sperren` (Kopie der Moderationssperre).
- Routen (alle `oeffentlich: true`, Sitzung wird im Handler geprüft, sonst 401): `GET /api/matching/deck`, `POST /api/matching/swipe { zielId, aktion: like|skip }`, `GET /api/matching/treffer`, `PUT /api/matching/ort { ortId | null }` (ohne `orte` 400).
- Deck: Kandidat = Profil bekannt, nicht ich, nicht `privat`, nicht gesperrt, kein Like von mir, kein Skip jünger als `skipTage`. Mit `orte` und eigenem Ort nur Kandidaten im Umkreis oder ohne Ort, sortiert nach Stufe, dann Aktualität. Entfernung nur als Stufe (`<5` … `>50`), sonst `null`.
- Deck-Cache: `Map` im Prozess (Pool 60, 300 s, höchstens 1000 Nutzer), jeder Abruf prüft die gecachten IDs gegen die DB. Swipe und `PUT ort` verwerfen den eigenen Eintrag. Mehrere Prozesse hätten je einen Cache; das stimmt, weil nachgeprüft wird.
- Treffer: Advisory-Lock auf das Paar, dann Gegen-Like prüfen, `INSERT … ON CONFLICT DO NOTHING`; nur bei neuer Zeile zwei Events `matching.treffer { trefferId, userId, mitId }` (ein Event je Person, weil `benachrichtigungen` je Event einen Empfänger kennt).
- Hört `konto.geloescht`, `moderation.gesperrt` (mit `bis`), `moderation.entsperrt`, `profil.geaendert`. Alle idempotent.
- `src/umkreis.ts` ist die einzige Stelle, die den Port `orte.im_umkreis({ punkt: { ortId }, km, max })` kennt. Schlägt der Port fehl, gilt das Deck ohne Umkreis (Warnung im Log, kein Fehler für den Nutzer).
- UI (`ui/seiten.tsx`, `css/matching.css`): `/matching` (Deck, Ortsfeld nur mit `orte` laut `/api/kernel/ui`), `/matching/treffer`. Nur Bausteine aus `@mylib/web`, `npm test` prüft per Token-Lint.
- Tests: `npm test -w module/matching` mit `KERNEL_TEST_PG`. `profil` und `orte` sind darin Fake-Module (kein Import zwischen Modulen).

Noch nicht: Swipe-Limit je Tag und Abo (Saos-Wert, braucht `zahlung`), Blockieren, Interessen-Score, Swipes zurücksetzen, Profil-Port (`profil.snapshot`), `bedarf`.
