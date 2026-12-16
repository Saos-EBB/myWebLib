# Modul `bestellung`

Gruppe: Verkaufen · Bauwelle 3 · Beleg: Nachr. 41 (#4, #6): „Rabatt geht in bestellung auf“

Warenkorb, Checkout (Gast und Konto), Rabattcodes, Bestellstatus, Versand.

## Abhängigkeiten

- braucht: `katalog`, `zahlung`
- nutzt, wenn aktiv: –
- wird gebraucht von: `reklamation`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`, `ctx.jobs`, `ctx.mail`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'bestellung',
  version: '0.1.0',
  zweck: 'Warenkorb, Checkout (Gast und Konto), Rabattcodes, Bestellstatus, Versand.',
  braucht: ['katalog', 'zahlung'],
  nutzt: [],
  config: z.object({ /* Gast-Checkout an/aus, Versandarten, Verfallszeit */ }),
  rechte: ['bestellung.verwalten', 'bestellung.rabatte'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['bestellung.aufgegeben', 'bestellung.bezahlt', 'bestellung.versendet', 'bestellung.storniert'], hoert: ['zahlung.eingegangen', 'zahlung.erstattet'] },
  daten: [
    { tabelle: 'bestellungen', personenbezug: 'name, email, telefon, liefer-/rechnungsadresse', zweck: 'Vertragserfüllung', aufbewahrung: 'gesetzlich (Frist im PR mit Quelle belegen)' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  jobs: './jobs.ts', // unbezahlte Bestellungen verfallen lassen; Nachfass-Mail (einmalig)
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- POST /api/bestellung/checkout (öffentlich)
- GET /api/bestellung/:token (Gast-Link)
- GET /api/bestellung (bestellung.verwalten)
- POST /api/bestellung/:id/versendet

**Tabellen** (Schema `bestellung`)
- bestellungen
- positionen (Snapshot: Name, Preis, Steuer)
- rabattcodes

**UI:** Warenkorb, Checkout, Bestellstatus, Admin: Bestellungen, Rabatte

**Config (zod):** Gast-Checkout an/aus, Versandarten, Verfallszeit

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| bestellungen | name, email, telefon, liefer-/rechnungsadresse | Vertragserfüllung | gesetzlich (Frist im PR mit Quelle belegen) |

## Events

Sendet:
- `bestellung.aufgegeben` → `katalog`
- `bestellung.bezahlt` → `rechnungen`
- `bestellung.versendet` → noch kein Hörer
- `bestellung.storniert` → noch kein Hörer

Hört:
- `zahlung.eingegangen` ← `zahlung`
- `zahlung.erstattet` ← `zahlung`

## Jobs und Secrets

- Jobs: unbezahlte Bestellungen verfallen lassen; Nachfass-Mail (einmalig)
- Secrets: –

## Quelle heute

- `skeletons/s3-shop/backend/src/modules/core/shop/shop-checkout.service.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-orders.service.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-orders-admin.service.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-discount.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-fulfillment.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-order-token.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-risk.ts`
- `skeletons/s3-shop/backend/src/modules/core/shop/shop-follow-up.service.ts`
- `skeletons/s2-product/api/src/shop.service.ts (Gast-Kasse)`

Snippets aus Reusable:
- [`idempotency-keys-fuer-zahlungsaufrufe`](https://github.com/Saos-EBB/Reusable/tree/main/backend/zahlung/idempotency-keys-fuer-zahlungsaufrufe)
- [`sql-guarded-statusuebergang`](https://github.com/Saos-EBB/Reusable/tree/main/db/sperren-nebenlaeufigkeit/sql-guarded-statusuebergang)
- [`cent-verteilung-groesster-rest`](https://github.com/Saos-EBB/Reusable/tree/main/algorithmen/zahlen-statistik/cent-verteilung-groesster-rest)
- [`snapshot-statt-fremdschluessel`](https://github.com/Saos-EBB/Reusable/tree/main/architektur/entscheidungen/snapshot-statt-fremdschluessel)
- [`nachfass-cron-ohne-doppelte-aktionen`](https://github.com/Saos-EBB/Reusable/tree/main/backend/queues-jobs/nachfass-cron-ohne-doppelte-aktionen)

## PR-Schritte

1. Manifest + Tabellen + Statusautomat
2. Checkout mit Preis über Port aus katalog, Zahlung über Port aus zahlung
3. Rabattcodes
4. Admin + Versand + Nachfass-Job
5. S2-Gastkasse und S3-Checkout ersetzen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Doppelter Checkout mit gleichem Idempotency-Key = eine Bestellung
- Statuswechsel nur entlang der Übergangstabelle
- Rabatt-Rundung verteilt Cent ohne Verlust

## Wie gebaut

Weicht von der Skizze oben ab oder ergänzt sie (Details: `module/bestellung/AGENTS.md`):

- Zusätzliches Secret `BESTELLUNG_LINK_SCHLUESSEL` (HMAC für den Bestell-Link, signiert und ablaufend, ohne Token in der DB). Der Link ist eine mehrfach nutzbare Ansicht, kein Einmal-Token.
- Routen: statt `GET /api/bestellung/:token` ein `POST /api/bestellung/ansehen { token }` (der Kernel schreibt den Pfad bei Fehlern ins Log). Dazu `POST /vorschau`, `POST /bezahlen`, `GET /admin/:id` und die Rabatt-Verwaltung `GET|POST /rabatte`, `PUT /rabatte/:id`.
- `bestellung.aufgegeben` wird beim Zahlungseingang gesendet, nicht beim Checkout (`katalog` bucht den Bestand und bucht bei `storniert` nicht zurück). Zwischen Checkout und Zahlung gibt es keine Reservierung.
- Port `zahlung.starten` kommt aus `zahlung` (Vorschritt, Eingabe mit `waehrung`). `bestellung` bietet den Port `kauf_pruefen` an (nachgetragen mit N-bewertungen, Vertrag in [verbindungen.md](../verbindungen.md)).
- Zusätzliche Tabellen `uebergaenge` (Statusautomat in der DB) und `erstattungen`; Status `verfallen` und `erstattet` zusätzlich zu den Event-Namen.
- Nicht gebaut: S3-Risikoprüfung (`shop-risk`) und Reservierung mit späterer Annahme, Kontosperre und Fälle (`reklamation`), Status „zugestellt“, Admin-Storno mit Erstattung (läuft über `POST /api/zahlung/:id/erstatten`), „Meine Bestellungen“, serverseitiger Warenkorb, Pfand, Lieferländer, Gratisbestellungen (Gesamt 0), Altcha, Löschjob nach der Aufbewahrungsfrist, PR-Schritt 5 (Ersatz der S2-Gastkasse und des S3-Checkouts gehört zu U-s2/U-s3).

## Offen

- Aufbewahrungsfrist mit Rechtsquelle belegen

## Ergänzung U-s2: Pfand, Lieferländer, Inhaber-Mail, Blöcke

- **Pfand:** Der Katalog liefert je Position `pfandCent` (je Stück, `null` = keins). `positionen.pfand_cent` und `bestellungen.pfand_cent` halten den Snapshot. Gesamt = Warenwert − Rabatt + Pfand + Versand, der Rabatt gilt nie auf Pfand (wie beim Versand). `vorschau`, `ansehen`, Admin, Mails und Kasse zeigen Pfand als eigene Zeile. `bestellung.bezahlt` bekommt je Position mit Pfand eine Rechnungszeile `Pfand: <Titel>` (Menge, Pfand je Stück, `pfandSteuersatz`), die Summe aller Zeilen bleibt gleich `gesamt_cent`.
- **Config:** `pfandSteuersatz` (0–100, Standard `null`): ist er `null` und liegt ein Produkt mit Pfand im Warenkorb, antworten `vorschau` und `checkout` mit 409 `nicht_eingerichtet`. Der Satz ist ein Wert des Steuerberaters (RECHTLICH OFFEN), der Snapshot steht an der Bestellung (`pfand_steuersatz`). `lieferlaender` (ISO-3166-Alpha-2, 1–50, Standard `null`): gesetzt verlangt der Checkout `land` aus der Liste (sonst 400), die Kasse zeigt eine Auswahl, `bestellungen.land` und die Rechnungsadresse im Event tragen es; `null` = kein Feld, ein mitgeschicktes `land` ist 400. `inhaberMail`: bei `bezahlt` Mail `neue-bestellung` (Nummer, Summe, Link `/admin/bestellung/:id`, nur der Name des Kunden), Schlüssel `inhaber-<id>`.
- **Port `bloecke_pruefen`** `{ bloecke: [{ typ, daten }] }` → `{ ok: true } | { ok: false, fehler: [{ pfad, meldung }] }` (Pfad `<index>.typ` oder `<index>.daten.…`). Typen: `bestellung.kaufen { produkt, knopf?, sprung?: { label, schritt }, optionen?, werte?: { "<option>.<wert>": { text?, tokens? } } }` (tokens: nur Farb-Tokens des Kernel-Themes) und `bestellung.zubehoer { titel?, produkte: [slug] (1–20) }`.
- **UI-Blöcke** (`ui/bloecke.tsx`): lesen `GET /api/katalog/produkte/:slug`, legen Positionen in den Warenkorb (`localStorage`), melden eine Wahl als `window`-Ereignis `mylib:option { schluessel, wert, farbe? }` und setzen die `tokens` des gewählten Werts als CSS-Variablen am `<html>`. Ohne JavaScript bleibt ein Link auf `/katalog/<slug>`.
- Migration `sql/002.sql`.
