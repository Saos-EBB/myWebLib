/** Welche Bausteine an sind (`tenant.module["web-kit"]`, zod-geprüft in `leseWebKitConfig`). Fehlt ein Feld: an. */
export interface BausteinConfig {
  readonly consent?: boolean;
  readonly motion?: boolean;
  readonly lightbox?: boolean;
  readonly scroll?: boolean;
}
