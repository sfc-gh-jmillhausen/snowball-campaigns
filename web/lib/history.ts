/**
 * Read-only view of what your mailbox sent, from the sender ledger mirrored into Snowhouse.
 * Mirrors the parts of src/snowball_campaigns/history.py the app displays. The sender applies the
 * real frequency and reply rules from its own local ledger before anything is sent.
 */
import { json, q, STATE } from '@/lib/db';
import { memo } from '@/lib/memo';

const SENT = new Set(['ACCEPTED', 'UNKNOWN', 'IN_FLIGHT']);
const PENDING = new Set(['QUEUED']);
const REPLY = new Set(['REPLY_CANDIDATE', 'REPLY_REVIEW']);
const CONTACT = /^(?:manual:sfdc-)?(00[3Q][A-Za-z0-9]{12,15})$/;

export type ImportRule = { prefix: string; campaign: string; step?: number; followup_suffix?: string };

export function parseSource(sid: string | null, rules: ImportRule[] = []): { kind: string; campaign: string | null; step: number; person: string | null } {
  const s = sid ?? '';
  const parts = s.split(':');
  if (parts.length >= 4 && (parts[0] === 'camp' || parts[0] === 'lite') && /^\d+$/.test(parts[2]) && !s.includes(':cancelled'))
    return { kind: parts[0], campaign: parts[1], step: Number(parts[2]), person: parts.slice(3).join(':') };
  for (const rule of rules) {
    if (!s.startsWith(rule.prefix) || s.includes(':cancelled')) continue;
    let rest = s.slice(rule.prefix.length);
    let step = Number(rule.step ?? 1);
    if (rule.followup_suffix && rest.endsWith(rule.followup_suffix)) {
      rest = rest.slice(0, -rule.followup_suffix.length);
      step += 1;
    }
    const m = rest.match(CONTACT);
    return { kind: 'import', campaign: rule.campaign, step, person: m ? m[1] : null };
  }
  return { kind: 'other', campaign: null, step: 1, person: null };
}

export type Send = { message_id: string; email: string; campaign: string | null; step: number; person: string | null;
  state: string; at: number; subject: string | null; sent: boolean; events: Set<string>; event_at: Record<string, number> };

export class History {
  byEmail = new Map<string, Send[]>();
  dne = new Map<string, string>();

  static async load(email: string, rulesIn: ImportRule[] | Promise<ImportRule[]>): Promise<History> {
    // Rules only shape parsing, so fetch them alongside the rows rather than first.
    const [msgs, evs, dne, rules] = await Promise.all([
      q(`SELECT MESSAGE_ID, SOURCE_ID, RECIPIENT, SUBJECT, STATE, LAST_ATTEMPT_AT FROM ${STATE}.SC_MESSAGE
          WHERE OWNER_EMAIL = ? AND STATE IN ('ACCEPTED','UNKNOWN','IN_FLIGHT','QUEUED')`, [email]),
      q(`SELECT MESSAGE_ID, TYPE, AT FROM ${STATE}.SC_EVENT WHERE OWNER_EMAIL = ?`, [email]),
      q(`SELECT EMAIL, REASON FROM ${STATE}.SC_DNE WHERE OWNER_EMAIL = ?`, [email]),
      rulesIn,
    ]);
    const h = new History();
    const byId = new Map<string, Send>();
    const now = Date.now() / 1000;
    for (const m of msgs) {
      const state = String(m.STATE);
      if (!SENT.has(state) && !PENDING.has(state)) continue;
      const src = parseSource(m.SOURCE_ID as string, rules);
      const rec: Send = {
        message_id: String(m.MESSAGE_ID), email: String(m.RECIPIENT ?? '').toLowerCase(), campaign: src.campaign, step: src.step,
        person: src.person, state, at: Number(m.LAST_ATTEMPT_AT ?? now), subject: (m.SUBJECT as string) ?? null,
        sent: SENT.has(state), events: new Set(), event_at: {},
      };
      byId.set(rec.message_id, rec);
      h.byEmail.set(rec.email, [...(h.byEmail.get(rec.email) ?? []), rec]);
    }
    for (const e of evs) {
      const rec = byId.get(String(e.MESSAGE_ID));
      if (!rec) continue;
      const t = String(e.TYPE);
      rec.events.add(t);
      rec.event_at[t] = Math.max(rec.event_at[t] ?? 0, Number(e.AT ?? now));
    }
    for (const d of dne) h.dne.set(String(d.EMAIL).toLowerCase(), String(d.REASON ?? 'listed'));
    return h;
  }

