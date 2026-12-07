import type { Route } from "../http/router";
import type { Aufbewahrung, ModulManifest } from "../manifest";

/**
 * Verzeichnis von Verarbeitungstätigkeiten (Art. 30 Abs. 1 DSGVO), erzeugt aus den `daten`-Blöcken der aktiven Module.
 * Enthält, was das Manifest weiß: Zweck, Kategorien personenbezogener Daten, Löschfrist, Ort (Modul/Tabelle).
 * Name und Kontakt des Verantwortlichen, Empfänger und Drittlandübermittlung stehen nicht im Manifest
 * und kommen mit den Rechtsseiten (k11) aus dem Mandanten.
 */
export interface VerzeichnisEintrag {
  readonly modul: string;
  readonly modulZweck: string;
  readonly tabelle: string;
  readonly zweck: string;
  readonly kategorien: readonly string[];
  readonly loeschfrist: string;
}

export interface Verarbeitungsverzeichnis {
  readonly eintraege: readonly VerzeichnisEintrag[];
  readonly markdown: string;
}

export function loeschfrist(a: Aufbewahrung): string {
  if (a === "gesetzlich") return "gesetzliche Aufbewahrungsfrist, danach Löschung; bei Löschantrag gesperrt/pseudonymisiert";
  if (a === "bis-loeschung") return "bis zur Löschung des Kontos";
  return `${a.tage} Tage`;
}

export function erstelleVerzeichnis(module: readonly { manifest: ModulManifest<any> }[]): Verarbeitungsverzeichnis {
  const eintraege: VerzeichnisEintrag[] = [];
  for (const { manifest: m } of module) {
    if (m.daten === "keine") continue;
    for (const d of m.daten) {
      eintraege.push({ modul: m.name, modulZweck: m.zweck, tabelle: `${m.name}.${d.tabelle}`, zweck: d.zweck, kategorien: d.personenbezug, loeschfrist: loeschfrist(d.aufbewahrung) });
    }
  }
  const zelle = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const markdown = [
    "# Verzeichnis von Verarbeitungstätigkeiten (Art. 30 DSGVO)",
    "",
    "Erzeugt aus den Manifesten der aktiven Module. Verantwortlicher, Empfänger und Drittländer: siehe Datenschutzerklärung.",
    "",
    "| Modul | Ort | Zweck | Kategorien | Löschfrist |",
    "|---|---|---|---|---|",
    ...eintraege.map((e) => `| ${e.modul} | \`${e.tabelle}\` | ${zelle(e.zweck)} | ${zelle(e.kategorien.join(", "))} | ${zelle(e.loeschfrist)} |`),
    "",
  ].join("\n");
  return { eintraege, markdown };
}

export function verzeichnisRoute(v: Verarbeitungsverzeichnis): Route {
  return { methode: "GET", pfad: "/api/kernel/verarbeitungsverzeichnis", recht: "kernel.admin", handler: () => v };
}
