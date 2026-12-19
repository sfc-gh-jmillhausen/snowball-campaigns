import { body, needProfile, route, UserError } from '@/lib/api';
import { json, listCampaigns, q, STATE } from '@/lib/db';
import { userHistory } from '@/lib/history';
import { changeNotes, levelOf, NOTE_ID, NOTE_MAX, noteList, personName, RELATIONSHIP_IDS, sideOf, STAGE_IDS, stageOf } from '@/lib/contacts';
import { saveOrg } from '@/lib/org';
import { relationships, type OrgData } from '@/lib/relationships';
import { SF_CONTACTS, withSalesforceContacts } from '@/lib/salesforce-contacts';

export const dynamic = 'force-dynamic';

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
// Salesforce Contact "Last Contacted Date" is joined by the contact's ID (the person ID for contacts).
const CAP = 5000;

/** Everyone in your book with an email: how well you know them, where they are with you, and what you've sent them.
 *  ?email= returns just that person (still only from your book), for links to someone past the first 5,000. */
export const GET = route(async ({ me, profile, req }) => {
  const p = needProfile(profile);
  if (!p.book.length) return { contacts: [], capped: false };
  const only = (new URL(req.url).searchParams.get('email') ?? '').trim().toLowerCase();
  if (only && !/^[^\s@"'<>]{1,200}@[^\s@"'<>]{1,200}$/.test(only)) throw new UserError('Pick a person');
  const [rows, h, rel, campaigns] = await Promise.all([
    // Everyone you've emailed or know (a relationship or notes) always makes the cut; the rest fill in by seniority.
    withSalesforceContacts((sf) => q(`SELECT p.PERSON_ID, p.FIRST_NAME, p.LAST_NAME, p.TITLE, p.SENIORITY, p.DEPARTMENT, p.EMAIL, p.TYPE,
              p.ACCOUNT_ID, p.ACCOUNT_NAME, p.ACCOUNT_OWNER, ${sf ? 'DATE_PART(EPOCH_SECOND, c.LAST_CONTACTED_DATE_C)' : 'NULL'} AS SF_LAST
         FROM ${PEOPLE} p
         LEFT JOIN (SELECT DISTINCT LOWER(RECIPIENT) AS R FROM ${STATE}.SC_MESSAGE WHERE OWNER_EMAIL = ?) m ON m.R = LOWER(p.EMAIL)
         LEFT JOIN (SELECT LOWER(f.KEY) AS K FROM ${STATE}.SC_ORG o, LATERAL FLATTEN(INPUT => o.DATA:relationship) f WHERE o.OWNER_EMAIL = ?
                    UNION
                    SELECT LOWER(f.KEY) FROM ${STATE}.SC_ORG o, LATERAL FLATTEN(INPUT => o.DATA:notes) f WHERE o.OWNER_EMAIL = ?) k ON k.K = LOWER(p.EMAIL)
         ${sf ? `LEFT JOIN ${SF_CONTACTS} c ON c.ID = p.PERSON_ID AND NOT COALESCE(c.IS_DELETED, FALSE)` : ''}
        WHERE p.ACCOUNT_OWNER IN (${p.book.map(() => '?').join(', ')}) AND p.EMAIL IS NOT NULL
          AND NOT COALESCE(p.IS_SNOWFLAKE_EMPLOYEE, FALSE)${only ? ' AND LOWER(p.EMAIL) = ?' : ''}
      QUALIFY ROW_NUMBER() OVER (PARTITION BY LOWER(p.EMAIL) ORDER BY IFF(p.TYPE = 'Contact', 0, 1), p.PERSON_ID) = 1
        ORDER BY IFF(m.R IS NULL AND k.K IS NULL, 1, 0), CASE p.SENIORITY WHEN 'CxO / Founder' THEN 0 WHEN 'VP' THEN 1 WHEN 'Director / Head of' THEN 2
                 WHEN 'Manager' THEN 3 ELSE 4 END, p.ACCOUNT_NAME, p.LAST_NAME
        LIMIT ${CAP + 1}`, [me.email, me.email, me.email, ...p.book, ...(only ? [only] : [])])),
    userHistory(me.email),
    relationships(me.email),
    listCampaigns(me.email),
  ]);
  const names = new Map(campaigns.map((c) => [c.spec.id, c.spec.name]));
  const contacts = rows.slice(0, CAP).map((r) => {
    const email = String(r.EMAIL).toLowerCase();
    const sends = (h.byEmail.get(email) ?? []).filter((s) => s.sent).sort((a, b) => b.at - a.at);
    const o = h.outcome(email);
    const yours = rel.contacted(email);
    const sf = r.SF_LAST == null ? null : Number(r.SF_LAST);
    const signals = { sent: sends.length > 0, replied: o.replied, outcomes: rel.outcomes(email), stopped: o.bounced || h.dne.has(email) };
    return {
      person_id: String(r.PERSON_ID), email, name: personName(r.FIRST_NAME, r.LAST_NAME),
      title: String(r.TITLE ?? ''), level: levelOf(r.SENIORITY as string, r.TITLE as string), side: sideOf(false, r.DEPARTMENT as string),
      account: String(r.ACCOUNT_NAME ?? ''), account_id: String(r.ACCOUNT_ID ?? ''), type: String(r.TYPE ?? ''),
      relationship: rel.of(email, o.replied),
      manual: rel.manual(email),
      relationship_why: rel.relAi(email),
      notes: rel.notes(email),
      // Your pick of stage wins; auto_stage is what Snowball works out, for "back to automatic".
      stage: stageOf(signals, rel.stage(email)), auto_stage: stageOf(signals), stage_manual: !!rel.stage(email),
      replied: o.replied, bounced: o.bounced, unsubscribed: h.dne.has(email),
      linkedin: rel.linkedin(String(r.PERSON_ID)),
      last_contacted: Math.max(sends[0]?.at ?? 0, sf ?? 0, yours ?? 0) || null, contacted_by_you: yours,
      last_emailed: sends[0] ? { campaign: names.get(sends[0].campaign ?? '') ?? 'Earlier email', at: sends[0].at } : null,
      history: sends.slice(0, 20).map((s) => ({ campaign: names.get(s.campaign ?? '') ?? 'Earlier email', step: s.step, at: s.at,
        replied_at: Math.max(0, s.event_at.REPLY_CANDIDATE ?? 0, s.event_at.REPLY_REVIEW ?? 0) || null })),
    };
  });
  // Back to level order for display.
  contacts.sort((a, b) => a.level - b.level || a.account.localeCompare(b.account) || a.name.localeCompare(b.name));
  return { contacts, capped: rows.length > CAP };
});

/** What you know about a person: how well you know them (or back to automatic), a pipeline stage
 *  (or automatic), when you were last in touch (a date, or null to clear it), and dated notes (add, edit,
 *  remove one at a time). Stays in Snowball; nothing is written to Salesforce. */
export const POST = route(async ({ me, req }) => {
  const { email, relationship: rel, contacted, stage, note } = await body<{ email: string; relationship?: string; contacted?: string | null; stage?: string;
    note?: { id: string; text?: string; remove?: boolean } }>(req);
  const e = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@"'<>]{1,200}@[^\s@"'<>]{1,200}$/.test(e)) throw new UserError('Pick a person');
  if (rel !== undefined && rel !== 'auto' && !RELATIONSHIP_IDS.includes(rel)) throw new UserError('Pick a relationship');
  if (stage !== undefined && stage !== 'auto' && !STAGE_IDS.includes(stage)) throw new UserError('Pick a stage');
  if (note !== undefined && (!note || !NOTE_ID.test(String(note.id)) || (note.text !== undefined && typeof note.text !== 'string')))
    throw new UserError('Pick a note');
  if (note?.text && note.text.length > NOTE_MAX) throw new UserError('Keep each note under 4,000 characters');
  let at: number | null | undefined;
  if (contacted !== undefined) {
    at = contacted === null || contacted === '' ? null : Date.parse(`${contacted}T12:00:00Z`) / 1000;
    if (at !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(String(contacted)) || !Number.isFinite(at) || at > Date.now() / 1000 + 86400))
      throw new UserError('Pick a date that isn\u2019t in the future');
  }
  const rows = await q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [me.email]);
  const data = json<OrgData>(rows[0]?.DATA, {});
  if (rel !== undefined) {
    data.relationship ??= {};
    if (rel === 'auto') delete data.relationship[e];
    else data.relationship[e] = rel;
    // Your pick now; it's no longer an AI suggestion.
    if (data.rel_ai) delete data.rel_ai[e];
  }
  if (note !== undefined) {
    data.notes ??= {};
    const list = changeNotes(noteList(data.notes[e]), { id: note.id, text: note.text, remove: !!note.remove }, Math.floor(Date.now() / 1000));
    if (list.length > 200) throw new UserError('That person has 200 notes; remove some first');
    if (list.length) data.notes[e] = list; else delete data.notes[e];
  }
  if (at !== undefined) {
    data.contacted ??= {};
    if (at === null) delete data.contacted[e];
    else data.contacted[e] = at;
  }
  if (stage !== undefined) {
    data.stage ??= {};
    if (stage === 'auto') delete data.stage[e];
    else data.stage[e] = stage;
  }
  await saveOrg(me.email, data);
  return { ok: true };
});
