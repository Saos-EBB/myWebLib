import { erstelleApi, type Api, type BlockDef } from "@mylib/web";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { KaufenDaten, ZubehoerDaten } from "../src/bloecke";
import { fuegeHinzu, geld, leseKorb, schreibeKorb } from "./seiten";

/**
 * Blöcke der Bestellung für die Block-Registry (u01 Schritt 3): `bestellung.kaufen` (Produkt mit Option-Gruppen, Preis, Knopf
 * in den Warenkorb) und `bestellung.zubehoer` (Liste kleiner Produkte). Die Daten prüft der Port `bloecke_pruefen`, hier wird nur angezeigt.
 * Herkunft: Zuschnitt des S2-Kauf-Blocks (skeletons/s2-product/web, Blöcke buy/options/products), eigener Code.
 * Preise kommen aus `GET /api/katalog/produkte/:slug` (immer aus der DB); ohne JavaScript bleibt ein Link auf `/katalog/<slug>`.
 * Wahl einer Option: Ereignis `mylib:option { schluessel, wert, farbe? }` am window (die 3D-Szene der Seite hört darauf, kein Import
 * zwischen Modulen) und die `tokens` des Werts als CSS-Variablen am <html>, solange er gewählt ist.
 */

export interface OptionsWert { readonly wert: string; readonly label: string; readonly farbe?: string }
export interface KatOption { readonly schluessel: string; readonly label: string; readonly werte: readonly OptionsWert[] }
export interface KatVariante { readonly id: string; readonly label: string; readonly merkmale: Readonly<Record<string, string>>; readonly aufpreisCent: number; readonly preisCent: number; readonly lieferbar: boolean }
export interface KatProdukt {
  readonly id: string; readonly slug: string; readonly titel: string; readonly preisCent: number; readonly pfandCent: number | null; readonly waehrung: string | null;
  readonly lieferbar: boolean; readonly optionen: readonly KatOption[]; readonly varianten: readonly KatVariante[];
}
export type Auswahl = Readonly<Record<string, string>>;

/** Erste Werte je Option (wie bei S2 der Startzustand). */
export const startAuswahl = (p: KatProdukt, nur?: readonly string[]): Auswahl =>
  Object.fromEntries(p.optionen.filter((o) => !nur || nur.includes(o.schluessel)).map((o) => [o.schluessel, o.werte[0]!.wert]));

/** Variante, deren Merkmale genau der Auswahl entsprechen; ohne Optionen die einzige/keine. */
export function waehleVariante(p: KatProdukt, auswahl: Auswahl): KatVariante | null {
  if (!p.optionen.length) return null;
  return p.varianten.find((v) => p.optionen.every((o) => v.merkmale[o.schluessel] === auswahl[o.schluessel])) ?? null;
}

/** Ein Produkt mit Optionen braucht eine passende Variante; ohne Optionen wird das Produkt selbst gekauft. */
export const kaufbar = (p: KatProdukt, v: KatVariante | null): boolean => p.lieferbar && (p.optionen.length === 0 ? true : v !== null && v.lieferbar);
export const preisDerWahl = (p: KatProdukt, v: KatVariante | null): number => v?.preisCent ?? p.preisCent;

/** Farb-Tokens der gewählten Werte (Namen und Werte prüft der Server; hier eine zweite Sperre für das Setzen am <html>). */
export function tokensFuer(werte: KaufenDaten["werte"], auswahl: Auswahl): Record<string, string> {
  const aus: Record<string, string> = {};
  for (const [opt, wert] of Object.entries(auswahl)) {
    const t = werte?.[`${opt}.${wert}`]?.tokens;
    if (!t) continue;
    for (const [k, v] of Object.entries(t)) if (/^[a-z][a-z0-9-]*$/.test(k) && !/[;{}<>\\@]|url\s*\(/i.test(v)) aus[k] = v;
  }
  // Der Kernel zeigt Überzeilen in `glow`; ohne eigene Angabe folgt es dem Akzent der Sorte (S2 kannte nur den Akzent).
  if (aus.accent && !aus.glow) aus.glow = aus.accent;
  return aus;
}

// ---- Auswahl je Produkt, geteilt von allen Kaufen-Blöcken derselben Seite (kleines Signal ohne Abhängigkeit)
const wahl = new Map<string, Auswahl>();
const hoerer = new Set<() => void>();
const lesen = (slug: string): Auswahl | undefined => wahl.get(slug);
function schreiben(slug: string, a: Auswahl) { wahl.set(slug, a); hoerer.forEach((f) => f()); }
const abonnieren = (f: () => void) => { hoerer.add(f); return () => { hoerer.delete(f); }; };
/** Nur für Tests. */
export const vergiss = () => { wahl.clear(); };

const aufgesetzt = new Map<string, string[]>();
function setzeTokens(slug: string, tokens: Record<string, string>) {
  if (typeof document === "undefined") return;
  const stil = document.documentElement.style;
  for (const k of aufgesetzt.get(slug) ?? []) stil.removeProperty(`--${k}`);
  for (const [k, v] of Object.entries(tokens)) stil.setProperty(`--${k}`, v);
  aufgesetzt.set(slug, Object.keys(tokens));
}
function melde(opt: KatOption, wert: string) {
  if (typeof window === "undefined") return;
  const farbe = opt.werte.find((w) => w.wert === wert)?.farbe;
  const detail = { schluessel: opt.schluessel, wert, ...(farbe ? { farbe } : {}) };
  // Ablage für eine Szene, die erst nach der Wahl startet (die 3D-Szene lädt nach, die Wahl kommt beim Laden des Produkts)
  const w = window as { __mylibOptionen?: Record<string, unknown> };
  w.__mylibOptionen = { ...(w.__mylibOptionen ?? {}), [opt.schluessel]: detail };
  window.dispatchEvent(new CustomEvent("mylib:option", { detail }));
}

const browserSpeicher = () => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };

function useProdukt(api: Api, slug: string, start?: KatProdukt | null): KatProdukt | null | undefined {
  const [p, setP] = useState<KatProdukt | null | undefined>(start);
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<KatProdukt>(`/api/katalog/produkte/${encodeURIComponent(slug)}`, { signal: ab.signal }).then(setP, () => { if (!ab.signal.aborted) setP(null); });
    return () => ab.abort();
  }, [api, slug, start]);
  return p;
}

const Preise = ({ p, v }: { p: KatProdukt; v: KatVariante | null }) => {
  const w = p.waehrung ?? "EUR";
  return (
    <p className="bestellung-kaufen-preis">
      <strong>{geld(preisDerWahl(p, v), w)}</strong>
      {p.pfandCent ? <span className="bestellung-hinweis"> · zzgl. {geld(p.pfandCent, w)} Pfand</span> : null}
    </p>
  );
};

function inDenKorb(p: KatProdukt, v: KatVariante | null, speicher: ReturnType<typeof browserSpeicher>) {
  schreibeKorb(speicher, fuegeHinzu(leseKorb(speicher), { produktId: p.id, variantenId: v?.id ?? null, menge: 1 }));
}

export function Kaufen({ daten, api, start, speicher }: { daten: KaufenDaten; api?: Api; start?: KatProdukt | null; speicher?: ReturnType<typeof browserSpeicher> }) {
  const client = useMemo(() => api ?? erstelleApi(), [api]); // stabil, sonst lädt der Effekt bei jedem Rendern neu
  const sp = speicher === undefined ? browserSpeicher() : speicher;
  const p = useProdukt(client, daten.produkt, start);
  const geteilt = useSyncExternalStore(abonnieren, () => lesen(daten.produkt), () => undefined);
  const [drin, setDrin] = useState(false);
  const auswahl: Auswahl = p ? { ...startAuswahl(p), ...geteilt } : {};

  // Startwahl bekanntgeben (Szene und Seitenfarben passen zum ersten Wert), Tokens der Wahl setzen
  useEffect(() => {
    if (!p || !p.optionen.length) return;
    const gewaehlt = { ...startAuswahl(p), ...lesen(daten.produkt) };
    if (!lesen(daten.produkt)) { schreiben(daten.produkt, gewaehlt); for (const o of p.optionen) melde(o, gewaehlt[o.schluessel]!); }
  }, [p, daten.produkt]);
  useEffect(() => { if (p && daten.werte) setzeTokens(daten.produkt, tokensFuer(daten.werte, auswahl)); }, [p, daten.produkt, daten.werte, JSON.stringify(auswahl)]); // eslint-disable-line react-hooks/exhaustive-deps

  if (p === undefined || p === null) {
    return (
      <section className="bestellung-kaufen" aria-busy={p === undefined}>
        <a className="bestellung-knopf" href={`/katalog/${encodeURIComponent(daten.produkt)}`}>{daten.knopf ?? "Zum Produkt"}</a>
        {daten.sprung && <a className="bestellung-kaufen-sprung" href={`#${daten.sprung.anker ?? "story"}-${daten.sprung.schritt}`}>{daten.sprung.label}</a>}
      </section>
    );
  }
  const sichtbar = p.optionen.filter((o) => !daten.optionen || daten.optionen.includes(o.schluessel));
  const v = waehleVariante(p, auswahl);
  const ok = kaufbar(p, v);
  const waehle = (o: KatOption, wert: string) => { schreiben(daten.produkt, { ...auswahl, [o.schluessel]: wert }); melde(o, wert); setDrin(false); };
  return (
    <section className="bestellung-kaufen">
      <h3 className="bestellung-kaufen-titel">{p.titel}</h3>
      {sichtbar.map((o) => {
        const gewaehlt = auswahl[o.schluessel];
        const text = daten.werte?.[`${o.schluessel}.${gewaehlt}`]?.text;
        return (
          <fieldset key={o.schluessel} className="bestellung-optionen">
            <legend>{o.label}</legend>
            <div className="bestellung-optionen-werte" role="radiogroup" aria-label={o.label}>
              {o.werte.map((w) => (
                <button key={w.wert} type="button" role="radio" aria-checked={w.wert === gewaehlt} className="bestellung-option" data-gewaehlt={w.wert === gewaehlt}
                  onClick={() => waehle(o, w.wert)}>
                  {w.farbe && <span className="bestellung-farbe" style={{ background: w.farbe }} aria-hidden="true" />}
                  {w.label}
                </button>
              ))}
            </div>
            {text && <p className="bestellung-option-text" aria-live="polite">{text}</p>}
          </fieldset>
        );
      })}
      <Preise p={p} v={v} />
      <p>
        {!daten.ohneKnopf && <button type="button" className="bestellung-knopf" disabled={!ok} onClick={() => { inDenKorb(p, v, sp); setDrin(true); }}>{daten.knopf ?? "In den Warenkorb"}</button>}
        {daten.sprung && <a className="bestellung-kaufen-sprung" href={`#${daten.sprung.anker ?? "story"}-${daten.sprung.schritt}`}>{daten.sprung.label}</a>}
      </p>
      {!ok && !daten.ohneKnopf && <p className="bestellung-hinweis">Nicht lieferbar.</p>}
      {drin && <p role="status" className="bestellung-hinweis">Im Warenkorb. <a href="/bestellung/warenkorb">Zum Warenkorb</a></p>}
    </section>
  );
}

