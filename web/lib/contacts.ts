/** Contacts: everyone in your book, by how well you know them and by level. Pure helpers. */

export const RELATIONSHIPS = [
  { id: 'none', label: 'No contact', how: 'Never replied, and no meeting or opportunity logged' },
  { id: 'friendly', label: 'Friendly', how: 'Replied to a campaign, or a meeting, registration or opportunity was logged' },
  { id: 'champion', label: 'Close / champion', how: 'Only people you mark yourself' },
] as const;
export type Relationship = (typeof RELATIONSHIPS)[number]['id'];
export const RELATIONSHIP_IDS: string[] = RELATIONSHIPS.map((r) => r.id);

export const LEVELS = ['C-suite and founders', 'VPs', 'Directors and heads of', 'Managers', 'Everyone else'] as const;
const LEVEL: Record<string, number> = { 'CxO / Founder': 0, VP: 1, 'Director / Head of': 2, Manager: 3 };
export const levelOf = (seniority: string | null | undefined): number => LEVEL[String(seniority ?? '')] ?? 4;

// Same rule as the kit's audience.persona: the builder flag or a technical department.
const TECH_DEPTS = new Set(['Engineer', 'Data Science', 'Data Science/Analytics', 'IT', 'Security', 'Product',
  'Product Management', 'Research and Development']);
export function sideOf(isBuilder: unknown, department: string | null | undefined): 'Technical' | 'Business' | 'Not sure' {
  if (isBuilder === true || isBuilder === 'true' || TECH_DEPTS.has(String(department ?? ''))) return 'Technical';
  return !department || ['Unknown', 'Other'].includes(department) ? 'Not sure' : 'Business';
}

/** Your choice wins; otherwise a human reply or a logged outcome makes someone Friendly. */
export function relationship(auto: { replied: boolean; outcome: boolean }, override?: string | null): Relationship {
  if (override && RELATIONSHIP_IDS.includes(override)) return override as Relationship;
  return auto.replied || auto.outcome ? 'friendly' : 'none';
}

/** Where someone is with you, across every campaign. Columns on the Contacts board, in order. */
export const STAGES = [
  { id: 'new', label: 'Not emailed' },
  { id: 'emailed', label: 'Emailed' },
  { id: 'replied', label: 'Replied' },
  { id: 'meeting', label: 'Meeting set' },
  { id: 'opportunity', label: 'Opportunity' },
] as const;
export type Stage = (typeof STAGES)[number]['id'] | 'stopped';
export const STAGE_IDS: string[] = STAGES.map((s) => s.id);

/** Your pick wins; then the furthest thing that happened. Bounced or unsubscribed people stop, unless
 *  they got further than that (a meeting is still a meeting). */
export function stageOf(a: { sent: boolean; replied: boolean; outcomes: Set<string>; stopped: boolean }, override?: string | null): Stage {
  if (override && STAGE_IDS.includes(override)) return override as Stage;
  if (a.outcomes.has('opportunity')) return 'opportunity';
  if (a.outcomes.has('meeting')) return 'meeting';
  if (a.replied) return 'replied';
  if (a.stopped) return 'stopped';
  return a.sent ? 'emailed' : 'new';
}
