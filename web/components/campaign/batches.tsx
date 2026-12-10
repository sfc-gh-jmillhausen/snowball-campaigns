'use client';

import type { Batch } from '@/components/campaign/types';
import Link from 'next/link';

const STATE: Record<string, [string, string]> = {
  PREVIEW: ['Waiting for you', 'warn'], APPROVED: ['Approved', 'ok'], CLAIMED: ['Handing to sender', 'ok'],
  QUEUED: ['Sending', 'ok'], SENT: ['Sent', 'info'], FAILED: ['Failed', 'bad'], CANCELLED: ['Cancelled', ''],
};

export const stepName = (n: number) => (n === 1 ? 'First email' : `Follow-up ${n - 1}`);

/** Every group of emails for a campaign, newest first. Anything not yet sent can be cancelled. */
export function Batches({ batches, onCancel }: { batches: Batch[]; onCancel: (id: string) => void }) {
  return (
    <table>
      <tbody>
        <tr><th>Step</th><th>Status</th><th>Emails</th><th>Updated</th><th></th></tr>
        {batches.slice(0, 20).map((b) => {
          const [label, kind] = STATE[b.state] ?? [b.state, ''];
          return (
            <tr key={b.batch_id}>
              <td>{stepName(b.step)}{b.detail?.scheduled ? <span className="muted small"> (on schedule)</span> : null}</td>
              <td><span className={`pill ${kind}`}>{label}</span>{typeof b.detail?.error === 'string' && <div className="small" style={{ color: 'var(--bad)' }}>{b.detail.error}</div>}</td>
              <td>{b.messages}</td>
              <td>{new Date(b.updated_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
              <td>
                <div className="row tight">
                  <Link href={`/batches/${b.batch_id}`}>Open</Link>
                  {['PREVIEW', 'APPROVED', 'CLAIMED', 'QUEUED'].includes(b.state) && <button className="danger" onClick={() => onCancel(b.batch_id)}>Cancel</button>}
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
