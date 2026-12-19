import { beforeEach, describe, expect, it, vi } from 'vitest';

const q = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({
  q, STATE: 'DB.SCHEMA',
  json: (v: unknown, fallback: unknown) => (v == null ? fallback : typeof v === 'string' ? JSON.parse(v) : v),
}));
vi.mock('@/lib/api', () => ({
  route: (handler: Function) => handler,
  body: async (req: Request) => req.json(),
  UserError: class UserError extends Error {
    constructor(message: string, public status = 400) { super(message); }
  },
}));

describe('admin', () => {
  beforeEach(() => { vi.resetModules(); q.mockReset(); q.mockResolvedValue([]); });

  it('says why a Mac is not updating itself, and stays quiet when it is fine', async () => {
    const { notUpdating } = await import('@/lib/admin');
    expect(notUpdating({})).toBeNull();
    expect(notUpdating({ current: 'abc1234' })).toBeNull();
    expect(notUpdating({ updated: 'aaa..bbb' })).toBeNull();
    expect(notUpdating({ skipped: "couldn't reach GitHub" })).toBeNull();
    expect(notUpdating({ skipped: 'local changes' })).toMatch(/local edits/);
    expect(notUpdating({ skipped: 'local commits' })).toMatch(/local commits/);
    expect(notUpdating({ skipped: 'not on main' })).toMatch(/Not on the main branch/);
    expect(notUpdating({ rolled_back: "bbb didn't start; staying on aaa" })).toMatch(/kept the old version/);
  });

  it('only lets the emails in SC_ADMINS in', async () => {
    vi.stubEnv('SC_ADMINS', ' Admin@Example.com, other@example.com ');
    const { isAdmin } = await import('@/lib/admin');
    expect(isAdmin('admin@example.com')).toBe(true);
    expect(isAdmin('someone@example.com')).toBe(false);
    const { GET } = await import('@/app/api/admin/route');
    const get = GET as unknown as (ctx: { me: { email: string } }) => Promise<unknown>;
    await expect(get({ me: { email: 'someone@example.com' } })).rejects.toMatchObject({ status: 403 });
    expect(q).not.toHaveBeenCalled();
  });

  it('resets onboarding without deleting, and start fresh deletes only the profile', async () => {
    vi.stubEnv('SC_ADMINS', 'admin@example.com');
    const { POST } = await import('@/app/api/admin/route');
    const post = POST as unknown as (ctx: { me: { email: string }; req: Request }) => Promise<unknown>;
    const req = (b: unknown) => new Request('https://example.com/api/admin', { method: 'POST', body: JSON.stringify(b) });
    await post({ me: { email: 'admin@example.com' }, req: req({ email: 'pat@example.com', how: 'onboarding' }) });
    expect(q.mock.calls[0][0]).toMatch(/^UPDATE DB\.SCHEMA\.SC_PROFILE SET ONBOARDED_AT = NULL/);
    await post({ me: { email: 'admin@example.com' }, req: req({ email: 'pat@example.com', how: 'fresh' }) });
    const del = q.mock.calls.find((c) => String(c[0]).startsWith('DELETE'))!;
    expect(del[0]).toBe('DELETE FROM DB.SCHEMA.SC_PROFILE WHERE OWNER_EMAIL = ?');
    expect(del[1]).toEqual(['pat@example.com']);
    await expect(post({ me: { email: 'admin@example.com' }, req: req({ email: 'pat@example.com', how: 'everything' }) })).rejects.toThrow('Pick a reset');
  });
});
