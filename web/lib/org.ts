import { q, STATE } from '@/lib/db';

/** Reporting lines and LinkedIn status you set by hand, one row per person using the app. */
export async function saveOrg(email: string, data: unknown) {
  await q(
    `MERGE INTO ${STATE}.SC_ORG t USING (SELECT ? AS E) s ON t.OWNER_EMAIL = s.E
     WHEN MATCHED THEN UPDATE SET DATA = PARSE_JSON(?), UPDATED_AT = CURRENT_TIMESTAMP()
     WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, DATA) VALUES (s.E, PARSE_JSON(?))`,
    [email, JSON.stringify(data), JSON.stringify(data)]);
}
