// Umstellung S3 (Shop) → Kernel (U-s3, Spec docs/plan/status/U-s3.md, docs/kernel/umstellung/u02-s3.md). Reine Funktionen (getestet) und der
// Datenschritt gegen die öffentlichen Modul-APIs. Quelle der Dateien: site.json, about.json, client.json im Ordner --quelle (seit U-loeschen nicht mehr in clients/<slug>/), Quelle der
// Daten: die alte S3-Datenbank (nur lesend, READ ONLY). Muster: bin/s2-umstellen-lib.mjs.
// Herkunft der Texte (Widerruf, Versand, AGB, Datenschutz, Impressum, Wunschstück): skeletons/s3-shop/frontend (shop00 b7ea351), hier an den
// Kernel angepasst (keine Stripe-Reservierung, kein „Annahme“-Schritt). Alle Rechtstexte sind ungeprüfte Entwürfe.
// Saos-Werte (Steuersätze, Versandarten, Fristen) werden NIE erfunden: sie bleiben null.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const FREMDE_BLOECKE = ["kontakt.formular"];
export const STAND = "2026-12-16T00:00:00Z";

/** Fontsource-Pakete (OFL-1.1, nur gemeldet): Schriftfamilie, Datei im Paket und Gewichtsbereich. `null` = bewusst weggelassen. */
export const SCHRIFTEN = {
  figtree: { paket: "@fontsource-variable/figtree", familie: "Figtree Variable", datei: "figtree-latin-wght-normal.woff2", gewicht: "300 900" },
  texturina: { paket: "@fontsource-variable/texturina", familie: "Texturina Variable", datei: "texturina-latin-wght-normal.woff2", gewicht: "100 900" },
  // Markenschrift nur im Logo-Schriftzug; das Logo ist ein SVG (siehe Weggelassen in docs/plan/status/U-s3.md)
  "pirata-one": null,
};

/** S3-Token (`--color-*`) → Kernel-Token. Alles andere landet in `ausgelassen`. `line` ist im Kernel für beide Looks gleich (Standard abgeleitet). */
export const TOKEN_ABBILDUNG = {
  background: "bg", "on-surface": "text", "on-surface-variant": "text-soft", "primary-fixed-dim": "accent", "on-primary-container": "on-accent",
  "nav-badge-glow": "glow", "surface-container-low": "tint", gold: "eyebrow", outline: "line-strong",
};

const LAENDER = { deutschland: "DE", österreich: "AT", oesterreich: "AT", schweiz: "CH" };

export function schriftenAusSite(site) {
  const f = site.theme?.fonts ?? {};
  const out = [];
  for (const rolle of ["sans", "display", "brand"]) {
    const name = f[rolle];
    if (!name) continue;
    if (!(name in SCHRIFTEN)) throw new Error(`Schrift '${name}' ist nicht in der Tabelle (bin/s3-umstellen-lib.mjs)`);
    const s = SCHRIFTEN[name];
    if (s && !out.some((x) => x.paket === s.paket)) out.push(s);
  }
  return out;
}

/** Farben eines Looks (`--color-*`) → Kernel-Tokens; gibt auch die nicht abbildbaren Namen zurück. */
export function farbenAus(look) {
  const tokens = {};
  const ungenutzt = [];
  for (const [k, v] of Object.entries(look ?? {})) {
    const name = k.replace(/^--color-/, "");
    if (TOKEN_ABBILDUNG[name]) tokens[TOKEN_ABBILDUNG[name]] = v;
    else ungenutzt.push(name);
  }
  return { tokens, ungenutzt };
}

const zeilenText = (s) => s.replace(/\s*\n\s*/g, ", ");

/** Navigation des Rahmens (auch für die Produktseiten des Katalogs): Pfade der Seiten und Module. */
export const navigationAusSite = () => [
  { label: "Shop", pfad: "/katalog" },
  { label: "Wunschstück", pfad: "/anfrage" },
  { label: "Über mich", pfad: "/ueber-mich" },
  { label: "Warenkorb", pfad: "/bestellung/warenkorb" },
];

/** Text von Saos (2026-12-16/17) für Kleinunternehmer in Deutschland, § 19 UStG. Für andere Länder nennt Saos den Text, bis dahin keiner. */
export const KLEINUNTERNEHMER_DE = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";
/** Deutsche Anschrift = fünfstellige PLZ vor dem Ort (AT hat vier Stellen). */
const deutscheAnschrift = (adresse) => /(?:^|[\s,])\d{5}\s+\S/.test(adresse);
/** Hinweistext für Kleinunternehmer (`legal.smallBusiness`) in Deutschland, sonst `null`. */
export function kleinunternehmerHinweis(legal) {
  return legal.smallBusiness === true && deutscheAnschrift(legal.address ?? "") ? KLEINUNTERNEHMER_DE : null;
}

