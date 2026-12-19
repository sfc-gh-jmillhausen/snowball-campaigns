import { needProfile, route } from '@/lib/api';
import { RELATIONSHIPS } from '@/lib/contacts';
import { userHistory } from '@/lib/history';
import { relationships } from '@/lib/relationships';
import { regulars } from '@/lib/signals';

export const dynamic = 'force-dynamic';

const REL = Object.fromEntries(RELATIONSHIPS.map((r) => [r.id, r.label]));

/** Who in your book came to the most Snowflake events in the last year, with how well you know them. */
export const GET = route(async ({ me, profile }) => {
  const p = needProfile(profile);
  const [all, h, rel] = await Promise.all([regulars(p.book), userHistory(me.email), relationships(me.email)]);
  return {
    days: 365,
    people: all.map((x) => {
      const replied = h.outcome(x.email).replied;
      const how = rel.of(x.email, replied);
      return { ...x, relationship: REL[how], relationship_id: how, emailed: (h.byEmail.get(x.email) ?? []).some((s) => s.sent) };
    }),
  };
});
