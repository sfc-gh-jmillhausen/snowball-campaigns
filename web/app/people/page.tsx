'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api } from '@/lib/client';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';

type Account = { account_id: string; account: string; owner: string; segment: string | null; people: number; leaders: number };

export default function PeoplePage() {
  const router = useRouter();
  const { data, error } = useQuery({ queryKey: ['people'], queryFn: () => api<{ accounts: Account[] }>('/api/people') });
  const [term, setTerm] = useState('');
  const list = useMemo(() => (data?.accounts ?? []).filter((a) => !term || a.account.toLowerCase().includes(term.toLowerCase())), [data, term]);
  return (
    <Shell>
      <div className="row spread">
        <div>
          <h1>People</h1>
          <div className="muted">Every account in your book. Open one to see its org chart.</div>
        </div>
        <input placeholder="Filter accounts" value={term} onChange={(e) => setTerm(e.target.value)} />
      </div>
      <ErrorNote error={error} />
      {!data && !error && <Loader messages={['Loading your accounts', 'Counting people at each account']} />}
      {data && (
        <table style={{ marginTop: 14 }}>
          <tbody>
            <tr><th>Account</th><th>Owner</th><th>Segment</th><th>Leaders</th><th>People</th></tr>
            {list.map((a) => (
              <tr key={a.account_id} style={{ cursor: 'pointer' }} onClick={() => router.push(`/people/${a.account_id}`)}>
                <td><a href={`/people/${a.account_id}`} onClick={(e) => e.preventDefault()}>{a.account}</a></td>
                <td>{a.owner}</td><td>{a.segment ?? ''}</td><td>{a.leaders}</td><td>{a.people}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Shell>
  );
}
