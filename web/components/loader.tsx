'use client';

import { useEffect, useState } from 'react';

/**
 * Pulse loader: a Snowflake-blue dot with a soft ring breathing out behind it. Pass several messages for
 * long waits and they advance every few seconds (the last one stays), so a slow query still reads as progress.
 */
export function Loader({ messages = ['Loading'], full = false }: { messages?: string[]; full?: boolean }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (messages.length < 2) return;
    const t = setInterval(() => setI((n) => Math.min(n + 1, messages.length - 1)), 2600);
    return () => clearInterval(t);
  }, [messages.length]);
  return (
    <div className={`loader ${full ? 'full' : ''}`} role="status" aria-live="polite">
      <span className="pulse" aria-hidden="true"><i /><i /><img src="/icon.png" alt="" /></span>
      <span className="loader-text" key={i}>{messages[i]}</span>
    </div>
  );
}
