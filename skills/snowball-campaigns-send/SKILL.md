---
name: snowball-campaigns-send
description: "Test and send a snowball-campaigns campaign: in web app mode Cortex Code prepares the send, shows the user the preview in chat and approves only on their explicit yes (the app has no approve button); deliverability tests (built-in lint, mail-tester.com score, GlockApps inbox placement) on the exact copy; paced sending; follow-ups in the same thread. Also handles unsubscribe requests. Use when someone wants to test, send, schedule, approve or follow up on a campaign, or says someone asked to unsubscribe."
---

# Test and send

## Hard rules
- Never approve a batch without showing the user the preview and getting an explicit yes for that batch.
  "Looks good", "ok" or silence about an earlier preview don't count; a yes to this preview does.
- Never show digests, batch ids or commands to the user; they are for you.
- Never send real campaign copy to real people as a "test". Tests go only to mail-tester, GlockApps seeds and the user.
- Never edit `tests.json`, the verification cache, the do-not-email list or sender state to get past a gate.
  If a gate blocks, fix the cause (copy, audience reload, verification) or stop.
- Limits are fixed: one campaign per person per 28 days, follow-ups up to the type's limit (Check-in and
  Event follow-up 1, Content share and Meeting request 2, others 3), weekdays 9 to 5.
  Daily cap: 300 emails/day by default; the user can change it in the app's Settings (1 to 1,000).
- An unsubscribe request is final: `snowball-campaigns unsubscribe <email>` the same day.

## Web app mode: send from chat (the usual path)
The app has no prepare or approve buttons: sending is always a yes in this chat. The app only shows
status, and keeps Cancel batch and Stop follow-ups for emergencies.
1. `snowball-campaigns prepare <id>` (`--step N` for a follow-up wave). It takes the app's copy of the
   campaign, checks every address (the team's key; an address is paid for once per 90 days), re-checks
   everyone (sends since the audience was built, replies, the 28-day gap, copy checks) and builds up to
   the daily limit. It sends and approves nothing.
   If it says this Mac's copy differs from the app's, ask which one is right, then publish or pull.
   If it says the audience needs building, `snowball-campaigns audience <id>` first.
2. Show the preview, in plain words, in this order:
   - how many emails and accounts; who's held back and why (`held_by_reason`), and addresses dropped by
     the check (`address_check`); how many wait for the next day (`left_for_next_wave`)
   - a few recipients from `sample` (name, account)
   - each version from `versions`: who gets it, the subject and the email as they'll read it
   - each follow-up from `followups`: when it goes (business days after the previous email) and its text
   - `every_recipient`, as a link to the campaign's Details in the app, for the full list
   - until when the preview is good (`good_until`)
3. Ask the `ask` question ("Send 812 emails and schedule 2 follow-ups?"). One yes covers the first email
   and its follow-ups. Anything else (a question, a change, a no) means don't approve.
4. Only after an explicit yes to that preview:
   `snowball-campaigns approve <id> --batch <batch_id> --digest <digest> --confirm APPROVE`.
   It queues the emails in the user's Gmail sender, records them in the app as approved by them, and
   schedules the follow-ups. If it refuses (the preview is old, someone or a follow-up changed), prepare
   again and show the new preview; never retry with other values.
5. Tell them it's queued: emails go out weekdays 9 to 5 while their Mac is on, up to their daily limit.
   If people were left for the next day, offer to prepare the next group then.

Follow-ups edited after approval, or never scheduled: `snowball-campaigns followups <id>` shows the copy
waiting. Show each follow-up's text and when it goes, ask "Schedule these follow-ups with this copy?",
and only on a yes run `snowball-campaigns approve-followups <id> --digest <digest> --confirm APPROVE`.
To stop them from chat: `snowball-campaigns stop-followups <id>`. To cancel a group that hasn't gone
out: `snowball-campaigns cancel <batch_id>` (or Cancel batch in the app).

The CLI steps below are for people without the app.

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
Web app: nothing to do. The yes to the first email approved the follow-up copy. When each one is due,
the sender re-checks who's eligible (no reply, bounce, auto-reply or unsubscribe; gap passed;
address verified) and queues it. A follow-up edited later waits for a new yes in chat (see web app mode);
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
  (`snowball-campaigns cancel <batch_id>` in web app mode, `safe-email-send cancel <BATCH_ID>` without it) and review.
- Gmail shows a sending limit warning.
