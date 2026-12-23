/** A campaign's status, from what actually happened, never stored: Draft until you approve the first
 *  email in Cortex Code, Sending while approved emails wait to go out, Sent once they've all gone. */
export type CampaignStatus = 'draft' | 'sending' | 'sent';

export const STATUS: Record<CampaignStatus, { label: string; pill: string; title: string }> = {
  draft: { label: 'Draft', pill: 'pill', title: 'Nothing sent or scheduled. Ask Cortex Code to send it when you’re ready.' },
  sending: { label: 'Sending', pill: 'pill warn', title: 'Approved emails are going out from your Gmail.' },
  sent: { label: 'Sent', pill: 'pill ok', title: 'Everything you approved has gone out.' },
};

/** Batches approved in Cortex Code that your Mac hasn't handed to Gmail yet. */
export const APPROVED_BATCH = ['APPROVED', 'CLAIMED'];

/** stats are all-time (campaignStats with no `since`): a date range must never turn a sent campaign back into a draft. */
export function campaignStatus(stats: { emailed: number; queued: number }, approvedBatch = false): CampaignStatus {
  if (approvedBatch || stats.queued > 0) return 'sending';
  return stats.emailed > 0 ? 'sent' : 'draft';
}
