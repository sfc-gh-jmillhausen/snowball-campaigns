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
