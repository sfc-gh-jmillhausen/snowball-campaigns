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
  totals: { people: number; replied: number; champions: number; met: number; awaiting: number };
  coverage: { accounts: number; emailed: number };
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
      <Tiles h={h} />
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
/** The number tiles. Pick which ones show; the choice is kept in this browser. */
const TILES: { id: string; label: string; value: (h: Home) => React.ReactNode }[] = [
  { id: 'people', label: 'people reached', value: (h) => h.totals.people.toLocaleString() },
  { id: 'replies', label: 'replies', value: (h) => h.totals.replied.toLocaleString() },
  { id: 'rate', label: 'reply rate', value: (h) => pct(h.totals.replied, h.totals.people) },
  { id: 'champions', label: 'champions', value: (h) => h.totals.champions.toLocaleString() },
  { id: 'met', label: 'champions and people met', value: (h) => h.totals.met.toLocaleString() },
  { id: 'coverage', label: 'accounts emailed (90d)', value: (h) => <>{h.coverage.emailed}<small className="muted"> / {h.coverage.accounts}</small></> },
  { id: 'campaigns', label: 'campaigns', value: (h) => h.campaigns.length.toLocaleString() },
  { id: 'awaiting', label: 'emails to approve', value: (h) => h.totals.awaiting.toLocaleString() },
];
const DEFAULT_TILES = ['people', 'replies', 'rate', 'champions', 'coverage'];

function Tiles({ h }: { h: Home }) {
  const [shown, setShown] = useState<string[]>(DEFAULT_TILES);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    try { const v = JSON.parse(localStorage.getItem('sc-home-tiles') ?? 'null'); if (Array.isArray(v)) setShown(v); } catch { /* keep the default */ }
  }, []);
  const toggle = (id: string) => {
    const next = shown.includes(id) ? shown.filter((x) => x !== id) : TILES.map((t) => t.id).filter((x) => x === id || shown.includes(x));
    setShown(next);
    localStorage.setItem('sc-home-tiles', JSON.stringify(next));
  };
  return (
    <div className="home-tiles">
      <div className="stats home-stats">
        {TILES.filter((t) => shown.includes(t.id)).map((t) => <Stat key={t.id} value={t.value(h)} label={t.label} />)}
      </div>
      <div className="home-tiles-edit">
        <button className="link small" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Customize'}</button>
        {editing && (
          <div className="tile-picker" role="group" aria-label="Tiles to show">
            {TILES.map((t) => (
              <label key={t.id} className="check small"><input type="checkbox" checked={shown.includes(t.id)} onChange={() => toggle(t.id)} /> {t.label}</label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
