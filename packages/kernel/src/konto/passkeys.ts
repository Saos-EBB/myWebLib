import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import type { ModuleDb } from "../db/module-db";
import { Antwort, type Nutzer } from "../http/host";
import { HttpFehler } from "../http/fehler";
import type { Route } from "../http/router";

/**
 * Passkeys mit @simplewebauthn/server 14.1.0 (MIT). Ablauf und Fallen: Reusable backend/auth/passkeys-webauthn-simplewebauthn,
 * Challenge-Tabelle wie skeletons/s2-product/api/src/passkeys.controller.ts. Anmelden ohne Benutzernamen
 * (auffindbarer Passkey), userVerification 'required': Gerät + PIN/Fingerabdruck ersetzen Passwort und TOTP.
 */
export const PasskeyConfig = z.object({
  /** Domain ohne Schema und Port, z. B. halde.at. Passkeys gelten nur für diese Domain. */
  rpId: z.string().regex(/^[a-z0-9.-]+$/),
  /** Genaue Herkunft, z. B. https://halde.at (lokal http://localhost:5173). */
  origin: z.url(),
  rpName: z.string().trim().min(1).max(60).default("Konto"),
}).strict();
export type PasskeyConfig = z.output<typeof PasskeyConfig>;

export const CHALLENGE_MINUTEN = 5;

export interface PasskeyHilfen {
  readonly config: PasskeyConfig | undefined;
  readonly db: () => ModuleDb;
  readonly angemeldet: (n: Nutzer | null) => Nutzer;
  readonly neueSitzung: (nutzerId: string) => Promise<string>;
  readonly drossel: { readonly max: number; readonly fensterSek: number };
}

// Die Bibliothek prüft die Antwort selbst; hier nur Form und Größe begrenzen.
const AntwortSchema = z.looseObject({ id: z.string().max(1024), rawId: z.string().max(1024), type: z.literal("public-key"), response: z.looseObject({}) });

