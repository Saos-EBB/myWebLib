// Minimale Typen für den npm-Client `clamscan` 2.4.0 (MIT, kein eigenes Typpaket): nur, was index.ts nutzt.
declare module "clamscan" {
  import type { Readable } from "node:stream";
  interface ScanErgebnis { isInfected: boolean | null; viruses: string[] }
  interface Clam { scanStream(strom: Readable): Promise<ScanErgebnis> }
  export default class NodeClam {
    init(opt: Record<string, unknown>): Promise<Clam>;
  }
}
