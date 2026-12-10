/**
 * App state in Snowhouse. Every statement filters on OWNER_EMAIL, which only ever comes from
 * lib/identity.ts (the signed-in user), never from the browser.
 */
import { snowflake } from '@/lib/snowflake';
import { clampLimits, DEFAULT_ADDRESS, DEFAULT_TESTS, type Limits } from '@/lib/limits';
import type { Spec } from '@/lib/spec';

/** DATABASE.SCHEMA holding the SC_* tables, from the deploy manifest's environment_variables. */
export const STATE = (() => {
  const v = process.env.SC_STATE_SCHEMA ?? '';
  return /^[A-Za-z_][A-Za-z0-9_$]*\.[A-Za-z_][A-Za-z0-9_$]*$/.test(v) ? v : 'SC_STATE_SCHEMA_NOT_SET.MISSING';
})();

type Row = Record<string, unknown>;

export async function q<T extends Row = Row>(sql: string, binds: unknown[] = []): Promise<T[]> {
  if (!appUserLogged) {
    appUserLogged = true;
    // The app's own Snowflake user goes in SC_APP_USERS so the row access policy lets the app read.
    snowflake.query<{ U: string }>('SELECT CURRENT_USER() AS U')
      .then(({ rows }) => console.log(`[sc] app user=${rows[0]?.U}`))
      .catch(() => { appUserLogged = false; });
  }
  const { rows } = await snowflake.query<T>(sql, { binds: binds as never[] });
  return rows;
}

let appUserLogged = false;

/** BOOLEAN columns can come back as true, 1, or "true"/"TRUE" depending on the driver path. */
export function truthy(v: unknown): boolean {
  return v === true || v === 1 || /^(true|1)$/i.test(String(v ?? ''));
}

/** VARIANT columns come back as JSON text. */
export function json<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v === 'string') {
    try { return JSON.parse(v) as T; } catch { return fallback; }
  }
  return v as T;
}

export type Profile = {
  email: string; login: string; name: string; first_name: string; intro: string; timezone: string;
  role: string | null; book: string[]; limits: Limits; required_tests: string[];
  onboarded_at: string | null; footer_address: string;
  /** Testing aid: show the first sign-in on every page load. */
  test_onboarding: boolean;
  /** Copied by the sender from the user's Gmail Sent mail; read-only in the app. */
  signature: { html: string; text: string; imported_at: string } | null;
};

export async function getProfile(email: string): Promise<Profile | null> {
  // ARRAY columns must be cast: JSON results can't return them exactly.
  const rows = await q(
    `SELECT LOGIN, NAME, FIRST_NAME, INTRO, TIMEZONE, ROLE, BOOK::VARIANT AS BOOK, LIMITS,
            REQUIRED_TESTS::VARIANT AS REQUIRED_TESTS, ONBOARDED_AT, TEST_ONBOARDING,
            SIGNATURE_HTML, SIGNATURE_TEXT, SIGNATURE_AT
       FROM ${STATE}.SC_PROFILE WHERE OWNER_EMAIL = ?`,
    [email],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    email, login: String(r.LOGIN ?? ''), name: String(r.NAME ?? ''), first_name: String(r.FIRST_NAME ?? ''),
    intro: String(r.INTRO ?? ''), timezone: String(r.TIMEZONE ?? 'America/Los_Angeles'),
    role: (r.ROLE as string) ?? null, book: json<string[]>(r.BOOK, []), limits: clampLimits(json(r.LIMITS, {})),
    required_tests: json<string[]>(r.REQUIRED_TESTS, DEFAULT_TESTS), onboarded_at: (r.ONBOARDED_AT as string) ?? null,
    footer_address: DEFAULT_ADDRESS, test_onboarding: truthy(r.TEST_ONBOARDING),
    signature: r.SIGNATURE_HTML ? { html: String(r.SIGNATURE_HTML), text: String(r.SIGNATURE_TEXT ?? ''), imported_at: String(r.SIGNATURE_AT ?? '') } : null,
  };
}