/** tenant.json im Kernel-Format. `webPort` für die lokale Basis-URL, der Betrieb setzt die echte Domain. */
export function tenantAusSite(site, client, { webPort = 8080 } = {}) {
  const legal = site.legal;
  const hell = farbenAus(site.theme.light);
  const dunkel = farbenAus(site.theme.dark);
  const schriften = schriftenAusSite(site);
  const display = SCHRIFTEN[site.theme.fonts?.display ?? ""];
  const body = SCHRIFTEN[site.theme.fonts?.sans ?? ""];
  const tokens = {
    ...hell.tokens,
    ...(display ? { "font-display": `"${display.familie}", Georgia, serif` } : {}),
    ...(body ? { "font-body": `"${body.familie}", system-ui, sans-serif` } : {}),
  };
  const land = LAENDER[(legal.shipsTo ?? "Deutschland").toLowerCase()];
  if (!land) throw new Error(`legal.shipsTo '${legal.shipsTo}': Land nicht in der Tabelle (bin/s3-umstellen-lib.mjs)`);
  const basisUrl = `http://localhost:${webPort}`;
  const ku = kleinunternehmerHinweis(legal);
  const kuFeld = ku ? { kleinunternehmerHinweis: ku } : {};
  const texte = site.texts?.de ?? {};
  const logo = "/logo.svg";
  const navigation = navigationAusSite();
  const rahmen = { logo, ...(texte["nav.footerMade"] ? { fusszeile: texte["nav.footerMade"] } : {}), navigation };
  return {
    slug: client.slug,
    auslieferung: "kernel",
    sprachen: ["de"],
    marke: { name: site.brand.name, rechtlicherName: legal.name, adresse: zeilenText(legal.address), email: legal.email },
    theme: {
      tokens,
      dunkel: dunkel.tokens,
      // S3 `theme.default: dark` = Standard-Look nachts; der Kernel kennt ihn seit U-s4 (`theme.standardLook`), Besucher wechseln über data-look
      ...(site.theme.default === "dark" ? { standardLook: "dunkel" } : {}),
      schriften: schriften.map((s) => ({ familie: s.familie, datei: `/fonts/${s.datei}`, gewicht: s.gewicht })),
    },
    module: {
      inhalte: {
        startseite: "start",
        fremdeBloecke: FREMDE_BLOECKE,
        rahmen: {
          ...rahmen,
          fusslinks: [{ label: "Versand", pfad: "/versand" }, { label: "Widerruf", pfad: "/widerruf" }],
        },
      },
      // Kein Tracking, keine fremden Server; der Warenkorb liegt im Browser (nötiger Speicher), kein Banner.
      "web-kit": { consent: false },
      medien: {},
      // Saos-Werte: null, bis sie festgelegt sind. Ohne sie ist die Kasse „nicht eingerichtet“.
      katalog: {
        waehrung: "EUR",
        steuersaetze: null,
        ...kuFeld,
        bestandswarnungAb: null,
        produktseite: {
          warenkorbPfad: "/bestellung/warenkorb",
          verweise: [{ text: "Bewertungen lesen und schreiben", pfad: "/bewertungen/{id}" }],
          rahmen: {
            name: site.brand.name, logo, navigation, ...(rahmen.fusszeile ? { fusszeile: rahmen.fusszeile } : {}),
            fusslinks: [{ label: "AGB", pfad: "/dsgvo/agb" }, { label: "Versand", pfad: "/versand" }, { label: "Widerruf", pfad: "/widerruf" }],
          },
        },
      },
      bestellung: {
        gastCheckout: true,
        versandarten: null,
        linkTage: null,
        verfallStunden: null,
        nachfassStunden: null,
        lieferlaender: [land],
        inhaberMail: legal.email,
        basisUrl,
        ...kuFeld,
      },
      zahlung: { anbieter: "fake", waehrung: "EUR" },
      rechnungen: {
        firma: { name: legal.name, adresse: zeilenText(legal.address), email: legal.email },
        ...kuFeld,
        lieferschein: {
          ...(site.documents?.thanks ? { schlusssatz: site.documents.thanks } : {}),
          ...(site.documents?.packingNote ? { hinweis: site.documents.packingNote } : {}),
        },
      },
      reklamation: { fristTage: null },
      bewertungen: {},
      kontakt: { empfaenger: legal.email },
      newsletter: { basisUrl },
    },
  };
}

