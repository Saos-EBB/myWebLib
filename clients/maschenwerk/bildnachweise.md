# Bildnachweise

| Datei | Was | Herkunft | Lizenz |
|---|---|---|---|
| `public/ruinenkapelle*.webp` | Wandbild Landing und Shop-Banner | mit ChatGPT (OpenAI) erzeugt am 2026-11-12, 3840 × 2560 px; Original liegt lokal in `design/bg/t4k.png` (nicht im Repo) | KI-erzeugt; Nutzung laut OpenAI-Nutzungsbedingungen, vor dem Start noch einmal prüfen |
| `public/ruinenkapelle-nah*.webp` | Hintergrund der ganzen Seite „Über mich“ | Ausschnitt aus demselben Bild (Eiche, Ruine mit Mondfenster), 2200 × 1650 px aus `design/bg/t4k.png` | wie oben |
| `public/rahmen-*.webp` | Tribal-Rahmen in Altsilber um die Stücke | eigene Entwürfe: Formen aus `design/rahmen-tribal/gen2.py`, als Metall gerendert mit `render.py` | eigene Arbeit |
| `public/bogen.webp`, `bogen-maske.png` | Spitzbogen-Rahmen für „Über mich“ und seine Fotomaske | eigene Entwürfe, ebenfalls `gen2.py` + `render.py` | eigene Arbeit |

Nicht verwenden: die Bilder in `mood/` und `rahmen/` (Vorschauen von Adobe Stock, Freepik, Dreamstime, teils mit
Wasserzeichen). Sie sind nur Inspiration und per `.gitignore` aus dem Repo gehalten.

Neue Rahmen: in `design/rahmen-tribal/gen2.py` Stil oder Seed ändern, `python3 gen2.py` (schreibt die SVG-Formen),
dann `python3 render.py` (rendert alle fünf Rahmen und den Bogen als Altsilber nach `public/`;
`python3 render.py chrom` für poliertes Chrom). Braucht numpy, opencv und Pillow.
