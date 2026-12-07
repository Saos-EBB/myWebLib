import sharp from "sharp";

/**
 * Bildvarianten mit sharp (Apache-2.0; libvips LGPL-3.0 nur serverseitig, wie vorher in S3/S4).
 * Hochgeladene Bilder sind nicht vertrauenswürdig: Pixelgrenze gegen Dekompressionsbomben, kaputte Dateien brechen ab
 * (S4 media.processor.ts). Metadaten (EXIF, GPS) fallen weg, weil sharp sie ohne withMetadata() nicht übernimmt.
 */
const EINGANG = { limitInputPixels: 25e6, failOn: "error" } as const;

export interface FertigeVariante {
  readonly name: string;
  readonly bytes: Buffer;
  readonly breite: number;
  readonly hoehe: number;
}

/** Je Name eine WebP-Variante mit höchstens `breite` Pixeln, nie größer als das Original. */
export async function erzeugeVarianten(original: Buffer, breiten: Readonly<Record<string, number>>): Promise<FertigeVariante[]> {
  const aus: FertigeVariante[] = [];
  for (const [name, breite] of Object.entries(breiten)) {
    const { data, info } = await sharp(original, EINGANG)
      .rotate() // nach EXIF-Ausrichtung drehen, bevor die Metadaten wegfallen
      .resize({ width: breite, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    aus.push({ name, bytes: data, breite: info.width, hoehe: info.height });
  }
  return aus;
}
