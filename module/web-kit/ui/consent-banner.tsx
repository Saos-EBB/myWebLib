// Herkunft: webLab/web-kit/src/consent.ts (alte Website (privat) src/core/consent.ts, src/music/youtube.ts: Muster der Einwilligungs-Box),
// als React-Bausteine mit Tokens statt DOM-Box mit festen Farben. Entscheidungen laufen über `entscheide` (consent.ts).
import { Button } from "@mylib/web";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { abonniere, entscheide, stand, type ConsentUmgebung } from "./consent";

/** Ein Zweck, den der Kunde abfragt (Daten, nicht Code). `version` = Stand des Hinweistexts, geht ins Kernel-Log. */
export interface Zweck { readonly zweck: string; readonly titel: string; readonly text: string; readonly version: string }

/** Für Tests und Sonderfälle: Speicher/fetch ersetzen (Standard: localStorage, globales fetch). */
export type BannerUmgebung = Pick<ConsentUmgebung, "speicher" | "fetch">;

export interface BannerTexte { readonly titel: string; readonly alle: string; readonly notwendige: string; readonly auswahl: string; readonly datenschutz: string }
const TEXTE: BannerTexte = {
  titel: "Ihre Einwilligung", alle: "Alle erlauben", notwendige: "Nur Notwendige", auswahl: "Auswahl speichern", datenschutz: "Datenschutzerklärung",
};

/** Liest den Stand aller Zwecke als String (stabiler Snapshot). Ohne Browser-Speicher (Server, Static Export): alles offen. */
function useStand(zwecke: readonly string[], u: BannerUmgebung): readonly string[] {
  const lese = () => zwecke.map((z) => stand(z, u)).join(",");
  const offen = () => zwecke.map(() => "offen").join(",");
  const s = useSyncExternalStore(abonniere, lese, u.speicher ? lese : offen);
  return s === "" ? [] : s.split(",");
}

export function EinwilligungsBanner({ zwecke, angemeldet, datenschutzHref, texte, aktiv = true, umgebung = {} }: {
  zwecke: readonly Zweck[]; angemeldet: boolean; datenschutzHref: string; texte?: Partial<BannerTexte>;
  /** Config `consent`; aus = nichts. */
  aktiv?: boolean; umgebung?: BannerUmgebung;
}) {
  const t = { ...TEXTE, ...texte };
  const staende = useStand(zwecke.map((z) => z.zweck), umgebung);
  const [wahl, setWahl] = useState<Record<string, boolean>>({});
  const offene = zwecke.filter((_, i) => staende[i] === "offen");
  if (!aktiv || offene.length === 0) return null;
  const speichere = (erlaubt: (z: Zweck) => boolean) => {
    for (const z of offene) void entscheide(z.zweck, z.version, erlaubt(z), { ...umgebung, angemeldet });
  };
  return (
    <section className="web-kit-consent" role="region" aria-labelledby="web-kit-consent-titel">
      <h2 id="web-kit-consent-titel">{t.titel}</h2>
      <ul>
        {offene.map((z) => (
          <li key={z.zweck}>
            <label>
              <input type="checkbox" checked={wahl[z.zweck] === true} onChange={(e) => setWahl({ ...wahl, [z.zweck]: e.target.checked })} />
              <strong>{z.titel}</strong>
            </label>
            <p>{z.text}</p>
          </li>
        ))}
      </ul>
      <p><a href={datenschutzHref}>{t.datenschutz}</a></p>
      <div className="web-kit-consent-knoepfe">
        <Button variante="sekundaer" onClick={() => speichere(() => true)}>{t.alle}</Button>
        <Button variante="sekundaer" onClick={() => speichere(() => false)}>{t.notwendige}</Button>
        <Button variante="sekundaer" onClick={() => speichere((z) => wahl[z.zweck] === true)}>{t.auswahl}</Button>
      </div>
    </section>
  );
}

/** Platzhalter vor einem Fremddienst (Video, Karte): lädt `children` erst nach Einwilligung. Nie auf dem Server. */
export function VorDemLaden({ zweck, text, version, angemeldet, laden = "Laden", children, umgebung = {} }: {
  zweck: string; text: string; version: string; angemeldet: boolean; laden?: string; children: ReactNode; umgebung?: BannerUmgebung;
}) {
  const [s] = useStand([zweck], umgebung);
  if (s === "ja") return <>{children}</>;
  return (
    <div className="web-kit-vorladen">
      <p>{text}</p>
      <Button variante="sekundaer" onClick={() => void entscheide(zweck, version, true, { ...umgebung, angemeldet })}>{laden}</Button>
    </div>
  );
}

/** Für die Datenschutzseite: je Zweck ein Schalter, Widerruf so leicht wie Erteilung (Art. 7 Abs. 3 DSGVO). */
export function EinwilligungenVerwalten({ zwecke, angemeldet, aktiv = true, umgebung = {} }: {
  zwecke: readonly Zweck[]; angemeldet: boolean; aktiv?: boolean; umgebung?: BannerUmgebung;
}) {
  const staende = useStand(zwecke.map((z) => z.zweck), umgebung);
  if (!aktiv || zwecke.length === 0) return null;
  return (
    <ul className="web-kit-consent-liste">
      {zwecke.map((z, i) => (
        <li key={z.zweck}>
          <label>
            <input type="checkbox" checked={staende[i] === "ja"} onChange={(e) => void entscheide(z.zweck, z.version, e.target.checked, { ...umgebung, angemeldet })} />
            <strong>{z.titel}</strong>
          </label>
          <p>{z.text}</p>
        </li>
      ))}
    </ul>
  );
}
