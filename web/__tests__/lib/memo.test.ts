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
