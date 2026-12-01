// Herkunft: kev-ct src/ct/skull.ts, src/ct/brain.ts, src/ct/brain.worker.ts.
// Schwere Rechnung im Modul-Worker, mit gleicher Rechnung im Hauptthread, wenn es keinen gibt.

/**
 * Führt `job` mit `url` als Modul-Worker aus (der Worker antwortet mit genau einer Nachricht).
 * Ohne Modul-Worker (oder bei einem Worker-Fehler beim Start) rechnet `fallback` im Hauptthread.
 * `transfer`: Puffer, die ohne Kopie an den Worker gehen (danach dort, nicht mehr hier nutzbar).
 *
 *   const url = new URL("./job.worker.ts", import.meta.url);   // so erkennt der Bundler den Worker
 *   const out = await runInWorker(url, input, () => compute(input), [input.buffer]);
 */
export async function runInWorker<In, Out>(
  url: URL | string,
  job: In,
  fallback: (job: In) => Out | Promise<Out>,
  transfer: Transferable[] = [],
): Promise<Out> {
  try {
    const worker = new Worker(url, { type: "module" });
    return await new Promise<Out>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<Out>) => { resolve(e.data); worker.terminate(); };
      worker.onerror = (e) => { reject(e); worker.terminate(); };
      worker.postMessage(job, transfer);
    });
  } catch {
    return fallback(job); // keine Modul-Worker: dieselbe Rechnung im Hauptthread
  }
}
