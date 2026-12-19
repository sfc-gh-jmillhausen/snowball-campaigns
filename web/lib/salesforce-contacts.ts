/** Salesforce Contact "Last Contacted Date" (FIVETRAN.SALESFORCE.CONTACT) is a nice-to-have: when the app's
 *  role can't read it, pages still load and last-contacted comes from Snowball sends and dates you set. */
export const SF_CONTACTS = 'FIVETRAN.SALESFORCE.CONTACT';

let unreadableUntil = 0;

/** Run `query(true)`; if the Salesforce contact table can't be read, run `query(false)` instead and skip
 *  trying it again for 15 minutes. Any other error is thrown as is. */
export async function withSalesforceContacts<T>(query: (readable: boolean) => Promise<T>): Promise<T> {
  if (Date.now() < unreadableUntil) return query(false);
  try {
    return await query(true);
  } catch (e) {
    // The SDK wraps the Snowflake error a few levels deep (SarError > SarError > Error).
    let text = '';
    for (let x: unknown = e, i = 0; x && i < 6; x = (x as { cause?: unknown }).cause, i++) text += ` ${(x as Error).message ?? String(x)}`;
    if (!text.includes(SF_CONTACTS)) throw e;
    console.warn('[sc] Salesforce contact table unavailable; using Snowball dates only');
    unreadableUntil = Date.now() + 15 * 60_000;
    return query(false);
  }
}
