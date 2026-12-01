// Herkunft: kev-ct src/projects/widgets/renderer-models/cranium.ts.
// Ein großes Binärmodell als Datei statt als JS-Modul: kleiner, und der Browser muss es nicht als Code parsen.
// Gzip legt man selbst an (viele Hosts komprimieren unbekannte Binärtypen nicht) und liest es hier
// mit DecompressionStream. Das Format danach (Zahlen, Differenzen, …) bleibt Sache des Aufrufers:
// zurück kommt der rohe ArrayBuffer.
const cache = new Map<string, Promise<ArrayBuffer>>();

async function fetchGz(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);
  return new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

/** Lädt und entpackt `url` einmal; gleiche Aufrufe teilen sich das Promise. Ein Fehlschlag kann erneut versucht werden. */
export function loadGzbin(url: string): Promise<ArrayBuffer> {
  let p = cache.get(url);
  if (!p) {
    p = fetchGz(url).catch((e) => { cache.delete(url); throw e; });
    cache.set(url, p);
  }
  return p;
}
