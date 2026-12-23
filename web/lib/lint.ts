/** Mirrors src/snowball_campaigns/copy_lint.py. Errors block the send; warnings are advice. */
import { render, type RenderProfile } from '@/lib/render';
import { lockedSteps, type Spec } from '@/lib/spec';

export type LintItem = ['error' | 'warn', string];

const ERRORS: [RegExp, string][] = [
  [/[\u2014\u2013]/, 'em/en dash'],
  [/\b(hard|harder|hardest|difficult|pain|painful|struggl\w*)\b/i, 'negative framing'],
  [/\b(renewal|contract|telemetry|churn\w*|at[- ]risk|health score|consumption)\b/i, 'internal term'],
  [/\b(we|I) (noticed|see|saw) (that )?(you|your)\b/i, 'implies watching their usage'],
  [/\byour (usage|queries|credits|bill|spend)\b/i, 'usage reference'],
  [/slack\.com|atlassian|jira|seismic|compass|PLT-\d+|snowflakecomputing\.app/i, 'internal link or system'],
  [/\b(PrPr|PuPr|roadmap)\b/, 'internal jargon'],
  [/\bin return\b/i, 'transactional phrasing'],
  [/\{\{|\}\}|\{first\}/, 'unfilled placeholder'],
];
const SPAM = /\b(free|guarantee\w*|act now|limited time|click here|risk[- ]free|winner|urgent|100%|no obligation|special promotion|buy now|order now|cash|\$\$+|double your)\b/i;
const ACRONYMS = new Set(['AI', 'ML', 'SQL', 'BI', 'AWS', 'GCP', 'API', 'CEO', 'CTO', 'CIO', 'CDO', 'VP', 'ETL', 'LLM', 'SE',
  'AE', 'GA', 'UI', 'PII', 'ROI', 'SDK', 'IT', 'US', 'PT', 'ET', 'CT', 'MT', 'NYC', 'LA', 'SF', 'RSVP',
  'FAQ', 'PDF', 'SaaS', 'CSV', 'JSON', 'MCP', 'GPU', 'CPU', 'OK', 'Q&A', 'AM', 'PM', 'DBT', 'IAM']);
const MAX_LINKS = 3;
const MAX_WORDS = 180;
const MAX_SUBJECT = 60; // phones cut the subject off around here
// Subjects that say nothing about what's inside: anywhere in the subject, or the whole subject.
const GENERIC = /\b(quick question|touching base|circling back|just checking in|reaching out|quick chat)\b/i;
const VAGUE = /^(hi|hello|hey|update|quick update|news|checking in|following up)\W*$/i;

function pyRepr(s: string): string {
  return s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replace(/'/g, "\\'")}'`;
}

export function checkMessage(subject: string, text: string, html: string): LintItem[] {
  const out: LintItem[] = [];
  const visible = html.replace(/<[^>]+>/g, ' ');
  for (const [value, where] of [[subject, 'subject'], [text, 'body']] as const) {
    for (const [pattern, why] of ERRORS) {
      const m = value.match(pattern);
      if (m) out.push(['error', `${where}: ${why} (${pyRepr(m[0])})`]);
    }
    const m = value.match(SPAM);
    if (m) out.push([where === 'subject' ? 'error' : 'warn', `${where}: spam-trigger word (${pyRepr(m[0])})`]);
  }
  const urls = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  if (urls.length > MAX_LINKS) out.push(['error', `${urls.length} links (max ${MAX_LINKS}); spam filters penalize link-heavy mail`]);
  for (const url of urls) {
    let ok = false;
    try {
      const u = new URL(url.replace(/&amp;/g, '&'));
      ok = u.protocol === 'https:' && !!u.host;
    } catch { ok = false; }
    if (!ok) out.push(['error', `link must be https: ${url}`]);
    if (/bit\.ly|tinyurl|t\.co\/|goo\.gl/.test(url)) out.push(['error', `link shorteners hurt deliverability: ${url}`]);
  }
  const letters = subject.replace(/[^A-Za-z]/g, '');
  if (subject.includes('!') || (letters && subject === subject.toUpperCase() && subject.length > 4))
    out.push(['error', 'subject: no exclamation marks or ALL CAPS']);
  if (subject.length > MAX_SUBJECT) out.push(['warn', `subject is ${subject.length} characters; phones cut it off around ${MAX_SUBJECT}`]);
  const topic = subject.replace(/^(\s*re:\s*)+/i, '');
  const g = topic.match(GENERIC) ?? topic.match(VAGUE);
  if (g) out.push(['warn', `subject: generic (${pyRepr(g[0].trim())}); say what's in it for them`]);
  const caps = (text.match(/\b[A-Z]{3,}\b/g) ?? []).filter((w) => !ACRONYMS.has(w));
  if (caps.length > 2) out.push(['warn', `ALL CAPS words: ${[...new Set(caps)].sort().slice(0, 5).join(', ')}`]);
  const bangs = text.split('!').length - 2;
  if (bangs > 1) out.push(['warn', `${bangs} exclamation marks after the greeting`]);
  const words = (visible.match(/\w+/g) ?? []).length;
  if (words > MAX_WORDS) out.push(['warn', `${words} words; short emails get more replies (aim under ${MAX_WORDS})`]);
  return out;
}

/** Every unsent step x version, rendered with a sample first name. */
export function lintCampaign(spec: Spec, profile: RenderProfile): Record<string, LintItem[]> {
  const results: Record<string, LintItem[]> = {};
  const steps = 1 + (spec.followups?.length ?? 0);
  for (let step = lockedSteps(spec) + 1; step <= steps; step++) {
    for (const key of Object.keys(spec.variants ?? {})) {
      const r = render(spec, step, key, 'Alex', profile);
      results[`${step}:${key}`] = checkMessage(r.subject, r.text, r.html);
    }
  }
  return results;
}

export function hasErrors(results: Record<string, LintItem[]>): boolean {
  return Object.values(results).some((items) => items.some(([level]) => level === 'error'));
}
