import { route } from '@/lib/api';
import { heartbeat, STATE } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Your sender's last check-in (light enough to poll). */
export const GET = route(async ({ me, profile }) => ({ sender: await heartbeat(me.email), onboarded: !!profile?.onboarded_at, state_schema: STATE }));
