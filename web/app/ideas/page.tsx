'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api, createPrompt, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

type Event = { date: string; kind: string; name: string; city: string; persona: string; url: string };
type Due = { account_id: string; account: string; owner: string; people: number; leaders: number; leaders_not_emailed: number; last_emailed: number | null };

const GEOS = ['NoAM', 'EMEA', 'APAC', 'LATAM'];
// Salesforce names repeat the date and format: "2026-12-17 - Field Event - English - Holidata".
const cleanName = (n: string) => n.replace(/^\d{4}-\d{2}-\d{2}\s*-\s*/, '').replace(/^(Field Event|Webinar|Live Demo)\s*-\s*(English\s*-\s*)?/i, '');
const where = (e: Event) => e.city || (/webinar|demo|virtual/i.test(`${e.kind} ${e.name}`) ? 'Virtual' : '');
const SUGGEST = `Use the snowball-campaigns-ideas skill to run a campaign idea update for my book.
Check new Snowflake features from the last 30 days, upcoming events, accounts I haven't emailed lately, and my accounts' product usage where I have access.
Use usage only to decide who gets an idea, never in the email copy. Suggest 3 to 5 campaigns, each with its type, who it's for, why now and a rough audience size, then ask which one to build.`;

/** Things worth sending. Each idea becomes a campaign through Cortex Code. */
export default function IdeasPage() {
  const [geo, setGeo] = useState('NoAM');
  useEffect(() => { const g = localStorage.getItem('sc-geo'); if (g && GEOS.includes(g)) setGeo(g); }, []);
  const events = useQuery({ queryKey: ['ideas-events', geo], queryFn: () => api<{ events: Event[] }>(`/api/ideas/events?geo=${geo}`) });
  const due = useQuery({ queryKey: ['ideas-accounts'], queryFn: () => api<{ due_days: number; accounts: Due[] }>('/api/ideas/accounts') });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState('');
  const copy = async (key: string, text: string) => { if (await copyText(text)) setCopied(key); };
  const chosen = (due.data?.accounts ?? []).filter((a) => picked.has(a.account_id));

  return (
    <Shell>
      <h1>Ideas</h1>
      <div className="muted">Things worth sending. Pick one and Cortex Code builds the campaign with you.</div>
      <div className="panel">
        <div className="row spread panel-head">
          <h3>Ideas from new features and product usage</h3>
          <button className="primary" onClick={() => copy('suggest', SUGGEST)}>{copied === 'suggest' ? 'Copied' : 'Run campaign idea update'}</button>
        </div>
        <p className="muted small" style={{ margin: 0 }}>Cortex Code checks recent Snowflake releases and your accounts&apos; product usage, then suggests campaigns in chat. Usage only decides who gets an idea; emails never mention it. The events and accounts below update on their own each time you open this page.</p>
      </div>

      <div className="row spread" style={{ marginTop: 18 }}>
        <h2 style={{ margin: 0 }}>Upcoming Snowflake events</h2>
        <select aria-label="Region" value={geo} onChange={(e) => { setGeo(e.target.value); localStorage.setItem('sc-geo', e.target.value); }}>
          {GEOS.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
      </div>
      <p className="muted small">Events and webinars 7 to 60 days out with a registration page, from Salesforce.</p>
      <ErrorNote error={events.error} />
      {!events.data && !events.error && <Loader messages={['Finding upcoming events']} />}
      {events.data && !events.data.events.length && <div className="empty">No upcoming events with a registration page in {geo}.</div>}
      {events.data && events.data.events.length > 0 && (
        <table>
          <tbody>
            <tr><th>Date</th><th>Event</th><th>Where</th><th>For</th><th></th></tr>
            {events.data.events.map((e) => (
              <tr key={e.url + e.date}>
                <td style={{ whiteSpace: 'nowrap' }}>{new Date(e.date + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</td>
                <td><a href={e.url} target="_blank" rel="noreferrer">{cleanName(e.name)}</a> <span className="muted small">{e.kind}</span></td>
                <td>{where(e)}</td>
                <td className="small">{e.persona}</td>
                <td><button onClick={() => copy(e.url, createPrompt(`It's an Event invite for "${cleanName(e.name)}" on ${e.date}${where(e) ? ` (${where(e)})` : ''}. Registration link: ${e.url}`))}>
                  {copied === e.url ? 'Copied' : 'Create campaign'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="row spread" style={{ marginTop: 24 }}>
        <h2 style={{ margin: 0 }}>Accounts due a touch</h2>
        {chosen.length > 0 && (
          <button className="primary" onClick={() => copy('accounts', createPrompt(`It's for these accounts in my book: ${chosen.map((a) => `${a.account} (${a.account_id})`).join(', ')}. Help me pick the campaign type.`))}>
            {copied === 'accounts' ? 'Copied' : `Create campaign for ${chosen.length} ${chosen.length === 1 ? 'account' : 'accounts'}`}
          </button>
        )}
      </div>
      <p className="muted small">Accounts you haven&apos;t emailed in {due.data?.due_days ?? 60}+ days, with the most leaders you&apos;ve never emailed first.</p>
      <ErrorNote error={due.error} />
      {!due.data && !due.error && <Loader messages={['Checking your book']} />}
      {due.data && !due.data.accounts.length && <div className="empty">Every account in your book has had a recent email.</div>}
      {due.data && due.data.accounts.length > 0 && (
        <table>
          <tbody>
            <tr><th></th><th>Account</th><th>Owner</th><th>Leaders not emailed</th><th>People</th><th>Last emailed</th></tr>
            {due.data.accounts.map((a) => (
              <tr key={a.account_id}>
                <td><input type="checkbox" aria-label={`Pick ${a.account}`} checked={picked.has(a.account_id)}
                  onChange={() => { const n = new Set(picked); if (n.has(a.account_id)) n.delete(a.account_id); else n.add(a.account_id); setPicked(n); }} /></td>
                <td>{a.account}</td><td>{a.owner}</td><td>{a.leaders_not_emailed} of {a.leaders}</td><td>{a.people}</td>
                <td>{a.last_emailed ? when(a.last_emailed) : <span className="muted">Never</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Shell>
  );
}
