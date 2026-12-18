import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  q: vi.fn(),
  detectOwners: vi.fn(),
  previewAccounts: vi.fn(),
  actualPreview: undefined as undefined | ((email: string, owner: string, how?: never) => Promise<unknown>),
}));

vi.mock('@/lib/db', () => ({ q: mocks.q }));
vi.mock('@/lib/accounts', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/accounts')>();
  mocks.actualPreview = original.previewAccounts;
  return { ...original, detectOwners: mocks.detectOwners, previewAccounts: mocks.previewAccounts };
});
vi.mock('@/lib/api', () => ({
  route: (handler: Function) => handler,
  UserError: class UserError extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));

import { GET } from '@/app/api/me/accounts/route';

describe('welcome account preview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.detectOwners.mockResolvedValue({ owners: [{ name: 'Avery Owner', how: 'yours' }, { name: 'Team Owner', how: 'team' }] });
  });

  it('filters the account query by the signed-in email and requested owner', async () => {
    mocks.q.mockResolvedValue([{ ID: '001ABC', NAME: 'Example Co', CONTACTS: 12 }]);
    const result = await mocks.actualPreview!('alex.seller@snowflake.com', 'Avery Owner');
    expect(result).toEqual([{ id: '001ABC', name: 'Example Co', contacts: 12 }]);
    expect(mocks.q).toHaveBeenCalledWith(expect.stringContaining('LIMIT 101'), [
      'alex.seller@snowflake.com', 'Avery Owner', 'alex.seller@snowflake.com', 'Avery Owner',
    ]);
  });

  it('blocks a book the signed-in user does not own or lead', async () => {
    const handle = GET as unknown as (ctx: { me: { email: string }; req: Request }) => Promise<{
      accounts: unknown[]; has_more: boolean;
    }>;
    await expect(handle({
      me: { email: 'alex.seller@snowflake.com' },
      req: new Request('https://example.com/api/me/accounts?owner=Another%20Owner'),
    })).rejects.toMatchObject({ status: 403 });
    expect(mocks.previewAccounts).not.toHaveBeenCalled();
  });

  it('returns at most 100 account names with an overflow indicator', async () => {
    mocks.previewAccounts.mockResolvedValue(Array.from({ length: 101 }, (_, index) => ({
      id: `account-${index}`, name: `Example ${index}`, contacts: 1,
    })));
    const handle = GET as unknown as (ctx: { me: { email: string }; req: Request }) => Promise<{
      accounts: unknown[]; has_more: boolean;
    }>;
    const result = await handle({
      me: { email: 'alex.seller@snowflake.com' },
      req: new Request('https://example.com/api/me/accounts?owner=Avery%20Owner'),
    });
    expect(result.accounts).toHaveLength(100);
    expect(result.has_more).toBe(true);
    expect(mocks.previewAccounts).toHaveBeenCalledWith('alex.seller@snowflake.com', 'Avery Owner', 'yours');
  });

  it('previews all of an AE\'s accounts for a book you have through your team', async () => {
    mocks.q.mockResolvedValue([]);
    await mocks.actualPreview!('alex.seller@snowflake.com', 'Team Owner', 'team' as never);
    const [sql, binds] = mocks.q.mock.calls[0];
    expect(sql).not.toContain('REP_EMAIL');
    expect(binds).toEqual(['alex.seller@snowflake.com', 'Team Owner', 'Team Owner']);
  });
});