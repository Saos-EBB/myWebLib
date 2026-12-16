# Manifest: der Vertrag eines Moduls

Beleg: Chat „Tschobbot-Automatisierung“ Nachr. 27 (Beispiel `rechnungen`), 29 (drei Fragen), 31 (gleicher Aufbau für alle), 33 (Manifest + tenant.json = einzige Wahrheit), 39 (Pflicht/optional aus der Bestandsaufnahme).

Das Manifest beantwortet drei Fragen (Nachr. 29):

1. **Was braucht das Modul?** `braucht`, `nutzt`, `config`, `secrets`
2. **Was bringt es mit?** `routen`, `migrationen`, `ui`, `events`, `rechte`, `jobs`
3. **Welche Regeln hält es ein?** `daten`, `export`, `loeschen`, `smoke`

Der Kernel lädt ein Modul nur, wenn alle drei beantwortet sind.

## Felder

| Feld | Pflicht | Inhalt | Beleg |
|---|---|---|---|
| `name` | ja | `^[a-z][a-z0-9-]{1,30}$`. Schema und DB-Rolle = Name mit `-` → `_` | Nachr. 27, k02 |
| `version` | ja | semver | Nachr. 27 |
| `zweck` | ja | ein Satz, erscheint im Ablaufplan (k03) | Loader #45 (`describe`) |
| `status` | nein (Katalog verlangt es) | `live`, `in-arbeit` oder `geplant` | A1 |
| `bedarf` | nein (Katalog verlangt es) | `{ ramMb, cpuKerne, diskMb, gpu, gemessenAm (YYYY-MM-DD), messMaschine }`, alle sechs Schlüssel Pflicht, jeder Wert darf `null` sein = noch messen. Optional `modelle: [{ modell, ramMb, vramMb, gemessenAm, messMaschine }]` für Ollama-Modelle (Werte `null` = noch nicht gemessen, `npm run messen:modelle`); der Katalog gibt `modelle` mit aus. Werte der Module trägt `npm run messen` ein ([messung](../plan/messung.md)) | A1, A7 |
| `braucht` | ja, darf leer | Module, die aktiv sein müssen und vorher starten | Nachr. 27 |
| `nutzt` | nein | Module, die vorher starten, wenn sie aktiv sind. Ein unbekanntes Modul zählt als nicht aktiv; der Ablaufplan listet es. | Loader #45 (`uses`) |
| `config` | nein | zod-Schema der Mandanten-Config | Nachr. 27, 39 (13 von 30) |
| `laufzeit` | nein | Felder von `config`, die der Owner zur Laufzeit ändern darf (Whitelist, k09) | k09 |
| `rechte` | ja | Liste `<modul>.<aktion>` | Nachr. 39 |
| `routen` | ja, darf `[]` | Datei mit Routen, jede mit Recht oder `oeffentlich` und zod-Schemas | Nachr. 39 (24 von 30) |
| `migrationen` | ja, darf `[]` | Ordner mit `NNN.sql` (Migrator #47) | Nachr. 39 (26 von 30) |
| `ui` | ja | `seiten`, `navigation`, `bloecke`, `layouts`, `admin` | Nachr. 39 (28 von 30), Nachr. 43 (Layouts) |
| `events` | nein | `sendet`: Name → zod-Schema. `hoert`: Name → Handler `(daten, ctx)`, idempotent. Name `<modul>.<ereignis>` | Nachr. 39 (14 von 30), k04 |
| `daten` | ja | Liste `{tabelle, personenbezug, zweck, aufbewahrung}` oder `'keine'`. Ohne `daten` lädt das Modul nicht | Nachr. 27, 39 (21 von 30) |
| `export` | wenn `daten` ≠ `'keine'` | `(personId) => Promise<Daten>` (Art. 15) | Nachr. 19, 27 |
| `loeschen` | wenn `daten` ≠ `'keine'` | `(personId) => Promise<void>` (Art. 17), bei `aufbewahrung: 'gesetzlich'` nur pseudonymisieren/sperren | Nachr. 19, 27 |
| `smoke` | ja | Selbsttest nach dem Deploy, rot = Deploy fehlgeschlagen | Nachr. 27 |
| `secrets` | nein | Namen von Umgebungsvariablen, der Kernel prüft beim Start | Nachr. 39 (neues Feld) |
| `jobs` | nein | Name → `{ handler, cron?, policy?, versuche? }`, läuft über pg-boss im Kernel, Cron in Europe/Vienna. Je Job und Prozess läuft immer nur ein Handler gleichzeitig (pg-boss `localConcurrency` und `batchSize` = 1, bewusst nicht änderbar; gilt je Kernel-Prozess, mehrere Prozesse arbeiten gleichzeitig) | Nachr. 39 (neues Feld), Nachr. 45, k04 |
| `ports` | nein | `Record<name, { ein, aus, fn(ein, ctx) }>`, Name `a-z0-9_`: synchrone Funktionen für andere Module | siehe unten |

Was nur ein Modul braucht, gehört ins Modul, nicht ins Manifest (Nachr. 37).

## Schema (Entwurf für k02)

```ts
const Name = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/);
const Recht = z.string().regex(/^[a-z][a-z0-9-]*\.[a-z_]+$/);
const Daten = z.union([
  z.literal('keine'),
  z.array(z.object({
    tabelle: z.string(),
    personenbezug: z.array(z.string()).min(1),
    zweck: z.string().min(1),
    aufbewahrung: z.union([z.literal('gesetzlich'), z.literal('bis-loeschung'), z.object({ tage: z.number().int().positive() })]),
  })).min(1),
]);

export const Manifest = z.object({
  name: Name,
  version: z.string(),
  zweck: z.string().min(1),
  braucht: z.array(Name),
  nutzt: z.array(Name).default([]),
  config: z.instanceof(z.ZodType).optional(),
  rechte: z.array(Recht),
  routen: z.union([z.string(), z.tuple([])]),
  migrationen: z.union([z.string(), z.tuple([])]),
  ui: z.object({ seiten: z.string().optional(), navigation: z.array(z.object({ label: z.string(), pfad: z.string(), recht: Recht.optional() })).default([]),
                 bloecke: z.string().optional(), layouts: z.string().optional(), admin: z.string().optional() }),
  events: z.object({ sendet: z.record(z.instanceof(z.ZodType)), hoert: z.record(z.function()) }).optional(),
  daten: Daten,
  export: z.function().optional(),
  loeschen: z.function().optional(),
  smoke: z.string(),
  secrets: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).default([]),
  jobs: z.record(z.object({ handler: z.function(), cron: z.string().optional(), policy: z.enum(['standard', 'short', 'singleton', 'stately']).optional() })).optional(),
}).superRefine((m, ctx) => {
  // export/loeschen Pflicht bei Personendaten; Rechte und Events mit eigenem Präfix
});

export const defineModul = (m: z.input<typeof Manifest>) => m;
```

## tenant.json

Pro Mandant eine Datei: welche Module an sind und wie sie eingestellt sind (Nachr. 31, 33).

```json
{ "module": { "rechnungen": { "zahlungszielTage": 30 }, "mail-eingang": {}, "kalender": {} } }
```

Ein Modul ist aktiv, wenn es als Schlüssel in `module` steht. Der Wert wird gegen `config` geprüft.

## Was der Kernel beim Start macht (Nachr. 27)

1. Manifeste aller vorhandenen Module gegen `Manifest` prüfen.
2. `tenant.json` lesen, Config je Modul gegen dessen zod-Schema prüfen, `secrets` prüfen.
3. Reihenfolge aus `braucht`/`nutzt` berechnen (Loader #45, Kahn, Gleichstand alphabetisch).
4. Migrationen je Modul (Migrator #47, eigenes Schema und eigene Rolle).
5. Routen einhängen, jede an ihr Recht gebunden.
6. Events verbinden, Jobs und Cron anmelden.
7. UI: Navigation, Seiten, Blöcke, Layouts aller aktiven Module zusammenführen.
8. DSGVO: `daten` sammeln → Verarbeitungsverzeichnis, Export, Löschung.
9. Ablaufplan schreiben (k03).
10. Nach dem Deploy: alle `smoke` ausführen.

## Was ein Modul vom Kernel bekommt (`ctx`)

| | Zweck | Handoff |
|---|---|---|
| `ctx.db` | Pool als Modul-Rolle, `search_path` = eigenes Schema, `tx(userId, fn)` | #47 (fertig) |
| `ctx.config` | geprüfte Config aus tenant.json | k02 (fertig) |
| `ctx.events` | `senden(client, name, daten)` in der eigenen tx, verteilt nach dem Commit | k04 (fertig) |
| `ctx.jobs` | `senden(name, daten, { schluessel?, startNachSekunden? })`, Queue `job.<modul>.<name>` | k04 (fertig) |
| `ctx.ports` | `ctx.ports.<anbieter>.<name>(ein)`, nur aktive Anbieter aus `braucht`/`nutzt` | AP (fertig) |
| `ctx.mail` | `senden(c, vorlage, an, daten, { schluessel })` in der eigenen tx, `layout()`, `bausteine` | k10 (fertig) |
| `ctx.echtzeit` | `an({ nutzer } \| { recht }, event, daten)` per SSE, Event mit eigenem Präfix | k08 (fertig) |
| `ctx.audit` | `log(client, { aktion, ziel?, grund?, details? })` in der eigenen tx | k07 (fertig) |
| `ctx.einstellungen` | `lesen()`: Config aus tenant.json + Laufzeit-Änderungen (nur `laufzeit`-Felder) | k09 (fertig) |
| `ctx.theme` | `{ hell, dunkel }`: wirksame Theme-Werte, nur lesend | k12 (fertig) |
| `ctx.log` | strukturiertes Log mit Modulname | k01 |

## Ports (gebaut, AP)

Events reichen nicht, wenn ein Modul sofort eine Antwort braucht. Ein Modul meldet Funktionen in `ports` an: `{ ein: zod, aus: zod, fn(ein, ctx) }`, Name `^[a-z][a-z0-9_]*$`. Der Kernel reicht sie als `ctx.ports.<anbieter>.<name>(ein)` durch, nur an Module, die den Anbieter in `braucht` oder `nutzt` haben und wenn der Anbieter aktiv ist (sonst fehlt der Schlüssel). `ctx.ports` ist schon in `routen(ctx)` gefüllt; der Aufruf löst den Anbieter lazy auf, die Lade-Reihenfolge spielt keine Rolle. Ports ändern die Reihenfolge nicht: `nutzt` zählt wie `braucht`, gegenseitiges `nutzt` ist ein Zyklus und ein Startfehler.

- Eingabe und Ausgabe laufen durch zod; Verstoß wirft `PortFehler` (Meldung nennt Port und Feldpfade, nie Daten). `fn` läuft mit dem Kontext des Anbieters; Fehler aus `fn` kommen unverändert durch.
- Ein Port prüft keine Nutzerrechte. Der aufrufende Code ist dafür verantwortlich.
- Beispiel: `upload.lesen` ([upload.md](module/upload.md)). Liste der geplanten Ports: [verbindungen.md](verbindungen.md#ports-synchron).

## Regeln

- Kein Modul importiert ein anderes (Strukturtest).
- Tabellen nur im eigenen Schema. Andere Module über Port, Event oder Snapshot (`snapshot-statt-fremdschluessel`, Nachr. 39 Punkt 4).
- Der Kernel besitzt `users`. Module speichern die ID.
- Jedes Modul bringt seine Admin-Seiten, seinen Export und seine Löschung selbst mit (Nachr. 39 Punkt 3, Nachr. 41).
