# Design (Maschenwerk)

Kunden-Design aus shop00 `docs/design.md`. Skelett-Pfade beziehen sich auf `skeletons/s3-shop/frontend/`;
Farben, Schriften, Rahmen und Texte stehen in `site.json`, Wandbild/Masken in `public/mondnacht.css`.

Look: **Mondnacht**. Ruinenkapelle im Nebel als Wandbild (Mond steht im Fenster der Ruine), ziehender Nebel, Stücke in
Tribal-Chrom-Rahmen (90er), „Über mich“ im Chrom-Spitzbogen. Mockup:
https://claude.ai/artifact/CvojCbhn7Pzavw8rAvsF3Z

## Tokens

- **Schriften:** Pirata One (nur der Name „Maschenwerk“), Texturina (Überschriften, kursive Sätze),
  Figtree (Fließtext, 17 px).
- **Größen:** 13 / 17 / 24–28 / 44–64 / 96–112 px (Landing-Name).
- **Farben** (`site.json` → `theme.dark`/`theme.light`, Rest in `public/mondnacht.css`):
  Hintergrund `#0b0e13` (Nachtschwarz), Flächen `#131820`–`#2c3440` (kalter Schiefer), Text `#ece6da`
  (Mondlicht-Elfenbein), Text leise `#b4bcc7`, Akzent/Knöpfe `#e9e3d6` mit Schrift `#0b0e13`,
  Eyebrows/Sterne Chrom-Silber `#c9d2dd` (Token heißt noch `gold`). Hell (`.light`) bleibt „Pergament“.
- **Abstände:** Tailwind-Skala (4/8/16/24/32/48/64).

## Komponenten

| Was | Wo | Regel |
|---|---|---|
| Wandbild, Nebel, Einblenden | `.atmo*` in `globals.css` (Gerüst) und `public/mondnacht.css` (Bild, Nebel an, Nachtfarben) | `.atmo` setzt Nacht-Farben auch im hellen Modus; `.atmo-in` + `animationDelay` für die Reihenfolge; `prefers-reduced-motion` schaltet alles ab |
| Landing | `components/Landing.tsx`, Route `/` | eigener Kopf ohne Shop-Header; Menü → Name → Satz → Knöpfe blenden nacheinander ein |
| Shop-Banner | `ShopView.tsx` | Wandbild oben, läuft in den Seitenhintergrund aus; Text in `.atmo-vars` (Nachtfarben + Schatten) |
| Tribal-Rahmen | `components/shop/Frame.tsx` `PhotoFrame`, Bilder aus `site.json` → `theme.frame` | Altsilber mit Patina, als Metall gerendert (`design/rahmen-tribal/render.py`); 5 Rahmen, fest pro Stück (`frameIndex(id)`), in Listen nie zwei gleiche hintereinander (`framesFor`); Foto liegt unter der inneren Schiene |
| Spitzbogen | `ArchFrame` | Foto per `bogen-maske.png` oben spitz zugeschnitten |
| Über-mich-Hintergrund | `.about-night` | ein Bild (Ausschnitt aus dem Wandbild: Ruine mit Mondfenster, 2200 px) fest hinter der ganzen Seite, `cover`, nie wiederholt; `clip-path` auf dem Wrapper hält es aus dem Footer |
| Knöpfe | überall | ein Hauptknopf: Elfenbein, rund; Nebenknopf: Umriss |

## Entscheidungen

- **2026-11-12** „Über mich“: Hintergrund ist ein vergrößerter Ausschnitt aus dem Wandbild (Ruine mit Mondfenster) statt
  des Friedrich-Baums. Aus dem 4K-Original geschnitten, nicht per CSS gezoomt, damit es scharf bleibt. Damit ist kein
  Friedrich-Bild mehr im Shop.
- **2026-11-12** Schriften: Name in Pirata One, Überschriften in Texturina (vorher Grenze Gotisch und Cormorant
  Garamond). Aus sechs Mockups gewählt: gotischer, aber gut lesbar. Fließtext bleibt Figtree.
- **2026-11-12** Rahmen und Spitzbogen als gerendertes Altsilber statt Chrom-Verlauf: gleiche Formen und Maße,
  aber gewölbte Oberfläche, Spiegelung, Schatten in den Fugen, Patina. Chrom wirkte flach und zu grell neben dem Gemälde.
- **2026-11-12** Wandbild auf Startseite und Shop-Banner: eigenes, mit KI erzeugtes Gemälde (Ruinenkapelle) statt
  Friedrichs Abtei. Der aufgesetzte CSS-Mond entfällt, der Mond ist Teil des Bildes. Hochkant rückt das Bild nach
  links, damit Ruine und Mond sichtbar bleiben.
- **2026-10-28** Hintergrundbilder nie kacheln oder wiederholen. „Über mich“: Abtei oben raus, stattdessen ein
  einziges Bild über die ganze Seite (Friedrich, Baum mit Mondsichel, hochaufgelöst vom Met, scharf bis 2560 px).
  Regel steht auch in der designmode-Checkliste.
- **2026-10-28** Rahmen fest pro Stück statt bei jedem Laden zufällig: gleicher Rahmen in Liste und Produktseite,
  kein Flackern beim serverseitigen Rendern.
- **2026-10-28** Keine Stock-Bilder (Adobe/Freepik/Dreamstime in `mood/`, `rahmen/`): nicht lizenziert. Wandbild
  gemeinfrei (Friedrich), Rahmen selbst erzeugt (`design/rahmen-tribal/gen2.py`). Nachweise: `bildnachweise.md`.
- **2026-10-28** Von „cozy gothic“ (Aubergine, Weinrot, Gold) zu „Mondnacht“ (Nachtschwarz, Elfenbein, Chrom):
  mehr Atmosphäre, Landing als Vollbild-Wandbild. Rechnung, Packzettel und Mails sind noch im alten Weinrot/Gold.
