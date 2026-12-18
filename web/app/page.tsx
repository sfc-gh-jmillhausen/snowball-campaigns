'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell, Stat } from '@/components/shell';
import { api, createPrompt, pct, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { typeLabel } from '@/lib/campaign-types';
import type { Profile } from '@/lib/db';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

type Stats = { emailed: number; followed_up: number; queued: number; replied: number; bounced: number; last_sent: number | null };
type Home = {
  onboarded: boolean;
  profile: Profile;
  totals: { people: number; replied: number };
  previews: { batch_id: string; campaign_id: string; step: number; messages: number }[];
  working: { job_id: string; kind: string; campaign_id: string; state: string }[];
  campaigns: { id: string; name: string; type: string; event: { name: string; date: string } | null; versions: number; followups: number; stats: Stats }[];
};

const KIND: Record<string, string> = { audience: 'Building the audience', batch: 'Preparing emails', test: 'Running a test', test_result: 'Checking test results', cancel: 'Cancelling' };

export default function HomePage() {
  const router = useRouter();
  const { data, error, isPending } = useQuery({ queryKey: ['home'], queryFn: () => api<Home>('/api/home'), refetchInterval: 15_000 });
  useEffect(() => { if (data && !data.onboarded) router.replace('/welcome'); }, [data, router]);
  return (
    <Shell>
      <ErrorNote error={error} />
      {isPending && <Loader messages={['Loading your campaigns', 'Adding up sends and replies']} />}
      {data?.onboarded && <HomeView h={data} />}
    </Shell>
  );
}

function HomeView({ h }: { h: Home }) {
  const names = Object.fromEntries(h.campaigns.map((c) => [c.id, c.name]));
  const { people, replied: replies } = h.totals;
  const qc = useQueryClient();
  // Open campaigns instantly: warm the newest few in the background (hovering warms any other).
  useEffect(() => {
    for (const c of h.campaigns.slice(0, 3)) prefetchCampaign(qc, c.id);
  }, [h.campaigns, qc]);
  return (
    <>
      <div className="row spread">
        <div>
          <h1>Hi {h.profile.first_name || h.profile.name.split(' ')[0]}!</h1>
          <div className="muted">Book: {h.profile.book.join(', ') || 'none yet'}</div>
        </div>
      </div>
      <div className="stats">
        <Stat value={h.campaigns.length} label="campaigns" />
        <Stat value={people.toLocaleString()} label="people reached" />
        <Stat value={replies.toLocaleString()} label="replies" />
        <Stat value={pct(replies, people)} label="reply rate" />
      </div>
      {h.previews.map((p) => (
        <div key={p.batch_id} className="next">
          <b>Ready to review: </b>{p.messages} email(s) for {names[p.campaign_id] ?? p.campaign_id}{p.step > 1 ? `, follow-up ${p.step - 1}` : ''}.{' '}
          <Link href={`/batches/${p.batch_id}`}>Review and approve</Link>
        </div>
      ))}
      {h.working.filter((j) => KIND[j.kind]).map((j) => (
        <div key={j.job_id} className="panel small">
          <span className="pill info">{KIND[j.kind] ?? j.kind}</span> {names[j.campaign_id] ?? ''}{' '}
          <span className="muted">{j.state === 'PENDING' ? 'Waiting for your sender to pick this up' : 'Your sender is on it'}</span>
        </div>
      ))}
      <NewCampaign />
      {h.campaigns.length ? (
        <div className="grid">{h.campaigns.map((c) => <CampaignCard key={c.id} c={c} />)}</div>
      ) : (
        <div className="empty">No campaigns yet. Copy the prompt above into Cortex Code to create one.</div>
      )}
    </>
  );
}

function prefetchCampaign(qc: QueryClient, id: string) {
  // Same keys as the campaign page, so it renders from these on arrival.
  void qc.prefetchQuery({ queryKey: ['campaign', id], queryFn: () => api(`/api/campaigns/${id}`) });
  void qc.prefetchQuery({ queryKey: ['board', id], queryFn: () => api(`/api/campaigns/${id}/board`) });
}

function CampaignCard({ c }: { c: Home['campaigns'][number] }) {
  const router = useRouter();
  const qc = useQueryClient();
  return (
    <div className="card link" onClick={() => router.push(`/campaigns/${c.id}`)} role="link" tabIndex={0}
      onMouseEnter={() => prefetchCampaign(qc, c.id)} onFocus={() => prefetchCampaign(qc, c.id)}
      onKeyDown={(e) => e.key === 'Enter' && router.push(`/campaigns/${c.id}`)}>
      <div className="row spread"><h3>{c.name}</h3><span className="pill info">{typeLabel(c.type)}</span></div>
      <div className="muted small">{c.stats.last_sent ? `Last sent ${when(c.stats.last_sent)}` : c.versions ? 'Not sent yet' : 'Draft'}</div>
      <div className="stats">
        <Stat value={c.stats.emailed.toLocaleString()} label="people" />
        <Stat value={c.stats.followed_up.toLocaleString()} label="followed up" />
        <Stat value={c.stats.replied.toLocaleString()} label="replies" />
      </div>
      {c.stats.queued > 0 && <span className="pill warn">{c.stats.queued} queued</span>}
    </div>
  );
}

function NewCampaign() {
  const [copied, setCopied] = useState(false);
  return (
    <div className="panel">
      <div className="row spread panel-head">
        <div>
          <h3>Create a campaign with Cortex Code</h3>
          <p className="muted small" style={{ margin: 0 }}>It asks a few questions, writes the emails and picks who gets them. The campaign then shows up here for you to review and approve.</p>
        </div>
        <button className="primary" onClick={async () => setCopied(await copyText(createPrompt()))}>{copied ? 'Copied' : 'Copy prompt for Cortex Code'}</button>
      </div>
    </div>
  );
}
