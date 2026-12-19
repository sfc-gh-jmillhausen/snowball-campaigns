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
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CHART_COLORS, CHART_THEME, ChartTooltip } from '@/components/chart-utils';

type Stats = { emailed: number; followed_up: number; queued: number; replied: number; bounced: number; last_sent: number | null };
type Home = {
  onboarded: boolean;
  profile: Profile;
  totals: { people: number; replied: number; meetings: number; champions: number };
  coverage: { accounts: number; emailed: number };
  weekly: { week: string; sent: number; replies: number }[];
  replies: { email: string; at: number; name?: string; title?: string; account?: string; campaign: string | null }[];
  quiet: { email: string; last: number | null; relationship: string; name?: string; title?: string; account?: string }[];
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
        <NewCampaign />
      </div>
      <div className="stats home-stats">
        <Stat value={people.toLocaleString()} label="people reached" />
        <Stat value={replies.toLocaleString()} label="replies" />
        <Stat value={pct(replies, people)} label="reply rate" />
        <Stat value={h.totals.meetings.toLocaleString()} label="meetings logged" />
        <Stat value={h.totals.champions.toLocaleString()} label="champions" />
        <Stat value={<>{h.coverage.emailed}<small className="muted"> / {h.coverage.accounts}</small></>} label="accounts emailed (90d)" />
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
      <div className="home-grid">
        <section className="hs-card">
          <div className="row spread"><div className="hs-card-title">Activity</div><span className="muted small">Last 12 weeks</span></div>
          <Activity data={h.weekly} />
        </section>
        <div className="home-side">
          <section className="hs-card">
            <div className="hs-card-title">Recent replies</div>
            {h.replies.length ? (
              <ul className="people-list home-list">{h.replies.map((r) => (
                <li key={r.email}>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <Link href={contactLink(r.email)}><b>{r.name || r.email}</b></Link>
                    <div className="muted small ellip">{[r.account, r.campaign].filter(Boolean).join(' · ')}</div>
                  </div>
                  <span className="muted small nowrap">{when(r.at)}</span>
                </li>
              ))}</ul>
            ) : <p className="muted small" style={{ margin: '8px 0 0' }}>No replies in the last 30 days.</p>}
          </section>
          <section className="hs-card">
            <div className="hs-card-title">Gone quiet</div>
            <div className="muted small">Champions and people you&apos;ve met, not in touch for 60+ days.</div>
            {h.quiet.length ? (
              <ul className="people-list home-list">{h.quiet.map((x) => (
                <li key={x.email}>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <Link href={contactLink(x.email)}><b>{x.name || x.email}</b></Link>
                    <div className="muted small ellip">{x.account}</div>
                  </div>
                  <span className="muted small nowrap">{x.last ? when(x.last) : 'No contact yet'}</span>
                </li>
              ))}</ul>
            ) : <p className="muted small" style={{ margin: '8px 0 0' }}>Everyone you know well has heard from you recently.</p>}
          </section>
        </div>
      </div>
      <h2 className="home-h2">Campaigns</h2>
      {h.campaigns.length ? (
        <div className="grid">{h.campaigns.map((c) => <CampaignCard key={c.id} c={c} />)}</div>
      ) : (
        <div className="empty">No campaigns yet. Click New campaign, then paste the prompt into Cortex Code.</div>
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

/** Campaigns are made in Cortex Code: this copies the prompt that starts one. It asks a few questions,
 *  writes the emails and picks who gets them, then the campaign shows up here to review and approve. */
function NewCampaign() {
  const [copied, setCopied] = useState(false);
  return (
    <button className="primary" title="Copies a prompt for Cortex Code. It writes the emails and picks who gets them; the campaign then shows up here to review."
      onClick={async () => setCopied(await copyText(createPrompt()))}>{copied ? 'Copied, paste into Cortex Code' : 'New campaign'}</button>
  );
}

const contactLink = (email: string) => `/contacts/${encodeURIComponent(email)}`;
const weekLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** Emails sent (bars) and replies (line) per week. */
function Activity({ data }: { data: Home['weekly'] }) {
  if (!data.some((w) => w.sent || w.replies)) return <p className="muted small">Nothing sent in the last 12 weeks.</p>;
  return (
    <div style={{ height: 240, marginTop: 8 }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={CHART_THEME.grid} vertical={false} />
          <XAxis dataKey="week" tickFormatter={weekLabel} tick={CHART_THEME.tick} stroke={CHART_THEME.axis} />
          <YAxis yAxisId="sent" tick={CHART_THEME.tick} stroke={CHART_THEME.axis} width={44} allowDecimals={false} />
          <YAxis yAxisId="replies" orientation="right" tick={CHART_THEME.tick} stroke={CHART_THEME.axis} width={32} allowDecimals={false} />
          <Tooltip content={<ChartTooltip />} labelFormatter={(l) => `Week of ${weekLabel(String(l))}`} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Bar yAxisId="sent" dataKey="sent" name="Emails sent" fill={CHART_COLORS[0]} radius={[4, 4, 0, 0]} />
          <Line yAxisId="replies" dataKey="replies" name="Replies" stroke={CHART_COLORS[3]} strokeWidth={2} dot={{ r: 3 }} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
