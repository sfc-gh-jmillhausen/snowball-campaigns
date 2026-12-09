import { body, needProfile, route, UserError } from '@/lib/api';
import { getCampaign, q } from '@/lib/db';
import { checkMessage } from '@/lib/lint';
import { render } from '@/lib/render';
import { isCampaignId, VARIANT_KEYS, VARIANT_LABELS, type Spec } from '@/lib/spec';

export const dynamic = 'force-dynamic';

const MODEL = process.env.SC_DRAFT_MODEL || 'claude-sonnet-4-5';

const RULES = `Rules for the email:
- Plain, warm, specific. 60 to 120 words. One clear ask. Sounds like one person writing to one person.
- No greeting line (the app adds "Hi <first name>!"), no sign-off and no signature (the app adds them).
- No em or en dashes. No exclamation marks in the subject. Subject under 60 characters, sentence case.
- Never imply you watch their usage, spend, credits, contract, renewal or consumption.
- No internal jargon (PrPr, PuPr, roadmap) and no internal links.
- No spam words (free, guarantee, act now, limited time, click here, urgent).
- Never say anything is hard, difficult or painful.
- Links only as markdown [label](https://...), at most two.
- You may use {account} for the person's company name.`;

function audienceFor(key: string): string {
  return VARIANT_LABELS[key] ? `This version is for: ${VARIANT_LABELS[key]}.` : '';
}

function prompt(spec: Spec, key: string, step: number, intro: string, ask: string, current?: { subject?: string; paragraphs?: string[] }) {
  const ev = spec.event?.name ? `Event: ${spec.event.name} on ${spec.event.date}${spec.event.url ? ` (${spec.event.url})` : ''}.` : '';
  const prior = step > 1 ? `This is follow-up ${step - 1}, a short nudge in the same thread. 30 to 60 words. Don't repeat the first email.` : '';
  const first = step > 1 ? `The first email said:\n${(spec.variants[key] ?? spec.variants.default ?? Object.values(spec.variants)[0])?.paragraphs?.join('\n\n') ?? ''}` : '';
  return [
    `You write short outreach emails for a Snowflake field seller.`,
    intro ? `About the sender: ${intro}` : '',
    `Campaign: ${spec.name} (${spec.type}). ${spec.theme ? `What and why now: ${spec.theme}.` : ''} ${spec.cta ? `The ask: ${spec.cta}.` : ''}`,
    ev, audienceFor(key), prior, first,
    current?.paragraphs?.length ? `Current draft to improve:\nSubject: ${current.subject ?? ''}\n${current.paragraphs.join('\n\n')}` : '',
    ask ? `Instructions from the sender: ${ask}` : '',
    RULES,
    `Return only JSON: {"subject": "...", "paragraphs": ["...", "..."]}. ${step > 1 ? 'Subject is ignored for follow-ups; return "".' : ''}`,
  ].filter(Boolean).join('\n\n');
}

function parse(text: string): { subject: string; paragraphs: string[] } | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    const paragraphs = (Array.isArray(o.paragraphs) ? o.paragraphs : []).map((p: unknown) => String(p).replace(/[\u2014\u2013]/g, ',').trim()).filter(Boolean);
    return paragraphs.length ? { subject: String(o.subject ?? '').replace(/[\u2014\u2013]/g, ',').trim(), paragraphs } : null;
  } catch {
    return null;
  }
}

async function complete(text: string): Promise<string> {
  const rows = await q<{ A: string }>(`SELECT AI_COMPLETE(?, ?) AS A`, [MODEL, text]);
  return String(rows[0]?.A ?? '');
}

/** Draft or improve one version of one step with Cortex AI. Returns copy; nothing is saved. */
export const POST = route<{ id: string }>(async ({ me, profile, params, req }) => {
  const p = needProfile(profile);
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const spec = await getCampaign(me.email, params.id);
  if (!spec) throw new UserError('No such campaign', 404);
  const { key, step = 1, ask = '', current } = await body<{ key: string; step?: number; ask?: string; current?: { subject?: string; paragraphs?: string[] } }>(req);
  if (!(VARIANT_KEYS as readonly string[]).includes(key)) throw new UserError('Pick a version');
  if (step > 1 && !Object.keys(spec.variants ?? {}).length) throw new UserError('Write the first email before follow-ups');

  let draft = parse(await complete(prompt(spec, key, step, p.intro, String(ask).slice(0, 600), current)));
  if (!draft) throw new UserError('The draft didn’t come back in a usable shape. Try again.');
  // One repair pass if the copy check finds errors.
  const trial: Spec = step === 1
    ? { ...spec, variants: { ...spec.variants, [key]: { subject: draft.subject, paragraphs: draft.paragraphs } } }
    : { ...spec, followups: spec.followups.map((f, i) => i === step - 2 ? { ...f, variants: { ...f.variants, [key]: { paragraphs: draft!.paragraphs } } } : f) };
  const r = render(trial, step, step === 1 ? key : (trial.variants[key] ? key : Object.keys(trial.variants)[0]), 'Alex', p);
  const errors = checkMessage(r.subject, r.text, r.html).filter(([l]) => l === 'error').map(([, m]) => m);
  if (errors.length) {
    const fixed = parse(await complete(prompt(spec, key, step, p.intro,
      `Fix these problems and keep everything else: ${errors.join('; ')}`, draft)));
    if (fixed) draft = fixed;
  }
  return { draft, model: MODEL };
});
