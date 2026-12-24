# Snowball Campaigns

Email campaigns for Snowflake sellers: a local app plus Cortex Code chat. You say what you want to send
("invite my accounts' data leaders to the Holidata event"), and it:

1. suggests campaigns for your book (upcoming events, new features)
2. builds the audience from Snowhouse (`MARKETING.CORE.DIM_PERSON_LATEST`: Salesforce contacts and
   leads, customers and churned/inactive/suspect accounts) and shows who was left out and why
3. checks every address with ZeroBounce
4. drafts persona versions in your voice (leader/IC, technical/business) plus up to 3 follow-ups
5. tests the exact email: built-in spam/copy lint, mail-tester.com score, GlockApps inbox placement
6. sends from your own Gmail, paced, after you approve the exact preview
7. tracks replies, bounces and unsubscribes, and reports results (replies, meetings, opps at touched accounts)

Two ways to use it:

- **Hosted app (Snowhouse).** Sign in with your Snowflake login and you only see your own accounts
  and campaigns. State lives in Snowhouse tables protected by a row access policy (each person reads
  only their own rows). A background sender on your Mac (`snowball-campaigns sender install`) builds
  audiences with your own login, runs the guardrails, and sends from your Gmail after you say yes to the
  exact preview in Cortex Code (`snowball-campaigns prepare` / `approve`; the app has no approve button).
  Your Gmail password and keys never leave your Mac. Code: `web/` (Next.js app), `sql/`
  (tables, sender procedures, row access policy), `src/snowball_campaigns/agent.py` (the sender).
- **Local app.** `snowball-campaigns app` runs the same thing entirely on your laptop; Cortex Code
  is where you chat, draft and run Snowhouse queries.

## Rules built in (can be made stricter, never looser)

| Rule | Limit |
| --- | --- |
| New campaigns per person | 1 every 28 days (minimum 21) |
| Follow-ups per campaign | 3 max, at least 3 business days apart, same thread, stop on reply/bounce/auto-reply |
| Emails per mailbox | 300 per 24h by default (adjustable up to 1,000), weekdays 9 to 5 |
| People per account per campaign | 25 (leaders first) |
| Always blocked | Salesforce opt-outs, deleted records, active/bounced Outreach sequences, unsubscribes, bounces, anyone who ever replied, anyone you're already talking to (a meeting or opportunity logged, or Met virtually / Met in person / Close / champion), personal/disposable addresses, Snowflake employees |
| Before any send | Verified recipient address and lint pass on the current copy; mail-tester and GlockApps are optional spot checks |

Emails read as personal notes: no unsubscribe line or postal address in the body. Each carries a `List-Unsubscribe` header, and anyone who replies asking to stop goes on the do-not-email list.

## Install

