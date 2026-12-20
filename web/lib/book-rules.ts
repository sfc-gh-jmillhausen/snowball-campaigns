/**
 * Books come only from Salesforce: accounts you own (AE), accounts where you're the lead SE, and for a
 * manager or overlay, their team's books. You can drop one from your list, never add someone else's.
 */
export function assignedBook(wanted: string[], assigned: Set<string>): string[] {
  return [...new Set(wanted.map((b) => String(b).trim()).filter(Boolean))].filter((b) => assigned.has(b)).slice(0, 20);
}

/** Owners a campaign targets that aren't in your book: preparing or sending it is refused. */
export function ownersOutsideBook(owners: string[] | undefined, book: string[]): string[] {
  const mine = new Set(book);
  return [...new Set(owners ?? [])].filter((o) => !mine.has(o));
}