/** Alles aus site.json/about.json, was im Kernel-Kunden keine Stelle hat (für die Ausgabe von `dateien` und den Test). */
export function ausgelassenAusSite(site) {
  const aus = [];
  const hell = farbenAus(site.theme.light);
  const dunkel = farbenAus(site.theme.dark);
  const namen = [...new Set([...hell.ungenutzt, ...dunkel.ungenutzt])];
  aus.push(`theme.light/dark: Farben ohne Kernel-Token (${namen.join(", ")}); outline-variant → line: gleich in beiden Looks, Standard abgeleitet`);
  aus.push("theme.css (mondnacht.css): Wandbild, Nebel, Bühnenfarben (Selektoren der S3-Oberfläche)");
  aus.push("theme.frame: Tribal-Rahmen um Produktfotos (Dekoration, katalog `bildrahmen` nicht gebaut)");
  aus.push("theme.arch: Spitzbogen-Maske auf „Über mich“ (photo ist null)");
  aus.push("theme.ornament (moon), theme.placeholder (yarn): Mondsichel und Garnknäuel");
  aus.push("theme.fonts.brand (pirata-one): Markenschrift nur im Logo-Schriftzug (Logo ist ein SVG)");
  aus.push("locale.default, texts.en: Seiten nur deutsch");
  aus.push("legal.taxNumber: keine UID, kommt nicht auf die Rechnung; Impressum nennt sie");
  if (site.legal.smallBusiness === true && !kleinunternehmerHinweis(site.legal)) aus.push("legal.smallBusiness: Kleinunternehmer-Hinweis für dieses Land nicht bekannt (Saos)");
  const genutzt = new Set(["nav.footerMade", "shop.landingEyebrow", "shop.landingTagline", "shop.landingCredit", "shop.heroEyebrow", "shop.heroTitle", "shop.heroText",
    "shop.reqMessagePlaceholder", "legal.agbProductTitle", "legal.agbProductText", "legal.withdrawalExample"]);
  const rest = Object.keys(site.texts?.de ?? {}).filter((k) => !genutzt.has(k));
  aus.push(`texts.de ohne Stelle: ${rest.join(", ")}`);
  return aus;
}

const text = (daten) => ({ typ: "inhalte.text", daten });

/** Startseite: Fotobühne mit Wandbild, Einleitung. (Newsletter-Anmeldung hängt der Export ans Ende.) */
export function startSeiteAusSite(site) {
  const t = site.texts?.de ?? {};
  const bild = site.brand.shareImage;
  return {
    titel: `${site.brand.name} · Handgehäkelt`,
    beschreibung: site.brand.description,
    veroeffentlicht: true,
    bloecke: [
      {
        typ: "inhalte.fotobuehne",
        daten: {
          bilder: [{ src: `/${bild}`, alt: "Eine Kapellenruine im Nebel, im Fenster steht der Mond" }],
          ...(t["shop.landingEyebrow"] ? { ueberzeile: t["shop.landingEyebrow"] } : {}),
          titel: site.brand.name,
          ...(t["shop.landingTagline"] ? { text: t["shop.landingTagline"] } : {}),
          ...(t["shop.landingCredit"] ? { hinweis: t["shop.landingCredit"] } : {}),
        },
      },
      text({
        ...(t["shop.heroEyebrow"] ? { ueberzeile: t["shop.heroEyebrow"] } : {}),
        titel: t["shop.heroTitle"] ?? site.brand.name,
        text: t["shop.heroText"] ?? site.brand.description,
      }),
    ],
  };
}

export function ueberMichSeiteAusAbout(about) {
  return {
    titel: about.eyebrow,
    beschreibung: about.intro.slice(0, 280),
    veroeffentlicht: true,
    bloecke: [
      text({ ueberzeile: about.eyebrow, titel: about.title, text: about.intro }),
      ...about.sections.map((s) => text({ titel: s.title, text: s.text })),
      ...(about.facts?.length ? [{ typ: "inhalte.fakten", daten: { eintraege: about.facts.map((f) => ({ label: f.label, wert: f.value })) } }] : []),
      ...(about.signature ? [text({ text: about.signature })] : []),
    ],
  };
}

/** Wunschstück: Text und Kontaktformular (Block kontakt.formular, Altcha und Empfänger bestimmt das Modul kontakt). */
export function anfrageSeiteAusSite(site) {
  const t = site.texts?.de ?? {};
  return {
    titel: "Wunschstück anfragen",
    beschreibung: "Andere Größe, deine Lieblingsfarbe oder eine ganz eigene Idee? Schreib mir, was du dir vorstellst.",
    veroeffentlicht: true,
    bloecke: [
      text({
        ueberzeile: "Sonderwunsch", titel: "Etwas ganz für dich",
        text: "Andere Größe, deine Lieblingsfarbe oder eine ganz eigene Idee? Schreib mir, was du dir vorstellst. Ich melde mich per Mail mit einem Vorschlag und Preis.",
      }),
      {
        typ: "kontakt.formular",
        daten: { titel: "Was wünschst du dir?", ...(t["shop.reqMessagePlaceholder"] ? { platzhalter: t["shop.reqMessagePlaceholder"] } : {}), knopf: "Anfrage senden" },
      },
    ],
  };
}

const adresse = (legal) => `${legal.name}, ${zeilenText(legal.address)}, E-Mail: ${legal.email}`;