export function Zubehoer({ daten, api, start, speicher }: { daten: ZubehoerDaten; api?: Api; start?: readonly KatProdukt[]; speicher?: ReturnType<typeof browserSpeicher> }) {
  const client = useMemo(() => api ?? erstelleApi(), [api]); // stabil, sonst lädt der Effekt bei jedem Rendern neu
  const sp = speicher === undefined ? browserSpeicher() : speicher;
  const [liste, setListe] = useState<readonly (KatProdukt | null)[] | undefined>(start);
  const [drin, setDrin] = useState<string | null>(null);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    Promise.all(daten.produkte.map((s) => client<KatProdukt>(`/api/katalog/produkte/${encodeURIComponent(s)}`, { signal: ab.signal }).catch(() => null)))
      .then((r) => { if (!ab.signal.aborted) setListe(r); });
    return () => ab.abort();
  }, [client, daten.produkte, start]);
  if (!liste) {
    return <section className="bestellung-zubehoer">{daten.titel && <h2>{daten.titel}</h2>}<ul>{daten.produkte.map((s) => <li key={s}><a href={`/katalog/${encodeURIComponent(s)}`}>{s}</a></li>)}</ul></section>;
  }
  return (
    <section className="bestellung-zubehoer">
      {daten.titel && <h2>{daten.titel}</h2>}
      <ul>
        {liste.map((p) => p && (
          <li key={p.id} className="bestellung-zubehoer-eintrag">
            <span className="bestellung-zubehoer-name">{p.titel}</span>
            <span className="bestellung-zubehoer-preis">{geld(p.preisCent, p.waehrung ?? "EUR")}</span>
            {p.optionen.length > 0 || p.varianten.length > 0
              ? <a className="bestellung-knopf" href={`/katalog/${encodeURIComponent(p.slug)}`}>Auswählen</a>
              : <button type="button" className="bestellung-knopf" disabled={!p.lieferbar} onClick={() => { inDenKorb(p, null, sp); setDrin(p.id); }}>{drin === p.id ? "Im Warenkorb" : "In den Warenkorb"}</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export const bloecke: BlockDef[] = [
  { typ: "bestellung.kaufen", titel: "Kaufen", ansicht: ({ daten }: { daten: KaufenDaten }) => <Kaufen daten={daten} /> },
  { typ: "bestellung.zubehoer", titel: "Zubehör", ansicht: ({ daten }: { daten: ZubehoerDaten }) => <Zubehoer daten={daten} /> },
];
