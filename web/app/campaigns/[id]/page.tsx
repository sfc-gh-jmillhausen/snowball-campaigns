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
  { id: 'details', label: 'Details' },
] as const;
// Older links and buttons: Emails and Recipients are now sections of Details.
const OLD: Record<string, string> = { audience: 'details', send: 'details', copy: 'details', recipients: 'details' };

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
  const asked = search.get('tab') ?? '';
  const tab = (TABS.find((t) => t.id === (OLD[asked] ?? asked))?.id ?? 'pipeline') as (typeof TABS)[number]['id'];
  const go = (t: string) => router.replace(`${path}?tab=${t}`, { scroll: false });
  return (
    <>
      <div className="row spread">
        <div>
          <Link href="/" className="small">All campaigns</Link>
          <h1>{d?.spec.name ?? 'Loading'}</h1>
          {d && <div className="muted">{typeLabel(d.spec.type)}</div>}
        </div>
        <div className="view-toggle" role="group" aria-label="View">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'active' : ''} aria-pressed={tab === t.id}
              onClick={() => go(t.id)}>{t.label}</button>
          ))}
        </div>
      </div>
      {d && <Schedule d={d} go={go} part="next" />}
      <ErrorNote error={detail.error} />
      {/* The board loads on its own, alongside the campaign details rather than after them. */}
      {tab === 'pipeline' && <PipelineTab id={id} />}
      {d && tab === 'details' && (
        <div key={tab}>
          <Schedule d={d} go={go} part="steps" />
          <CopyTab d={d} />
          <h2>Recipients</h2>
          <AudienceTab d={d} />
        </div>
      )}
    </>
  );
}
