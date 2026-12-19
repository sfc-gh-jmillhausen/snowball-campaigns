import { needProfile, route } from '@/lib/api';
import { RELATIONSHIPS } from '@/lib/contacts';
import { userHistory } from '@/lib/history';
import { relationships } from '@/lib/relationships';
import { moves } from '@/lib/signals';

export const dynamic = 'force-dynamic';

const REL = Object.fromEntries(RELATIONSHIPS.map((r) => [r.id, r.label]));

/** People who changed role at your accounts, joined them, or left them. Someone who left only shows when you
 *  know them (you emailed them, they replied, or you set how you know them): that's who's worth following. */
export const GET = route(async ({ me, profile }) => {
  const p = needProfile(profile);
  const [all, h, rel] = await Promise.all([moves(p.book), userHistory(me.email), relationships(me.email)]);
  const out = all.map((m) => {
    const replied = m.email ? h.outcome(m.email).replied : false;
    const how = m.email ? rel.of(m.email, replied) : 'none';
    const emailed = !!m.email && (h.byEmail.get(m.email) ?? []).some((s) => s.sent);
    return { ...m, relationship: REL[how], relationship_id: how, emailed, known: how !== 'none' || emailed };
  }).filter((m) => m.kind !== 'left' || m.known);
  return { days: 120, moves: out };
});