  /** {email: {step: latest send}} for one campaign. */
  campaignSteps(id: string): Map<string, Map<number, Send>> {
    const out = new Map<string, Map<number, Send>>();
    for (const [email, recs] of this.byEmail) {
      for (const r of [...recs].sort((a, b) => a.at - b.at)) {
        if (r.campaign !== id) continue;
        if (!out.has(email)) out.set(email, new Map());
        out.get(email)!.set(r.step, r);
      }
    }
    return out;
  }

  /** Replied and auto-replied: with `campaign`, only to that campaign's emails (a reply to another
   *  campaign belongs on that one). Bounced is about the address, so it counts from any email. */
  outcome(email: string, campaign?: string): { replied: boolean; bounced: boolean; auto: boolean } {
    const all = this.byEmail.get(email) ?? [];
    const mine = campaign === undefined ? all : all.filter((r) => r.campaign === campaign);
    const ev = new Set(mine.flatMap((r) => [...r.events]));
    const bounced = all.some((r) => r.events.has('BOUNCE_CANDIDATE'));
    return { replied: [...REPLY].some((k) => ev.has(k)), bounced, auto: ev.has('AUTO_REPLY') };
  }
}

export type CampaignStats = { emailed: number; followed_up: number; queued: number; replied: number; bounced: number;
  by_step: Record<number, { sent: number; queued: number; first_at?: number; last_at?: number }>; last_sent: number | null };

/** A campaign's numbers. With `since` (epoch seconds), only sends from then on count, so people
 *  emailed earlier drop out; "Last sent" still shows the campaign's real last send. */
export function campaignStats(h: History, id: string, since = 0): CampaignStats {
  const steps = h.campaignSteps(id);
  const s: CampaignStats = { emailed: 0, followed_up: 0, queued: 0, replied: 0, bounced: 0, by_step: {}, last_sent: null };
  for (const [email, all] of steps) {
    for (const r of all.values()) if (r.sent) s.last_sent = Math.max(s.last_sent ?? 0, r.at);
    const recs = since ? new Map([...all].filter(([, r]) => !r.sent || r.at >= since)) : all;
    if (since && ![...recs.values()].some((r) => r.sent)) continue;
    let sentAny = false;
    for (const [n, r] of recs) {
      s.by_step[n] ??= { sent: 0, queued: 0 };
      if (r.sent) {
        const b = s.by_step[n];
        b.sent++;
        b.first_at = Math.min(b.first_at ?? r.at, r.at);
        b.last_at = Math.max(b.last_at ?? 0, r.at);
        sentAny = true;
      } else s.by_step[n].queued++;
    }
    if (sentAny) s.emailed++;
    else s.queued++;
    if ([...recs.keys()].some((n) => n > 1 && recs.get(n)!.sent)) s.followed_up++;
    const o = h.outcome(email, id);
    if (o.replied) s.replied++;
    if (o.bounced) s.bounced++;
  }
  return s;
}

export async function importRules(email: string): Promise<ImportRule[]> {
  const rows = await q(`SELECT IMPORT_RULES::VARIANT AS IMPORT_RULES FROM ${STATE}.SC_PROFILE WHERE OWNER_EMAIL = ?`, [email]);
  return json<ImportRule[]>(rows[0]?.IMPORT_RULES, []);
}

/**
 * Your send history, shared for 20 seconds: home, a campaign and its board all read it, often within
 * the same second. The sender mirrors new sends every minute or so, so this hides nothing for long.
 * Read-only: callers never change it.
 */
export function userHistory(email: string): Promise<History> {
  return memo(`history:${email}`, 20_000, () => History.load(email, importRules(email)));
}
