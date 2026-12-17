'use client';

import { Loader } from '@/components/loader';
import { ErrorNote } from '@/components/shell';
import { api, connectPrompt, senderConnected, type Heartbeat } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { finishTestOnboarding } from '@/lib/onboarding-test';

type Owner = { name: string; email: string | null; accounts: number; people: number; how: 'yours' | 'assigned' | 'approved' | 'added' | 'requested' };
type AccountPreview = { id: string; name: string; contacts: number };
type MeData = {
  me: { login: string; email: string; name: string };
  profile: { first_name: string; intro: string; book: string[]; onboarded_at: string | null; test_onboarding?: boolean } | null;
  detected: { role: string | null; owners: Owner[] };
  book: Owner[];
  requests: { owner_name: string; state: 'PENDING' | 'APPROVED' | 'DECLINED' }[];
  sender: Heartbeat;
};

const HOW = [
  { title: 'Create a campaign',
    body: 'Start with an idea, not a finished email. In the app, you can name your campaign and choose who it is for. Or ask Cortex Code to help shape the idea, draft the email, and pick the audience.',
    examples: [
      'Invite data leaders in your book to a local Snowflake event, with a version for technical and business roles.',
      'Share a public product update with accounts you select; tailor the message for a director versus an engineer.',
      'Follow up with webinar attendees who have not replied, with a short note matched to their role.',
    ] },
  { title: 'Review every email before sending',
    body: 'Every recipient’s email address is checked before sending, and every message gets a copy check. You see who will receive it and the exact email they’ll get. Nothing sends until you approve the batch.' },
  { title: 'Send from your Gmail and watch replies',
    body: 'Approved emails send from your own snowflake.com Gmail, paced on weekdays from 9 to 5. A reply stops that person’s follow-ups. Your campaign board shows replies, meetings, and opportunities.' },
];

export default function Welcome() {
  const router = useRouter();
  const qc = useQueryClient();
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ['me-full'], queryFn: () => api<MeData>('/api/me'),
    retry: false, refetchOnWindowFocus: false,
  });
  const [step, setStep] = useState(0);
  const [book, setBook] = useState<Owner[] | null>(null);
  const [first, setFirst] = useState('');
  const [intro, setIntro] = useState('');

  useEffect(() => {
    if (!data || book) return;
    // Test mode starts from scratch, as a brand-new user would see it.
    const fresh = !!data.profile?.test_onboarding;
    const start = !fresh && data.profile?.book?.length ? data.book : data.detected.owners;
    const waiting = (data.requests ?? []).filter((r) => r.state === 'PENDING' && !start.some((b) => b.name === r.owner_name))
      .map((r): Owner => ({ name: r.owner_name, email: null, accounts: 0, people: 0, how: 'requested' }));
    setBook([...start, ...waiting]);
    setFirst((!fresh && data.profile?.first_name) || data.me.name.split(' ')[0]);
    setIntro((!fresh && data.profile?.intro) || '');
  }, [data, book]);

  const save = useMutation({
    // Test runs never save, so the real profile is untouched.
    mutationFn: async (finish: boolean) => data?.profile?.test_onboarding ? null : api('/api/me', { method: 'PUT', body: { book: (book ?? []).map((b) => b.name), first_name: first, intro, onboarded: finish } }),
  });

  const steps = ['Confirm your accounts', 'Create a campaign', 'Review & approve', 'Send & follow up', 'Connect your sender'];
  const next = async () => {
    if (step === 0) await save.mutateAsync(false);
    setStep((s) => Math.min(s + 1, steps.length - 1));
  };

  return (
    <div className="onboard">
      <div className="brand" style={{ marginBottom: 24 }}><img src="/icon.png" alt="" /><span>Snowball <b>Campaigns</b></span></div>
      {data?.profile?.test_onboarding && (
        <div className="next"><b>Test mode: </b>this is the first sign-in a new user sees. Nothing here is saved. Turn it off in Settings.</div>
      )}
      <h1>Welcome to Snowball Campaigns</h1>
      <div className="muted">Step {step + 1} of {steps.length}</div>
      <div className="tabs" aria-label="Progress">
        {steps.map((t, i) => <button key={t} className={i === step ? 'active' : ''} disabled={i > step} onClick={() => setStep(i)}>{t}</button>)}
      </div>
      <ErrorNote error={save.error} />
      {!data && error ? (
        <div className="panel" role="alert">
          <h3>Couldn&apos;t load your accounts</h3>
          <p className="muted">The Snowhouse connection may need a moment or a new sign-in.</p>
          <button className="primary" onClick={() => void refetch()} disabled={isFetching}>
            {isFetching ? 'Trying again...' : 'Try again'}
          </button>
        </div>
      ) : !data ? <Loader full messages={['Connecting to Snowhouse', 'Checking your accounts', 'Still connecting; the first sign-in can take a minute']} /> : (
        <>
          {step === 0 && book && (
            <You data={data} book={book} setBook={setBook} first={first} setFirst={setFirst} intro={intro} setIntro={setIntro} />
          )}
          {step >= 1 && step <= HOW.length && <How i={step - 1} />}
          {step === steps.length - 1 && <Connect data={data} onDone={async () => {
            const saved = await save.mutateAsync(true) as { profile: MeData['profile'] } | null;
            finishTestOnboarding();
            // The page frame reads this same cached profile and would send a just-finished user back
            // to step 1 if it still said "not onboarded". Use the saved copy now, refresh it behind.
            if (saved?.profile) qc.setQueryData<MeData>(['me-full'], (old) => old && { ...old, profile: saved.profile });
            void qc.invalidateQueries({ queryKey: ['me-full'] });
            router.replace('/');
          }} busy={save.isPending} />}
        </>
      )}
      {data && step < steps.length - 1 && (
        <div className="row" style={{ marginTop: 16 }}>
          <button onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0}>Back</button>
          <button className="primary" onClick={next} disabled={save.isPending || (step === 0 && (!book?.length || !first.trim()))}>
            {step === 0 ? 'Confirm' : 'Next'}
          </button>
        </div>
      )}
    </div>
  );
}

