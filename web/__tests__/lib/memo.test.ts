import { describe, expect, it, vi } from 'vitest';
import { memo } from '@/lib/memo';

describe('memo', () => {
  it('shares one load between concurrent callers and reuses it until it expires', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => 'books');
    const [a, b] = await Promise.all([memo('k1', 1000, load), memo('k1', 1000, load)]);
    expect([a, b]).toEqual(['books', 'books']);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1001);
    await memo('k1', 1000, load);
    expect(load).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('does not keep a failure', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce('ok');
    await expect(memo('k2', 60_000, load)).rejects.toThrow('down');
    await Promise.resolve();
    expect(await memo('k2', 60_000, load)).toBe('ok');
  });
});

describe('withSalesforceContacts', () => {
  it('falls back without the Salesforce contact table and stops retrying it for a while', async () => {
    const { withSalesforceContacts } = await import('@/lib/salesforce-contacts');
    const calls: boolean[] = [];
    const query = async (sf: boolean) => {
      calls.push(sf);
      if (sf) throw new Error('Snowflake query did not succeed (error 002003)', { cause: new Error('Snowflake query did not succeed', { cause: new Error("SQL compilation error: Object 'FIVETRAN.SALESFORCE.CONTACT' does not exist or not authorized.") }) });
      return 'ok';
    };
    expect(await withSalesforceContacts(query)).toBe('ok');
    expect(await withSalesforceContacts(query)).toBe('ok');
    expect(calls).toEqual([true, false, false]);
  });
});
