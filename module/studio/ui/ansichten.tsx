import { Bloecke, Button, Link, type BlockRegistry } from "@mylib/web";
import { kontrastZeilen, langHex, MIN_KONTRAST } from "./kontrast";

/**
 * Darstellung der Studio-Seiten ohne Datenladen (Daten und Rechte kommen als Props): so lassen sich die Seiten
 * serverseitig testen. Das Laden und Speichern steht in admin.tsx. CSS: css/studio.css, nur Tokens.
 */

export interface SeiteZeile { readonly pfad: string; readonly titel: string; readonly veroeffentlicht: boolean; readonly version: number; readonly entwurf: boolean; readonly entwurfId: string | null }
export interface VersionZeile { readonly id: number; readonly freigegeben_am: string; readonly aus_version: number | null }
export interface FehlerDetail { readonly pfad: string; readonly nachricht: string }
export interface Vorschau { readonly id: string; readonly art: "seite" | "stil"; readonly pfad: string | null; readonly inhalt: Record<string, unknown> }
export interface StilWerte { hell?: Record<string, string>; dunkel?: Record<string, string>; layout?: string }
export interface StilDaten {
  readonly id: string | null;
  readonly stand: number;
  readonly aktiv: StilWerte;
  readonly grenzen: { readonly farben: readonly string[]; readonly layouts: readonly string[] };
  readonly basis: { readonly hell: Readonly<Record<string, string>>; readonly dunkel: Readonly<Record<string, string>> };
}

/** Meldungen aus `details` der API, bei Blöcken mit lesbarer Nummer („Block 2“). */
export function fehlerText(d: FehlerDetail): string {
  const m = /^bloecke\.(\d+)\.(.*)$/.exec(d.pfad);
  return m ? `Block ${Number(m[1]) + 1}${m[2] ? ` (${m[2]})` : ""}: ${d.nachricht}` : d.pfad ? `${d.pfad}: ${d.nachricht}` : d.nachricht;
}

export function FehlerListe({ details }: { details: readonly FehlerDetail[] }) {
  if (!details.length) return null;
  return (
    <ul className="studio-fehler" role="alert">
      {details.map((d, i) => <li key={i}>{fehlerText(d)}</li>)}
    </ul>
  );
}