export async function saveProfile(p: Profile): Promise<void> {
  const tests = ['lint', ...p.required_tests.filter((t) => t !== 'lint')];
  await q(
    `MERGE INTO ${STATE}.SC_PROFILE t USING (SELECT ? AS E) s ON t.OWNER_EMAIL = s.E
     WHEN MATCHED THEN UPDATE SET LOGIN = ?, NAME = ?, FIRST_NAME = ?, INTRO = ?, TIMEZONE = ?, ROLE = ?,
       BOOK = PARSE_JSON(?), LIMITS = PARSE_JSON(?), REQUIRED_TESTS = PARSE_JSON(?),
       ONBOARDED_AT = TRY_TO_TIMESTAMP_TZ(?), TEST_ONBOARDING = ?, UPDATED_AT = CURRENT_TIMESTAMP()
     WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, LOGIN, NAME, FIRST_NAME, INTRO, TIMEZONE, ROLE, BOOK, LIMITS, REQUIRED_TESTS, ONBOARDED_AT, TEST_ONBOARDING)
       VALUES (s.E, ?, ?, ?, ?, ?, ?, PARSE_JSON(?), PARSE_JSON(?), PARSE_JSON(?), TRY_TO_TIMESTAMP_TZ(?), ?)`,
    (() => {
      const vals = [p.login, p.name, p.first_name, p.intro, p.timezone, p.role, JSON.stringify(p.book),
        JSON.stringify(clampLimits(p.limits)), JSON.stringify(tests), p.onboarded_at, !!p.test_onboarding];
      return [p.email, ...vals, ...vals];
    })(),
  );
}

export async function listCampaigns(email: string): Promise<{ spec: Spec; updated_at: string }[]> {
  const rows = await q(
    `SELECT SPEC, UPDATED_AT FROM ${STATE}.SC_CAMPAIGN WHERE OWNER_EMAIL = ? AND NOT ARCHIVED ORDER BY CREATED_AT DESC`,
    [email],
  );
  return rows.map((r) => ({ spec: json<Spec>(r.SPEC, {} as Spec), updated_at: String(r.UPDATED_AT) }));
}

export async function getCampaign(email: string, id: string): Promise<Spec | null> {
  const rows = await q(`SELECT SPEC FROM ${STATE}.SC_CAMPAIGN WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`, [email, id]);
  return rows[0] ? json<Spec>(rows[0].SPEC, null as unknown as Spec) : null;
}

export async function saveCampaign(email: string, spec: Spec): Promise<void> {
  await q(
    `MERGE INTO ${STATE}.SC_CAMPAIGN t USING (SELECT ? AS E, ? AS ID) s ON t.OWNER_EMAIL = s.E AND t.CAMPAIGN_ID = s.ID
     WHEN MATCHED THEN UPDATE SET SPEC = PARSE_JSON(?), UPDATED_AT = CURRENT_TIMESTAMP()
     WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, CAMPAIGN_ID, SPEC) VALUES (s.E, s.ID, PARSE_JSON(?))`,
    [email, spec.id, JSON.stringify(spec), JSON.stringify(spec)],
  );
}

export async function newJob(email: string, kind: string, campaignId: string | null, payload: unknown): Promise<string> {
  const id = crypto.randomUUID();
  await q(
    `INSERT INTO ${STATE}.SC_JOB (OWNER_EMAIL, JOB_ID, KIND, CAMPAIGN_ID, PAYLOAD) SELECT ?, ?, ?, ?, PARSE_JSON(?)`,
    [email, id, kind, campaignId, JSON.stringify(payload ?? {})],
  );
  return id;
}

export type Job = { job_id: string; kind: string; campaign_id: string | null; state: string; result: Row | null;
  payload: Row; created_at: string; updated_at: string };

export async function jobs(email: string, campaignId?: string, limit = 20): Promise<Job[]> {
  const rows = await q(
    `SELECT JOB_ID, KIND, CAMPAIGN_ID, STATE, RESULT, PAYLOAD, CREATED_AT, UPDATED_AT FROM ${STATE}.SC_JOB
      WHERE OWNER_EMAIL = ? AND (? IS NULL OR CAMPAIGN_ID = ?) ORDER BY CREATED_AT DESC LIMIT ${Number(limit)}`,
    [email, campaignId ?? null, campaignId ?? null],
  );
  return rows.map((r) => ({
    job_id: String(r.JOB_ID), kind: String(r.KIND), campaign_id: (r.CAMPAIGN_ID as string) ?? null,
    state: String(r.STATE), result: json(r.RESULT, null), payload: json(r.PAYLOAD, {}),
    created_at: String(r.CREATED_AT), updated_at: String(r.UPDATED_AT),
  }));
}

export type Heartbeat = { host: string; version: string; status: Row; seen_at: string; age_s: number } | null;

export async function heartbeat(email: string): Promise<Heartbeat> {
  const rows = await q(
    `SELECT HOST, VERSION, STATUS, SEEN_AT, DATEDIFF('second', SEEN_AT, CURRENT_TIMESTAMP()) AS AGE
       FROM ${STATE}.SC_HEARTBEAT WHERE OWNER_EMAIL = ?`, [email]);
  const r = rows[0];
  if (!r) return null;
  return { host: String(r.HOST), version: String(r.VERSION), status: json(r.STATUS, {}), seen_at: String(r.SEEN_AT), age_s: Number(r.AGE) };
}
