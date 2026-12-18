import { q, STATE } from '@/lib/db';

/** What you've told Snowball about people (relationships, notes, LinkedIn), one row per person using the app. */
export async function saveOrg(email: string, data: unknown) {
  // Reporting lines saved by older versions aren't used anymore; they drop out on the next save.
  if (data && typeof data === 'object') delete (data as { org?: unknown }).org;
  await q(
    `MERGE INTO ${STATE}.SC_ORG t USING (SELECT ? AS E) s ON t.OWNER_EMAIL = s.E
     WHEN MATCHED THEN UPDATE SET DATA = PARSE_JSON(?), UPDATED_AT = CURRENT_TIMESTAMP()
     WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, DATA) VALUES (s.E, PARSE_JSON(?))`,
    [email, JSON.stringify(data), JSON.stringify(data)]);
}
