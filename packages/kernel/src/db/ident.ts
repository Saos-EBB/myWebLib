/** Postgres-Bezeichner in doppelten Anführungszeichen. Nur für Namen, die vorher geprüft wurden. */
export function quoteIdent(name: string): string {
  if (name.length === 0 || name.length > 63 || name.includes("\0")) throw new Error(`Bezeichner ungültig: ${JSON.stringify(name)}`);
  return `"${name.replace(/"/g, '""')}"`;
}
