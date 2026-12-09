import { body, route, UserError } from '@/lib/api';
import { q, STATE } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Add someone to your do-not-email list (permanent). Your sender picks it up on its next check-in. */
export const POST = route(async ({ me, req }) => {
  const { email, reason } = await body<{ email: string; reason?: string }>(req);
  const e = String(email ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new UserError('That isn’t an email address');
  await q(
    `MERGE INTO ${STATE}.SC_DNE t USING (SELECT ? AS E, ? AS EM) s ON t.OWNER_EMAIL = s.E AND t.EMAIL = s.EM
     WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, EMAIL, REASON) VALUES (s.E, s.EM, ?)`,
    [me.email, e, String(reason ?? 'Asked not to be emailed').slice(0, 200)]);
  return { ok: true };
});
