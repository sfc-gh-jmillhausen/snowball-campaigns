/** Campaign spec: mirrors src/snowball_campaigns/spec.py (the sender reads the same JSON). */
import type { Limits } from '@/lib/limits';
import type { Series } from '@/lib/series';
import { CAMPAIGN_TYPES, normalType, typeDef, TYPE_IDS } from '@/lib/campaign-types';

export type Variant = { subject?: string; paragraphs?: string[]; why?: string; locked?: boolean };
export type Followup = { after_business_days: number; locked?: boolean; variants: Record<string, Variant> };
export type Spec = {
  id: string;
  name: string;
  type: 'event' | 'event_followup' | 'update' | 'content' | 'checkin' | 'meeting' | 'campaign';   // lib/campaign-types.json; 'campaign' is legacy
  theme?: string;
  cta?: string;
  links?: { label: string; url: string }[];
  email_links?: boolean;         // false: source links stay in the brief; absent: legacy email behavior
  event?: { name: string; date: string; url: string; time?: string; timezone?: string; where?: string };
  send_on?: string;             // when the user wants the first email to go out (YYYY-MM-DD)
  audience: {
    owners: string[];
    segments: string[];
    include_leads: boolean;
    tiers: string[];
    sides: string[];
    accounts: string[];
    exclude_accounts?: string[];   // Salesforce account ids or exact names to leave out
    max_per_account: number;
  };
  variants: Record<string, Variant>;
  account_variants?: Record<string, Record<string, string>>; // Salesforce account ID -> role key -> email version
  followups: Followup[];
  created_at?: string;
  imported?: { steps_sent?: number; [k: string]: unknown };
  series?: Series | null;      // follow-up copy approved to send on schedule (set from Cortex Code; the app only clears it)
  renamed_at?: number;         // epoch seconds of the last rename in the app; the kit keeps the app's name after it
};

export const MAX_NAME = 120;

/** A campaign name as typed: spaces tidied, control characters dropped. '' when there's nothing left or it's too long. */
export function cleanName(raw: unknown): string {
  const name = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return name.length <= MAX_NAME ? name : '';
}

export { TYPE_IDS as TYPES } from '@/lib/campaign-types';
export const SEGMENTS = ['customer', 'prospect'] as const;
export const TIERS = ['ic', 'leader'] as const;
export const SIDES = ['technical', 'business'] as const;
export const VARIANT_KEYS = [
  'leader_technical', 'leader_business', 'ic_technical', 'ic_business',
  'leader', 'ic', 'technical', 'business', 'default',
] as const;
const ACCOUNT_ID = /^001[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/;
const ACCOUNT_VARIANT = /^account_001[A-Za-z0-9]{12}([A-Za-z0-9]{3})?_(leader_technical|leader_business|ic_technical|ic_business|leader|ic|technical|business|default)$/;
const validVariant = (key: string) => (VARIANT_KEYS as readonly string[]).includes(key) || ACCOUNT_VARIANT.test(key);

export function variantFor(spec: Spec, accountId: string | null | undefined, tier: string, side: string): string | null {
  const mapped = spec.account_variants?.[accountId ?? ''];
  for (const key of [`${tier}_${side}`, tier, side, 'default']) {
    if (mapped?.[key]) return mapped[key];
  }
  if (Object.keys(spec.account_variants ?? {}).length) return null;
  for (const key of [`${tier}_${side}`, tier, side, 'default']) {
    if (spec.variants?.[key]) return key;
  }
  return null;
}

export const VARIANT_LABELS: Record<string, string> = {
  leader_technical: 'Technical leaders', leader_business: 'Business leaders',
  ic_technical: 'Technical ICs', ic_business: 'Business ICs',
  leader: 'Leaders', ic: 'ICs', technical: 'Technical', business: 'Business', default: 'Everyone else',
};

export function slug(name: string, now = new Date()): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return `${month}-${s || 'campaign'}`;
}

export function isCampaignId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{2,60}$/.test(id);
}

export function newSpec(name: string, type: Spec['type'], book: string[], limits: Limits): Spec {
  const spec: Spec = {
    id: slug(name), name, type, theme: '', cta: '', links: [], email_links: type !== 'update',
    audience: {
      owners: [...book], segments: ['customer'], include_leads: false,
      tiers: ['ic', 'leader'], sides: ['technical'], accounts: [], max_per_account: limits.max_per_account,
    },
    variants: {}, followups: [], created_at: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
  };
  if (type === 'event') spec.event = { name: '', date: '', url: '' };
  return spec;
}

export function lockedSteps(spec: Spec): number {
  return Number(spec.imported?.steps_sent ?? 0);
}

/** A first email dressed up as a reply or forward (spec.FAKE_THREAD). Follow-ups get "Re:" from the kit. */
const FAKE_THREAD = /^\s*(re|fwd?)\s*:/i;