export function widerrufSeiteAusSite(site) {
  const legal = site.legal;
  const t = site.texts?.de ?? {};
  const a = adresse(legal);
  return {
    titel: "Widerrufsbelehrung",
    beschreibung: "Widerrufsrecht und Muster-Widerrufsformular (Entwurf, nicht rechtlich geprüft).",
    veroeffentlicht: true,
    bloecke: [
      text({ ueberzeile: `Stand: ${legal.updated} · Entwurf, rechtlich nicht geprüft`, titel: "Widerrufsbelehrung", text: "Dieser Text ist eine Vorlage und noch nicht rechtlich geprüft. Vor dem Livegang prüfen lassen." }),
      text({
        titel: "Widerrufsrecht",
        text: `Du hast das Recht, binnen vierzehn Tagen ohne Angabe von Gründen diesen Vertrag zu widerrufen.\n\nDie Widerrufsfrist beträgt vierzehn Tage ab dem Tag, an dem du oder ein von dir benannter Dritter, der nicht der Beförderer ist, die Waren in Besitz genommen hast bzw. hat.\n\nUm dein Widerrufsrecht auszuüben, musst du mich (${a}) mittels einer eindeutigen Erklärung (z. B. ein mit der Post versandter Brief oder E-Mail) über deinen Entschluss, diesen Vertrag zu widerrufen, informieren. Du kannst dafür das unten stehende Muster-Widerrufsformular verwenden, das jedoch nicht vorgeschrieben ist.\n\nZur Wahrung der Widerrufsfrist reicht es aus, dass du die Mitteilung über die Ausübung des Widerrufsrechts vor Ablauf der Widerrufsfrist absendest.`,
      }),
      text({
        titel: "Folgen des Widerrufs",
        text: "Wenn du diesen Vertrag widerrufst, habe ich dir alle Zahlungen, die ich von dir erhalten habe, einschließlich der Lieferkosten (mit Ausnahme der zusätzlichen Kosten, die sich daraus ergeben, dass du eine andere Art der Lieferung als die von mir angebotene, günstigste Standardlieferung gewählt hast), unverzüglich und spätestens binnen vierzehn Tagen ab dem Tag zurückzuzahlen, an dem die Mitteilung über deinen Widerruf dieses Vertrags bei mir eingegangen ist. Für diese Rückzahlung verwende ich dasselbe Zahlungsmittel, das du bei der ursprünglichen Transaktion eingesetzt hast, es sei denn, mit dir wurde ausdrücklich etwas anderes vereinbart; in keinem Fall werden dir wegen dieser Rückzahlung Entgelte berechnet.\n\nIch kann die Rückzahlung verweigern, bis ich die Waren wieder zurückerhalten habe oder bis du den Nachweis erbracht hast, dass du die Waren zurückgesandt hast, je nachdem, welches der frühere Zeitpunkt ist.\n\nDu hast die Waren unverzüglich und in jedem Fall spätestens binnen vierzehn Tagen ab dem Tag, an dem du mich über den Widerruf dieses Vertrags unterrichtest, an mich zurückzusenden oder zu übergeben. Die Frist ist gewahrt, wenn du die Waren vor Ablauf der Frist von vierzehn Tagen absendest.\n\n[Entscheiden und eintragen:] Du trägst die unmittelbaren Kosten der Rücksendung der Waren.\n\nDu musst für einen etwaigen Wertverlust der Waren nur aufkommen, wenn dieser Wertverlust auf einen zur Prüfung der Beschaffenheit, Eigenschaften und Funktionsweise der Waren nicht notwendigen Umgang mit ihnen zurückzuführen ist.",
      }),
      text({
        titel: "Ausschluss des Widerrufsrechts",
        text: `Das Widerrufsrecht besteht nicht bei Verträgen zur Lieferung von Waren, die nicht vorgefertigt sind und für deren Herstellung eine individuelle Auswahl oder Bestimmung durch dich maßgeblich ist oder die eindeutig auf deine persönlichen Bedürfnisse zugeschnitten sind${t["legal.withdrawalExample"] ? ` (${t["legal.withdrawalExample"]})` : ""}.`,
      }),
      text({
        titel: "Muster-Widerrufsformular",
        text: `(Wenn du den Vertrag widerrufen willst, dann fülle bitte dieses Formular aus und sende es zurück.)\n\nAn ${a}\n\nHiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag über den Kauf der folgenden Waren (*) / die Erbringung der folgenden Dienstleistung (*)\n\n— Bestellt am (*) / erhalten am (*)\n— Name des/der Verbraucher(s)\n— Anschrift des/der Verbraucher(s)\n— Unterschrift des/der Verbraucher(s) (nur bei Mitteilung auf Papier)\n— Datum\n\n(*) Unzutreffendes streichen.`,
      }),
    ],
  };
}

export function versandSeiteAusSite(site) {
  const legal = site.legal;
  return {
    titel: "Versand & Zahlung",
    beschreibung: "Versand, Lieferzeit und Zahlung (Entwurf, nicht rechtlich geprüft).",
    veroeffentlicht: true,
    bloecke: [
      text({ ueberzeile: `Stand: ${legal.updated} · Entwurf, rechtlich nicht geprüft`, titel: "Versand & Zahlung", text: "Dieser Text ist eine Vorlage und noch nicht rechtlich geprüft. Vor dem Livegang prüfen lassen." }),
      text({
        titel: "Versand",
        text: `Ich verschicke nach ${legal.shipsTo}. Die Versandkosten zeigt dir der Warenkorb vor der Bestellung.\n\nVorrätige Stücke (Einzelstücke und „noch n da“) gehen innerhalb von ${legal.deliveryDays} nach deiner Bestellung raus. Stücke „auf Bestellung“ häkle ich erst für dich; die Fertigungszeit steht am Artikel. Sobald das Paket unterwegs ist, findest du die Sendungsnummer auf deiner Bestellseite.`,
      }),
      text({
        titel: "Zahlung",
        text: `[Zahlungsanbieter eintragen, z. B. Karte oder Apple Pay über den Anbieter, der mit dem Betrieb festgelegt wird.]\n\n${legal.smallBusiness ? "Als Kleinunternehmerin (§ 19 UStG) weise ich keine Umsatzsteuer aus." : "Alle Preise enthalten die gesetzliche Umsatzsteuer."} Die Rechnung kommt per E-Mail.`,
      }),
    ],
  };
}

