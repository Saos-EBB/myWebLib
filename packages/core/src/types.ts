// Typen zum Steckbrief, Gegenstück zu client.schema.json (bei Änderungen beide anfassen)
export interface Pair { label: string; value: string }
export interface OptionValue { value: string; label: string; color?: string; priceDeltaCents?: number; text?: string; tokens?: Record<string, string> }
export interface ProductOption { key: string; label: string; values: OptionValue[] }
export interface Product {
  slug: string; name: string; priceCents: number; depositCents?: number;
  attributes?: Record<string, unknown>;
  options?: ProductOption[];
}
export type Block =
  | { type: "text"; text: string }
  | { type: "note"; text: string }
  | { type: "list"; items: string[] }
  | { type: "facts"; items: Pair[] }
  | { type: "options"; option: string }
  | { type: "buy"; jump?: { label: string; step: number } }
  | { type: "products"; title?: string; items: string[] };
export interface Step { id?: string; eyebrow?: string; title: string; text?: string; blocks?: Block[] }
// Abschnitte unter der Story, volle Breite (zu groß für ein Story-Panel)
// allergens: Codes aus der Legende des Abschnitts; fehlt das Feld, ist es unbekannt (Filter blendet das Gericht dann aus), [] = keine
export interface MenuItem { name: string; text?: string; priceCents?: number | number[]; tags?: string[]; allergens?: string[] }
// columns: Preisspalten (z. B. Größen); priceCents als Liste muss dann gleich lang sein
export interface MenuCategory { title: string; text?: string; columns?: string[]; items: MenuItem[] }
export interface GalleryImage { src: string; alt: string; caption?: string }
// tone "tint": Abschnitt als farbiges Band (Rhythmus auf langen Seiten)
interface SectionHead { id?: string; eyebrow?: string; title: string; text?: string; tone?: "tint" }
export type Section =
  // allergens: Legende (z. B. AT-Codes A–R), schaltet den Allergen-Filter ein
  | (SectionHead & { type: "menu"; note?: string; allergens?: { code: string; label: string }[]; categories: MenuCategory[] })
  // src: Datei in clients/<slug>/public/ (wird beim Build mitkopiert)
  | (SectionHead & { type: "gallery"; images: GalleryImage[] });
// Abschaltbare Module (Liste wie in YourBrand.TS tenant.types.ts). Muss zum enum in client.schema.json passen (Test).
export const MODULES = ["contact", "newsletter"] as const;
export type Module = (typeof MODULES)[number];
// s3 (Shop) / s4 (Community): client.json trägt nur die Identität, Inhalte liegen in site.json bzw. tenant.json
export interface ShellClient { slug: string; tier: "s3" | "s4"; name: string }
export type Weekday = "Mo" | "Di" | "Mi" | "Do" | "Fr" | "Sa" | "So";
// Strukturierte Angaben zum Geschäft für Suchmaschinen (JSON-LD, schema.org LocalBusiness), s1 und s2.
// Dieselben Angaben stehen sichtbar in page.specs: beim Ändern beide Stellen gleich halten.
export interface Business {
  // schema.org-Unterart, so genau wie möglich (Restaurant, Bakery, Electrician, …); ohne: LocalBusiness
  type?: string;
  address: { street: string; postalCode: string; city: string; country: string };
  // mit Ländervorwahl, z. B. "+43 732 123456"
  telephone?: string;
  openingHours?: { days: Weekday[]; opens: string; closes: string }[];
  priceRange?: string;
  servesCuisine?: string;
  // mindestens 5 Nachkommastellen
  geo?: { lat: number; lng: number };
}
export interface Client {
  slug: string;
  tier: "s2";
  name: string;
  lang: string;
  owner: { legalName: string; address: string; email: string };
  meta: { title: string; description: string; image?: string }; // image: Vorschaubild beim Teilen, Datei in public/
  theme: { tokens: Record<string, string>; fonts: string[] };
  nav?: { label: string; href: string }[];
  // Logo vor dem Namen im Header, Favicon; Dateien in clients/<slug>/public/
  brand?: { logo?: string; favicon?: string };
  products: Product[];
  commerce: { currency: "eur"; shippingCents: number; shippingCountries: string[]; buyLabel?: string };
  page: {
    product: string;
    sceneLabel?: string;
    // Fotos statt 3D-Szene: fester Kopf (genau ein Schritt) mit Fotos, die im Rahmen durchwechseln; Dateien in clients/<slug>/public/
    stage?: { images: { src: string; alt: string }[] };
    steps: Step[];
    sections?: Section[];
    // "sticky": Header und Footer kleben, immer sichtbar (Muster aus alte Website (privat): me, Reusable kopf-und-fussleiste-klebend)
    bars?: "sticky";
    // Schmuckbild (z. B. Logo-Motiv) aus clients/<slug>/public/: groß und blass im Kopf, klein vor den Abschnitts-Überschriften
    decor?: { image: string };
    specs?: { title: string; items: Pair[] };
    end?: { title: string; text?: string };
    footer?: string;
  };
  modules?: Module[];
  legal: { impressum: string[]; datenschutz: string[] };
  business?: Business;
}
// s1: Visitenkarte, gleiche Seite wie s2, aber ohne Produkte, Kasse und Module (keine API dahinter)
export interface StaticClient extends Omit<Client, "tier" | "products" | "commerce" | "modules" | "page"> {
  tier: "s1";
  page: Omit<Client["page"], "product">;
}
export interface Variant {
  sku: string;
  product: string;
  attributes: Record<string, string>;
  label: string;
  priceCents: number;
  color?: string;
}
