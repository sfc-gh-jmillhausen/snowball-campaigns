'use client';

import { ErrorNote, Shell } from '@/components/shell';
import { AudienceTab } from '@/components/campaign/audience-tab';
import { CopyTab } from '@/components/campaign/copy-tab';
import { PipelineTab } from '@/components/campaign/pipeline-tab';
import { SendTab } from '@/components/campaign/send-tab';
import { api } from '@/lib/client';
import { OPEN, type Detail } from '@/components/campaign/types';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

const TABS = [
  { id: 'copy', label: 'Emails' },
  { id: 'audience', label: 'Audience' },
  { id: 'send', label: 'Send' },
  { id: 'pipeline', label: 'Board' },
] as const;

export default function CampaignPage() {
  return <Shell><Suspense><Campaign /></Suspense></Shell>;
}

function next(d: Detail): string {
  if (!Object.keys(d.spec.variants).length) return 'Write the email versions (Emails tab)';
  if (d.problems.length) return 'Fix: ' + d.problems[0];
  if (!d.audience) return 'Load the audience (Audience tab)';
  if (d.batches.some((b) => b.state === 'PREVIEW')) return 'Review and approve the batch waiting on the Send tab';
  if (!d.stats.emailed) return 'Build and approve the first email on the Send tab';
  return 'Watch replies; follow-ups unlock after the business-day gap';
}

function Campaign() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const tab = (TABS.find((t) => t.id === search.get('tab'))?.id ?? 'copy') as (typeof TABS)[number]['id'];
  const detail = useQuery({
    queryKey: ['campaign', id], queryFn: () => api<Detail>(`/api/campaigns/${id}`),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => OPEN.includes(j.state)) ? 5_000 : 30_000),
  });
  const d = detail.data;
  return (
    <>
      <div className="row spread">
        <div>
          <Link href="/" className="small">All campaigns</Link>
          <h1>{d?.spec.name ?? 'Loading'}</h1>
          {d && <div className="muted">{d.spec.type} | {d.spec.id}</div>}
        </div>
        {d && (
          <div className="row">
            {d.locked_steps > 0 && <span className="pill warn">Imported</span>}
            <span className="pill info">{d.audience?.summary.included ?? 0} people</span>
            <span className={`pill ${d.stats.replied ? 'ok' : ''}`}>{d.stats.replied} replies</span>
          </div>
        )}
      </div>
      {d && <div className="next"><b>Next: </b>{next(d)}</div>}
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''}
            onClick={() => router.replace(`${path}?tab=${t.id}`, { scroll: false })}>{t.label}</button>
        ))}
      </div>
      <ErrorNote error={detail.error} />
      {d && (
        <div key={tab}>
          {tab === 'copy' && <CopyTab d={d} />}
          {tab === 'audience' && <AudienceTab d={d} />}
          {tab === 'send' && <SendTab d={d} />}
          {tab === 'pipeline' && <PipelineTab id={d.spec.id} />}
        </div>
      )}
    </>
  );
}