function You({ data, book, setBook, first, setFirst, intro, setIntro }: {
  data: MeData; book: Owner[]; setBook: (b: Owner[]) => void; first: string; setFirst: (s: string) => void; intro: string; setIntro: (s: string) => void;
}) {
  const role = data.detected.role;
  const owned = book.filter((b) => b.how !== 'requested');
  const accounts = owned.reduce((n, b) => n + b.accounts, 0);
  const people = owned.reduce((n, b) => n + b.people, 0);
  const asking = book.filter((b) => b.how === 'requested');
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p style={{ margin: '0 0 14px' }}>
        Hi {data.me.name.split(' ')[0]}! {role ? <>You&apos;re {role === 'AE' ? 'an AE' : role === 'SE' ? 'an SE' : 'an AE and SE'}, and these are the books you&apos;ll email. </> : <>We didn&apos;t find accounts assigned to you. If you support AEs, ask for their books below; each AE approves before you can email their contacts. </>}
        {accounts > 0 && <>That&apos;s <b>{accounts}</b> accounts and <b>{people.toLocaleString()}</b> contacts.</>}
      </p>
      {book.length > 0 && (
        <div className="book-table-wrap"><table className="books">
          <tbody>
            <tr><th>Book</th><th>How</th><th>Contacts</th><th></th></tr>
            {book.map((b) => (
              <BookRow key={b.name} book={b} onRemove={() => setBook(book.filter((x) => x.name !== b.name))} canRemove={book.length > 1 || b.how === 'requested'} />
            ))}
          </tbody>
        </table></div>
      )}
      {asking.length > 0 && (
        <div className="next">
          {asking.map((b) => b.name).join(' and ')} {asking.length === 1 ? 'needs' : 'need'} to approve before you can email their contacts.
          After you confirm, send them this link:{' '}
          <button onClick={async () => setCopied(await copyText(`${window.location.origin}/requests`))}>{copied ? 'Copied' : 'Copy approval link'}</button>
        </div>
      )}
      <div className="panel"><AddBook onAdd={(o) => {
        if (book.some((b) => b.name === o.name)) return;
        setBook([...book, data.detected.owners.find((d) => d.name === o.name) ?? o]); // re-adding your own isn't a request
      }} /></div>
    </>
  );
}

