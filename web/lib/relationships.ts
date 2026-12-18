/** What you've told Snowball about people (your own SC_ORG row) plus replies and logged outcomes. Server only. */
import { json, q, STATE } from '@/lib/db';
import { relationship, type Relationship } from '@/lib/contacts';

export type LinkedIn = { status: 'NONE' | 'SENT' | 'CONNECTED'; url?: string };
export type OrgData = {
  org?: unknown;
  /** By Salesforce person ID; set by hand, nothing is scraped. */
  linkedin?: Record<string, LinkedIn>;
  /** By lowercase email: your pick of relationship (lib/contacts RELATIONSHIPS). */
  relationship?: Record<string, string>;
  /** By lowercase email: the last time you were in touch, as you entered it (epoch seconds). */
  contacted?: Record<string, number>;
  /** By lowercase email: a pipeline stage you set by hand. */
  stage?: Record<string, string>;
  /** By lowercase email: short notes on the person. by 'import' came from a one-off import (Gong, earlier Snowball, local notes); editing makes it yours. */
  notes?: Record<string, { text: string; by: 'import' | 'you'; at: number }>;
  /** By lowercase email: relationships set by that one-off import (with why), not picked by you. */
  rel_ai?: Record<string, { why: string; at: number }>;
};
export type Relationships = {
  of: (email: string, replied: boolean) => Relationship;
  manual: (email: string) => boolean;
  linkedin: (personId: string) => LinkedIn;
  contacted: (email: string) => number | null;
  /** Meeting or opportunity logged on any campaign board. */
  outcomes: (email: string) => Set<string>;
  stage: (email: string) => string | null;
  note: (email: string) => { text: string; by: 'import' | 'you'; at: number } | null;
  /** Why the import set the current relationship, when it did (cleared once you pick one yourself). */
  relAi: (email: string) => string | null;
};

export async function relationships(owner: string): Promise<Relationships> {
  const [boards, org] = await Promise.all([
    q(`SELECT DATA:outcomes AS OUTCOMES FROM ${STATE}.SC_BOARD WHERE OWNER_EMAIL = ?`, [owner]),
    q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [owner]),
  ]);
  const outcomes = new Map<string, Set<string>>();
  for (const b of boards)
    for (const o of json<{ email: string; kind?: string }[]>(b.OUTCOMES, [])) {
      const e = String(o.email).toLowerCase();
      outcomes.set(e, (outcomes.get(e) ?? new Set()).add(String(o.kind ?? 'outcome')));
    }
  const data = json<OrgData>(org[0]?.DATA, {});
  const overrides = data.relationship ?? {};
  return {
    of: (email, replied) => relationship({ replied, outcome: outcomes.has(email) }, overrides[email]),
    manual: (email) => email in overrides,
    linkedin: (id) => data.linkedin?.[id] ?? { status: 'NONE' },
    contacted: (email) => data.contacted?.[email] ?? null,
    outcomes: (email) => outcomes.get(email) ?? new Set(),
    stage: (email) => data.stage?.[email] ?? null,
    note: (email) => data.notes?.[email] ?? null,
    relAi: (email) => data.rel_ai?.[email]?.why ?? null,
  };
}
