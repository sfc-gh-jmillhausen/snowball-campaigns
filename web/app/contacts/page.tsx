'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api, when } from '@/lib/client';
import { LEVELS, RELATIONSHIPS, type Relationship } from '@/lib/contacts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useMemo, useState } from 'react';

type Contact = { person_id: string; email: string; name: string; title: string; level: number; side: string; account: string;
  account_id: string; type: string; relationship: Relationship; manual: boolean; replied: boolean; bounced: boolean;
  last_emailed: { campaign: string; at: number } | null; history: { campaign: string; step: number; at: number }[] };

/** Everyone in your book: who you know, by how well and by level. Relationship tabs are a fixed set. */
export default function ContactsPage() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['contacts'], queryFn: () => api<{ contacts: Contact[]; capped: boolean }>('/api/contacts') });
  type Contacts = { contacts: Contact[]; capped: boolean };
  const move = useMutation({
    mutationFn: (b: { email: string; relationship: string }) => api('/api/contacts', { body: b }),
    // Move the person right away; the save and the reload happen behind it.
    onMutate: async (b) => {
      await qc.cancelQueries({ queryKey: ['contacts'] });
      const before = qc.getQueryData<Contacts>(['contacts']);
      if (before) {
        qc.setQueryData<Contacts>(['contacts'], {
          ...before,
          contacts: before.contacts.map((c) => c.email !== b.email ? c
            : b.relationship === 'auto' ? { ...c, manual: false }
            : { ...c, relationship: b.relationship as Relationship, manual: true }),
        });
      }
      return { before };
    },
    onError: (_e, _b, ctx) => { if (ctx?.before) qc.setQueryData(['contacts'], ctx.before); },
    onSettled: () => qc.invalidateQueries({ queryKey: ['contacts'] }),
  });
  const [tab, setTab] = useState<Relationship>('friendly');
  const [account, setAccount] = useState('');
  const [side, setSide] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [showRest, setShowRest] = useState(false);

  const all = data?.contacts ?? [];
  const accounts = useMemo(() => {
    const m = new Map<string, { id: string; name: string; n: number }>();
    for (const c of all) m.set(c.account_id, { id: c.account_id, name: c.account, n: (m.get(c.account_id)?.n ?? 0) + 1 });
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [all]);
  const filtered = useMemo(() => all.filter((c) => (!account || c.account_id === account) && (!side || c.side === side)
    && (!term || `${c.name} ${c.title}`.toLowerCase().includes(term.toLowerCase()))), [all, account, side, term]);
  const counts = Object.fromEntries(RELATIONSHIPS.map((r) => [r.id, filtered.filter((c) => c.relationship === r.id).length]));
  const inTab = filtered.filter((c) => c.relationship === tab);

  return (
    <Shell>
      <h1>Contacts</h1>
      <div className="muted">Everyone in your book, by how well you know them. {RELATIONSHIPS.find((r) => r.id === tab)?.how}.</div>
      <ErrorNote error={error ?? move.error} />
      {!data && !error && <Loader messages={['Loading your book', 'Matching replies and meetings']} />}
      {data && (
        <>
          <div className="tabs" role="tablist">
            {RELATIONSHIPS.map((r) => (
              <button key={r.id} role="tab" aria-selected={tab === r.id} className={tab === r.id ? 'active' : ''} onClick={() => setTab(r.id)}>
                {r.label} <span className="muted small">{counts[r.id].toLocaleString()}</span>
              </button>
            ))}
          </div>
          <div className="row" style={{ marginBottom: 10 }}>
            <select aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value)}>
              <option value="">All accounts ({accounts.length})</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.n})</option>)}
            </select>
            <select aria-label="Technical or business" value={side} onChange={(e) => setSide(e.target.value)}>
              <option value="">Technical and business</option>
              <option value="Technical">Technical</option>
              <option value="Business">Business</option>
              <option value="Not sure">Not sure</option>
            </select>
            <input className="grow" placeholder="Name or title" value={term} onChange={(e) => setTerm(e.target.value)} />
          </div>
          {data.capped && <p className="muted small">Showing 5,000 people: everyone you've emailed, then the most senior. Pick an account to narrow it down.</p>}
          {!inTab.length && <div className="empty">Nobody here{account || side || term ? ' with these filters' : ''}.</div>}
          {LEVELS.map((label, level) => {
            const people = inTab.filter((c) => c.level === level);
            if (!people.length) return null;
            const collapsed = level === 4 && !showRest && !term;
            return (
              <section key={label} className="contact-level">
                <h2>{label} <span className="muted small">{people.length.toLocaleString()}</span></h2>
                {collapsed ? <button onClick={() => setShowRest(true)}>Show {people.length.toLocaleString()} people</button> : (
                  <table>
                    <tbody>
                      <tr><th>Name</th><th>Title</th><th>Account</th><th>Side</th><th>Last emailed</th><th>Relationship</th></tr>
                      {people.slice(0, 300).map((c) => (
                        <Fragment key={c.email}>
                          <tr className="contact-row" onClick={() => setOpen(open === c.email ? null : c.email)}>
                            <td><b>{c.name}</b>{c.replied && <> <span className="pill ok">Replied</span></>}{c.bounced && <> <span className="pill bad">Bounced</span></>}</td>
                            <td>{c.title}</td><td>{c.account}</td><td>{c.side}</td>
                            <td>{c.last_emailed ? <>{c.last_emailed.campaign} <span className="muted small">{when(c.last_emailed.at)}</span></> : <span className="muted">Never</span>}</td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <select aria-label={`Relationship for ${c.name}`} value={c.manual ? c.relationship : 'auto'}
                                onChange={(e) => move.mutate({ email: c.email, relationship: e.target.value })}>
                                <option value="auto">Automatic ({RELATIONSHIPS.find((r) => r.id === c.relationship)?.label})</option>
                                {RELATIONSHIPS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                              </select>
                            </td>
                          </tr>
                          {open === c.email && (
                            <tr className="contact-history"><td colSpan={6}>
                              {c.history.length ? (
                                <ul className="tight-list">{c.history.map((x, i) => <li key={i}>{x.campaign}, {x.step === 1 ? 'first email' : `follow-up ${x.step - 1}`}, {when(x.at)}</li>)}</ul>
                              ) : <span className="muted">No campaign emails yet.</span>}
                              <div className="muted small">{c.email} · {c.type}</div>
                            </td></tr>
                          )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                )}
                {!collapsed && people.length > 300 && <p className="muted small">Showing 300 of {people.length.toLocaleString()}. Filter to see more.</p>}
              </section>
            );
          })}
        </>
      )}
    </Shell>
  );
}
