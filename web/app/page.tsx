'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell, Stat } from '@/components/shell';
import { api, createPrompt, pct, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { typeLabel } from '@/lib/campaign-types';
import type { Profile } from '@/lib/db';
import { keepPreviousData, type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import GridLayout, { type Layout, type LayoutItem, useContainerWidth } from 'react-grid-layout';
import { flowCompactor } from '@/lib/flow-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';

type Stats = { emailed: number; followed_up: number; queued: number; replied: number; bounced: number; last_sent: number | null };
type Home = {
  onboarded: boolean;
  profile: Profile;
  days: number;
  totals: { people: number; replied: number; champions: number; campaigns: number };
  coverage: { accounts: number; emailed: number };
  replies: { email: string; at: number; name?: string; title?: string; account?: string; campaign: string | null }[];
  quiet: { email: string; last: number | null; relationship: string; name?: string; title?: string; account?: string }[];
  previews: { batch_id: string; campaign_id: string; step: number; messages: number }[];
  working: { job_id: string; kind: string; campaign_id: string; state: string }[];
  campaigns: { id: string; name: string; type: string; event: { name: string; date: string } | null; versions: number; followups: number; stats: Stats }[];
};

const KIND: Record<string, string> = { audience: 'Building the audience', batch: 'Preparing emails', test: 'Running a test', test_result: 'Checking test results', cancel: 'Cancelling' };

/** The date range for the whole page, in days (0: all time). Kept in this browser. */
const RANGES = [{ days: 7, label: '7 days' }, { days: 30, label: '30 days' }, { days: 60, label: '60 days' }, { days: 90, label: '90 days' }, { days: 0, label: 'All time' }];
const DAYS_KEY = 'sc-home-days';
const rangeText = (days: number) => (days ? `the last ${days} days` : 'all time');

export default function HomePage() {
  const router = useRouter();
  const [days, setDays] = useState(30);
  useEffect(() => {
    const saved = Number(localStorage.getItem(DAYS_KEY));
    if (RANGES.some((r) => r.days === saved) && localStorage.getItem(DAYS_KEY) !== null) setDays(saved);
  }, []);
  const pick = (d: number) => { setDays(d); localStorage.setItem(DAYS_KEY, String(d)); };
  // The last range stays on screen while the next one loads.
  const { data, error, isPending } = useQuery({
    queryKey: ['home', days], queryFn: () => api<Home>(`/api/home?days=${days}`), refetchInterval: 60_000, placeholderData: keepPreviousData,
  });
  useEffect(() => { if (data && !data.onboarded) router.replace('/welcome'); }, [data, router]);
  return (
    <Shell>
      <ErrorNote error={error} />
      {isPending && <Loader messages={['Loading your campaigns', 'Adding up sends and replies']} />}
      {data?.onboarded && <HomeView h={data} days={days} onDays={pick} />}
    </Shell>
  );
}

function HomeView({ h, days, onDays }: { h: Home; days: number; onDays: (d: number) => void }) {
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
        <div className="row tight">
          <div className="view-toggle" role="group" aria-label="Date range">
            {RANGES.map((r) => (
              <button key={r.days} className={days === r.days ? 'active' : ''} aria-pressed={days === r.days} onClick={() => onDays(r.days)}>{r.label}</button>
            ))}
          </div>
          <NewCampaign />
        </div>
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
      <h2 className="home-h2">Campaigns</h2>
      {h.campaigns.length ? (
        <div className="grid">{h.campaigns.map((c) => <CampaignCard key={c.id} c={c} />)}</div>
      ) : (
        <div className="empty">No campaigns yet. Click New campaign, then paste the prompt into Cortex Code.</div>
      )}
      <Dashboard h={h} />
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
/** The dashboard: number tiles and the two lists. Drag a card to move it, drag its corner to resize;
 *  the arrangement is kept in this browser. */
const LAYOUT_KEY = 'sc-home-layout';
const DEFAULT_LAYOUT: LayoutItem[] = [
  ...['people', 'replied', 'rate', 'champions', 'accounts', 'campaigns'].map((i, n) => ({ i, x: n * 2, y: 0, w: 2, h: 2, minW: 2, minH: 2 })),
  { i: 'replies', x: 0, y: 2, w: 6, h: 9, minW: 3, minH: 4 },
  { i: 'quiet', x: 6, y: 2, w: 6, h: 9, minW: 3, minH: 4 },
];

function savedLayout(): LayoutItem[] {
  try {
    const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '[]') as LayoutItem[];
    const at = new Map(saved.map((x) => [x.i, x]));
    // Keep each card's saved spot and size; a card added since keeps its default.
    return DEFAULT_LAYOUT.map((d) => {
      const x = at.get(d.i);
      return x && [x.x, x.y, x.w, x.h].every(Number.isFinite) ? { ...d, x: x.x, y: x.y, w: Math.max(x.w, d.minW ?? 1), h: Math.max(x.h, d.minH ?? 1) } : d;
    });
  } catch {
    return DEFAULT_LAYOUT;
  }
}

const sameLayout = (a: Layout, b: Layout) =>
  a.length === b.length && a.every((x) => b.some((y) => y.i === x.i && y.x === x.x && y.y === x.y && y.w === x.w && y.h === x.h));

function Dashboard({ h }: { h: Home }) {
  const { width, containerRef, mounted } = useContainerWidth();
  // Only renders in the browser (after the home data loads), so the saved layout can be read up front.
  const [layout, setLayout] = useState<Layout>(() => typeof window === 'undefined' ? DEFAULT_LAYOUT : savedLayout());
  const change = (next: Layout) => {
    setLayout(next);
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(next.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }))));
  };
  const cards: Record<string, React.ReactNode> = {
    people: <Stat value={h.totals.people.toLocaleString()} label="people reached" />,
    replied: <Stat value={h.totals.replied.toLocaleString()} label="replies" />,
    rate: <Stat value={pct(h.totals.replied, h.totals.people)} label="reply rate" />,
    champions: <Stat value={h.totals.champions.toLocaleString()} label="champions" />,
    accounts: <Stat value={<>{h.coverage.emailed}<small className="muted"> / {h.coverage.accounts}</small></>} label="accounts emailed" />,
    campaigns: <Stat value={h.totals.campaigns.toLocaleString()} label={h.days ? 'campaigns sending' : 'campaigns'} />,
    replies: <RecentReplies h={h} />,
    quiet: <GoneQuiet h={h} />,
  };
  // Too narrow for a 12-column grid: stack the cards in order instead.
  const stacked = mounted && width < 760;
  return (
    <div ref={containerRef} className="home-dash">
      <div className="row spread home-section">
        <h2 className="home-h2">Results</h2>
        {!sameLayout(layout, DEFAULT_LAYOUT) && !stacked && (
          <button className="link small muted" onClick={() => change(DEFAULT_LAYOUT)}>Reset layout</button>
        )}
      </div>
      {stacked ? (
        <div className="home-stack">{DEFAULT_LAYOUT.map((x) => <div key={x.i} className="home-cell">{cards[x.i]}</div>)}</div>
      ) : mounted && (
        <GridLayout width={width} layout={layout} onLayoutChange={change} compactor={flowCompactor}
          gridConfig={{ cols: 12, rowHeight: 36, margin: [14, 14], containerPadding: [0, 0] }}
          dragConfig={{ cancel: 'a, button, input', enableUserSelectHack: false }}>
          {DEFAULT_LAYOUT.map((x) => <div key={x.i} className="home-cell">{cards[x.i]}</div>)}
        </GridLayout>
      )}
    </div>
  );
}

function RecentReplies({ h }: { h: Home }) {
  return (
    <section className="hs-card">
      <div className="hs-card-title">Recent replies{h.replies.length ? <span className="muted"> ({h.replies.length})</span> : null}</div>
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
      ) : <p className="muted small" style={{ margin: '8px 0 0' }}>No replies in {rangeText(h.days)}.</p>}
    </section>
  );
}

function GoneQuiet({ h }: { h: Home }) {
  return (
    <section className="hs-card">
      <div className="hs-card-title">Gone quiet{h.quiet.length ? <span className="muted"> ({h.quiet.length})</span> : null}</div>
      <div className="muted small">Champions and people you&apos;ve met, {h.days ? `not in touch for ${h.days}+ days` : 'never in touch'}.</div>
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
      ) : <p className="muted small" style={{ margin: '8px 0 0' }}>{h.days ? `Everyone you know well has heard from you in ${rangeText(h.days)}.` : 'Everyone you know well has heard from you at least once.'}</p>}
    </section>
  );
}
