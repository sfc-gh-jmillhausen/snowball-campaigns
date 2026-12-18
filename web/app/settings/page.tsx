'use client';

import { AdminPanel } from '@/components/admin-panel';
import { GmailPanel } from '@/components/gmail-panel';
import { ErrorNote, Shell } from '@/components/shell';
import { api, connectPrompt, type Heartbeat } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { clampLimits, LIMIT_LABELS, LIMITS, type LimitKey, type Limits } from '@/lib/limits';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';

type MeData = {
  me: { email: string; name: string };
  profile: { first_name: string; intro: string; book: string[]; limits: Limits; required_tests: string[]; role: string | null;
    signature: { html: string; text: string; imported_at: string } | null } | null;
  sender: Heartbeat;
  admin?: boolean;
};

const TEST_PROMPT = 'Use the snowball-campaigns-send skill to run a mail-tester check on the first email of my latest Snowball campaign, then tell me the score and what to fix.';
const PRACTICE_PROMPT = 'Use the snowball-campaigns-setup skill for its guided practice campaign. Create a fictional example for my own inbox only, show me the exact preview, and ask separately before approving and before sending. Do not send to customer contacts.';

export default function Settings() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['me-full'], queryFn: () => api<MeData>('/api/me') });
  const [limits, setLimits] = useState<Limits | null>(null);
  const [first, setFirst] = useState('');
  const [intro, setIntro] = useState('');
  const [copied, setCopied] = useState(false);
  const [testCopied, setTestCopied] = useState(false);
  const [practiceCopied, setPracticeCopied] = useState(false);
  const [testOnboard, setTestOnboard] = useState(false);
  const [tab, setTab] = useState<'settings' | 'admin'>('settings');
  useEffect(() => { if (window.location.hash === '#admin') setTab('admin'); }, []);
  const pick = (t: 'settings' | 'admin') => { setTab(t); history.replaceState(null, '', t === 'admin' ? '#admin' : window.location.pathname); };
  useEffect(() => { if (data?.profile) setTestOnboard(!!(data.profile as { test_onboarding?: boolean }).test_onboarding); }, [data]);
  const toggleTest = useMutation({
    mutationFn: (on: boolean) => api('/api/me', { method: 'PUT', body: { test_onboarding: on } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me-full'] }),
  });
  useEffect(() => {
    if (!data?.profile || limits) return;
    setLimits(data.profile.limits); setFirst(data.profile.first_name); setIntro(data.profile.intro);
  }, [data, limits]);
  const save = useMutation({
    mutationFn: () => api('/api/me', { method: 'PUT', body: { limits, required_tests: [], first_name: first, intro } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me-full'] }),
  });
  const live = useQuery({ queryKey: ['sender'], queryFn: () => api<{ sender: Heartbeat; state_schema: string }>('/api/sender') });
  const prompt = data ? connectPrompt(data.me.email, live.data?.state_schema ?? '') : '';
  const neverConnected = !(live.data?.sender ?? data?.sender);
  return (
    <Shell>
      <h1>Settings</h1>
      {data?.admin && (
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'active' : ''} onClick={() => pick('settings')}>Your settings</button>
          <button role="tab" aria-selected={tab === 'admin'} className={tab === 'admin' ? 'active' : ''} onClick={() => pick('admin')}>Admin</button>
        </div>
      )}
      {tab === 'admin' && data?.admin ? <AdminPanel /> : (<>
      <ErrorNote error={error ?? save.error ?? toggleTest.error} />
      {data && neverConnected && (
        <div className="panel">
          <div className="row spread panel-head">
            <h3>Set up your sender with Cortex Code</h3>
            <button onClick={async () => setCopied(await copyText(prompt))}>{copied ? 'Copied' : 'Copy prompt for Cortex Code'}</button>
          </div>
          <div className="code">{prompt}</div>
          <p className="muted small panel-foot">When a password is needed, a small Mac window pops up to paste it into. It goes straight into your Keychain, never into the chat.</p>
        </div>
      )}
      {data && !neverConnected && <GmailPanel email={data.me.email} signature={data.profile?.signature ?? null} />}

      {data?.profile && limits && (
        <>
          <div className="panel">
            <h3>Profile</h3>
            <div>{data.me.name} ({data.me.email}){data.profile.role ? `, ${data.profile.role}` : ''}</div>
            <div className="muted">Book: {data.profile.book.join(', ') || 'none yet'} <Link href="/welcome">Change</Link> · <Link href="/requests">Book requests</Link></div>
            <div className="row" style={{ marginTop: 6 }}>
              <div><label>Sign emails as</label><input value={first} onChange={(e) => setFirst(e.target.value)} /></div>
              <div className="grow"><label>One line about you, for drafts</label><input style={{ width: '100%' }} value={intro} onChange={(e) => setIntro(e.target.value)} /></div>
            </div>
          </div>

          <div className="panel">
            <h3>Sending limits</h3>
            <p className="muted small">Adjust these within the ranges shown. The sender applies them before each campaign send.</p>
            <table>
              <tbody>
                {(Object.keys(LIMITS) as LimitKey[]).map((k) => {
                  const r = LIMITS[k];
                  return (
                    <tr key={k}>
                      <td><label htmlFor={k} style={{ margin: 0, fontSize: 13, color: 'var(--ink)' }}>{LIMIT_LABELS[k]}</label></td>
                      <td><input id={k} type="number" style={{ width: 100 }} value={limits[k]}
                        onChange={(e) => setLimits({ ...limits, [k]: Number(e.target.value) })} onBlur={() => setLimits(clampLimits(limits))} /></td>
                      <td className="muted small">Default {r.def}{r.floor !== null ? `, min ${r.floor}` : ''}{r.ceiling !== null ? `, max ${r.ceiling}` : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="panel">
            <h3>Always on</h3>
            <p className="muted small">These checks cannot be turned off in Settings.</p>
            <ul className="safety-list">
              <li>Only accounts in your selected book. Salesforce opt-outs, deleted records, employees, shared or personal addresses, and active or bounced Outreach sequences are left out.</li>
              <li>Unsubscribes, bounces, recent replies and people emailed too recently are left out. Follow-ups stop after a reply or bounce.</li>
              <li>Recipient addresses are verified and copy is checked before a campaign can send. You review the exact recipients and email before approving a batch.</li>
              <li>Your Gmail signature and unsubscribe line are added. Sends are paced on weekdays from 9 to 5, subject to your daily cap.</li>
            </ul>
          </div>

          <div className="panel">
            <div className="row spread panel-head">
              <h3>Practice campaign</h3>
              <button onClick={async () => setPracticeCopied(await copyText(PRACTICE_PROMPT))}>{practiceCopied ? 'Copied' : 'Copy prompt for Cortex Code'}</button>
            </div>
            <p className="muted small">Try a fictional campaign from start to finish. If you choose to send it, the only recipient is your own inbox.</p>
            <div className="code">{PRACTICE_PROMPT}</div>
          </div>

          <div className="panel">
            <div className="row spread panel-head">
              <h3>Check deliverability</h3>
              <button onClick={async () => setTestCopied(await copyText(TEST_PROMPT))}>{testCopied ? 'Copied' : 'Copy prompt for Cortex Code'}</button>
            </div>
            <p className="muted small">Optional. Sends your exact email to mail-tester.com and reports the spam score (8/10 or better is good). The copy check always runs before anything sends.</p>
            <div className="code">{TEST_PROMPT}</div>
          </div>

          <div className="panel">
            <h3>Test the first sign-in</h3>
            <span className="check">
              <input type="checkbox" checked={testOnboard} disabled={toggleTest.isPending} onChange={(e) => { setTestOnboard(e.target.checked); toggleTest.mutate(e.target.checked); }} />
              Show me the welcome flow every time I refresh
            </span>
            <p className="muted small" style={{ marginBottom: 0 }}>For testing what new users see. Nothing you enter in it is saved. Works in any browser you're signed in on. {testOnboard && <a href="/">Open it now</a>}</p>
          </div>

          <div className="row">
            <button className="primary" onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Working...' : 'Save'}</button>
            {save.isSuccess && <span className="pill ok">Saved</span>}
          </div>
        </>
      )}
      </>)}
    </Shell>
  );
}
