import type { Spielart } from "../config";
import { mastermind } from "./mastermind";
import { reaction } from "./reaction";
import { rps } from "./rps";
import { tictactoe } from "./tictactoe";
import type { Spiel } from "./typen";

/** Alle Spielarten nach Name. Neue Spielart: Handler schreiben, hier eintragen und in `SPIELARTEN` (config.ts) und die CHECK in sql nennen. */
export const SPIELE_NACH_NAME: Readonly<Record<Spielart, Spiel>> = { rps, tictactoe, mastermind, reaction };
export { rps, tictactoe, mastermind, reaction };
export * from "./typen";
