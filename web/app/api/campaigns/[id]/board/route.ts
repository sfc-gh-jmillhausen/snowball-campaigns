import { body, route, UserError } from '@/lib/api';
import { computeBoard, STAGES, type BoardState } from '@/lib/board';
import { json, q, STATE } from '@/lib/db';
import { History, importRules } from '@/lib/history';
import { isCampaignId } from '@/lib/spec';

export const dynamic = 'force-dynamic';

type P = { id: string };

async function state(email: string, id: string): Promise<BoardState> {
  const rows = await q(`SELECT DATA FROM ${STATE}.SC_BOARD WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`, [email, id]);
  return json<BoardState>(rows[0]?.DATA, {});
}

async function audience(email: string, id: string) {
  const rows = await q(`SELECT DATA:included AS I, DATA:excluded AS X FROM ${STATE}.SC_AUDIENCE WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`, [email, id]);
  return rows[0] ? { included: json(rows[0].I, []), excluded: json(rows[0].X, []) } : null;
}

export const GET = route<P>(async ({ me, params }) => {
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const [st, aud, h] = await Promise.all([state(me.email, params.id), audience(me.email, params.id),
    importRules(me.email).then((r) => History.load(me.email, r))]);
  return computeBoard(params.id, st, aud, h);
});

/** Move people to a stage. Meeting and Opportunity also log the outcome for results. */
export const POST = route<P>(async ({ me, params, req }) => {
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const { emails, stage } = await body<{ emails: string[]; stage: string }>(req);
  const target = STAGES.find((s) => s.id === stage);
  if (!target) throw new UserError('That stage isn’t on this board');
  const list = [...new Set((emails ?? []).map((e) => String(e).toLowerCase()))].slice(0, 500);
  const st = await state(me.email, params.id);
  const now = Date.now() / 1000;
  st.manual ??= {};
  st.outcomes ??= [];
  st.log ??= [];
  for (const email of list) {
    st.manual[email] = { stage, at: now };
    st.log.push({ email, stage_name: target.name, at: now });
    const kind = stage === 'meeting' ? 'meeting' : stage === 'opportunity' ? 'opportunity' : null;
    if (kind && !st.outcomes.some((o) => o.email === email && o.kind === kind))
      st.outcomes.push({ email, kind, at: new Date().toISOString(), note: 'Moved on the board' });
  }
  await q(
    `MERGE INTO ${STATE}.SC_BOARD t USING (SELECT ? AS E, ? AS ID) s ON t.OWNER_EMAIL = s.E AND t.CAMPAIGN_ID = s.ID
     WHEN MATCHED THEN UPDATE SET DATA = PARSE_JSON(?), UPDATED_AT = CURRENT_TIMESTAMP()
     WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, CAMPAIGN_ID, DATA) VALUES (s.E, s.ID, PARSE_JSON(?))`,
    [me.email, params.id, JSON.stringify(st), JSON.stringify(st)]);
  return { moved: list.length };
});
