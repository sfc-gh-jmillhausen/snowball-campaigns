/**
 * Server-side memo for slow lookups whose data changes rarely (Salesforce books refresh daily).
 * Concurrent callers share one in-flight query; a failure isn't cached. Per server process.
 */
const store = new Map<string, { at: number; value: Promise<unknown> }>();

export function memo<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = load();
  store.set(key, { at: Date.now(), value });
  value.catch(() => { if (store.get(key)?.value === value) store.delete(key); });
  if (store.size > 2000) store.delete(store.keys().next().value!);
  return value;
}

/** Salesforce-derived lookups (books, contact counts): fresh enough for 15 minutes. */
export const SALESFORCE_TTL_MS = 15 * 60 * 1000;
