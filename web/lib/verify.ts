/** The sender's own address check (SC_VERIFY), in words. Same rule it applies before sending:
 * valid or catch-all within 90 days goes out; anything else is checked again or held. */
export function emailCheck(status: string | null | undefined, ageDays: number | null): string {
  if (!status || ageDays === null || ageDays > 90) return 'Checked before sending';
  if (status === 'valid') return 'Verified';
  if (status === 'catch-all') return 'Risky (catch-all)';
  if (status === 'unknown') return 'Checked before sending';
  return 'Won\u2019t send';
}
