import { route } from '@/lib/api';
import { listCampaigns } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Campaigns are created and changed in Cortex Code (`snowball-campaigns publish`); the app lists them. */
export const GET = route(async ({ me }) => ({ campaigns: (await listCampaigns(me.email)).map((c) => c.spec) }));
