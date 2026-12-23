# Snowball Campaigns: results, testing, and why it's safe

Snowball Campaigns lets SEs and AEs send their own top-of-funnel email (event invites, product
updates, campaigns) to their own book. You work in an app hosted in Snowhouse, and mail goes out
from your own snowflake.com Gmail through a small sender on your Mac. Here's what I've sent with it, how we tested where the mail lands, and the
guardrails that keep it safe.

## What I've sent so far (Oct 21 to Dec 2)

| Campaign | Emails | People | Replies | Bounces |
| --- | --- | --- | --- | --- |
| AI Bootcamp (invite + 1 follow-up) | 1,591 | 835 | 17 | 50 |
| AI adoption plays | 455 | 455 | 13 | 2 |
| LA Holidata (invite + 1 follow-up) | 296 | 182 | 7 | 1 |
| **Total** | **2,342** | **1,301** | **34 (2.6%)** | **53 (4.1%)** |

- Replies are human replies. Auto-replies (out of office) are counted separately and not included.
- 50 of the 53 bounces came from the first campaign, before every address was checked with
  ZeroBounce. Since that check became mandatory: **3 bounces across 637 people (0.5%)**.
- Opens aren't tracked, on purpose (no tracking pixels).

## How we tested where the mail lands (Dec 7)

After 2,342 emails sent from my own Gmail, I ran two independent deliverability tests on the real
LA Holidata invite, exactly as it went out with only the first name changed. Result: we're good.

- **GlockApps** sends the email to 39 seeded test inboxes (Gmail, Outlook, Office 365, Google
  Workspace and others) and reports whether each copy landed in the inbox, Promotions or spam.
- **mail-tester** scores the email out of 10 on authentication (SPF, DKIM, DMARC), spam-filter
  rules, link and image quality, and blocklists.

**GlockApps (inbox placement across 39 test inboxes): 97.4% inbox, 0% spam**
- Gmail: every copy landed in Primary, not Promotions
- Google Workspace, Outlook, Office 365: inbox
- Google, Microsoft and Proofpoint spam filters: passed
- Barracuda: didn't arrive. Barracuda lists Gmail's shared sending servers, which affects every
  Gmail sender and isn't something we can fix.

**mail-tester: 9/10 ("Perfect, you can send")**
- SPF, DKIM and DMARC all pass and are aligned to snowflake.com (snowflake.com enforces DMARC `p=reject`)
- No broken links, no short links, every image has alt text
- The only deductions: the email is short next to the signature image (fix: two or three more
  sentences) and the same Barracuda listing

## How it works

1. **Ask Cortex Code.** "Build an invite for the Dec 9 Holidata to my data leaders." It drafts the
   copy in your voice, with a version for each kind of person (leader or IC, technical or business).
2. **Audience from Snowhouse.** It pulls your book from `MARKETING.CORE.DIM_PERSON_LATEST` with your
   own login and shows who's in, who's left out, and why.
3. **ZeroBounce.** Every address is verified. Invalid or risky addresses are dropped.
4. **Approve in Cortex Code.** When you ask it to send, Cortex Code shows who gets it and the exact
   emails. Nothing sends until you say yes to that exact preview. The app shows status and can cancel.
5. **Send.** From your own Gmail, weekdays 9 to 5, paced. Replies are watched (read-only), and anyone
   who replies gets no more follow-ups.
6. **Follow up and report.** Follow-ups go in the same thread, only to people who haven't replied.
   The pipeline board and results page show emailed, followed up, replied, meetings and opportunities.

Also included: a Relationships view of everyone in your book, with LinkedIn status (set by hand, nothing
is scraped), and a pipeline board for each campaign.

## Why it's safe

**Who can be emailed**
- Only accounts in your own book, from Salesforce data in Snowhouse
- Never anyone with a Salesforce email opt-out, a bounce in Outreach, or in an active Outreach sequence
- Never Snowflake employees, personal or disposable addresses, or shared mailboxes (info@, admin@...)
- Never anyone on your do-not-email list; an unsubscribe request adds them permanently
- Never anyone who has replied to one of your emails, or who you're already talking to (a meeting or
  opportunity logged, or someone you marked Met virtually, Met in person or Close / champion): they get a
  personal note from you, not a campaign

**How often** (these can be made stricter, never looser)

| Rule | Limit |
| --- | --- |
| New campaigns to the same person | 1 every 28 days (minimum 21) |
| Follow-ups per campaign | Max 3, at least 3 business days apart |
| Emails per day | 300 by default, up to 1,000, weekdays 9 to 5 (Google Workspace's own cap is 2,000 a day) |
| People per account per campaign | 25 |

**How it sends**
- Your own Gmail, so SPF, DKIM and DMARC pass as you
- Nothing sends without you approving the exact batch you previewed; changing anything means a new
  approval
- ZeroBounce is enforced in the sender itself, not just the app. Only the mail-tester test inbox is
  exempt.
- No unsubscribe footer (they read as personal emails); a reply asking to stop is honored permanently
- No tracking pixels, no link tracking, no attachments

**Your data stays yours**
- You sign in to the app with your Snowflake login and only see your own accounts and campaigns
  (AEs get the accounts they own, SEs the accounts they're assigned to).
- Campaigns and send history are stored in Snowhouse behind a row access policy: each person can only
  read their own rows, even with a direct query.
- Sending happens on your Mac. Your Gmail app password and API keys live in your macOS Keychain and
  never reach Snowflake, files or chat.
- The repo contains no customer data, and a test fails if any gets added.

## Getting started

Open the app and sign in with Snowflake. A short welcome confirms your accounts and explains how it
works, then gives you a prompt to paste into Cortex Code. That prompt installs the sender from the
repo (github.com/sfc-gh-jmillhausen/snowball-campaigns; you need access to it) and walks you through
your Gmail app password and ZeroBounce key. GlockApps and mail-tester are optional spot checks.

Known limits today:
- Opens aren't tracked