export function validate(spec: Spec, limits: Limits, needCopy = true): string[] {
  const p: string[] = [];
  if (!TYPE_IDS.includes(normalType(spec.type))) p.push(`Pick a type: ${CAMPAIGN_TYPES.map((t) => t.label).join(', ')}`);
  const mapped: Record<string, Record<string, string>> = spec.account_variants &&
    typeof spec.account_variants === 'object' && !Array.isArray(spec.account_variants) ? spec.account_variants : {};
  if (spec.account_variants !== undefined && spec.account_variants !== mapped)
    p.push('account_variants must map account IDs to copy versions');
  const a = spec.audience ?? ({} as Spec['audience']);
  if (!a.owners?.length) p.push('Pick whose accounts this goes to');
  if (!a.segments?.length || a.segments.some((s) => !(SEGMENTS as readonly string[]).includes(s)))
    p.push('Pick customers, prospects or both');
  if (!a.tiers?.length || a.tiers.some((s) => !(TIERS as readonly string[]).includes(s))) p.push('Pick leaders, ICs or both');
  if (!a.sides?.length || a.sides.some((s) => !(SIDES as readonly string[]).includes(s))) p.push('Pick technical, business or both');
  if (spec.email_links !== undefined && typeof spec.email_links !== 'boolean') p.push('email_links must be true or false');
  if (spec.account_variants !== undefined) {
    for (const [accountId, choices] of Object.entries(mapped)) {
      if (!ACCOUNT_ID.test(accountId)) p.push(`account_variants: invalid Salesforce account ID "${accountId}"`);
      if (!choices || typeof choices !== 'object' || Array.isArray(choices) || !Object.keys(choices).length ||
          Object.keys(choices).some((key) => !(VARIANT_KEYS as readonly string[]).includes(key))) {
        p.push(`account_variants: invalid role mapping for ${accountId}`);
        continue;
      }
      for (const [key, version] of Object.entries(choices)) {
        if (typeof version !== 'string' || !(version in (spec.variants ?? {})))
          p.push(`account_variants: ${accountId} ${key} needs an existing email version`);
        else if (version.startsWith('account_') && !version.startsWith(`account_${accountId}_`))
          p.push(`account_variants: ${accountId} ${key} maps another account's email`);
        else if (version.startsWith('account_') && version !== `account_${accountId}_${key}`)
          p.push(`account_variants: ${accountId} ${key} maps the wrong role`);
      }
    }
  }
  if (Object.keys(mapped).length && spec.followups?.length)
    p.push('Account-aware copy needs a separately reviewed follow-up plan; remove follow-ups for this pilot');
  if (Object.keys(mapped).length && !a.accounts?.length)
    p.push('Account-aware copy needs explicit Salesforce account IDs in audience.accounts');
  if (Object.keys(mapped).length &&
      (a.accounts?.length !== Object.keys(mapped).length ||
       a.accounts.some((id) => !(id in mapped))))
    p.push('Account-aware pilot needs a verified email version for every selected account');
  if (Object.keys(mapped).length > 5)
    p.push('Account-aware pilot is limited to five accounts; review the copy before expanding');
  if (Object.keys(mapped).length &&
      (!['update', 'event'].includes(spec.type) || !spec.links?.length))
    p.push('Account-aware pilot needs a product or event source link');
  if (spec.type === 'event' && spec.email_links === false)
    p.push('Event invitations need their registration link in the email');
  if (Object.values(mapped).some((choices) =>
    Object.values(choices ?? {}).some((version) => !String(version).startsWith('account_'))))
    p.push('Account-aware pilot cannot use generic email versions');
  for (const [accountId, choices] of Object.entries(mapped))
    for (const tier of a.tiers ?? []) for (const side of a.sides ?? [])
      if (![`${tier}_${side}`, tier, side, 'default'].some((key) => key in (choices ?? {})))
        p.push(`account_variants: ${accountId} lacks account-specific copy for ${tier}_${side}`);
  const mappedKeys = new Set(Object.values(mapped).flatMap((choices) =>
    choices && typeof choices === 'object' && !Array.isArray(choices) ? Object.values(choices) : []));
  for (const accountId of Object.keys(mapped))
    if (a.accounts?.length && !a.accounts.includes(accountId))
      p.push(`account_variants: ${accountId} is outside the selected accounts`);
  for (const key of Object.keys(spec.variants ?? {}))
    if (key.startsWith('account_') && !mappedKeys.has(key)) p.push(`account_variants: ${key} is not assigned to an account`);
  for (const link of spec.links ?? []) if (!String(link.url ?? '').startsWith('https://')) p.push(`Link "${link.label}" must start with https://`);
  if (spec.type === 'event' && !lockedSteps(spec) && (!spec.event?.name || !spec.event?.date))
    p.push('Add the event name and date');
  if (needCopy) {
    const variants = spec.variants ?? {};
    if (!Object.keys(variants).length) p.push('Write the first email');
    for (const [key, v] of Object.entries(variants)) {
      if (!validVariant(key)) p.push(`Unknown version "${key}"`);
      if (v.locked) continue;
      if (!String(v.subject ?? '').trim()) p.push(`${VARIANT_LABELS[key] ?? key}: subject missing`);
      else if (FAKE_THREAD.test(String(v.subject))) p.push(`${VARIANT_LABELS[key] ?? key}: the subject can’t start with Re: or Fwd: (it would pass for a reply)`);
      if (!v.paragraphs?.length) p.push(`${VARIANT_LABELS[key] ?? key}: body missing`);
      if (spec.type === 'update' && spec.email_links === false &&
          v.paragraphs?.some((paragraph) => /https?:\/\/|\]\(/i.test(paragraph)))
        p.push(`${VARIANT_LABELS[key] ?? key}: source-only product updates cannot include links in the email`);
    }
  }
  const followups = spec.followups ?? [];
  // Same rule as spec.max_followups: the type's cap or the profile limit, and sent follow-ups never count against it.
  const cap = Math.max(Math.min(typeDef(spec.type)?.max_followups ?? 3, limits.max_followups), followups.filter((f) => f.locked).length);
  if (followups.length > cap) p.push(`${followups.length} follow-ups; the limit is ${cap} for ${typeDef(spec.type)?.label ?? 'this campaign'}`);
  followups.forEach((f, i) => {
    if (f.locked) return;
    if (Number(f.after_business_days ?? 0) < limits.followup_gap_business_days)
      p.push(`Follow-up ${i + 1}: wait at least ${limits.followup_gap_business_days} business days`);
    if (needCopy && !Object.keys(f.variants ?? {}).length) p.push(`Follow-up ${i + 1}: no copy yet`);
  });
  return p;
}