export function passkeyRouten(h: PasskeyHilfen): Route<any, any>[] {
  const cfg = () => {
    if (!h.config) throw new HttpFehler("nicht_gefunden", "Passkeys sind für diesen Mandanten nicht eingerichtet");
    return h.config;
  };
  /** Challenge genau einmal verbrauchen: für ihren Zweck, nicht abgelaufen, beim Registrieren nur für denselben Nutzer. */
  const verbrauche = (zweck: "registrieren" | "anmelden", nutzerId: string | null) => async (challenge: string) =>
    (await h.db().tx(nutzerId, (c) => c.query(
      `DELETE FROM webauthn_challenges WHERE challenge = $1 AND zweck = $2 AND ablauf > now()
         AND nutzer_id IS NOT DISTINCT FROM $3 RETURNING 1`, [challenge, zweck, nutzerId]))).rowCount === 1;
  const merke = (challenge: string, zweck: string, nutzerId: string | null) => h.db().tx(nutzerId, async (c) => {
    await c.query("DELETE FROM webauthn_challenges WHERE ablauf <= now()");
    await c.query("INSERT INTO webauthn_challenges (challenge, zweck, nutzer_id, ablauf) VALUES ($1, $2, $3, now() + make_interval(mins => $4))",
      [challenge, zweck, nutzerId, CHALLENGE_MINUTEN]);
  });

  return [
    {
      methode: "GET", pfad: "/api/konto/passkeys", oeffentlich: true,
      handler: async ({ nutzer }) => {
        const { id } = h.angemeldet(nutzer);
        return (await h.db().tx(id, (c) => c.query(
          "SELECT id, name, erstellt, benutzt FROM passkeys WHERE nutzer_id = $1 ORDER BY erstellt", [id]))).rows;
      },
    },
    {
      methode: "POST", pfad: "/api/konto/passkeys/registrieren/optionen", oeffentlich: true,
      handler: async ({ nutzer }) => {
        const { id } = h.angemeldet(nutzer);
        const c = cfg();
        const { email, webauthnId, vorhanden } = await h.db().tx(id, async (tx) => {
          await tx.query("UPDATE nutzer SET webauthn_id = $2 WHERE id = $1 AND webauthn_id IS NULL", [id, randomBytes(32)]);
          const n = (await tx.query<{ email: string; webauthn_id: Buffer }>("SELECT email, webauthn_id FROM nutzer WHERE id = $1", [id])).rows[0]!;
          const p = await tx.query<{ id: string; transports: string[] }>("SELECT id, transports FROM passkeys WHERE nutzer_id = $1", [id]);
          return { email: n.email, webauthnId: n.webauthn_id, vorhanden: p.rows };
        });
        const optionen = await generateRegistrationOptions({
          rpName: c.rpName, rpID: c.rpId, userName: email, userID: new Uint8Array(webauthnId), attestationType: "none",
          authenticatorSelection: { residentKey: "required", userVerification: "required" },
          excludeCredentials: vorhanden.map((p) => ({ id: p.id, transports: p.transports as AuthenticatorTransport[] })),
        });
        await merke(optionen.challenge, "registrieren", id);
        return optionen;
      },
    },
    {
      methode: "POST", pfad: "/api/konto/passkeys/registrieren", oeffentlich: true,
      body: z.object({ antwort: AntwortSchema, name: z.string().trim().max(60).optional() }).strict(),
      handler: async ({ nutzer, body }) => {
        const { id } = h.angemeldet(nutzer);
        const c = cfg();
        const v = await verifyRegistrationResponse({
          response: body.antwort as unknown as RegistrationResponseJSON, expectedChallenge: verbrauche("registrieren", id),
          expectedOrigin: c.origin, expectedRPID: c.rpId, requireUserVerification: true,
        }).catch(() => ({ verified: false as const }));
        if (!v.verified) throw new HttpFehler("ungueltig", "Passkey konnte nicht angelegt werden");
        const k = v.registrationInfo.credential;
        await h.db().tx(id, (tx) => tx.query(
          "INSERT INTO passkeys (id, nutzer_id, public_key, zaehler, transports, name) VALUES ($1, $2, $3, $4, $5, $6)",
          [k.id, id, Buffer.from(k.publicKey), k.counter, k.transports ?? [], body.name || "Passkey"]));
        return new Antwort(201, { id: k.id });
      },
    },
    {
      methode: "POST", pfad: "/api/konto/passkeys/anmelden/optionen", oeffentlich: true,
      handler: async () => {
        const c = cfg();
        // Ohne allowCredentials: das Gerät bietet passende Passkeys selbst an, kein Name nötig, keine Enumeration.
        const optionen = await generateAuthenticationOptions({ rpID: c.rpId, userVerification: "required" });
        await merke(optionen.challenge, "anmelden", null);
        return optionen;
      },
    },
    {
      methode: "POST", pfad: "/api/konto/passkeys/anmelden", oeffentlich: true, rate: h.drossel,
      body: z.object({ antwort: AntwortSchema }).strict(),
      handler: async ({ body }) => {
        const c = cfg();
        const pk = (await h.db().tx(null, (tx) => tx.query<{ id: string; nutzer_id: string; public_key: Buffer; zaehler: string; transports: string[] }>(
          "SELECT id, nutzer_id, public_key, zaehler, transports FROM passkeys WHERE id = $1", [body.antwort.id]))).rows[0];
        const fehler = new HttpFehler("nicht_angemeldet", "Passkey nicht erkannt");
        if (!pk) throw fehler;
        const v = await verifyAuthenticationResponse({
          response: body.antwort as unknown as AuthenticationResponseJSON, expectedChallenge: verbrauche("anmelden", null),
          expectedOrigin: c.origin, expectedRPID: c.rpId, requireUserVerification: true,
          credential: { id: pk.id, publicKey: new Uint8Array(pk.public_key), counter: Number(pk.zaehler), transports: pk.transports as AuthenticatorTransport[] },
        }).catch(() => ({ verified: false as const }));
        if (!v.verified) throw fehler;
        await h.db().tx(pk.nutzer_id, (tx) => tx.query("UPDATE passkeys SET zaehler = $2, benutzt = now() WHERE id = $1",
          [pk.id, v.authenticationInfo.newCounter]));
        return new Antwort(200, { nutzer: { id: pk.nutzer_id } }, { "Set-Cookie": await h.neueSitzung(pk.nutzer_id) });
      },
    },
    {
      methode: "DELETE", pfad: "/api/konto/passkeys/:id", oeffentlich: true,
      handler: async ({ nutzer, params }) => {
        const { id } = h.angemeldet(nutzer);
        const r = await h.db().tx(id, (c) => c.query("DELETE FROM passkeys WHERE id = $1 AND nutzer_id = $2", [params.id, id]));
        if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Passkey gibt es nicht");
        return undefined;
      },
    },
  ];
}
