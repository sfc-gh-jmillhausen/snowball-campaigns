import { needProfile, route } from '@/lib/api';
import { userHistory } from '@/lib/history';
import { eventFollowups } from '@/lib/signals';

export const dynamic = 'force-dynamic';

/** Recent events people in your book came to or missed, each with its people. "Emailed since" means you've
 *  already sent them a Snowball email after the event, so they may not need another. */
export const GET = route(async ({ me, profile }) => {
  const p = needProfile(profile);
  const [events, h] = await Promise.all([eventFollowups(p.book), userHistory(me.email)]);
  return {
    events: events.map((e) => {
      const after = Date.parse(`${e.date}T00:00:00Z`) / 1000;
      return { ...e, people: e.people.map((x) => ({ ...x, emailed_since: (h.byEmail.get(x.email) ?? []).some((s) => s.sent && s.at >= after) })) };
    }),
  };
});
