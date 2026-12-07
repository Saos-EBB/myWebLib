import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { HttpFehler } from "./fehler";

/**
 * Webhooks signieren (ausgehend) und prüfen (eingehend), Handoff k13 Schritt 3.
 * Format nach „Standard Webhooks“: Header webhook-id, webhook-timestamp (Sekunden),
 * webhook-signature = "v1,<base64 HMAC-SHA-256(geheimnis, id.zeit.body)>", mehrere durch Leerzeichen (Schlüsselwechsel).
 * Vorbild: Reusable webhooks-signieren-und-pruefen. Fremde Formate (z. B. Stripe) prüft das Modul selbst über `route.webhook`.
 */

const sig = (geheimnis: string, id: string, zeit: number, body: Buffer | string) =>
  createHmac("sha256", geheimnis).update(`${id}.${zeit}.`).update(body).digest("base64");

export function signiereWebhook(geheimnis: string, body: string, opt: { id?: string; zeit?: number } = {}): Record<string, string> {
  const id = opt.id ?? `msg_${randomUUID()}`;
  const zeit = opt.zeit ?? Math.floor(Date.now() / 1000);
  return { "webhook-id": id, "webhook-timestamp": String(zeit), "webhook-signature": `v1,${sig(geheimnis, id, zeit, body)}` };
}

export interface PrueferOptionen {
  /** Ältere oder zu weit in der Zukunft liegende Zeitstempel → abgelehnt. */
  readonly toleranzSek?: number;
  readonly jetzt?: () => number;
}

/**
 * Prüfer für `route.webhook`. `geheimnisse`: aktuelles zuerst, beim Wechsel zusätzlich das alte.
 * Dieselbe webhook-id wird innerhalb der Toleranz nur einmal angenommen (Replay).
 */
export function standardWebhookPruefer(geheimnisse: readonly string[], opt: PrueferOptionen = {}): (roh: Buffer, req: IncomingMessage) => void {
  if (!geheimnisse.length || geheimnisse.some((g) => g.length < 32)) throw new Error("Webhook-Geheimnis braucht mindestens 32 Zeichen");
  const toleranz = opt.toleranzSek ?? 300;
  const jetzt = opt.jetzt ?? Date.now;
  const gesehen = new Map<string, number>();
  return (roh, req) => {
    const h = (n: string) => { const v = req.headers[n]; return typeof v === "string" ? v : undefined; };
    const id = h("webhook-id"), ts = h("webhook-timestamp"), kopf = h("webhook-signature");
    if (!id || !ts || !kopf || !/^\d{1,12}$/.test(ts)) throw new HttpFehler("signatur", "Signatur-Header fehlen");
    const zeit = Number(ts);
    const t = jetzt();
    if (Math.abs(t / 1000 - zeit) > toleranz) throw new HttpFehler("signatur", "Zeitstempel außerhalb der Toleranz");
    const erwartet = geheimnisse.map((g) => Buffer.from(sig(g, id, zeit, roh)));
    const passt = kopf.split(" ").some((teil) => {
      const [version, wert] = teil.split(",", 2);
      if (version !== "v1" || !wert) return false;
      const b = Buffer.from(wert);
      return erwartet.some((e) => e.length === b.length && timingSafeEqual(e, b));
    });
    if (!passt) throw new HttpFehler("signatur", "Signatur ungültig");
    for (const [k, bis] of gesehen) if (bis < t) gesehen.delete(k);
    if (gesehen.has(id)) throw new HttpFehler("signatur", "Webhook schon angenommen");
    gesehen.set(id, t + toleranz * 2000);
  };
}

/**
 * Sendet einen signierten Webhook. Wirft bei Netzfehler, Timeout oder Status ≠ 2xx, damit ein Job (ctx.jobs) es erneut versucht.
 * Dieselbe `id` bei Wiederholungen mitgeben, dann kann der Empfänger Doppel erkennen.
 */
export async function sendeWebhook(url: string, geheimnis: string, daten: unknown, opt: { id?: string; timeoutMs?: number } = {}): Promise<number> {
  const body = JSON.stringify(daten);
  const r = await fetch(url, {
    method: "POST", body, redirect: "error", signal: AbortSignal.timeout(opt.timeoutMs ?? 10_000),
    headers: { "content-type": "application/json", ...signiereWebhook(geheimnis, body, { id: opt.id }) },
  });
  await r.body?.cancel();
  if (r.status < 200 || r.status > 299) throw new Error(`Webhook an ${new URL(url).host}: Status ${r.status}`);
  return r.status;
}
