# Modul `orte`

Gruppe: Community · Bauwelle 1 · Beleg: Nachr. 41 (#20 orte, #25)

Städte, Umkreissuche mit PostGIS.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: –
- wird gebraucht von: –
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'orte',
  version: '0.1.0',
  zweck: 'Städte, Umkreissuche mit PostGIS.',
  braucht: [],
  nutzt: [],
  config: z.object({ /* Land, Datenquelle */ }),
  rechte: [],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: [], hoert: [] },
  daten: [
    { tabelle: 'orte', personenbezug: 'keine', zweck: 'Ortsdaten', aufbewahrung: 'unbegrenzt' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/orte/suche?q=
- Port `orte.im_umkreis(punkt, km)`

**Tabellen** (Schema `orte`)
- orte (PostGIS)

**UI:** Ort-Auswahl-Block

**Config (zod):** Land, Datenquelle

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| orte | keine | Ortsdaten | unbegrenzt |

## Events

Sendet:
–

Hört:
–

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s4-community/backend/src/modules/core/cities`

Snippets aus Reusable:
- [`postgis-umkreissuche`](https://github.com/Saos-EBB/Reusable/tree/main/db/postgis-suche/postgis-umkreissuche)
- [`standort-raster-gegen-einkreisen`](https://github.com/Saos-EBB/Reusable/tree/main/db/postgis-suche/standort-raster-gegen-einkreisen)
- [`suche-ohne-privatsphaere-orakel`](https://github.com/Saos-EBB/Reusable/tree/main/db/postgis-suche/suche-ohne-privatsphaere-orakel)

## PR-Schritte

1. Manifest + Migration mit `CREATE EXTENSION postgis` (braucht Migrator-Recht, siehe Offen)
2. Suche + Port

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Umkreis liefert gerasterte Entfernung, nicht exakt

## Wie gebaut (Stand N-orte)

- Manifest `status: "live"` (seit N-orte Welle 1b), Recht `orte.verwalten`, `daten: "keine"` (kein `export`/`loeschen`), Config `laender` (Standard `null` = alle, Namen wie in der Quelle, z. B. `Austria`) und `datenquelle` (Pfad zu einer CSV `name,country,region,population,lat,lng,is_capital`, Standard `null`).
- `CREATE EXTENSION postgis` steht in `sql/superuser.sql` (Superuser, einmalig, wie bei `wissen`; Entscheidung 2026-12-11). `sql/001.sql` bricht ohne PostGIS mit klarer Meldung ab. Tabelle `ort` (Einzahl): `id` (Identity), `name`, `land`, `region`, `einwohner`, `lat`, `lng`, `hauptstadt`, `punkt geography(Point,4326)`, `UNIQUE (land, name, lat, lng)`, GiST-Index. Die Modul-Rolle darf nicht löschen: ein Ort bleibt, auch wenn er aus der Quelle verschwindet, damit gespeicherte `ortId` gültig bleiben.
- `GET /api/orte/suche?q=&land=` (öffentlich): `q` 2 bis 100 Zeichen, `ILIKE` mit escapten `%`, `_`, `\`, größte Stadt zuerst, höchstens 10, Antwort `[{ id, name, land, region }]` ohne Koordinaten. Ohne `land` gilt `laender` der Config.
- `POST /api/orte/import` und `GET /api/orte/stand` (beide `orte.verwalten`): Import liest `datenquelle`, prüft jede Zeile, filtert nach `laender`, Upsert in einer Transaktion, Antwort `{ neu, aktualisiert, uebersprungen, fehler: [{ zeile, grund }] }` (höchstens 50, ohne Zeileninhalt), Audit `import` mit Zahlen. Ohne Datenquelle 409 „keine Datenquelle eingestellt“. Eine Routenklasse `export` ist nicht gesetzt (der Start-Host hat kein Schott dafür).
- Port `orte.im_umkreis({ punkt: { ortId } | { lat, lng }, km 1–20000, max 1–10000 })` → `[{ ortId, name, entfernung }]`, sortiert nach Entfernung, Stufen `<5`, `<10`, `<25`, `<50`, `>50` (aus S4 `distance-bucket.ts`), nie Meter oder Koordinaten. Unbekannte `ortId` → `[]`.
- UI: Block `orte.auswahl` (Combobox nach WAI-ARIA, versteckter `<input name>` mit der `ortId`) und Admin-Seite `/admin/orte`.
- Die Datei mit Städten liegt nicht im Repo (GeoNames ist CC BY 4.0, nicht auf der Lizenzliste). Der Betrieb legt die CSV hin und stellt `datenquelle` ein.
- Die DB-Tests brauchen eine Instanz mit PostGIS (`postgis/postgis`, Digest wie CI-Job `s4`); ohne PostGIS in der Instanz schlägt der Test mit klarer Meldung fehl, ohne `KERNEL_TEST_PG` werden sie sichtbar übersprungen.
