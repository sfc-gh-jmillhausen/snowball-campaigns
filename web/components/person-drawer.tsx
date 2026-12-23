'use client';

import {
  EmailHistory, Highlights, LastContactedEditor, LinkedInEditor, Notes, PersonHead, RelationshipEditor,
  useContacts, type Contact, type Edit,
} from '@/components/contact';
import { Loader } from '@/components/loader';
import { ErrorNote } from '@/components/shell';
import { api } from '@/lib/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';

/** Everything about one person, editable. Saves to your Snowball notes; nothing goes to Salesforce.
 *  Drag the left edge to resize; the width is remembered on this browser. The same drawer opens from
 *  Relationships and from a campaign's board. */
export function PersonDrawer({ c, onClose, onEdit }: { c: Contact; onClose: () => void; onEdit: (b: Omit<Edit, 'email'>) => void }) {
  return (
    <DrawerFrame label={c.name} onClose={onClose} head={<PersonHead c={c} full />}>
      <Highlights c={c} calls={null} compact />
      <Notes key={c.email} c={c} onEdit={onEdit} />
      <RelationshipEditor c={c} onEdit={onEdit} />
      <LinkedInEditor c={c} onEdit={onEdit} />
      <LastContactedEditor c={c} onEdit={onEdit} />
      <EmailHistory c={c} />
    </DrawerFrame>
  );
}

/** The drawer for someone you only know by email (a card on a campaign board). Uses Relationships'
 *  list when it's already loaded, and fetches just this person otherwise, so it opens quickly. */
export function PersonDrawerByEmail({ email, name, onClose }: { email: string; name: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { data, edit } = useContacts();
  const listed = data?.contacts.find((x) => x.email === email) ?? null;
  const one = useQuery({
    queryKey: ['contact-one', email], enabled: !listed,
    queryFn: () => api<{ contacts: Contact[] }>(`/api/contacts?email=${encodeURIComponent(email)}`),
  });
  const c = listed ?? one.data?.contacts[0] ?? null;
  const onEdit = (b: Omit<Edit, 'email'>) =>
    edit.mutate({ email, ...b }, { onSettled: () => qc.invalidateQueries({ queryKey: ['contact-one', email] }) });
  if (c) return <PersonDrawer c={c} onClose={onClose} onEdit={onEdit} />;
  return (
    <DrawerFrame label={name} onClose={onClose} head={<h2>{name}</h2>}>
      {one.error ? <ErrorNote error={one.error} />
        : one.isFetched ? <p className="muted">{name} isn&apos;t in your book anymore, so there&apos;s nothing more to show.</p>
          : <Loader messages={[`Loading ${name}`]} />}
    </DrawerFrame>
  );
}

function DrawerFrame({ label, head, onClose, children }: { label: string; head: ReactNode; onClose: () => void; children: ReactNode }) {
  const [width, setWidth] = useState(460);
  useEffect(() => { const w = Number(localStorage.getItem('sc-drawer-width')); if (w >= 360 && w <= 1000) setWidth(w); }, []);
  useEffect(() => { const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc); }, [onClose]);
  const resize = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => setWidth(Math.round(Math.min(Math.max(window.innerWidth - ev.clientX, 360), Math.min(1000, window.innerWidth - 40))));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      setWidth((w) => { localStorage.setItem('sc-drawer-width', String(w)); return w; });
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer" aria-label={label} style={{ width }}>
        <div className="drawer-handle" role="separator" aria-orientation="vertical" aria-label="Resize panel" title="Drag to resize" onPointerDown={resize} />
        <header className="drawer-head">
          {head}
          <button className="icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)">×</button>
        </header>
        {children}
      </aside>
    </>
  );
}
