// Herkunft: alte Website (privat) pages/me/motion.ts (ohne den Dev-Schalter FORCE_MOTION).
/** true: still halten, der Besucher hat „weniger Bewegung“ eingestellt. */
export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
