/** How well you know each person: replies and logged outcomes, and your own picks. Server only. */
import { json, q, STATE } from '@/lib/db';
import { relationship, type Relationship } from '@/lib/contacts';

export type OrgData = { org?: unknown; linkedin?: unknown; relationship?: Record<string, string> };
export type Relationships = { of: (email: string, replied: boolean) => Relationship; manual: (email: string) => boolean };

/** Loads what's needed to say No contact / Friendly / Close or champion for any (lowercase) email. */
export async function relationships(owner: string): Promise<Relationships> {
  const [boards, org] = await Promise.all([
    q(`SELECT DATA:outcomes AS OUTCOMES FROM ${STATE}.SC_BOARD WHERE OWNER_EMAIL = ?`, [owner]),
    q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [owner]),
  ]);
  const outcomes = new Set(boards.flatMap((b) => json<{ email: string }[]>(b.OUTCOMES, []).map((o) => String(o.email).toLowerCase())));
  const overrides = json<OrgData>(org[0]?.DATA, {}).relationship ?? {};
  return {
    of: (email, replied) => relationship({ replied, outcome: outcomes.has(email) }, overrides[email]),
    manual: (email) => email in overrides,
  };
}
