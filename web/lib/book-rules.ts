/**
 * Which of the books someone asked for go straight in. Your own (Salesforce-assigned or approved by
 * the AE) and ones already saved stay; anyone else's becomes a request to that AE.
 */
export function splitBook(wanted: string[], allowed: Set<string>, saved: string[]): { keep: string[]; ask: string[] } {
  const clean = [...new Set(wanted.map((b) => String(b).trim()).filter(Boolean))].slice(0, 20);
  const keep = clean.filter((b) => allowed.has(b) || saved.includes(b));
  return { keep, ask: clean.filter((b) => !keep.includes(b)) };
}
