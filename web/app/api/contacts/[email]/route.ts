import { route, UserError } from '@/lib/api';
import { memo } from '@/lib/memo';
import { q } from '@/lib/db';
import { personSignals, type PersonSignals } from '@/lib/signals';

export const dynamic = 'force-dynamic';

const CALLS = 'SNOW_CERTIFIED.SALESFORCE_ACCOUNT.FCT_GONG_CALL';
const PARTICIPANTS = 'SNOW_CERTIFIED.SALESFORCE_ACCOUNT.FCT_GONG_CALL_PARTICIPANT';

export type Call = { at: number; title: string; mins: number; brief: string; url: string | null; others: number };

/** Recorded calls you and this person were both on, newest first: the Activities and Intelligence tabs
 *  of the full contact page. Everything else on that page comes from the Relationships list. When Gong
 *  isn't readable for the app, calls is empty and gong is false, and the page says so. */
const SF_ID = /^[a-zA-Z0-9]{15,18}$/;

export const GET = route<{ email: string }>(async ({ me, params, req }) => {
  const email = decodeURIComponent(params.email ?? '').trim().toLowerCase();
  if (!/^[^\s@"'<>]{1,200}@[^\s@"'<>]{1,200}$/.test(email)) throw new UserError('Pick a person');
  // ?pid= and ?account= (Salesforce ids) add events, role history and renewal for the Intelligence tab.
  const url = new URL(req.url);
  const pid = url.searchParams.get('pid') ?? '', account = url.searchParams.get('account') ?? '';
  const [calls, signals] = await Promise.all([
    memo(`calls:${me.email}:${email}`, 5 * 60_000, () => loadCalls(me.email, email)).catch((e) => {
      console.warn('[sc] gong calls unavailable', (e as Error).message);
      return null;
    }),
    SF_ID.test(pid) ? personSignals(pid, SF_ID.test(account) ? account : null).catch((e) => {
      console.warn('[sc] signals unavailable', (e as Error).message);
      return null;
    }) : Promise.resolve(null),
  ]);
  return { gong: calls !== null, calls: calls ?? ([] as Call[]), signals: signals as PersonSignals | null };
});

async function loadCalls(mine: string, theirs: string): Promise<Call[]> {
  const rows = await q<{ AT: number; T: string; MINS: number; BRIEF: string | null; ID: string | null; OTHERS: number }>(
    `WITH yours AS (SELECT DISTINCT GONG_CONVERSATION_KEY K FROM ${PARTICIPANTS} WHERE LOWER(GONG_CONVERSATION_PARTICIPANT_EMAIL) = ?),
          theirs AS (SELECT DISTINCT GONG_CONVERSATION_KEY K FROM ${PARTICIPANTS}
                      WHERE LOWER(GONG_CONVERSATION_PARTICIPANT_EMAIL) = ? AND IS_GONG_CONVERSATION_PARTICIPANT_ATTENDEE)
     SELECT DATE_PART(EPOCH_SECOND, c.GONG_CALL_STARTED_AT) AT, c.GONG_CALL_TITLE T, ROUND(c.GONG_CALL_DURATION_SECONDS / 60) MINS,
            LEFT(c.GONG_CALL_SPOTLIGHT_BRIEF, 1200) BRIEF, c.GONG_CALL_ID::STRING ID, GREATEST(COALESCE(c.GONG_CALL_ATTENDEE_NON_COMPANY_COUNT, 1) - 1, 0) OTHERS
       FROM ${CALLS} c JOIN yours y ON y.K = c.GONG_CONVERSATION_KEY JOIN theirs t ON t.K = c.GONG_CONVERSATION_KEY
      ORDER BY c.GONG_CALL_STARTED_AT DESC LIMIT 40`,
    [mine, theirs],
  );
  return rows.map((r) => ({
    at: Number(r.AT), title: String(r.T ?? 'Call'), mins: Number(r.MINS ?? 0), brief: String(r.BRIEF ?? ''),
    // The recording in Gong (GONG_CALL_URL is the meeting's join link, not the recording).
    url: r.ID && /^\d{5,25}$/.test(r.ID) ? `https://app.gong.io/call?id=${r.ID}` : null, others: Number(r.OTHERS ?? 0),
  }));
}
