'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';

export function QueryProvider({ children }: { children: React.ReactNode }) {
  // Every query costs Snowhouse round trips, so don't refetch on each page change or window focus:
  // data is fresh for 30 s. Live views poll with refetchInterval, and saves invalidate what they change.
  // A 4xx (not found, not allowed) won't change on retry, so show it right away; others get two retries.
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: {
    staleTime: 30_000,
    retry: (n, e) => { const s = (e as { status?: number }).status ?? 0; return !(s >= 400 && s < 500) && n < 2; },
  } } }));
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
