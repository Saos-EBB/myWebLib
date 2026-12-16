import { Bloecke, type BlockDef } from "@mylib/web";
import { Fragment, useEffect, useState } from "react";
import type { Block, BlockTyp } from "../src/bloecke";
import { filtereKarte } from "../src/karte-filter";

/**
 * Renderer der inhalte-Blöcke für die Block-Registry (f02, packages/web/src/bloecke.tsx).
 * Die Daten sind beim Speichern geprüft (src/bloecke.ts), hier wird nur angezeigt.
 * CSS: module/inhalte/css/inhalte.css, nur Tokens.
 * Herkunft: S2 (skeletons/s2-product/web, packages/core/src/types.ts: Step, Section menu/gallery).
 */

type Daten<T extends BlockTyp> = Extract<Block, { typ: T }>["daten"];
/** Alle Renderer bekommen den Anker der Block-Hülle (wird `id`, Ziel von `#anker`-Links). */
type Props<T extends BlockTyp> = { daten: Daten<T>; anker?: string };

const Ueberzeile = ({ text }: { text?: string }) => (text ? <p className="inhalte-ueberzeile">{text}</p> : null);
const absaetze = (t: string) => t.split(/\n{2,}/).map((a, i) => <p key={i}>{a}</p>);

const euro = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
const preis = (c: number) => euro.format(c / 100);

function Text({ daten, anker }: Props<"inhalte.text">) {
  return (
    <section className="inhalte-text" id={anker}>
      <Ueberzeile text={daten.ueberzeile} />
      {daten.titel && <h2>{daten.titel}</h2>}
      {absaetze(daten.text)}
    </section>
  );
}

function Bild({ daten, anker }: Props<"inhalte.bild">) {
  return (
    <figure className="inhalte-bild" id={anker}>
      <img src={daten.src} alt={daten.alt} loading="lazy" decoding="async" />
      {daten.beschriftung && <figcaption>{daten.beschriftung}</figcaption>}
    </figure>
  );
}