Needs macOS, [uv](https://docs.astral.sh/uv/), Cortex Code connected to Snowhouse, a Gmail app
password (if your Workspace allows it), and ZeroBounce, mail-tester.com and GlockApps accounts.

```sh
git clone --filter=blob:none --no-checkout https://github.com/sfc-gh-jmillhausen/snowball-campaigns.git ~/.snowball-campaigns
git -C ~/.snowball-campaigns sparse-checkout set --no-cone '/*' '!/web/' '!/sql/'   # the kit only
git -C ~/.snowball-campaigns checkout main
sh ~/.snowball-campaigns/scripts/install.sh   # uv if missing, both tools, and the skills in Cortex Code
```

A Mac that sends gets only the kit: `web/` and `sql/` (the app's code, which runs in Snowflake) are
left out, and `install.sh` trims a full clone the same way. The kit lives in the hidden
`~/.snowball-campaigns`, so it never collides with a full clone of this repo for working on the app
(for example `~/snowball-campaigns`). Don't run `install.sh` in a full clone.

Then ask Cortex Code: **"set up snowball-campaigns"**. (Most people never do this by hand: the
Snowball app's "Connect your Gmail" prompt has Cortex Code run it.)

Updates are automatic: once a day the background sender pulls `main`, reinstalls if a dependency
changed, and restarts on the new code (going back if it won't start). A copy with local edits, local
commits or another branch checked out is left alone; Admin in the app shows it as "Not updating".

## Open the app

```sh
snowball-campaigns app
```

Opens your browser on a private local page (only your laptop can reach it; the link carries a
one-time session key, so keep the terminal window open and reopen from its link if needed).

| Screen | What you do there |
| --- | --- |
| Campaigns | See every campaign with its pipeline funnel, sends today vs your cap, start a new one |
| People | Every account in your book; per account a directory (LinkedIn Connected/Pending, who you emailed and who replied) |
| Overview | Theme, call to action, links, event, audience settings (books, customers/prospects, leads, seniority, side) |
| Board | Pipeline board: In queue, Emailed, Followed up, Replied, Meeting set, Opportunity. Fills in from the sender; drag to move, edit stages |
| Audience | Load the Snowhouse result, see who's in, who was left out and why, verify with ZeroBounce |
| Emails | Edit each version and follow-up, see the exact email per person type, live lint |
| Tests | Run mail-tester and GlockApps on the exact copy; the gate shows what's still missing |
| Send | Build the batch, review every recipient and the exact emails, approve, send now or 9 to 5 |
| Replies | Replies, auto-replies and bounces; unsubscribe, log meetings, registrations, opportunities |
| Results | Totals, reply rate, opportunities at accounts you emailed, the shareable report |
| Setup | What's left to configure, with the exact command for each fix |

Buttons marked "Copy prompt for Cortex Code" hand the chat part (drafting, Snowhouse queries) to Cortex Code.

## Use from chat

Ask in Cortex Code:
- "What campaign should I send this month?" (snowball-campaigns-ideas)
- "Build an invite for the Dec 9 LA Holidata to my data leaders" (snowball-campaigns-build)
- "Test and send it" / "send the first follow-up" (snowball-campaigns-send)
- "How did my campaigns do?" (snowball-campaigns-results)
- "Who do I know at Acme?" / "mark Dana as connected on LinkedIn" / "move these three to Meeting set" (snowball-campaigns-people)
- "Import my October bootcamp emails so I can send a follow-up" (snowball-campaigns-build)

Campaigns sent before the kit (through the same sender) can be imported: `snowball-campaigns import`
maps their sends onto a kit campaign, locks the steps already sent, and lets you add follow-ups in
the same threads. Results, replies and the 28-day gap all count them.

## Where your data lives

- `~/.config/snowball-campaigns/`: profile, signature, sender settings
- `~/.config/snowball-campaigns/account-context-roots.json` and `account-context-index.json`:
  optional, per-Mac account research paths and file metadata (no file contents). Setup asks each person
  which local folders they want indexed; research refreshes the index on demand.
- `~/.local/share/snowball-campaigns/`: campaigns, audiences, readouts, verification cache, do-not-email list
  and a private, dated `account-evidence.json` for account-aware campaign pilots. Evidence is never
  published to the app. The kit requires it to be current when selecting an audience and again
  before queueing account-specific copy; the Gmail worker does not reread these files after approval.
- `~/.local/share/safe-email-send/`: the sender's queue and history
- Keychain: Gmail app password, ZeroBounce and GlockApps keys

These hold customer names and emails. Never commit them, paste them into Slack, or share the folder.

## Layout

- `src/snowball_campaigns/`: audience, guardrails, ZeroBounce, copy lint, follow-up rules, deliverability
  tests, batch building, readout and results pages; `service.py` holds every action, used by both the
  CLI (`cli.py`) and the app (`app/server.py`, stdlib HTTP server bound to 127.0.0.1 with a session token,
  plus `app/static/`, plain JS, no build step)
- `skills/`: the Cortex Code skills (setup, ideas, build, feature/event research, send, results, people, and reset, which wipes a
  Mac for an onboarding test: `snowball-campaigns reset` lists what goes, `--confirm RESET` removes it)
- `vendor/safe-email-send/`: the approval-gated Gmail sender (SMTP + read-only IMAP reply watch)
- `tests/`: `uv run pytest` (offline; includes a scan that fails if personal or customer data lands in the repo)

## Not included (yet)

- Google Postmaster Tools: needs DNS access to snowflake.com (IT).
- A shared send log across teammates: each person only sees their own sends, so two people covering
  the same account can both email someone. Coordinate on shared accounts.
- Opens/clicks tracking.
