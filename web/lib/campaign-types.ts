/** The four campaign types, from campaign-types.json (identical to the kit's copy; a test checks). */
import data from '@/lib/campaign-types.json';
import type { Spec } from '@/lib/spec';

export type CampaignType = (typeof data.types)[number];
export const CAMPAIGN_TYPES: CampaignType[] = data.types;
export const TYPE_IDS = data.types.map((t) => t.id);
const LEGACY = data.legacy as Record<string, string>;
const CHECKS = data.checks as Record<string, string>;

export const normalType = (type: string | undefined): string => LEGACY[type ?? ''] ?? type ?? '';
export const typeDef = (type: string | undefined): CampaignType | undefined => data.types.find((t) => t.id === normalType(type));
export const typeLabel = (type: string | undefined): string => typeDef(type)?.label ?? 'Campaign';

const https = (u?: string) => String(u ?? '').startsWith('https://');

/** What this campaign's type still needs before the first email (same rules as spec.type_problems). */
export function typeProblems(spec: Spec): string[] {
  const t = typeDef(spec.type);
  if (!t) return [`Pick a type: ${data.types.map((x) => x.label).join(', ')}`];
  const ev = spec.event ?? { name: '', date: '', url: '' };
  const links = (spec.links ?? []).filter((l) => https(l.url));
  const have: Record<string, boolean> = {
    'event.name': !!ev.name, 'event.date': !!ev.date, 'event.link': https(ev.url) || links.length > 0,
    link: links.length > 0, theme: !!String(spec.theme ?? '').trim(),
    link_or_ask: links.length > 0 || !!String(spec.cta ?? '').trim(),
  };
  return t.required.filter((k) => !have[k]).map((k) => CHECKS[k]);
}
