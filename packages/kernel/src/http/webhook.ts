import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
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

/** Adressen, an die ein Webhook nie geht (SSRF): privat, Loopback, Link-local (Cloud-Metadaten 169.254.169.254), CGNAT, Multicast, reserviert. */
const GESPERRT = new BlockList();
for (const [n, l] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) GESPERRT.addSubnet(n, l, "ipv4");
for (const [n, l] of [["::", 96], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8], ["2001:db8::", 32], ["100::", 64]] as const) GESPERRT.addSubnet(n, l, "ipv6");

/** true, wenn die IP nicht öffentlich ist. IPv4 in IPv6 (::ffff:0:0/96, NAT64 64:ff9b::/96, 6to4 2002::/16) wird auf die IPv4 zurückgeführt. */
export function istGesperrteIp(ip: string): boolean {
  const art = isIP(ip);
  if (art === 4) return GESPERRT.check(ip, "ipv4");
  if (art !== 6) return true;
  const g = gruppen(ip.toLowerCase());
  const null5 = g.slice(0, 5).every((x) => x === 0);
  if (null5 && g[5] === 0xffff) return GESPERRT.check(v4(g[6]!, g[7]!), "ipv4");
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return GESPERRT.check(v4(g[6]!, g[7]!), "ipv4");
  if (g[0] === 0x2002) return GESPERRT.check(v4(g[1]!, g[2]!), "ipv4");
  return GESPERRT.check(ip, "ipv6");
}
const v4 = (a: number, b: number) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
/** "::ffff:1.2.3.4" → 8 Zahlen à 16 Bit. Nur für Adressen, die isIP schon als IPv6 erkannt hat. */
function gruppen(v6: string): number[] {
  const teil = (t: string) => (t ? t.split(":").flatMap((x) => (x.includes(".") ? x.split(".").map(Number).reduce<number[]>((o, z, i) => (i % 2 ? (o[o.length - 1] = o[o.length - 1]! * 256 + z, o) : [...o, z]), []) : [parseInt(x, 16)])) : []);
  if (!v6.includes("::")) return teil(v6);
  const [l, r] = v6.split("::");
  const a = teil(l!), b = teil(r!);
  return [...a, ...Array(8 - a.length - b.length).fill(0), ...b];
}

/**
 * DNS-Auflösung mit Sperre: jede Adresse wird geprüft, und genau die geprüfte Adresse wird verbunden
 * (kein zweites Auflösen → kein DNS-Rebinding zwischen Prüfung und Verbindung).
 */
const sichererLookup: LookupFunction = (host, opt, cb) => {
  dnsLookup(host, { ...opt, all: true }, (err, adressen) => {
    if (err) return cb(err, "", 0);
    const liste = adressen as LookupAddress[];
    const boese = liste.find((a) => istGesperrteIp(a.address));
    if (boese || !liste.length) return cb(new Error(`Webhook-Ziel ${host} löst auf nicht-öffentliche Adresse ${boese?.address ?? "(keine)"} auf`), "", 0);
    if (opt.all) return (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, liste);
    cb(null, liste[0]!.address, liste[0]!.family);
  });
};

/**
 * Sendet einen signierten Webhook. Wirft bei Netzfehler, Timeout oder Status ≠ 2xx, damit ein Job (ctx.jobs) es erneut versucht.
 * Dieselbe `id` bei Wiederholungen mitgeben, dann kann der Empfänger Doppel erkennen.
 * SSRF-Schutz: nur http(s), keine Zugangsdaten in der URL, Ziel-IP muss öffentlich sein (auch nach DNS, geprüft beim Verbinden),
 * Weiterleitungen (3xx) zählen als Fehler. `erlaubePrivat: true` nur für Tests oder bewusst interne Ziele.
 */
export async function sendeWebhook(url: string, geheimnis: string, daten: unknown, opt: { id?: string; timeoutMs?: number; erlaubePrivat?: boolean } = {}): Promise<number> {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`Webhook: Schema ${u.protocol} nicht erlaubt`);
  if (u.username || u.password) throw new Error("Webhook: Zugangsdaten in der URL nicht erlaubt");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!opt.erlaubePrivat && isIP(host) && istGesperrteIp(host)) throw new Error(`Webhook-Ziel ${host} ist nicht öffentlich`);
  const body = JSON.stringify(daten);
  const anfrage = u.protocol === "https:" ? httpsRequest : httpRequest;
  const status = await new Promise<number>((ok, fehler) => {
    const req = anfrage(u, {
      method: "POST", lookup: opt.erlaubePrivat ? undefined : sichererLookup, signal: AbortSignal.timeout(opt.timeoutMs ?? 10_000),
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...signiereWebhook(geheimnis, body, { id: opt.id }) },
    }, (res) => { res.resume(); ok(res.statusCode ?? 0); });
    req.on("error", fehler);
    req.end(body);
  });
  if (status < 200 || status > 299) throw new Error(`Webhook an ${u.host}: Status ${status}${status >= 300 && status < 400 ? " (Weiterleitung nicht erlaubt)" : ""}`);
  return status;
}
