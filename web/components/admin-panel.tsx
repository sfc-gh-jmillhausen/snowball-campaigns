'use client';

import { Loader } from '@/components/loader';
import { ErrorNote } from '@/components/shell';
import { api, when } from '@/lib/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

type AppUser = {
  email: string; name: string; role: string | null; books: number; onboarded_at: string | null; updated_at: string | null;
  test_onboarding: boolean; sender_seen_at: string | null; campaigns: number; last_seen_at: string | null; has_profile: boolean;
  sender_version: string | null; sender_not_updating: string | null;
};

const ago = (s: string | null) => (s ? when(Date.parse(s) / 1000) : '');

/** For the people who run Snowball (Settings > Admin): everyone who has signed up, and a reset for testing onboarding. */
export function AdminPanel() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['admin-users'], queryFn: () => api<{ users: AppUser[] }>('/api/admin') });
  const reset = useMutation({
    mutationFn: (b: { email: string; how: 'onboarding' | 'fresh' }) => api<{ users: AppUser[] }>('/api/admin', { body: b }),
    onSuccess: (d) => qc.setQueryData(['admin-users'], d),
  });
  const users = data?.users ?? [];
  return (
    <>
      <div className="muted">Everyone who has used Snowball, in the app or through Cortex Code, most recently active first. Reset onboarding shows them the welcome flow again with their books kept; Delete removes their profile so they start from scratch. Neither touches campaigns, notes or send history.</div>
      <ErrorNote error={error ?? reset.error} />
      {!data && !error && <Loader messages={['Loading people']} />}
      {data && (
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table>
            <tbody>
              <tr><th>Person</th><th>Last active</th><th>Role</th><th>Books</th><th>Onboarding</th><th>Sender</th><th>Campaigns</th><th></th></tr>
              {users.map((u) => (
                <tr key={u.email}>
                  <td><b>{u.name || u.email}</b><div className="muted small">{u.email}</div></td>
                  <td>{u.last_seen_at ? ago(u.last_seen_at) : ''}</td>
                  <td>{u.role ?? ''}</td>
                  <td>{u.books}</td>
                  <td>{!u.has_profile ? <span className="pill warn" title="Used Snowball through Cortex Code but never finished onboarding in the app">Never in the app</span>
                    : u.onboarded_at ? <>Done {ago(u.onboarded_at)}</> : <span className="pill">Not finished</span>}
                    {u.test_onboarding && <div className="muted small">Test mode on</div>}</td>
                  <td>{u.sender_seen_at ? <>Seen {ago(u.sender_seen_at)}</> : <span className="muted">Not connected</span>}
                    {u.sender_seen_at && u.sender_version && <div className="muted small" title="Kit version on their Mac. It updates itself daily.">{u.sender_version}</div>}
                    {u.sender_not_updating && <div><span className="pill warn" title={u.sender_not_updating}>Not updating</span></div>}</td>
                  <td>{u.campaigns}</td>
                  <td className="nowrap">
                    <button className="small" disabled={reset.isPending || !u.onboarded_at || !u.has_profile}
                      title="They see the welcome flow again next time, with their books and settings kept"
                      onClick={() => reset.mutate({ email: u.email, how: 'onboarding' })}>Reset onboarding</button>{' '}
                    <button className="small danger" disabled={reset.isPending || !u.has_profile}
                      title="Deletes their profile: next sign-in starts onboarding from scratch, with books and role detected again"
                      onClick={() => { if (window.confirm(`Delete ${u.name || u.email}'s profile? Their next sign-in starts onboarding from scratch, with books and role detected again from Salesforce. Their campaigns, notes and send history stay.`)) reset.mutate({ email: u.email, how: 'fresh' }); }}>Delete</button>
                  </td>
                </tr>
              ))}
              {!users.length && <tr><td colSpan={8} className="muted">Nobody yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
