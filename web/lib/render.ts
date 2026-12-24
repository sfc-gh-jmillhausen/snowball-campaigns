/**
 * Mirrors src/snowball_campaigns/render.py exactly: the sender renders the real emails in Python;
 * this renders the same text here for live previews and copy checks. __tests__/lib/render.test.ts
 * compares the two on shared fixtures.
 */
import type { Spec } from '@/lib/spec';

const MD_LINK = /\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g;

export type RenderProfile = { first_name?: string | null; name?: string | null; footer_address?: string | null };

/** Python html.escape(s, quote=True). */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

export function stepCopy(spec: Spec, step: number, key: string, threadSubject?: string | null): [string, string[]] {
  if (step === 1) {
    const v = spec.variants[key];
    return [v.subject ?? '', v.paragraphs ?? []];
  }
  const f = spec.followups[step - 2].variants;
  const v = f[key] ?? f.default ?? Object.values(f)[0];
  const first = threadSubject || spec.variants[key]?.subject || '';
  return ['Re: ' + first.replace(/^(re:\s*)+/i, ''), v.paragraphs ?? []];
}

function mdHtml(p: string): string {
  let out = '';
  let i = 0;
  for (const m of p.matchAll(MD_LINK)) {
    out += escapeHtml(p.slice(i, m.index));
    out += `<a href="${escapeHtml(m[2])}">${escapeHtml(m[1])}</a>`;
    i = (m.index ?? 0) + m[0].length;
  }
  return out + escapeHtml(p.slice(i));
}

const GREETING = /^(hi|hey|hello) [^ ]+[!,]?$/i;

export function render(
  spec: Spec, step: number, key: string, first: string, profile: RenderProfile,
  opts: { extraLine?: string; account?: string | null; threadSubject?: string | null } = {},
): { subject: string; text: string; html: string } {
  const account = opts.account === undefined ? 'Example Co' : opts.account;
  let [subject, paragraphs] = stepCopy(spec, step, key, opts.threadSubject);
  const body = paragraphs
    .filter((p) => p.trim() && !GREETING.test(p.trim()))
    .map((p) => p.trim().replaceAll('{account}', account || 'your team'));
  subject = subject.replaceAll('{account}', account || 'your team');
  const paras = [`Hi ${first}!`, ...body];
  const text = paras.map((p) => p.replace(MD_LINK, (_m, label, url) => `${label} (${url})`));
  const htm = paras.map((p) => `<p>${mdHtml(p)}</p>`);
  // Missing means the legacy behavior: don't silently change already-approved messages.
  if (step === 1 && spec.email_links !== false) {
    const links = spec.links?.length ? spec.links : spec.type === 'event' && spec.event?.url
      ? [{ label: 'Register', url: spec.event.url }] : [];
    for (const link of links) {
      text.push(`${link.label}: ${link.url}`);
      htm.push(`<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>`);
    }
  }
  const sign = profile.first_name || (profile.name || '').split(' ')[0];
  text.push(sign);
  htm.push(`<p>${escapeHtml(sign)}</p>`);
  if (opts.extraLine) {
    text.push(opts.extraLine);
    htm.push(`<p style="font-size:12px;color:#6b7280;">${escapeHtml(opts.extraLine)}</p>`);
  }
  return { subject, text: text.join('\n\n'), html: '<div dir="ltr">' + htm.join('') + '</div>' };
}
