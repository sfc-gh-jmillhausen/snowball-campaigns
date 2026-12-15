/**
 * Books you can email: the ones Salesforce assigns you (your own accounts as AE, or accounts where
 * you're lead SE) and any another AE approved for you. Asking for anyone else's book sends that AE a
 * request; nothing is added until they approve it on /requests.
 */
import { detectOwners } from '@/lib/accounts';
import { getProfile, q, saveProfile, STATE } from '@/lib/db';

const ACCOUNTS = 'SALES.RAVEN.D_SALESFORCE_ACCOUNT_CUSTOMERS';

export type BookRequest = {
  id: string; requester_email: string; requester_name: string; owner_name: string; owner_email: string | null;
  state: 'PENDING' | 'APPROVED' | 'DECLINED'; created_at: string; decided_at: string | null;
};

let ready: Promise<unknown> | null = null;
function table() {
  ready ??= q(`CREATE TABLE IF NOT EXISTS ${STATE}.SC_BOOK_REQUEST (
    REQUEST_ID STRING NOT NULL PRIMARY KEY, REQUESTER_EMAIL STRING NOT NULL, REQUESTER_NAME STRING,
    OWNER_NAME STRING NOT NULL, OWNER_EMAIL STRING, STATE STRING NOT NULL DEFAULT 'PENDING',
    CREATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(), DECIDED_AT TIMESTAMP_TZ, DECIDED_BY STRING)`)
    .catch((e) => { ready = null; throw e; });
  return ready;
}

const row = (r: Record<string, unknown>): BookRequest => ({
  id: String(r.REQUEST_ID), requester_email: String(r.REQUESTER_EMAIL), requester_name: String(r.REQUESTER_NAME ?? ''),
  owner_name: String(r.OWNER_NAME), owner_email: r.OWNER_EMAIL ? String(r.OWNER_EMAIL) : null,
  state: String(r.STATE) as BookRequest['state'], created_at: String(r.CREATED_AT),
  decided_at: r.DECIDED_AT ? String(r.DECIDED_AT) : null,
});

/** Requests you made, newest first. */
export async function myRequests(email: string): Promise<BookRequest[]> {
  await table();
  return (await q(`SELECT * FROM ${STATE}.SC_BOOK_REQUEST WHERE REQUESTER_EMAIL = ? ORDER BY CREATED_AT DESC LIMIT 50`, [email])).map(row);
}

/** Requests for your book, waiting first. */
export async function requestsForMe(email: string): Promise<BookRequest[]> {
  await table();
  return (await q(`SELECT * FROM ${STATE}.SC_BOOK_REQUEST WHERE LOWER(OWNER_EMAIL) = ?
    ORDER BY IFF(STATE = 'PENDING', 0, 1), CREATED_AT DESC LIMIT 100`, [email.toLowerCase()])).map(row);
}

/** The books this person may use: Salesforce-assigned plus approved requests. */
export async function allowedBooks(email: string): Promise<Set<string>> {
  const [detected, mine] = await Promise.all([detectOwners(email), myRequests(email)]);
  return new Set([...detected.owners.map((o) => o.name), ...mine.filter((r) => r.state === 'APPROVED').map((r) => r.owner_name)]);
}

/** Ask an AE for their book. Returns the request (an existing open one is reused). */
export async function requestBook(me: { email: string; name: string }, owner: string): Promise<BookRequest> {
  const open = (await myRequests(me.email)).find((r) => r.owner_name === owner && r.state !== 'DECLINED');
  if (open) return open;
  const [ae] = await q<{ EMAIL: string | null }>(
    `SELECT LOWER(MAX(REP_EMAIL)) AS EMAIL FROM ${ACCOUNTS} WHERE IS_REVENUE_ACCOUNT AND SALESFORCE_OWNER_NAME = ?`, [owner]);
  const id = crypto.randomUUID();
  await q(`INSERT INTO ${STATE}.SC_BOOK_REQUEST (REQUEST_ID, REQUESTER_EMAIL, REQUESTER_NAME, OWNER_NAME, OWNER_EMAIL)
    VALUES (?, ?, ?, ?, ?)`, [id, me.email, me.name, owner, ae?.EMAIL ?? null]);
  return (await myRequests(me.email)).find((r) => r.id === id)!;
}

/** The AE decides. Approving adds the book to the requester's profile right away. */
export async function decide(me: { email: string }, id: string, approve: boolean): Promise<BookRequest> {
  const [r] = (await requestsForMe(me.email)).filter((x) => x.id === id);
  if (!r) throw new Error('No such request for your book');
  await q(`UPDATE ${STATE}.SC_BOOK_REQUEST SET STATE = ?, DECIDED_AT = CURRENT_TIMESTAMP(), DECIDED_BY = ?
    WHERE REQUEST_ID = ?`, [approve ? 'APPROVED' : 'DECLINED', me.email, id]);
  const p = await getProfile(r.requester_email);
  if (p) {
    // Declining (even after an earlier approval) takes the book back out.
    const book = approve ? [...new Set([...p.book, r.owner_name])] : p.book.filter((b) => b !== r.owner_name);
    if (book.join('|') !== p.book.join('|')) await saveProfile({ ...p, book });
  }
  return { ...r, state: approve ? 'APPROVED' : 'DECLINED' };
}
