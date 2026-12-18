'use client';

import { Loader } from '@/components/loader';
import { api } from '@/lib/client';
import { useQuery } from '@tanstack/react-query';
import { Lightbulb, Megaphone, Settings, ShieldCheck, Users, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { finishedTestRun } from '@/lib/onboarding-test';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';

type Me = { me: { email: string; name: string }; admin?: boolean; profile: { role: string | null; test_onboarding?: boolean; onboarded_at?: string | null } | null };

const NAV: { href: string; label: string; Icon: LucideIcon; match: (p: string) => boolean }[] = [
  { href: '/', label: 'Campaigns', Icon: Megaphone, match: (p) => p === '/' || p.startsWith('/campaigns') || p.startsWith('/batches') },
  { href: '/ideas', label: 'Ideas', Icon: Lightbulb, match: (p) => p.startsWith('/ideas') },
  { href: '/contacts', label: 'Relationships', Icon: Users, match: (p) => p.startsWith('/contacts') },
];

const ROLE: Record<string, string> = { SE: 'Sales Engineer', AE: 'Account Executive', BOTH: 'AE and SE' };

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

/**
 * Page frame: top bar with the brand, and the old Snowball left rail. The rail is an
 * icon strip that slides open on hover and closes 150ms after the mouse leaves; you, your role and
 * Settings (where setup lives) sit at the bottom.
 */
export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expand = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; setOpen(true); };
  const collapse = () => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(false), 150); };

  // The light profile: enough to route. Its key sits under 'me-full', so refreshing that refreshes this.
  const meQ = useQuery({ queryKey: ['me-full', 'lite'], queryFn: () => api<Me>('/api/me?lite') });
  const me = meQ.data;
  const name = me?.me.name ?? '';
  const role = me?.profile?.role ? ROLE[me.profile.role] ?? me.profile.role : '';
  const settingsOn = path.startsWith('/settings');
  const router = useRouter();
  // New users, and test mode on every page load, go to the welcome flow until it's finished. An AE
  // opening a book-request link doesn't need to set up Snowball first.
  const needsWelcome = !!me && !path.startsWith('/requests')
    && (!me.profile?.onboarded_at || (!!me.profile?.test_onboarding && !finishedTestRun()));
  useEffect(() => { if (needsWelcome) router.replace('/welcome'); }, [needsWelcome, router]);

  if (!me || needsWelcome) return <Loader full />;
  return (
    <>
      <header className="top">
        <Link className="brand" href="/"><img src="/icon.png" alt="" /><span>Snowball <b>Campaigns</b></span></Link>
      </header>
      <div className="frame-body">
        <aside className={`rail ${open ? 'open' : ''}`} onMouseEnter={expand} onMouseLeave={collapse} aria-label="Main">
          <div className="rail-nav">
            {[...NAV, ...(me?.admin ? [{ href: '/admin', label: 'Admin', Icon: ShieldCheck, match: (p: string) => p.startsWith('/admin') }] : [])].map(({ href, label, Icon, match }) => {
              const on = match(path);
              return (
                <Link key={href} href={href} title={label} aria-current={on ? 'page' : undefined} className={`rail-link ${on ? 'active' : ''}`}>
                  <Icon aria-hidden="true" /><span className="rail-label">{label}</span>
                </Link>
              );
            })}
          </div>
          <Link href="/settings" title="Settings" aria-current={settingsOn ? 'page' : undefined} className={`rail-me ${settingsOn ? 'active' : ''}`}>
            <span className="avatar" aria-hidden="true">{initials(name)}</span>
            <span className="rail-label rail-who">
              <b className="ellip">{name || 'You'}</b>
              <span className="small muted ellip">{role || me?.me.email || ''}</span>
            </span>
            <Settings className="rail-label rail-gear" aria-label="Settings" />
          </Link>
        </aside>
        <main>{children}</main>
      </div>
    </>
  );
}

/** Status pill (the original .pill). */
export function Stamp({ tone, children, className }: { tone: 'ok' | 'warn' | 'bad' | 'ink' | 'red'; children: React.ReactNode; className?: string }) {
  const kind = { ok: 'ok', warn: 'warn', bad: 'bad', ink: '', red: 'info' }[tone];
  return <span className={`pill ${kind} ${className ?? ''}`}>{children}</span>;
}

export function Stat({ value, label }: { value: React.ReactNode; label: string }) {
  return <div className="stat"><b>{value}</b><span>{label}</span></div>;
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div role="alert" className="panel"><span className="pill bad">Error</span> {error instanceof Error ? error.message : String(error)}</div>
  );
}
