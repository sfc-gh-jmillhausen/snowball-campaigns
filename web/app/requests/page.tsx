'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api, when } from '@/lib/client';
import type { BookRequest } from '@/lib/book-requests';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

type Data = { for_me: BookRequest[]; mine: BookRequest[] };

const epoch = (s: string | null) => (s ? new Date(s).getTime() / 1000 : null);
const STATE = { PENDING: 'Waiting', APPROVED: 'Approved', DECLINED: 'Declined' } as const;

export default function RequestsPage() {
  return <Shell><Requests /></Shell>;
}

/** An AE approves who else may email contacts in their accounts. Open even before onboarding. */
function Requests() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['book-requests'], queryFn: () => api<Data>('/api/book-requests') });
  const decide = useMutation({
    mutationFn: (b: { id: string; approve: boolean }) => api('/api/book-requests', { body: b }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['book-requests'] }); void qc.invalidateQueries({ queryKey: ['me-full'] }); },
  });
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loader />;
  return (
    <>
      <h1>Book requests</h1>
      <p className="muted">Someone who supports your accounts (an SE or specialist) can ask to email contacts in them. Nothing is shared until you approve.</p>
      <ErrorNote error={decide.error} />
      <div className="panel">
        <h3>Requests for your accounts</h3>
        {data.for_me.length ? (
          <table><tbody>
            <tr><th>Who</th><th>Asked</th><th>Status</th><th></th></tr>
            {data.for_me.map((r) => (
              <tr key={r.id}>
                <td><b>{r.requester_name || r.requester_email}</b> <span className="muted small">{r.requester_email}</span></td>
                <td>{when(epoch(r.created_at))}</td>
                <td>{STATE[r.state]}</td>
                <td className="book-actions">
                  {r.state !== 'APPROVED' && <button className="primary" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: true })}>Approve</button>}
                  {r.state !== 'DECLINED' && <button disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: false })}>{r.state === 'APPROVED' ? 'Remove access' : 'Decline'}</button>}
                </td>
              </tr>
            ))}
          </tbody></table>
        ) : <p className="muted" style={{ margin: 0 }}>No one has asked to use your accounts.</p>}
      </div>
      {data.mine.length > 0 && (
        <div className="panel">
          <h3>Books you asked for</h3>
          <table><tbody>
            <tr><th>AE</th><th>Asked</th><th>Status</th></tr>
            {data.mine.map((r) => (
              <tr key={r.id}><td>{r.owner_name}</td><td>{when(epoch(r.created_at))}</td><td>{STATE[r.state]}{r.state === 'PENDING' && !r.owner_email ? ' (no email on file for this AE)' : ''}</td></tr>
            ))}
          </tbody></table>
        </div>
      )}
    </>
  );
}
