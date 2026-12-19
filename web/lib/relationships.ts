/** What you've told Snowball about people (your own SC_ORG row) plus replies and logged outcomes. Server only. */
import { json, q, STATE } from '@/lib/db';
import { noteList, relationship, type Note, type Relationship } from '@/lib/contacts';

export type LinkedIn = { status: 'NONE' | 'SENT' | 'CONNECTED'; url?: string };
export type OrgData = {
  /** By Salesforce person ID; set by hand, nothing is scraped. */
  linkedin?: Record<string, LinkedIn>;
  /** By lowercase email: your pick of relationship (lib/contacts RELATIONSHIPS). */
  relationship?: Record<string, string>;
  /** By lowercase email: the last time you were in touch, as you entered it (epoch seconds). */
  contacted?: Record<string, number>;
  /** By lowercase email: a pipeline stage you set by hand. */
  stage?: Record<string, string>;
  /** By lowercase email: dated notes on the person (lib/contacts noteList; older saves held one object). */
  notes?: Record<string, unknown>;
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
  /** Dated notes, newest first. */
  notes: (email: string) => Note[];
  /** Why the import set the current relationship, when it did (cleared once you pick one yourself). */
  relAi: (email: string) => string | null;
  /** Everyone you (or the import) put in one of these relationships, by email. */
  marked: (ids: string[]) => string[];
  /** Everyone with a meeting or opportunity logged on a campaign board. */
  withOutcomes: () => string[];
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
    notes: (email) => noteList(data.notes?.[email]),
    relAi: (email) => data.rel_ai?.[email]?.why ?? null,
    marked: (ids) => Object.entries(overrides).filter(([, v]) => ids.includes(v)).map(([e]) => e),
    withOutcomes: () => [...outcomes.keys()],
  };
}
