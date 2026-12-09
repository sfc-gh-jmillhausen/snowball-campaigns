import { body, needProfile, route, UserError } from '@/lib/api';
import { getCampaign, listCampaigns, saveCampaign } from '@/lib/db';
import { newSpec, TYPES, type Spec } from '@/lib/spec';

export const dynamic = 'force-dynamic';

export const GET = route(async ({ me }) => ({ campaigns: (await listCampaigns(me.email)).map((c) => c.spec) }));

export const POST = route(async ({ me, profile, req }) => {
  const p = needProfile(profile);
  const { name, type } = await body<{ name: string; type: Spec['type'] }>(req);
  const clean = String(name ?? '').trim().slice(0, 80);
  if (!clean) throw new UserError('Give the campaign a name');
  if (!TYPES.includes(type)) throw new UserError('Pick event, update or campaign');
  const spec = newSpec(clean, type, p.book, p.limits);
  if (await getCampaign(me.email, spec.id)) throw new UserError('You already have a campaign with that name this month');
  await saveCampaign(me.email, spec);
  return { spec };
});