/** Rechtstexte im Body-Format von POST /api/dsgvo/rechtstexte (Markdown-Untermenge), Entwürfe mit Platzhaltern. */
export function rechtstexteAusSite(site, gueltigAb = STAND) {
  const legal = site.legal;
  const t = site.texts?.de ?? {};
  const verkaeufer = `${legal.name}\n${legal.address.split(/,\s*|\n/).join("\n")}`;
  const entwurf = `**Entwurf.** Dieser Text ist eine Vorlage und noch nicht rechtlich geprüft (Stand ${legal.updated}). Vor dem Livegang prüfen lassen.`;
  const recht = (art, titel, inhalt) => ({ art, version: "1", sprache: "de", titel, gueltigAb, inhalt });
  const steuer = legal.vatId ? `Umsatzsteuer-Identifikationsnummer gemäß § 27a UStG: ${legal.vatId}` : legal.taxNumber ? `Steuernummer: ${legal.taxNumber}` : "";
  return {
    impressum: recht("impressum", "Impressum", [
      entwurf, "## Angaben gemäß § 5 DDG", verkaeufer, "## Kontakt", `E-Mail: ${legal.email}${legal.phone ? `\nTelefon: ${legal.phone}` : ""}`,
      ...(steuer ? ["## Steuern", `${steuer}${legal.smallBusiness ? "\nKleinunternehmerin im Sinne von § 19 UStG." : ""}`] : []),
      "## Verbraucherstreitbeilegung", "Ich bin nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.",
      "## Verantwortlich für den Inhalt", `${legal.name}, Anschrift wie oben.`,
    ].join("\n\n")),
    datenschutz: recht("datenschutz", "Datenschutzerklärung", [
      entwurf, "## 1. Verantwortliche", `${verkaeufer}\nE-Mail: ${legal.email}`,
      "## 2. Kurz gesagt", "Ich verarbeite nur, was für deine Bestellung nötig ist. Es gibt kein Tracking, keine Werbe-Cookies und keine Analyse-Tools. Schriften werden von diesem Server geladen, nicht von Google.",
      "## 3. Besuch der Website", "Beim Aufruf verarbeitet der Server technisch notwendige Daten (IP-Adresse, Zeitpunkt, aufgerufene Seite, Browser), um die Seite auszuliefern und vor Missbrauch zu schützen. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO. [Name und Anschrift des Hosters eintragen; mit dem Hoster besteht ein Vertrag zur Auftragsverarbeitung.]\n\nIm Speicher deines Browsers (localStorage) liegen nur dein Warenkorb und die Anzeige-Einstellung. Das ist für die Funktion nötig (§ 25 Abs. 2 TDDDG) und verlässt deinen Browser nicht.",
      "## 4. Bestellung", "Für eine Bestellung verarbeite ich Name, Lieferadresse, E-Mail-Adresse, optional Telefonnummer und Hinweis sowie die bestellten Stücke. Rechtsgrundlage ist die Vertragserfüllung (Art. 6 Abs. 1 lit. b DSGVO). Die Adresse gebe ich an den Versanddienstleister weiter, soweit das für die Zustellung nötig ist.\n\nRechnungen und Bestelldaten bewahre ich so lange auf, wie es Handels- und Steuerrecht verlangen (bis zu 10 Jahre, § 147 AO, § 257 HGB; Art. 6 Abs. 1 lit. c DSGVO).",
      "## 5. Bezahlung", "[Zahlungsanbieter mit Name, Anschrift, Datenübermittlung und Rechtsgrundlage eintragen, sobald er festgelegt ist.]",
      "## 6. E-Mails", "Bestätigungen und Rechnungen verschicke ich per E-Mail. [Versanddienst und Auftragsverarbeitung eintragen.]",
      "## 7. Nachrichten, Reklamationen, Bewertungen und Newsletter", "Wenn du ein Problem meldest, eine Anfrage schickst oder ein Stück bewertest, speichere ich deine Nachricht und die dazu nötigen Angaben, bis die Sache erledigt ist und keine Aufbewahrungspflicht mehr besteht. Den Newsletter bekommst du nur nach Bestätigung deiner Adresse; du kannst dich jederzeit abmelden.",
      "## 8. Deine Rechte", "Du hast das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung der Verarbeitung, Datenübertragbarkeit und Widerspruch (Art. 15–21 DSGVO). Schreib mir dafür einfach eine E-Mail. Außerdem kannst du dich bei einer Datenschutz-Aufsichtsbehörde beschweren. [Zuständige Behörde am Wohnort der Verantwortlichen eintragen.]",
    ].join("\n\n")),
    agb: recht("agb", "Allgemeine Geschäftsbedingungen", [
      entwurf,
      "## § 1 Geltung", `Diese Bedingungen gelten für alle Bestellungen über diesen Shop. Vertragspartnerin ist:\n\n${verkaeufer}\nE-Mail: ${legal.email}\n\nDer Shop richtet sich an Verbraucherinnen und Verbraucher. Vertragssprache ist Deutsch.`,
      "## § 2 Vertragsschluss", "Die Darstellung der Stücke im Shop ist noch kein verbindliches Angebot. Mit dem Klick auf den Bezahl-Button im letzten Schritt gibst du ein verbindliches Angebot ab. [Entscheiden und eintragen: Zeitpunkt des Vertragsschlusses, z. B. mit der Bestätigung per E-Mail nach Zahlungseingang.]\n\nDen Vertragstext (Bestelldaten und diese AGB) speichere ich; die Bestelldaten findest du jederzeit über den Link in deiner E-Mail.",
      "## § 3 Preise und Versand", `Alle Preise sind Endpreise. ${legal.smallBusiness ? "Als Kleinunternehmerin im Sinne von § 19 UStG berechne ich keine Umsatzsteuer und weise sie nicht aus." : "Sie enthalten die gesetzliche Umsatzsteuer."} Dazu kommen die Versandkosten, die vor der Bestellung angezeigt werden. Ich liefere nach ${legal.shipsTo}. Details stehen unter „Versand & Zahlung“.`,
      "## § 4 Bezahlung", "[Zahlungsarten und Zeitpunkt der Belastung eintragen, sobald der Zahlungsanbieter festgelegt ist.]",
      ...(t["legal.agbProductTitle"] ? [`## ${t["legal.agbProductTitle"]}`, t["legal.agbProductText"] ?? ""] : []),
      "## § 6 Eigentumsvorbehalt", "Die Ware bleibt bis zur vollständigen Bezahlung mein Eigentum.",
      "## § 7 Widerrufsrecht", "Dir steht ein gesetzliches Widerrufsrecht zu, siehe Widerrufsbelehrung. Es gilt nicht für Stücke, die nach deinen individuellen Maßen oder Wünschen angefertigt werden (§ 312g Abs. 2 Nr. 1 BGB).",
      "## § 8 Gewährleistung", "Es gilt das gesetzliche Mängelhaftungsrecht.",
      "## § 9 Streitbeilegung", "Ich bin nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.",
    ].filter(Boolean).join("\n\n")),
  };
}