function Galerie({ daten, anker }: Props<"inhalte.galerie">) {
  return (
    <section className="inhalte-galerie" id={anker}>
      <Ueberzeile text={daten.ueberzeile} />
      {daten.titel && <h2>{daten.titel}</h2>}
      {daten.text && <p className="inhalte-galerie-text">{daten.text}</p>}
      <ul>
        {daten.bilder.map((b, i) => (
          <li key={i}>
            <figure>
              <img src={b.src} alt={b.alt} loading="lazy" decoding="async" />
              {b.beschriftung && <figcaption>{b.beschriftung}</figcaption>}
            </figure>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Speisekarte({ daten, anker }: Props<"inhalte.speisekarte">) {
  const legende = new Map((daten.allergene ?? []).map((a) => [a.code, a.label]));
  // Filter nur mit `filter: true` und erst nach dem Hydrieren (bereit): ohne JS und im Static Export ist alles sichtbar.
  const [bereit, setBereit] = useState(false);
  useEffect(() => setBereit(true), []);
  const [kategorie, setKategorie] = useState<number | null>(null);
  const [merkmale, setMerkmale] = useState<string[]>([]);
  const [ohne, setOhne] = useState<string[]>([]);
  const mitFilter = daten.filter === true && bereit;
  const treffer = filtereKarte(daten.kategorien, { kategorie, merkmale, ohneAllergene: ohne });
  const sichtbar = new Map(treffer.kategorien.map((k) => [k.kategorie, new Set(k.gerichte)]));
  const aktiv = kategorie !== null || merkmale.length > 0 || ohne.length > 0;
  const alleMerkmale = [...new Set(daten.kategorien.flatMap((k) => k.gerichte.flatMap((g) => g.tags ?? [])))].sort();
  const umschalten = (liste: string[], setze: (l: string[]) => void, x: string) => setze(liste.includes(x) ? liste.filter((y) => y !== x) : [...liste, x]);
  const n = (z: number) => `${z} ${z === 1 ? "Gericht" : "Gerichte"}`;
  return (
    <section className="inhalte-karte" id={anker}>
      <Ueberzeile text={daten.ueberzeile} />
      {daten.titel && <h2>{daten.titel}</h2>}
      {daten.text && <p className="inhalte-karte-text">{daten.text}</p>}
      {mitFilter && (
        <div className="inhalte-karte-filter" role="group" aria-label="Speisekarte filtern">
          <div className="inhalte-karte-chips">
            <button type="button" aria-pressed={kategorie === null} onClick={() => setKategorie(null)}>Alle</button>
            {daten.kategorien.map((k, i) => <button key={i} type="button" aria-pressed={kategorie === i} onClick={() => setKategorie(i)}>{k.titel}</button>)}
          </div>
          {alleMerkmale.length > 0 && (
            <div className="inhalte-karte-chips" role="group" aria-label="Merkmale">
              {alleMerkmale.map((m) => <button key={m} type="button" aria-pressed={merkmale.includes(m)} onClick={() => umschalten(merkmale, setMerkmale, m)}>{m}</button>)}
            </div>
          )}
          {legende.size > 0 && (
            <details className="inhalte-karte-ohne">
              <summary>Ohne Allergene{ohne.length > 0 ? ` (${ohne.length})` : ""}</summary>
              <div className="inhalte-karte-chips" role="group" aria-label="Ohne Allergene">
                {[...legende].map(([code, label]) => (
                  <button key={code} type="button" aria-pressed={ohne.includes(code)} onClick={() => umschalten(ohne, setOhne, code)}><b>{code}</b> {label}</button>
                ))}
              </div>
              <p className="inhalte-karte-hinweis">Gerichte ohne Allergen-Angabe werden dabei ausgeblendet. Im Zweifel bitte nachfragen.</p>
            </details>
          )}
          <p className="inhalte-karte-zaehler" role="status">{aktiv ? `${treffer.anzahl} von ${n(treffer.gesamt)}` : n(treffer.gesamt)}</p>
          {aktiv && <button type="button" className="inhalte-karte-reset" onClick={() => { setKategorie(null); setMerkmale([]); setOhne([]); }}>Filter zurücksetzen</button>}
        </div>
      )}
      {daten.kategorien.map((k, i) => (
        <section key={i} className="inhalte-karte-kategorie" hidden={mitFilter && !sichtbar.has(i)}>
          <h3>{k.titel}</h3>
          {k.text && <p>{k.text}</p>}
          {k.spalten && <p className="inhalte-karte-spalten" aria-hidden="true">{k.spalten.join(" · ")}</p>}
          <ul>
            {k.gerichte.map((g, j) => {
              const preise = g.preisCent === undefined ? [] : Array.isArray(g.preisCent) ? g.preisCent : [g.preisCent];
              return (
                <li key={j} hidden={mitFilter && !sichtbar.get(i)?.has(j)}>
                  <span className="inhalte-karte-name">{g.name}</span>
                  {preise.length > 0 && (
                    <span className="inhalte-karte-preis">
                      {preise.map((p, n) => (
                        <span key={n}>{k.spalten ? <span className="inhalte-unsichtbar">{k.spalten[n]}: </span> : null}{preis(p)}</span>
                      ))}
                    </span>
                  )}
                  {g.text && <p>{g.text}</p>}
                  {g.tags && g.tags.length > 0 && <p className="inhalte-karte-tags">{g.tags.join(" · ")}</p>}
                  {g.allergene && g.allergene.length > 0 && (
                    <p className="inhalte-karte-allergene">
                      Allergene: {g.allergene.map((a, n) => <Fragment key={a}>{n > 0 && ", "}<abbr title={legende.get(a)}>{a}</abbr></Fragment>)}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {mitFilter && treffer.anzahl === 0 && <p className="inhalte-karte-leer">Kein Gericht passt zu diesem Filter.</p>}
      {legende.size > 0 && (
        <dl className="inhalte-karte-legende">
          {[...legende].map(([code, label]) => (
            <div key={code}><dt>{code}</dt><dd>{label}</dd></div>
          ))}
        </dl>
      )}
      {daten.hinweis && <p className="inhalte-karte-hinweis">{daten.hinweis}</p>}
    </section>
  );
}

/**
 * Scroll-Story vor einer 3D-Szene: hier nur Markup (Canvas mit `data-szene`, Schritte mit `data-schritt`).
 * Die Szene ist Code des Mandanten (clients/<slug>/scene.ts) und wird von der App angehängt, nicht vom Modul.
 * Ohne Szene bleiben die Schritte lesbar. Mit Anker bekommt jeder Schritt `id="<anker>-<n>"` (Sprungziel der Navigation).
 */
function Buehne3d({ daten, anker }: Props<"inhalte.buehne3d">) {
  return (
    <section className="inhalte-buehne" data-szene={daten.szene} id={anker}>
      <canvas className="inhalte-buehne-canvas" role="img" aria-label={daten.label} />
      <ol className="inhalte-buehne-schritte">
        {daten.schritte.map((s, i) => (
          <li key={i} data-schritt={i} id={anker ? `${anker}-${i}` : undefined}>
            <Ueberzeile text={s.ueberzeile} />
            <h2>{s.titel}</h2>
            {s.text && absaetze(s.text)}
            {s.liste && <ul>{s.liste.map((x, n) => <li key={n}>{x}</li>)}</ul>}
            {s.fakten && <FaktenListe eintraege={s.fakten} />}
            {s.hinweis && <p className="inhalte-hinweis">{s.hinweis}</p>}
            {s.bloecke && s.bloecke.length > 0 && <Bloecke liste={s.bloecke} />}
          </li>
        ))}
      </ol>
    </section>
  );
}

function FaktenListe({ eintraege }: { eintraege: readonly { label: string; wert: string }[] }) {
  return (
    <dl className="inhalte-fakten-liste">
      {eintraege.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.wert}</dd></div>)}
    </dl>
  );
}

function Fakten({ daten, anker }: Props<"inhalte.fakten">) {
  return (
    <section className="inhalte-fakten" id={anker}>
      <Ueberzeile text={daten.ueberzeile} />
      {daten.titel && <h2>{daten.titel}</h2>}
      <FaktenListe eintraege={daten.eintraege} />
    </section>
  );
}

/** Wechselzeit der Fotos (Port von hero.ts). */
export const WECHSEL_MS = 5000;

/**
 * Fester Kopf mit Fotos. Ohne JS steht das erste Bild. Nach dem Hydrieren erscheinen die Punkte; die Fotos
 * wechseln alle 5 s, außer bei „weniger Bewegung“, bei Maus/Fokus im Rahmen und im Hintergrund-Tab.
 */
function Fotobuehne({ daten, anker }: Props<"inhalte.fotobuehne">) {
  const [bereit, setBereit] = useState(false);
  const [aktuell, setAktuell] = useState(0);
  const [pause, setPause] = useState(false);
  const n = daten.bilder.length;
  useEffect(() => setBereit(true), []);
  useEffect(() => {
    if (!bereit || n < 2 || pause || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => { if (!document.hidden) setAktuell((a) => (a + 1) % n); }, WECHSEL_MS);
    return () => clearInterval(t);
  }, [bereit, n, pause]);
  return (
    <section className="inhalte-fotobuehne" id={anker}>
      <div className="inhalte-fotobuehne-text">
        {daten.ueberzeile && <p className="inhalte-ueberzeile">{daten.deko && <img className="inhalte-fotobuehne-orn" src={daten.deko.src} alt="" width={22} height={22} />}{daten.ueberzeile}</p>}
        <h1>{daten.titel}</h1>
        {daten.text && <p>{daten.text}</p>}
        {daten.hinweis && <p className="inhalte-hinweis">{daten.hinweis}</p>}
      </div>
      <div className="inhalte-fotobuehne-medien">
        {daten.deko && <img className="inhalte-fotobuehne-deko" src={daten.deko.src} alt="" aria-hidden="true" />}
        <div
          className="inhalte-fotobuehne-rahmen"
          onPointerEnter={() => setPause(true)} onPointerLeave={() => setPause(false)}
          onFocus={() => setPause(true)} onBlur={() => setPause(false)}
        >
          {daten.bilder.map((b, i) => (
            <img key={i} src={b.src} alt={b.alt} className={i === aktuell ? "an" : undefined} aria-hidden={i === aktuell ? undefined : true} loading={i === 0 || (bereit && i === aktuell) ? "eager" : "lazy"} decoding="async" />
          ))}
          {bereit && n > 1 && (
            <div className="inhalte-fotobuehne-punkte">
              {daten.bilder.map((b, i) => <button key={i} type="button" aria-label={`Bild ${i + 1} von ${n}`} aria-pressed={i === aktuell} onClick={() => setAktuell(i)} />)}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export const bloecke: BlockDef[] = [
  { typ: "inhalte.text", titel: "Text", ansicht: Text },
  { typ: "inhalte.bild", titel: "Bild", ansicht: Bild },
  { typ: "inhalte.galerie", titel: "Galerie", ansicht: Galerie },
  { typ: "inhalte.speisekarte", titel: "Speisekarte", ansicht: Speisekarte },
  { typ: "inhalte.buehne3d", titel: "3D-Bühne", ansicht: Buehne3d },
  { typ: "inhalte.fakten", titel: "Fakten", ansicht: Fakten },
  { typ: "inhalte.fotobuehne", titel: "Fotobühne", ansicht: Fotobuehne },
];
