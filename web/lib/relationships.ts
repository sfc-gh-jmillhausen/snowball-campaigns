/** What you've told Snowball about people (your own SC_ORG row) plus replies and logged outcomes. Server only. */
import { json, q, STATE } from '@/lib/db';
import { relationship, type Relationship } from '@/lib/contacts';

export type LinkedIn = { status: 'NONE' | 'SENT' | 'CONNECTED'; url?: string };
export type OrgData = {
  org?: unknown;
  /** By Salesforce person ID; set by hand, nothing is scraped. */
  linkedin?: Record<string, LinkedIn>;
  /** By lowercase email: your pick of No contact / Friendly / Close or champion. */
  relationship?: Record<string, string>;
  /** By lowercase email: the last time you were in touch, as you entered it (epoch seconds). */
  contacted?: Record<string, number>;
};
export type Relationships = {
  of: (email: string, replied: boolean) => Relationship;
  manual: (email: string) => boolean;
  linkedin: (personId: string) => LinkedIn;
  contacted: (email: string) => number | null;
};

export async function relationships(owner: string): Promise<Relationships> {
  const [boards, org] = await Promise.all([
    q(`SELECT DATA:outcomes AS OUTCOMES FROM ${STATE}.SC_BOARD WHERE OWNER_EMAIL = ?`, [owner]),
    q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [owner]),
  ]);
  const outcomes = new Set(boards.flatMap((b) => json<{ email: string }[]>(b.OUTCOMES, []).map((o) => String(o.email).toLowerCase())));
  const data = json<OrgData>(org[0]?.DATA, {});
  const overrides = data.relationship ?? {};
  return {
    of: (email, replied) => relationship({ replied, outcome: outcomes.has(email) }, overrides[email]),
    manual: (email) => email in overrides,
    linkedin: (id) => data.linkedin?.[id] ?? { status: 'NONE' },
    contacted: (email) => data.contacted?.[email] ?? null,
  };
}
