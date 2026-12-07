# @mylib/modul-rechnungen

Modul `rechnungen` (Handoff `docs/kernel/module/rechnungen.md`). Stand: Schritt 3 (Manifest, Nummernkreis, unveränderliche Rechnungen, Erzeugen aus `bestellung.bezahlt`, PDF, Mail mit PDF).

**RECHTLICH OFFEN, VOR VERKAUF PRÜFEN:** Pflichtangaben auf der Rechnung (§ 11 UStG AT / § 14 UStG DE) und E-Rechnung sind nicht geklärt. Gebaut ist die Technik, nicht die rechtliche Freigabe.

- Config: `{ firma: { name, adresse, uid?, email? }, nummernPrefix: "RE-", stornoPrefix: "ST-", zahlungszielTage: 14, waehrung: "EUR" }`; ohne `firma` startet der Kernel nicht.
- `erstelleRechnung(ctx, { quelle, quelleId, userId|null, empfaenger: { name, adresse, email? }, positionen: [{ bezeichnung, menge, einzelBruttoCent, steuersatz }], datum? }, c?)` → `{ id, nummer, nettoCent, steuerCent, bruttoCent, neu }`. Nummer `RE-<jahr>-<00001>` aus `nummernkreise` (Zähler je Kreis und Jahr, `INSERT … ON CONFLICT DO UPDATE … RETURNING` in derselben tx: Rollback = keine Lücke, Zeilensperre = kein Doppel). Gleiche `quelle`+`quelleId` = dieselbe Rechnung (Advisory-Lock je Quelle). Steuer je Zeile aus Brutto: `round(brutto · satz / (100 + satz))`. Event `rechnungen.erstellt { rechnungId, nummer, quelle, quelleId, bruttoCent, waehrung }` in derselben tx.
- Hört `bestellung.bezahlt { bestellungId, userId|null, empfaenger, positionen, datum? }` (Vertrag hier festgelegt, `bestellung` ist noch nicht gebaut; Snapshot, Versand als eigene Position) → `erstelleRechnung` mit Quelle `bestellung`. Doppelt zugestellt = eine Rechnung. Kaputte Daten werfen (nach 5 Versuchen `kernel.tot`).
- `rechnungen` und `sperren` sind unveränderlich: Trigger werfen bei UPDATE/DELETE/TRUNCATE (auch für den Eigentümer), die Rolle hat nur SELECT/INSERT.
- PDF (`src/pdf.ts`, pdfkit 0.21.0, MIT, alle Abhängigkeiten MIT): A4, Helvetica (WinAnsi, Umlaute und € gehen), Firma, Empfänger, Nummer, Datum, Fälligkeit, Positionen, Netto/USt je Satz, Summen. Wird bei jedem Abruf aus der unveränderlichen Zeile erzeugt, nicht gespeichert. `GET /api/rechnungen/:id/pdf`: angemeldet; mit `rechnungen.lesen` jede, sonst nur die eigene (`user_id`), fremde/unbekannte 404.
- Mail `rechnung { rechnungId }`: nur mit `empfaenger.email`, eingereiht in der tx der Rechnung (Schlüssel `rechnung-<id>`). Text über `ctx.mail.layout` (Nummer, Betrag, Fälligkeit), PDF als Anhang `<nummer>.pdf`, erst beim Versand gebaut. Fehlt die Rechnung beim Versand → Fehler → Wiederholung, dann `tot`.
- `GET /api/rechnungen?limit&vor` (Recht `rechnungen.lesen`): neueste zuerst nach Nummer, `weiter` zum Blättern; gesperrte ohne Namen.
- DSGVO: `export` = Rechnungen mit Snapshot. `loeschen` löscht nichts, legt nur Sperren an (gesetzliche Aufbewahrung); wiederholbar.
- Noch nicht: Hörer `auftraege.abgeschlossen` (Modul `auftraege` fehlt, Vertrag offen), Storno, Lieferschein (Schritt 4), UI. Rechte `rechnungen.erstellen`/`.stornieren` haben noch keine Route.
- Tests: `npm test -w module/rechnungen`, Postgres-Teil mit `KERNEL_TEST_PG` (DB `modul_rechnungen_test`, Rollen `konto`, `dsgvo`, `rechnungen`, `bestellung`, `mylib_*`).
