import type { BlockDef } from "@mylib/web";
import { Fragment } from "react";
import type { Block, BlockTyp } from "../src/bloecke";

/**
 * Renderer der inhalte-Blöcke für die Block-Registry (f02, packages/web/src/bloecke.tsx).
 * Die Daten sind beim Speichern geprüft (src/bloecke.ts), hier wird nur angezeigt.
 * CSS: module/inhalte/css/inhalte.css, nur Tokens.
 * Herkunft: S2 (skeletons/s2-product/web, packages/core/src/types.ts: Step, Section menu/gallery).
 */

type Daten<T extends BlockTyp> = Extract<Block, { typ: T }>["daten"];

const euro = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
const preis = (c: number) => euro.format(c / 100);

function Text({ daten }: { daten: Daten<"inhalte.text"> }) {
  return (
    <section className="inhalte-text">
      {daten.titel && <h2>{daten.titel}</h2>}
      {daten.text.split(/\n{2,}/).map((absatz, i) => <p key={i}>{absatz}</p>)}
    </section>
  );
}

function Bild({ daten }: { daten: Daten<"inhalte.bild"> }) {
  return (
    <figure className="inhalte-bild">
      <img src={daten.src} alt={daten.alt} loading="lazy" decoding="async" />
      {daten.beschriftung && <figcaption>{daten.beschriftung}</figcaption>}
    </figure>
  );
}

function Galerie({ daten }: { daten: Daten<"inhalte.galerie"> }) {
  return (
    <section className="inhalte-galerie">
      {daten.titel && <h2>{daten.titel}</h2>}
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

function Speisekarte({ daten }: { daten: Daten<"inhalte.speisekarte"> }) {
  const legende = new Map((daten.allergene ?? []).map((a) => [a.code, a.label]));
  return (
    <section className="inhalte-karte">
      {daten.titel && <h2>{daten.titel}</h2>}
      {daten.kategorien.map((k, i) => (
        <section key={i} className="inhalte-karte-kategorie">
          <h3>{k.titel}</h3>
          {k.text && <p>{k.text}</p>}
          {k.spalten && <p className="inhalte-karte-spalten" aria-hidden="true">{k.spalten.join(" · ")}</p>}
          <ul>
            {k.gerichte.map((g, j) => {
              const preise = g.preisCent === undefined ? [] : Array.isArray(g.preisCent) ? g.preisCent : [g.preisCent];
              return (
                <li key={j}>
                  <span className="inhalte-karte-name">{g.name}</span>
                  {preise.length > 0 && (
                    <span className="inhalte-karte-preis">
                      {preise.map((p, n) => (
                        <span key={n}>{k.spalten ? <span className="inhalte-unsichtbar">{k.spalten[n]}: </span> : null}{preis(p)}</span>
                      ))}
                    </span>
                  )}
                  {g.text && <p>{g.text}</p>}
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
 * Ohne Szene bleiben die Schritte lesbar.
 */
function Buehne3d({ daten }: { daten: Daten<"inhalte.buehne3d"> }) {
  return (
    <section className="inhalte-buehne" data-szene={daten.szene}>
      <canvas className="inhalte-buehne-canvas" role="img" aria-label={daten.label} />
      <ol className="inhalte-buehne-schritte">
        {daten.schritte.map((s, i) => (
          <li key={i} data-schritt={i}>
            {s.ueberzeile && <p className="inhalte-ueberzeile">{s.ueberzeile}</p>}
            <h2>{s.titel}</h2>
            {s.text && s.text.split(/\n{2,}/).map((a, n) => <p key={n}>{a}</p>)}
            {s.liste && <ul>{s.liste.map((x, n) => <li key={n}>{x}</li>)}</ul>}
            {s.fakten && <FaktenListe eintraege={s.fakten} />}
            {s.hinweis && <p className="inhalte-hinweis">{s.hinweis}</p>}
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

function Fakten({ daten }: { daten: Daten<"inhalte.fakten"> }) {
  return (
    <section className="inhalte-fakten">
      {daten.titel && <h2>{daten.titel}</h2>}
      <FaktenListe eintraege={daten.eintraege} />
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
];