/** Alle Seiten des Kunden als `{ pfad: seite }` (Dateien clients/<slug>/inhalte/<pfad>.json). */
export function seitenAusSite(site, about) {
  return {
    start: startSeiteAusSite(site),
    "ueber-mich": ueberMichSeiteAusAbout(about),
    anfrage: anfrageSeiteAusSite(site),
    widerruf: widerrufSeiteAusSite(site),
    versand: versandSeiteAusSite(site),
  };
}

/** Seiten (`inhalte/*.json`) und Rechtstexte (`rechtstexte/*.json`) eines Kernel-Kunden: genau die Ausgabe von `dateien`. */
export function seitenUndRechtstexteAusOrdner(ordner) {
  const lies = (unter) => {
    const d = join(ordner, unter);
    if (!existsSync(d)) return {};
    return Object.fromEntries(readdirSync(d).filter((f) => f.endsWith(".json")).sort().map((f) => [f.slice(0, -5), JSON.parse(readFileSync(join(d, f), "utf8"))]));
  };
  return { seiten: lies("inhalte"), rechtstexte: lies("rechtstexte") };
}

// --- Daten aus der alten S3-Datenbank --------------------------------------------------------------------------------------------

/** Wie `slugAus` in module/katalog (gleiche Regel, damit die Adressen zu den Slugs der Seiten passen). */
export const slugAus = (sku) => sku.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");

/**
 * Liest die alten Tabellen in einer READ ONLY-Transaktion. `pg` kommt vom Aufrufer (der Client ist verbunden), damit hier nichts importiert wird.
 * Nicht gelistete Artikel (`listed = false`, individuelle Angebote) und Bilder werden nicht übernommen.
 */
export async function leseAlt(client) {
  await client.query("BEGIN READ ONLY");
  try {
    const produkte = (await client.query(
      `SELECT id, sku, title, description, category, price_cents, vat_rate::float8 AS vat_rate, stock, active, production_days, listed
         FROM shop_products ORDER BY created_at, sku`)).rows;
    const varianten = (await client.query(
      `SELECT product_id, label, stock, price_delta_cents, position, active FROM shop_product_variants ORDER BY product_id, position, label`)).rows;
    const codes = (await client.query(
      `SELECT code, percent_off, amount_off_cents, min_order_cents, max_uses, valid_until, active FROM shop_discount_codes ORDER BY code`)).rows;
    return { produkte, varianten, codes };
  } finally {
    await client.query("ROLLBACK");
  }
}

