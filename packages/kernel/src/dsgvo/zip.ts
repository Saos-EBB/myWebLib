import { crc32, deflateRawSync } from "node:zlib";

/**
 * Kleinster ZIP-Schreiber (Deflate, ohne ZIP64) für den DSGVO-Export: ein paar JSON-Dateien, weit unter 4 GB.
 * Format: PKWARE APPNOTE 6.3.10, Abschnitte 4.3.7 (lokaler Kopf), 4.3.12 (zentrales Verzeichnis), 4.3.16 (Ende).
 */
export interface ZipDatei {
  readonly name: string;
  readonly inhalt: Buffer;
}

function dosZeit(d: Date): { zeit: number; datum: number } {
  return {
    zeit: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    datum: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export function zip(dateien: readonly ZipDatei[], jetzt = new Date()): Buffer {
  const { zeit, datum } = dosZeit(jetzt);
  const lokal: Buffer[] = [];
  const zentral: Buffer[] = [];
  let versatz = 0;
  for (const d of dateien) {
    if (!/^[A-Za-z0-9._-]+$/.test(d.name)) throw new Error(`Dateiname nicht erlaubt: ${d.name}`);
    const name = Buffer.from(d.name, "utf8");
    const gepackt = deflateRawSync(d.inhalt);
    const pruef = crc32(d.inhalt);
    const kopf = Buffer.alloc(30);
    kopf.writeUInt32LE(0x04034b50, 0);
    kopf.writeUInt16LE(20, 4);          // Version zum Entpacken: 2.0 (Deflate)
    kopf.writeUInt16LE(0x0800, 6);      // Bit 11: Name in UTF-8
    kopf.writeUInt16LE(8, 8);           // Deflate
    kopf.writeUInt16LE(zeit, 10);
    kopf.writeUInt16LE(datum, 12);
    kopf.writeUInt32LE(pruef, 14);
    kopf.writeUInt32LE(gepackt.length, 18);
    kopf.writeUInt32LE(d.inhalt.length, 22);
    kopf.writeUInt16LE(name.length, 26);
    kopf.writeUInt16LE(0, 28);
    lokal.push(kopf, name, gepackt);
    const z = Buffer.alloc(46);
    z.writeUInt32LE(0x02014b50, 0);
    z.writeUInt16LE(20, 4);
    z.writeUInt16LE(20, 6);
    z.writeUInt16LE(0x0800, 8);
    z.writeUInt16LE(8, 10);
    z.writeUInt16LE(zeit, 12);
    z.writeUInt16LE(datum, 14);
    z.writeUInt32LE(pruef, 16);
    z.writeUInt32LE(gepackt.length, 20);
    z.writeUInt32LE(d.inhalt.length, 24);
    z.writeUInt16LE(name.length, 28);
    z.writeUInt32LE(versatz, 42);
    zentral.push(z, name);
    versatz += kopf.length + name.length + gepackt.length;
  }
  const verzeichnis = Buffer.concat(zentral);
  const ende = Buffer.alloc(22);
  ende.writeUInt32LE(0x06054b50, 0);
  ende.writeUInt16LE(dateien.length, 8);
  ende.writeUInt16LE(dateien.length, 10);
  ende.writeUInt32LE(verzeichnis.length, 12);
  ende.writeUInt32LE(versatz, 16);
  return Buffer.concat([...lokal, verzeichnis, ende]);
}
