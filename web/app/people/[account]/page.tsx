'use client';

import { ErrorNote, Shell } from '@/components/shell';
import { api } from '@/lib/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';

type Person = { person_id: string; name: string; title: string; seniority: string; level: number; department: string; email: string;
  manager_id: string | null; linkedin: { status: 'NONE' | 'SENT' | 'CONNECTED'; url?: string } };
type Data = { account_id: string; account: string; owner: string; people: Person[] };

const LEVELS = ['C-suite and founders', 'VPs', 'Directors and heads of', 'Managers', 'Everyone else'];
const LI = { NONE: 'Not connected', SENT: 'Invite sent', CONNECTED: 'Connected' } as const;
const NEXT = { NONE: 'SENT', SENT: 'CONNECTED', CONNECTED: 'NONE' } as const;

export default function AccountPage() {
  const { account } = useParams<{ account: string }>();
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['account', account], queryFn: () => api<Data>(`/api/people/${account}`) });
  const li = useMutation({
    mutationFn: (p: Person) => api('/api/people', { body: { person_id: p.person_id, status: NEXT[p.linkedin.status], url: p.linkedin.url } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['account', account] }),
  });
  const line = useMutation({
    mutationFn: (b: { person_id: string; manager_id: string | null }) => api(`/api/people/${account}`, { body: b }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['account', account] }),
  });
  const byId = new Map((data?.people ?? []).map((p) => [p.person_id, p]));
  return (
    <Shell>
      <Link href="/contacts" className="small">All relationships</Link>
      <h1>{data?.account ?? 'Loading'}</h1>
      {data && <div className="muted">{data.owner} | {data.people.length} people</div>}
      <ErrorNote error={error ?? li.error ?? line.error} />
      {data && LEVELS.map((label, level) => {
        const people = data.people.filter((p) => p.level === level);
        if (!people.length) return null;
        return (
          <div key={label}>
            <h2>{label} <span className="muted small">{people.length}</span></h2>
            <div className="grid">
              {people.slice(0, level < 4 ? 200 : 60).map((p) => (
                <div key={p.person_id} className="card">
                  <div className="row spread">
                    <b className="ellip">{p.name}</b>
                    <span className={`li-dot ${p.linkedin.status === 'CONNECTED' ? 'on' : ''}`} title={LI[p.linkedin.status]}>in</span>
                  </div>
                  <div className="small muted">{p.title}</div>
                  {level < 4 && (
                    <>
                      <label>Reports to</label>
                      <select style={{ width: '100%' }} value={p.manager_id ?? ''} onChange={(e) => line.mutate({ person_id: p.person_id, manager_id: e.target.value || null })}>
                        <option value="">Not set</option>
                        {data.people.filter((m) => m.level < p.level || (m.level === p.level && m.person_id !== p.person_id && level === 0))
                          .filter((m) => m.level < 4).map((m) => <option key={m.person_id} value={m.person_id}>{m.name}, {m.title}</option>)}
                      </select>
                      <div className="row spread" style={{ marginTop: 8 }}>
                        <span className="small muted ellip">{p.manager_id && byId.get(p.manager_id) ? `under ${byId.get(p.manager_id)!.name}` : ''}</span>
                        <button onClick={() => li.mutate(p)} title="LinkedIn status, set by hand">{LI[p.linkedin.status]}</button>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </Shell>
  );
}
