import { getProfile, type Profile } from '@/lib/db';
import { me, NotSignedIn, type Me } from '@/lib/identity';
import { isSarError } from '@snowflake/sar-sdk';

export class UserError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** Route wrapper: resolves the signed-in user and maps failures to plain messages. */
export function route<C = unknown>(
  fn: (ctx: { me: Me; profile: Profile | null; req: Request; params: C }) => Promise<unknown>,
) {
  return async (req: Request, context: { params: Promise<C> }) => {
    try {
      const who = await me();
      const profile = await getProfile(who.email);
      const params = context?.params ? await context.params : ({} as C);
      const out = await fn({ me: who, profile, req, params });
      return Response.json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof UserError) return Response.json({ error: e.message }, { status: e.status });
      if (e instanceof NotSignedIn) return Response.json({ error: 'Sign in to Snowflake to use this app.' }, { status: 401 });
      console.error(new Date().toISOString(), 'route failed', e);
      const code = isSarError(e) ? e.details?.errorCode : undefined;
      const message = code === '002003' ? 'The app can’t see a table it needs. Ask the app owner to check its grants.'
        : code === '003001' ? 'The app’s role is missing a privilege it needs.'
        : 'Something went wrong on our side. Try again in a moment.';
      return Response.json({ error: message, code }, { status: 500 });
    }
  };
}

export function needProfile(p: Profile | null): Profile {
  if (!p) throw new UserError('Finish the welcome steps first.', 409);
  return p;
}

export async function body<T>(req: Request): Promise<T> {
  try { return (await req.json()) as T; } catch { throw new UserError('Bad request body'); }
}
