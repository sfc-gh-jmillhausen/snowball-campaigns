import { body, route, UserError } from '@/lib/api';
import { decide, myRequests, requestsForMe } from '@/lib/book-requests';

export const dynamic = 'force-dynamic';

/** Requests for your book (you approve) and the ones you sent. Works before you finish onboarding. */
export const GET = route(async ({ me }) => ({
  for_me: await requestsForMe(me.email),
  mine: await myRequests(me.email),
}));

export const POST = route(async ({ me, req }) => {
  const b = await body<{ id: string; approve: boolean }>(req);
  if (!b?.id || typeof b.approve !== 'boolean') throw new UserError('Pick approve or decline');
  try {
    return { request: await decide(me, String(b.id), b.approve) };
  } catch (e) {
    throw new UserError(e instanceof Error ? e.message : 'Could not update that request', 404);
  }
});
