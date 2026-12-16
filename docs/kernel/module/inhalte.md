# Modul `inhalte`

Gruppe: Seite und Inhalt · Bauwelle 1 · Beleg: Nachr. 41 (#28), umbau-konzept „Frontend“ (SEO-Seiten rendert das Backend)

Seiten aus Blöcken: Text, Bild, Galerie, Speisekarte, 3D-Bühne. Seiten sind Daten (JSON), das Backend rendert SEO-Seiten serverseitig.

## Abhängigkeiten

- braucht: –
- nutzt, wenn aktiv: `medien`
- wird gebraucht von: `studio`
- Kernel-Dienste: `ctx.db`, `ctx.events`, `ctx.audit`

## Manifest (Entwurf)

```ts
export default defineModul({
  name: 'inhalte',
  version: '0.1.0',
  zweck: 'Seiten aus Blöcken: Text, Bild, Galerie, Speisekarte, 3D-Bühne.',
  braucht: [],
  nutzt: ['medien'],
  config: z.object({ /* Startseite, Block-Typen, die der Mandant nutzen darf */ }),
  rechte: ['inhalte.bearbeiten'],
  routen: './routen.ts',
  migrationen: './sql/',
  ui: { seiten: './ui/seiten', navigation: [/* … */] },
  events: { sendet: ['inhalte.seite_geaendert'], hoert: ['studio.freigegeben'] },
  daten: [
    { tabelle: 'seiten', personenbezug: 'keine', zweck: 'Inhalte der Website', aufbewahrung: 'unbegrenzt' },
  ],
  export: (personId) => …,
  loeschen: (personId) => …,
  smoke: './smoke.ts',
});
```

## Bringt mit

**Routen**
- GET /api/inhalte/seiten/:pfad (öffentlich)
- GET /sitemap.xml, GET /<pfad> (SSR für SEO)
- PUT /api/inhalte/seiten/:pfad (inhalte.bearbeiten)

**Tabellen** (Schema `inhalte`)
- seiten (pfad, titel, bloecke jsonb, version)

**UI:** Öffentliche Seiten (Block-Renderer), Admin: Seitenliste

**Config (zod):** Startseite, Block-Typen, die der Mandant nutzen darf

## Personendaten

| Tabelle | Personenbezug | Zweck | Aufbewahrung |
|---|---|---|---|
| seiten | keine | Inhalte der Website | unbegrenzt |

## Events

Sendet:
- `inhalte.seite_geaendert` → `suche`

Hört:
- `studio.freigegeben` ← `studio` (gebaut: prüft die Blöcke wie der PUT, Upsert mit `veroeffentlicht`, idempotent, bei Fehler Audit `freigabe_abgelehnt`)

Ports für `studio` (gebaut): `bloecke_schema`, `bloecke_pruefen`, `seiten`, `seite_lesen`. Beschreibung in `module/inhalte/AGENTS.md`.

## Jobs und Secrets

- Jobs: –
- Secrets: –

## Quelle heute

- `skeletons/s2-product/web/src/story.ts`
- `skeletons/s2-product/web/src/hero.ts`
- `skeletons/s2-product/web/src/page.ts`
- `clients/*/scene.ts (S1/S2)`
- `skeletons/s3-shop/backend/src/common/site/site-config.ts`

Snippets aus Reusable:
- [`inhalte-als-daten-renderer-registry`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/bausteine-widgets/inhalte-als-daten-renderer-registry)
- [`seo-metadaten-jsonld-sitemap`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/build-auslieferung/seo-metadaten-jsonld-sitemap)
- [`bildvarianten-sharp-srcset`](https://github.com/Saos-EBB/Reusable/tree/main/frontend/build-auslieferung/bildvarianten-sharp-srcset)

## PR-Schritte

1. Manifest, Tabelle `seiten`, Block-Schema in zod (ein Schema pro Block-Typ)
2. Lesen öffentlich + SSR für SEO-Seiten und Sitemap
3. Block-Renderer im Frontend (Registry), Story/Hero/3D-Bühne aus S2 als Blöcke
4. Inhalte von halde/werkraum aus client.json in Seiten-Daten überführen

## Abnahme

- Manifest wird vom Kernel geladen, `smoke` grün, `npm run typecheck && npm test` grün
- Tabellen nur im eigenen Schema, kein Import aus anderen Modulen (Strukturtest k02)
- Unbekannter Block-Typ wird beim Speichern abgelehnt
- SSR liefert title/description/JSON-LD
- Sitemap enthält nur veröffentlichte Seiten

## Offen

–

## Ergänzung U-s2: öffentliches Lesen, fremde Blöcke, Menü

- `GET /api/inhalte/seiten/:pfad` (öffentlich, 120/min): nur veröffentlichte Seiten `{ pfad, titel, beschreibung, bloecke, version, rahmen? }` (`rahmen` aus der Config: Logo, Menü, Fußzeile), unveröffentlicht und unbekannt sind dieselbe 404.
- Config `fremdeBloecke: ["<modul>.<name>"]` (Standard `[]`): solche Blöcke dürfen oben in der Liste und in `inhalte.buehne3d` je Schritt unter `bloecke` (0–5) stehen. Beim `PUT`, bei `bloecke_pruefen` und bei `studio.freigegeben` gilt: Typ in `fremdeBloecke`, Modul aktiv (`nutzt`), und der Port `bloecke_pruefen` des Moduls antwortet `ok` (Fehlerpfade `bloecke.<i>.daten.…`, im Schritt `…daten.schritte.<s>.bloecke.<j>.…`). Modul nicht aktiv: Fehler am Feld `typ`. Das Frontend rendert sie über die Block-Registry im Kontext, `inhalte` importiert kein Modul.
- Sprungziele: Block-Hülle `anker` (Bühne `story`, Fakten `details`), Schritt `#<anker>-<n>`; das Menü steht in `rahmen.navigation` (U-s1).
- `seiteAusClient(client, pfad, { fremdeBloecke })`: S2-`buy` → `bestellung.kaufen` (Knopf `commerce.buyLabel`, `jump` → `sprung`), `options` → `optionen` und `werte` (Text, Tokens über `themeAusS2`) am Kaufen-Block desselben Schritts, `products` → `bestellung.zubehoer`. Ohne `fremdeBloecke` bleibt alles wie bisher `ausgelassen`.
