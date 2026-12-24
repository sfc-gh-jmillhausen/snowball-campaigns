/**
 * Copy hash, identical to deliverability.content_hash in the Python sender, so test results the
 * sender records can be matched to the copy on screen. Editing the copy changes the hash, which
 * resets the tests.
 */
import { createHash } from 'node:crypto';
import { render, type RenderProfile } from '@/lib/render';
import type { Spec } from '@/lib/spec';

/** Python json.dumps for a list of str/None (default separators, ensure_ascii=True). */
export function pyJsonList(items: (string | null | undefined)[]): string {
  const enc = (s: string) => {
    let out = '"';
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if (ch === '"') out += '\\"';
      else if (ch === '\\') out += '\\\\';
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (ch === '\b') out += '\\b';
      else if (ch === '\f') out += '\\f';
      else if (c < 0x20 || c > 0x7e) {
        for (const unit of String.fromCodePoint(c).split('')) out += '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0');
      } else out += ch;
    }
    return out + '"';
  };
  return '[' + items.map((v) => (v === null || v === undefined ? 'null' : enc(v))).join(', ') + ']';
}

export function contentHash(spec: Spec, step: number, key: string, profile: RenderProfile & { email?: string | null }): string {
  const r = render(spec, step, key, 'Alex', profile);
  const sig = pyJsonList([profile.email ?? null, profile.first_name ?? null, profile.footer_address ?? null]);
  let outer = pyJsonList([r.subject, r.text, r.html]).slice(0, -1) + ', ' + sig;
  if (Object.keys(spec.account_variants ?? {}).length) {
    const ascii = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
    const sorted = Object.fromEntries(Object.entries(spec.account_variants!).sort(([a], [b]) => ascii(a, b))
      .map(([account, roles]) => [account, Object.fromEntries(Object.entries(roles).sort(([a], [b]) => ascii(a, b)))]));
    outer += ', ' + pyJsonList([JSON.stringify(sorted)]).slice(1, -1);
  }
  outer += ']';
  return createHash('sha256').update(outer, 'utf8').digest('hex').slice(0, 16);
}