function BookRow({ book, onRemove, canRemove }: { book: Owner; onRemove: () => void; canRemove: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const { data, error, isPending } = useQuery({
    queryKey: ['account-preview', book.name],
    queryFn: () => api<{ accounts: AccountPreview[]; has_more: boolean }>(`/api/me/accounts?owner=${encodeURIComponent(book.name)}`),
    enabled: expanded,
  });
  return (
    <>
      <tr>
        <td>{book.name}&apos;s accounts</td>
        <td>{{ yours: 'You own these', assigned: 'You\'re the lead SE', approved: 'Approved by the AE', added: 'Added by you', requested: 'Waiting for the AE to approve' }[book.how]}</td>
        <td>{book.people ? book.people.toLocaleString() : ''}</td>
        <td className="book-actions">
          {(book.how === 'yours' || book.how === 'assigned') && (
            <button aria-expanded={expanded} aria-label={`${expanded ? 'Hide' : 'Preview'} accounts in ${book.name}'s book`}
              onClick={() => setExpanded((value) => !value)}>{expanded ? 'Hide accounts' : 'Preview accounts'}</button>
          )}
          <button className="danger small" onClick={onRemove} disabled={!canRemove}>Remove</button>
        </td>
      </tr>
      {expanded && (
        <tr className="book-detail"><td colSpan={4}>
          {isPending && <p className="muted" role="status">Loading accounts...</p>}
          {error && <p role="alert">Could not load accounts. Try closing and reopening the preview.</p>}
          {data && (
            <>
              {data.accounts.length ? (
                <ul className="book-accounts">{data.accounts.map((account) => (
                  <li key={account.id}><span>{account.name}</span><span>{account.contacts.toLocaleString()} contacts</span></li>
                ))}</ul>
              ) : <p className="muted">No revenue accounts found in this book.</p>}
              {data.has_more && <p className="muted">Showing the first 100 accounts.</p>}
            </>
          )}
        </td></tr>
      )}
    </>
  );
}

function AddBook({ onAdd }: { onAdd: (o: Owner) => void }) {
  const [term, setTerm] = useState('');
  const { data } = useQuery({
    queryKey: ['owners', term], enabled: term.trim().length >= 2,
    queryFn: () => api<{ owners: { name: string; accounts: number }[] }>('/api/me', { body: { q: term } }),
  });
  return (
    <div>
      <label htmlFor="addbook">Support another AE? Ask for their book (they approve it)</label>
      <input id="addbook" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Type an AE's name" style={{ width: 320 }} />
      {!!data?.owners.length && (
        <table style={{ maxWidth: 420, marginTop: 6 }}>
          <tbody>
            {data.owners.map((o) => (
              <tr key={o.name} style={{ cursor: 'pointer' }} onClick={() => { onAdd({ name: o.name, email: null, accounts: o.accounts, people: 0, how: 'requested' }); setTerm(''); }}>
                <td>{o.name}</td><td className="muted">{o.accounts} accounts</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function How({ i }: { i: number }) {
  const h = HOW[i];
  return (
    <div className="panel" style={{ maxWidth: 720 }}>
      <h3>{h.title}</h3>
      <p className="muted" style={{ margin: 0 }}>{h.body}</p>
      {'examples' in h && h.examples && (
        <div className="onboard-examples">
          <b>For example</b>
          <ul>{h.examples.map((example) => <li key={example}>{example}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function Connect({ data, onDone, busy }: { data: MeData; onDone: () => void; busy: boolean }) {
  const { data: live } = useQuery({ queryKey: ['sender'], queryFn: () => api<{ sender: Heartbeat; state_schema: string }>('/api/sender'), refetchInterval: 5_000 });
  const connected = senderConnected(live?.sender ?? data.sender);
  const [copied, setCopied] = useState(false);
  const prompt = useMemo(() => connectPrompt(data.me.email, live?.state_schema ?? ''), [data.me.email, live?.state_schema]);
  return (
    <>
      <p className="muted">
        Last step: connect your Gmail. Sending runs on your Mac so your Gmail password and keys never leave it. Copy this into Cortex Code.
        It installs the sender, walks you through your Gmail app password, and keeps it running in the background. When it needs the password, a small Mac window pops up to paste it into.
      </p>
      <div className="panel connect-panel">
        <div className="row spread panel-head">
          <h3>Set up with Cortex Code</h3>
          <button onClick={async () => setCopied(await copyText(prompt))}>{copied ? 'Copied' : 'Copy prompt for Cortex Code'}</button>
        </div>
        <div className="code">{prompt}</div>
        {copied && <p className="muted small connect-note" role="status">Paste this into Cortex Code to set up your sender. You can enter the app now or come back later.</p>}
      </div>
      <div className="row connect-action">
        <button className="primary" onClick={onDone} disabled={busy}>{connected ? 'Enter Snowball' : 'Enter app and connect later'}</button>
      </div>
      <p className="muted small connect-note">Once connected, Cortex Code can walk you through a practice email to your own inbox before your first real campaign.</p>
    </>
  );
}