/** Alte Zeilen → Bodies für katalog und bestellung. `steuersatz` kommt vom Aufrufer (Saos); hier wird keiner erfunden. */
export function katalogAusAlt(alt) {
  const uebersprungen = [];
  const jeProdukt = new Map();
  for (const v of alt.varianten) jeProdukt.set(v.product_id, [...(jeProdukt.get(v.product_id) ?? []), v]);
  const produkte = [];
  for (const p of alt.produkte) {
    if (!p.listed) { uebersprungen.push(`${p.sku}: nicht gelistet (individuelles Angebot)`); continue; }
    const vs = (jeProdukt.get(p.id) ?? []).filter((v) => v.price_delta_cents >= 0);
    const fertigung = p.stock === null && p.production_days ? p.production_days : null;
    produkte.push({
      altSatz: p.vat_rate,
      produkt: {
        sku: p.sku, slug: slugAus(p.sku), titel: p.title, beschreibung: p.description ?? "", kategorie: p.category, preisCent: p.price_cents,
        bestand: p.stock, aktiv: p.active, fertigungTage: fertigung,
      },
      varianten: vs.map((v, i) => ({ label: v.label.slice(0, 60), aufpreisCent: v.price_delta_cents, bestand: v.stock, aktiv: v.active, merkmale: {}, position: i })),
    });
    for (const v of (jeProdukt.get(p.id) ?? []).filter((x) => x.price_delta_cents < 0)) uebersprungen.push(`${p.sku}/${v.label}: negativer Aufpreis`);
  }
  return { produkte, uebersprungen };
}

export function rabatteAusAlt(alt) {
  return alt.codes.map((c) => ({
    code: c.code,
    ...(c.percent_off !== null ? { prozent: c.percent_off } : { betragCent: c.amount_off_cents }),
    mindestwertCent: c.min_order_cents, maxNutzungen: c.max_uses, gueltigBis: c.valid_until ? new Date(c.valid_until).toISOString() : null, aktiv: c.active,
  }));
}

/** Gleicher Inhalt, egal in welcher Schlüsselreihenfolge. */
const kanon = (v) => (Array.isArray(v) ? v.map(kanon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, kanon(v[k])])) : v);
const gleichJson = (a, b) => JSON.stringify(kanon(a)) === JSON.stringify(kanon(b));

/**
 * Überträgt Katalog, Rabattcodes, Seiten und Rechtstexte über die öffentlichen APIs. Idempotent: ein zweiter Lauf schreibt nichts.
 * `api(methode, pfad, body?)` → { status, json }.
 * `steuersaetze`: die Sätze des Mandanten (tenant.json, Saos); `null` = Katalog wird übersprungen („Steuersätze fehlen (Saos)“).
 * `steuersatz`: fester Satz für alle Produkte (Saos) oder `"quelle"` = der alte Satz je Produkt. Ein Satz außerhalb von `steuersaetze` überspringt das Produkt.
 * `kleinunternehmer` (tenant.json hat `kleinunternehmerHinweis`): keine Steuersätze nötig, jedes Produkt bekommt Satz 0.
 * Gibt eine Bilanz ohne Personendaten zurück, wirft nur bei unerwarteten Antworten.
 */
