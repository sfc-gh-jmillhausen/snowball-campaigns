---
name: snowball-campaigns-send
description: "Test and send a snowball-campaigns campaign: deliverability tests (built-in lint, mail-tester.com score, GlockApps inbox placement) on the exact copy, then a gated batch per step, exact-preview approval in safe-email-send, paced sending, and follow-ups in the same thread. Also handles unsubscribe requests. Use when someone wants to test, send, schedule or follow up on a campaign, or says someone asked to unsubscribe."
---

# Test and send

## Hard rules
- Never approve a batch without showing the user the preview and getting an explicit yes for that batch.
- Never send real campaign copy to real people as a "test". Tests go only to mail-tester, GlockApps seeds and the user.
- Never edit `tests.json`, the verification cache, the do-not-email list or sender state to get past a gate.
  If a gate blocks, fix the cause (copy, audience reload, verification) or stop.
- Limits are fixed: one campaign per person per 28 days, follow-ups up to the type's limit (Check-in and
  Event follow-up 1, Content share and Meeting request 2, others 3), weekdays 9 to 5.
  Daily cap: 300 emails/day by default; the user can change it in the app's Settings (1 to 1,000).
- An unsubscribe request is final: `snowball-campaigns unsubscribe <email>` the same day.

## Easiest path: the web app
In the Snowball web app the user does it themselves: the banner at the top of the campaign says
"Prepare the first email", then "Review & approve". The review page shows every recipient, the exact
emails and the follow-ups. Approving it also schedules the follow-ups, which then send on their own
(see section 3). Editing a follow-up after that puts it back to "needs approval". Point non-technical
users there. The CLI steps below are for people without the app.

## 1. Deliverability tests (per step, per version)
The copy check always runs before anything sends. mail-tester and GlockApps are optional spot checks,
required only when the profile's `required_tests` lists them (`snowball-campaigns doctor` shows it).
When required: every version that will be sent needs a mail-tester score >= 8/10, and each step one
GlockApps test with inbox rate >= 70%. Results are tied to the exact copy; any edit resets them.

For each version (`<key>` from `campaign.json` variants), step 1 first:
1. `snowball-campaigns test <id> --step 1 --variant <key> --kind mail-tester` writes a one-message test batch
   (ZeroBounce-checked). Then `safe-email-send prepare <batch>`, `preview`, show it, approve on the user's OK,
   `safe-email-send send-now --confirm SEND`.
2. Wait 2 to 5 minutes: `snowball-campaigns test-result <id> --step 1 --variant <key> --kind mail-tester`.
   Below 8: read the returned title, fix the copy (or SPF/DKIM issues, which need IT), retest.
3. Once per step, for the biggest version: same with `--kind glockapps` (sends to the seed list, uses
   one GlockApps credit and part of the daily cap). Results take 5 to 15 minutes.
Follow-ups render the same email for every version when only `default` follow-up copy exists, so one
test covers them all.

## 2. Send step 1
1. `snowball-campaigns batch <id> --step 1` re-checks history (sends since the audience load, replies, the
   28-day gap), ZeroBounce freshness and the test gate. It writes a batch of up to the daily cap; the
   rest wait for the next run. Audience older than 3 days must be reloaded (Salesforce opt-outs change).
2. `safe-email-send prepare <batch>` then `safe-email-send preview <BATCH_ID>`.
   Show: recipient count, a sample of recipients, each subject and one full email per version.
3. On explicit approval: `safe-email-send approve <BATCH_ID> --digest <DIGEST> --confirm APPROVE`.
   Approving sends it: the background worker sends weekdays 9 to 5. There's no on/off switch.
4. If the user wants it now and it's a weekday in business hours, `safe-email-send send-now --confirm SEND`.
5. `snowball-campaigns status <id>` to confirm. ACCEPTED means Gmail took it, not that it landed in the inbox.

## 3. Follow-ups
Web app: nothing to do. Approving the first email approved the follow-up copy. When each one is due,
the sender re-checks who's eligible (no reply, bounce, auto-reply or unsubscribe; gap passed;
address verified) and queues it. A follow-up the user edits waits until they approve the new copy;
"Stop follow-ups" on the campaign page cancels the rest. Never approve follow-up copy for the user.

CLI only: `snowball-campaigns status <id>` shows per follow-up how many are ready now and why others are held
(replied, bounced, auto-reply, not enough business days). When ready: test the follow-up copy (section 1
with `--step 2`), then `snowball-campaigns batch <id> --step 2` and the same prepare / preview / approve.
Never more follow-ups than the type allows.

## 4. Replies and unsubscribes
- `safe-email-send sync` then `snowball-campaigns replies <id>`. A reply holds that person in the sender
  until the user reads it and decides; follow up by hand.
- Someone says unsubscribe, stop, remove me, or not interested in these emails:
  `snowball-campaigns unsubscribe <email>` (do-not-email list + sender suppression).
- Auto-replies saying the person left: `snowball-campaigns unsubscribe <email> --reason "Left company"`.
- The email header's unsubscribe button (Gmail/Outlook) sends the user an email with subject
  "unsubscribe" that is not threaded, so the sender can't match it. Ask the user to check their inbox
  for subject:unsubscribe after each campaign and run `snowball-campaigns unsubscribe` for each sender.
- Meetings / registrations from a reply: `snowball-campaigns outcome <id> <email> meeting|registered|opportunity`.

## Stop and tell the user when
- `safe-email-send status` shows `stopped`, or a message is UNKNOWN (follow safe-email-send's docs; never resend).
- Bounces from one campaign go above 2% or anyone complains about spam: cancel what's queued
  (`safe-email-send cancel <BATCH_ID>`) and review.
- Gmail shows a sending limit warning.
