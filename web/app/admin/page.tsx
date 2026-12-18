'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api, when } from '@/lib/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

type AppUser = {
  email: string; name: string; role: string | null; books: number; onboarded_at: string | null; updated_at: string | null;
  test_onboarding: boolean; sender_seen_at: string | null; campaigns: number;
};

const ago = (s: string | null) => (s ? when(Date.parse(s) / 1000) : '');

/** For the people who run Snowball: everyone who has signed up, and a reset for testing onboarding. */
export default function AdminPage() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['admin-users'], queryFn: () => api<{ users: AppUser[] }>('/api/admin') });
  const reset = useMutation({
    mutationFn: (b: { email: string; how: 'onboarding' | 'fresh' }) => api<{ users: AppUser[] }>('/api/admin', { body: b }),
    onSuccess: (d) => qc.setQueryData(['admin-users'], d),
  });
  const users = data?.users ?? [];
  return (
    <Shell>
      <h1>People using Snowball</h1>
      <div className="muted">Everyone who has confirmed their accounts. Resetting never touches their campaigns, notes or send history.</div>
      <ErrorNote error={error ?? reset.error} />
      {!data && !error && <Loader messages={['Loading people']} />}
      {data && (
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table>
            <tbody>
              <tr><th>Person</th><th>Role</th><th>Books</th><th>Onboarding</th><th>Sender</th><th>Campaigns</th><th>Last change</th><th></th></tr>
              {users.map((u) => (
                <tr key={u.email}>
                  <td><b>{u.name || u.email}</b><div className="muted small">{u.email}</div></td>
                  <td>{u.role ?? ''}</td>
                  <td>{u.books}</td>
                  <td>{u.onboarded_at ? <>Done {ago(u.onboarded_at)}</> : <span className="pill">Not finished</span>}
                    {u.test_onboarding && <div className="muted small">Test mode on</div>}</td>
                  <td>{u.sender_seen_at ? <>Seen {ago(u.sender_seen_at)}</> : <span className="muted">Not connected</span>}</td>
                  <td>{u.campaigns}</td>
                  <td className="muted small">{ago(u.updated_at)}</td>
                  <td className="nowrap">
                    <button className="small" disabled={reset.isPending || !u.onboarded_at}
                      title="They see the welcome flow again next time, with their books and settings kept"
                      onClick={() => reset.mutate({ email: u.email, how: 'onboarding' })}>Show onboarding again</button>{' '}
                    <button className="small danger" disabled={reset.isPending}
                      title="Removes their profile so books and role are detected again from Salesforce"
                      onClick={() => { if (window.confirm(`Start ${u.name || u.email} fresh? Their books, role and settings are detected again on their next sign-in. Campaigns and notes stay.`)) reset.mutate({ email: u.email, how: 'fresh' }); }}>Start fresh</button>
                  </td>
                </tr>
              ))}
              {!users.length && <tr><td colSpan={8} className="muted">Nobody yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </Shell>
  );
}