export async function uebertrage({ alt, seiten, rechtstexte }, api, { steuersaetze = null, steuersatz = null, kleinunternehmer = false, log = () => {} } = {}) {
  const bilanz = { katalog: "uebersprungen", produkte: 0, varianten: 0, rabatte: 0, seiten: 0, rechtstexte: 0, uebersprungen: [] };
  class NichtEingerichtet extends Error {}
  const erwarte = (r, ok, was) => {
    if (r.status === 409 && r.json?.fehler?.details?.grund === "nicht_eingerichtet") throw new NichtEingerichtet(was);
    if (!ok.includes(r.status)) throw new Error(`${was}: Status ${r.status} ${JSON.stringify(r.json?.fehler ?? r.json).slice(0, 300)}`);
    return r;
  };

  // Katalog
  if (!alt) {
    log("Keine Quelldatenbank angegeben: Katalog und Rabattcodes werden übersprungen");
  } else if (!kleinunternehmer && (!steuersaetze || steuersatz === null)) {
    log(`Steuersätze fehlen (Saos): Katalog wird übersprungen${steuersaetze ? " (--steuersatz oder --steuersatz-aus-quelle angeben)" : ""}`);
  } else try {
    bilanz.katalog = "geschrieben";
    const k = katalogAusAlt(alt);
    bilanz.uebersprungen.push(...k.uebersprungen);
    for (const { produkt, varianten, altSatz } of k.produkte) {
      const sku = produkt.sku;
      const satz = kleinunternehmer ? 0 : steuersatz === "quelle" ? altSatz : steuersatz;
      if (!kleinunternehmer && !steuersaetze.includes(satz)) { bilanz.uebersprungen.push(`${sku}: Steuersatz ${satz} steht nicht in katalog.steuersaetze (Saos)`); continue; }
      const gesucht = erwarte(await api("GET", `/api/katalog/admin/produkte?q=${encodeURIComponent(sku)}&limit=50`), [200], `Produkt ${sku} suchen`);
      const hit = gesucht.json.produkte.find((x) => x.sku === sku);
      const body = { ...produkt, steuersatz: satz, optionen: [], pfandCent: null };
      let id;
      if (!hit) {
        id = erwarte(await api("POST", "/api/katalog/produkte", body), [201], `Produkt ${sku} anlegen`).json.id;
        bilanz.produkte++;
      } else {
        id = hit.id;
        const d = erwarte(await api("GET", `/api/katalog/admin/produkte/${id}`), [200], `Produkt ${sku} lesen`).json;
        const gleich = d.titel === body.titel && d.kategorie === body.kategorie && d.preisCent === body.preisCent && d.steuersatz === body.steuersatz && d.slug === body.slug
          && d.aktiv === body.aktiv && d.bestand === body.bestand && (d.beschreibung ?? "") === body.beschreibung && (d.fertigungTage ?? null) === body.fertigungTage;
        if (!gleich) {
          const { sku: _s, ...ersetzen } = body;
          erwarte(await api("PUT", `/api/katalog/produkte/${id}`, ersetzen), [200], `Produkt ${sku} ersetzen`);
          bilanz.produkte++;
        }
      }
      const d = erwarte(await api("GET", `/api/katalog/admin/produkte/${id}`), [200], `Produkt ${sku} lesen`).json;
      for (const v of varianten) {
        const da = d.varianten.find((x) => x.label === v.label);
        const body2 = { label: v.label, sku: null, aufpreisCent: v.aufpreisCent, merkmale: {}, bestand: v.bestand, aktiv: v.aktiv };
        if (!da) { erwarte(await api("POST", `/api/katalog/produkte/${id}/varianten`, body2), [201], `Variante ${sku}/${v.label} anlegen`); bilanz.varianten++; }
        else if (da.aufpreisCent !== v.aufpreisCent || da.aktiv !== v.aktiv || da.bestand !== v.bestand) {
          erwarte(await api("PUT", `/api/katalog/produkte/${id}/varianten/${da.id}`, body2), [200], `Variante ${sku}/${v.label} ändern`); bilanz.varianten++;
        }
      }
    }
    // Rabattcodes (Prozent oder Betrag): anlegen, bei Abweichung die änderbaren Felder nachziehen
    const vorhanden = await api("GET", "/api/bestellung/rabatte");
    if (vorhanden.status === 200) {
      for (const r of rabatteAusAlt(alt)) {
        const da = vorhanden.json.rabatte.find((x) => x.code === r.code);
        if (!da) { erwarte(await api("POST", "/api/bestellung/rabatte", r), [201], "Rabattcode anlegen"); bilanz.rabatte++; continue; }
        const aend = {};
        if (da.aktiv !== r.aktiv) aend.aktiv = r.aktiv;
        if (da.mindestwertCent !== r.mindestwertCent) aend.mindestwertCent = r.mindestwertCent;
        if ((da.maxNutzungen ?? null) !== r.maxNutzungen) aend.maxNutzungen = r.maxNutzungen;
        if ((da.gueltigBis ?? null) !== r.gueltigBis) aend.gueltigBis = r.gueltigBis;
        if (Object.keys(aend).length) { erwarte(await api("PUT", `/api/bestellung/rabatte/${da.id}`, aend), [200], "Rabattcode ändern"); bilanz.rabatte++; }
      }
    } else log("Modul bestellung nicht erreichbar: Rabattcodes übersprungen");
  } catch (e) {
    if (!(e instanceof NichtEingerichtet)) throw e;
    // Der Katalog des Mandanten hat noch keine Steuersätze (Wert von Saos in der tenant.json): überspringen, der Rest läuft.
    bilanz.katalog = "uebersprungen";
    log("Steuersätze fehlen (Saos): katalog antwortet 409 nicht_eingerichtet, Katalog wird übersprungen");
  }

  // Seiten
  for (const [pfad, seite] of Object.entries(seiten)) {
    const vorhanden = await api("GET", `/api/inhalte/admin/seiten/${pfad}`);
    if (vorhanden.status === 200 && gleichJson({ titel: vorhanden.json.titel, beschreibung: vorhanden.json.beschreibung, bloecke: vorhanden.json.bloecke, veroeffentlicht: vorhanden.json.veroeffentlicht }, seite)) continue;
    erwarte(await api("PUT", `/api/inhalte/seiten/${pfad}`, seite), [200], `Seite ${pfad} speichern`);
    bilanz.seiten++;
  }

  // Rechtstexte: nur, wenn die gültige Fassung anders ist
  for (const [art, t] of Object.entries(rechtstexte)) {
    const g = await api("GET", `/api/dsgvo/rechtstexte/${art}`);
    if (g.status === 200 && g.json?.inhalt === t.inhalt && g.json?.titel === t.titel) continue;
    const v = Number(g.json?.version ?? 0);
    const { gueltigAb: _g, ...ohneDatum } = t; // gilt ab jetzt (der Kernel lehnt Vergangenheit ab)
    erwarte(await api("POST", "/api/dsgvo/rechtstexte", { ...ohneDatum, version: String(Number.isFinite(v) ? v + 1 : 1) }), [200, 201], `Rechtstext ${art}`);
    bilanz.rechtstexte++;
  }
  return bilanz;
}
