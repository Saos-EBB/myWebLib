import sharp from "sharp";

/**
 * Prüfung einer hochgeladenen Datei: Endung gegen die Allowlist des Formulars, Inhalt gegen die Endung (Magic Bytes
 * über file-type, MIT), Bilder mit sharp neu kodiert (EXIF/GPS fallen weg, Pixelgrenze gegen Dekompressionsbomben).
 * Muster: module/medien/src/{pruefung,varianten}.ts, Reusable backend/uploads-medien/upload-pruefung-magic-bytes.
 */
export class Abgelehnt extends Error {
  constructor(readonly grund: "endung" | "inhalt" | "bild") {
    super(grund);
  }
}

/** Endungen, die für dasselbe Format stehen. */
const GLEICH: Readonly<Record<string, string>> = { jpeg: "jpg", jpe: "jpg" };
const norm = (e: string) => GLEICH[e] ?? e;

export function endungVon(name: string): string {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  return m ? m[1]!.toLowerCase() : "";
}

export interface Geprueft {
  readonly typ: string;
  readonly bytes: Buffer;
}

export async function pruefeDatei(name: string, bytes: Buffer, erlaubt: readonly string[], maxPixel: number): Promise<Geprueft> {
  const endung = endungVon(name);
  if (!endung || !erlaubt.includes(endung)) throw new Abgelehnt("endung");
  // file-type ist ESM-only, das Paket hier CommonJS: dynamischer Import.
  const { fileTypeFromBuffer } = await import("file-type");
  const art = await fileTypeFromBuffer(bytes);
  if (!art || norm(art.ext) !== norm(endung)) throw new Abgelehnt("inhalt");
  if (art.mime === "image/jpeg" || art.mime === "image/png") {
    try {
      const bild = sharp(bytes, { limitInputPixels: maxPixel, failOn: "error" }).rotate(); // erst nach EXIF drehen, dann fallen die Metadaten weg
      const neu = await (art.mime === "image/jpeg" ? bild.jpeg() : bild.png()).toBuffer();
      return { typ: art.mime, bytes: neu };
    } catch {
      throw new Abgelehnt("bild");
    }
  }
  return { typ: art.mime, bytes };
}

/** Name für `Content-Disposition`: nur ASCII-Buchstaben, Ziffern, `.`, `_`, `-`; keine Pfade, Anführungszeichen, Steuerzeichen. */
export function headerName(name: string): string {
  const s = name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/\.{2,}/g, ".").replace(/^[._]+/, "").slice(-100);
  return s || "datei";
}

/** Anzeigename für die DB: ohne Steuerzeichen und Pfade, höchstens 200 Zeichen. */
export function anzeigeName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const s = (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return s || "datei";
}
