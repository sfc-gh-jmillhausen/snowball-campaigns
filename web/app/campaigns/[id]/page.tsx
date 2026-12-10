'use client';

import { ErrorNote, Shell } from '@/components/shell';
import { AudienceTab } from '@/components/campaign/audience-tab';
import { CopyTab } from '@/components/campaign/copy-tab';
import { PipelineTab } from '@/components/campaign/pipeline-tab';
import { Schedule } from '@/components/campaign/schedule';
import { api } from '@/lib/client';
import { typeLabel } from '@/lib/campaign-types';
import { OPEN, type Detail } from '@/components/campaign/types';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

const TABS = [
  { id: 'pipeline', label: 'Board' },
  { id: 'copy', label: 'Emails' },
  { id: 'recipients', label: 'Recipients' },
] as const;
const OLD: Record<string, string> = { audience: 'recipients', send: 'copy' };

export default function CampaignPage() {
  return <Shell><Suspense><Campaign /></Suspense></Shell>;
}

function Campaign() {
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const detail = useQuery({
    queryKey: ['campaign', id], queryFn: () => api<Detail>(`/api/campaigns/${id}`),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => OPEN.includes(j.state)) ? 5_000 : 30_000),
  });
  const d = detail.data;
  // Board once anything has gone out; a draft starts on its emails.
  const asked = search.get('tab') ?? '';
  const tab = (TABS.find((t) => t.id === (OLD[asked] ?? asked))?.id ?? (d?.stats.emailed ? 'pipeline' : 'copy')) as (typeof TABS)[number]['id'];
  const go = (t: string) => router.replace(`${path}?tab=${t}`, { scroll: false });
  return (
    <>
      <div className="row spread">
        <div>
          <Link href="/" className="small">All campaigns</Link>
          <h1>{d?.spec.name ?? 'Loading'}</h1>
          {d && <div className="muted">{typeLabel(d.spec.type)}</div>}
        </div>
      </div>
      {d && <Schedule d={d} go={go} />}
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''}
            onClick={() => go(t.id)}>{t.label}</button>
        ))}
      </div>
      <ErrorNote error={detail.error} />
      {d && (
        <div key={tab}>
          {tab === 'copy' && <CopyTab d={d} />}
          {tab === 'recipients' && <AudienceTab d={d} />}
          {tab === 'pipeline' && <PipelineTab id={d.spec.id} />}
        </div>
      )}
    </>
  );
}
