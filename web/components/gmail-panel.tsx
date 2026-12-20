'use client';

import { ago, api, type Heartbeat } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

type Gmail = { address?: string; sending_ok?: boolean; reading_ok?: boolean; login_ok?: boolean; checked_at?: number;
  last_read?: number | null; error?: string | null };

const since = (epoch?: number | null) => (epoch ? ago(Math.max(0, Date.now() / 1000 - epoch)) : 'not yet');

/**
 * Gmail, as your sender sees it: whether sending and reading replies work. The sender checks both on
 * this person's Mac; nothing here changes Gmail. The signature isn't shown: the sender keeps it in step
 * with Gmail on its own, and it appears on every email preview.
 */
export function GmailPanel({ email }: { email: string }) {
  const live = useQuery({ queryKey: ['sender'], queryFn: () => api<{ sender: Heartbeat }>('/api/sender'), refetchInterval: 60_000 });
  const [copied, setCopied] = useState(false);
  const status = live.data?.sender?.status as { gmail?: Gmail; stopped?: string | null } | undefined;
  const g = (status?.gmail ?? null) as Gmail | null;
  // A safety stop (an interrupted send, a missing password) holds every approved email until it's fixed.
  const stopped = status?.stopped || null;
  const problem = stopped ? `Sending stopped: ${stopped}`
    : g && (!g.sending_ok || !g.reading_ok) ? (g.error || 'Reading replies stopped working') : null;
  const fix = `Use the snowball-campaigns-setup skill to fix my Snowball sender's Gmail connection on this Mac. The app says: ${problem ?? ''}`;

  return (
    <div className="panel">
      <h3>Gmail</h3>
      <table className="brief"><tbody>
        <tr><th>Address</th><td>{g?.address ?? email}</td></tr>
        <tr><th>Sending</th><td>{!g ? <span className="muted">Checked when your sender next starts</span>
          : stopped ? <span className="pill bad">Stopped</span>
          : g.sending_ok ? <><span className="pill ok">Works</span> <span className="muted small">checked {since(g.checked_at)}</span></>
          : <span className="pill bad">Not working</span>}</td></tr>
        <tr><th>Reading replies</th><td>{!g ? <span className="muted">Checked when your sender next starts</span>
          : g.reading_ok ? <><span className="pill ok">Works</span> <span className="muted small">last read {since(g.last_read)}</span></>
          : <span className="pill bad">Not working</span>}</td></tr>
      </tbody></table>
      {problem && (
        <div className="row" style={{ marginTop: 10 }}>
          <span>{problem}.</span>
          <button onClick={async () => setCopied(await copyText(fix))}>{copied ? 'Copied' : 'Fix with Cortex Code'}</button>
        </div>
      )}
    </div>
  );
}
