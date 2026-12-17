import { snowflake } from '@/lib/snowflake';
import { callersRightsActive } from '@/lib/run-as';
import { headers } from 'next/headers';

/**
 * Who is using the app. In a deployed app the ingress sets `sf-context-current-user` on every
 * request; nothing from the browser is trusted for identity. Local dev uses the developer's own
 * connection. A deployed request without the header fails rather than guessing.
 */
export type Me = { login: string; email: string; name: string };

export class NotSignedIn extends Error {}

const cache = new Map<string, { me: Me; at: number }>();
const TTL_MS = 10 * 60 * 1000;
// Local dev only: the developer's own connection, so the login can't change while the server runs.
let devLogin: Promise<string> | null = null;

async function currentLogin(): Promise<string> {
  if (!callersRightsActive()) {
    devLogin ??= snowflake.query<{ U: string }>('SELECT CURRENT_USER() AS U').then(({ rows }) => rows[0].U)
      .catch((e) => { devLogin = null; throw e; });
    return devLogin;
  }
  const login = (await headers()).get('sf-context-current-user');
  if (!login) throw new NotSignedIn('No signed-in Snowflake user on this request');
  return login;
}

export async function me(): Promise<Me> {
  const login = (await currentLogin()).toUpperCase();
  const hit = cache.get(login);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.me;
  const { rows } = await snowflake.query<{ EMAIL: string; NAME: string }>(
    `SELECT LOWER(WORK_EMAIL) AS EMAIL, PREFERRED_FULL_NAME AS NAME
       FROM MDM.MDM_INTERFACES.DIM_EMPLOYEE
      WHERE UPPER(SNOWHOUSE_LOGIN_NAME) = ? AND IS_ACTIVE
      LIMIT 1`,
    { binds: [login] },
  );
  if (!rows[0]?.EMAIL) throw new NotSignedIn(`No active employee record for ${login}`);
  const value = { login, email: rows[0].EMAIL, name: rows[0].NAME || login };
  cache.set(login, { me: value, at: Date.now() });
  return value;
}