export function SeitenTabelle({ seiten }: { seiten: readonly SeiteZeile[] }) {
  if (!seiten.length) return <p>Noch keine Seiten.</p>;
  return (
    <table className="mylib-admin-tabelle">
      <thead><tr><th>Seite</th><th>Titel</th><th>Status</th><th>Aktionen</th></tr></thead>
      <tbody>
        {seiten.map((s) => (
          <tr key={s.pfad}>
            <td><code>{s.pfad}</code></td>
            <td>{s.titel}</td>
            <td>{s.veroeffentlicht ? "Live" : "Nicht veröffentlicht"}{s.entwurf ? " · Entwurf" : ""}</td>
            <td className="mylib-admin-knoepfe">
              <Link href={`/admin/studio/seite/${s.pfad}`}>Bearbeiten</Link>
              {s.entwurfId && <Link href={`/admin/studio/vorschau/${s.entwurfId}`}>Vorschau</Link>}
              <Link href={`/admin/studio/versionen/${s.pfad}`}>Versionen</Link>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function VersionenTabelle({ versionen, darfZurueck, beiZurueck, laeuft = false }: {
  versionen: readonly VersionZeile[]; darfZurueck: boolean; beiZurueck: (id: number) => void; laeuft?: boolean;
}) {
  if (!versionen.length) return <p>Noch nichts freigegeben.</p>;
  return (
    <table className="mylib-admin-tabelle">
      <thead><tr><th>Version</th><th>Freigegeben</th><th>Herkunft</th>{darfZurueck && <th></th>}</tr></thead>
      <tbody>
        {versionen.map((v, i) => (
          <tr key={v.id}>
            <td>{v.id}{i === 0 ? " (aktuell)" : ""}</td>
            <td><time dateTime={v.freigegeben_am}>{new Date(v.freigegeben_am).toLocaleString("de-AT")}</time></td>
            <td>{v.aus_version === null ? "Freigabe" : `Zurückgerollt auf Version ${v.aus_version}`}</td>
            {darfZurueck && <td>{i > 0 && <Button variante="sekundaer" disabled={laeuft} onClick={() => beiZurueck(v.id)}>Zurückrollen</Button>}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function VorschauAnsicht({ vorschau, darfFreigeben, beiFreigeben, laeuft = false, registry }: {
  vorschau: Vorschau; darfFreigeben: boolean; beiFreigeben: () => void; laeuft?: boolean; registry?: BlockRegistry;
}) {
  const i = vorschau.inhalt as { titel?: string; beschreibung?: string; bloecke?: { typ: string; daten: unknown }[] } & StilWerte;
  return (
    <div className="studio-vorschau">
      <div className="studio-leiste">
        <strong>Vorschau</strong> <span>(nicht veröffentlicht)</span>
        {vorschau.pfad && <Link href={`/admin/studio/seite/${vorschau.pfad}`}>Bearbeiten</Link>}
        {darfFreigeben && <Button disabled={laeuft} onClick={beiFreigeben}>Freigeben</Button>}
      </div>
      {vorschau.art === "seite" ? (
        <article className="studio-seite">
          <h1>{i.titel}</h1>
          {i.beschreibung && <p>{i.beschreibung}</p>}
          <Bloecke liste={i.bloecke ?? []} registry={registry} />
        </article>
      ) : (
        <dl className="studio-stil-vorschau">
          {(["hell", "dunkel"] as const).flatMap((look) => Object.entries(i[look] ?? {}).map(([n, w]) => <div key={`${look}-${n}`}><dt>{look}: {n}</dt><dd>{w}</dd></div>))}
          {i.layout && <div><dt>Layout</dt><dd>{i.layout}</dd></div>}
        </dl>
      )}
    </div>
  );
}

const LOOKS = [["hell", "Heller Look"], ["dunkel", "Dunkler Look"]] as const;

/** Farbwähler nur für `grenzen.farben`, Kontrast live (das Backend prüft verbindlich), Layout aus der Liste. */
export function StilFormular({ daten, werte, layout, fehler = [], laeuft = false, beiFarbe, beiLayout, beiSpeichern }: {
  daten: StilDaten;
  werte: { hell: Record<string, string>; dunkel: Record<string, string> };
  layout: string;
  fehler?: readonly FehlerDetail[];
  laeuft?: boolean;
  /** `null` = zurück auf den Standard des Mandanten. */
  beiFarbe: (look: "hell" | "dunkel", name: string, wert: string | null) => void;
  beiLayout: (layout: string) => void;
  beiSpeichern: () => void;
}) {
  const { farben, layouts } = daten.grenzen;
  return (
    <form className="studio-stil" onSubmit={(e) => { e.preventDefault(); beiSpeichern(); }}>
      {!farben.length && !layouts.length && <p>Für diese Seite ist nichts freigegeben, was geändert werden darf.</p>}
      {farben.length > 0 && LOOKS.map(([look, titel]) => {
        const wirksam = { ...daten.basis[look], ...werte[look] };
        const zeilen = kontrastZeilen(wirksam);
        return (
          <fieldset key={look}>
            <legend>{titel}</legend>
            {farben.map((name) => {
              const id = `stil-${look}-${name}`;
              const eigene = werte[look][name];
              return (
                <div key={name} className="mylib-feld">
                  <label htmlFor={id}>{name}</label>
                  <div className="studio-farbe">
                    <input id={id} type="color" value={langHex(eigene ?? daten.basis[look][name] ?? "")} onChange={(e) => beiFarbe(look, name, e.target.value)} />
                    <span>{eigene ?? `${daten.basis[look][name] ?? ""} (Standard)`}</span>
                    {eigene !== undefined && <Button variante="leise" onClick={() => beiFarbe(look, name, null)}>Standard</Button>}
                  </div>
                </div>
              );
            })}
            <ul className="studio-kontrast" aria-label={`Kontrast im ${titel.toLowerCase()}`}>
              {zeilen.filter((z) => farben.includes(z.text) || farben.includes(z.flaeche)).map((z) => (
                <li key={`${z.text}-${z.flaeche}`} data-ok={z.ok}>
                  {z.text} auf {z.flaeche}: {z.wert === null ? "nicht prüfbar" : `${z.wert.toFixed(2)}:1`} {z.ok ? "ok" : `zu schwach (nötig ${MIN_KONTRAST}:1)`}
                </li>
              ))}
            </ul>
          </fieldset>
        );
      })}
      {layouts.length > 0 && (
        <div className="mylib-feld">
          <label htmlFor="stil-layout">Layout</label>
          <select id="stil-layout" value={layout} onChange={(e) => beiLayout(e.target.value)}>
            <option value="">Standard des Mandanten</option>
            {layouts.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>
      )}
      <FehlerListe details={fehler} />
      {(farben.length > 0 || layouts.length > 0) && <Button type="submit" disabled={laeuft}>Entwurf speichern</Button>}
    </form>
  );
}

/** Nur die geänderten Werte als Body für `PUT /api/studio/stil`. */
export function stilBody(werte: { hell: Record<string, string>; dunkel: Record<string, string> }, layout: string, stand: number) {
  const nur = (w: Record<string, string>) => Object.fromEntries(Object.entries(w).filter(([, v]) => v !== ""));
  const hell = nur(werte.hell), dunkel = nur(werte.dunkel);
  return { stand, ...(Object.keys(hell).length ? { hell } : {}), ...(Object.keys(dunkel).length ? { dunkel } : {}), ...(layout ? { layout } : {}) };
}

