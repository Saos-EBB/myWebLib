import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * Nur für Tests: ein Software-Authenticator (ES256, Attestation "none"), damit die Passkey-Routen gegen die echte
 * Prüfung von @simplewebauthn/server laufen, ohne Browser. Baut nur, was WebAuthn Level 2 dafür verlangt.
 */
type Cbor = number | string | Buffer | CborMap | CborObj;
interface CborMap extends Map<number | string, Cbor> {}
interface CborObj { [k: string]: Cbor }

function kopf(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
}

export function cbor(v: Cbor): Buffer {
  if (typeof v === "number") return v >= 0 ? kopf(0, v) : kopf(1, -1 - v);
  if (typeof v === "string") { const b = Buffer.from(v, "utf8"); return Buffer.concat([kopf(3, b.length), b]); }
  if (Buffer.isBuffer(v)) return Buffer.concat([kopf(2, v.length), v]);
  const eintraege = v instanceof Map ? [...v.entries()] : Object.entries(v);
  return Buffer.concat([kopf(5, eintraege.length), ...eintraege.flatMap(([k, w]) => [cbor(k), cbor(w)])]);
}

const b64u = (b: Buffer) => b.toString("base64url");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();

export class TestAuthenticator {
  readonly credentialId = randomBytes(16);
  private readonly key: KeyObject;
  private readonly pub: KeyObject;
  zaehler = 0;
  /** false: Gerät meldet keine Nutzerprüfung (kein PIN/Fingerabdruck). */
  uv = true;

  constructor(readonly rpId: string, readonly origin: string) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.key = privateKey;
    this.pub = publicKey;
  }

  private authData(mitSchluessel: boolean): Buffer {
    const flags = 0x01 | (this.uv ? 0x04 : 0) | (mitSchluessel ? 0x40 : 0);
    const zahl = Buffer.alloc(4); zahl.writeUInt32BE(this.zaehler);
    const teile: Buffer[] = [sha256(this.rpId), Buffer.from([flags]), zahl];
    if (mitSchluessel) {
      const jwk = this.pub.export({ format: "jwk" });
      const cose = cbor(new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
      const laenge = Buffer.alloc(2); laenge.writeUInt16BE(this.credentialId.length);
      teile.push(Buffer.alloc(16), laenge, this.credentialId, cose);
    }
    return Buffer.concat(teile);
  }

  private clientData(typ: string, challenge: string, origin = this.origin): Buffer {
    return Buffer.from(JSON.stringify({ type: typ, challenge, origin, crossOrigin: false }));
  }

  registrieren(optionen: { challenge: string }, origin?: string) {
    const attestation = cbor({ fmt: "none", attStmt: {}, authData: this.authData(true) });
    return {
      id: b64u(this.credentialId), rawId: b64u(this.credentialId), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64u(this.clientData("webauthn.create", optionen.challenge, origin)), attestationObject: b64u(attestation), transports: ["internal"] },
    };
  }

  anmelden(optionen: { challenge: string }) {
    this.zaehler++;
    const ad = this.authData(false);
    const cd = this.clientData("webauthn.get", optionen.challenge);
    const signatur = sign("sha256", Buffer.concat([ad, sha256(cd)]), this.key);
    return {
      id: b64u(this.credentialId), rawId: b64u(this.credentialId), type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: b64u(cd), authenticatorData: b64u(ad), signature: b64u(signatur) },
    };
  }
}
