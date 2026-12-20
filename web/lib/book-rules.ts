/**
 * Books come only from Salesforce: accounts you own (AE), accounts where you're the lead SE, and for a
 * manager or overlay, their team's books. You can drop one from your list, never add someone else's.
 */
export function assignedBook(wanted: string[], assigned: Set<string>): string[] {
  return [...new Set(wanted.map((b) => String(b).trim()).filter(Boolean))].filter((b) => assigned.has(b)).slice(0, 20);
}
