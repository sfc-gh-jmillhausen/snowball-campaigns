import { body, route, UserError } from '@/lib/api';
import { isAdmin, listUsers, resetUser } from '@/lib/admin';

export const dynamic = 'force-dynamic';

function only(email: string) {
  if (!isAdmin(email)) throw new UserError('Only the people who run Snowball can see this', 403);
}

/** Who has signed up. */
export const GET = route(async ({ me }) => {
  only(me.email);
  return { users: await listUsers() };
});

/** Reset someone: show onboarding again, or start fresh. */
export const POST = route(async ({ me, req }) => {
  only(me.email);
  const { email, how } = await body<{ email: string; how: 'onboarding' | 'fresh' }>(req);
  const e = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@"'<>]{1,200}@[^\s@"'<>]{1,200}$/.test(e)) throw new UserError('Pick a person');
  if (how !== 'onboarding' && how !== 'fresh') throw new UserError('Pick a reset');
  await resetUser(e, how);
  return { users: await listUsers() };
});
