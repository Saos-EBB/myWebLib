# AGENTS.md (module/guthaben)

Modul `guthaben` (Handoff `docs/kernel/module/guthaben.md`). Stand: Schritt 1 (Ledger, buchen/abbuchen, Stand, Admin-Buchung, export/loeschen). Echtes Geld.

- Config: `{ einheit: "Coins", centJeEinheit: 1 }` (Kurs erst für den Kauf in Schritt 2).
- Tabellen (Schema `guthaben`): `buchungen` (unveränderlich per Trigger, `referenz` UNIQUE, `betrag` ≠ 0 in Einheiten, `stand` nach der Buchung), `konten` (aktueller Stand, CHECK ≥ 0, nicht löschbar), `sperren` (Art. 17).
- `buche(ctx, { userId, betrag, art: gutschrift|abbuchung|kauf|korrektur, referenz, grund? }, c?)` → `{ buchungId, betrag, stand, neu }`. Sperren immer Referenz → Person (Advisory-Locks in der tx), darum keine Verklemmung und kein verlorener Stand. Gleiche Referenz = vorhandene Buchung (`neu: false`); gleiche Referenz mit anderer Person/anderem Betrag → `GuthabenFehler("referenz_belegt")`. Stand würde negativ → `GuthabenFehler("nicht_genug")`, nichts geschrieben. Event `guthaben.gebucht { buchungId, userId, betrag, stand, art, referenz }` in derselben tx.
- `abbuchen(ctx, userId, betrag > 0, referenz, c?)`, `stand(ctx, userId, c?)`. `abbuchen` wird zum Port `guthaben.abbuchen`, sobald Ports entschieden sind (bis dahin für andere Module nicht erreichbar).
- Routen: `GET /api/guthaben` (angemeldet: eigener Stand, Einheit, letzte 50 Buchungen), `POST /api/guthaben/buchung { userId, betrag, grund, schluessel? }` (Recht `guthaben.buchen`; Referenz `admin-<schluessel>`, ohne Schlüssel jede Anfrage eine Buchung; Audit `gebucht`; zu viel → 400).
- DSGVO: `export` = Stand + alle Buchungen; `loeschen` sperrt nur (gesetzlich), wiederholbar.
- Tests: `module/guthaben` mit `KERNEL_TEST_PG`. 50 parallele Abbuchungen auf Stand 20 → genau 20 gelingen.
- Noch nicht: Kauf (`POST /api/guthaben/kaufen`, Hörer `zahlung.eingegangen`) in Schritt 2, braucht den Port `zahlung.starten` (Ports offen). Auszahlung des Rests bei Kontolöschung offen. UI.
