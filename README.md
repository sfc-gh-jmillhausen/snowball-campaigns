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

Everything runs on your laptop with your own Snowhouse login, Gmail and keys. No hosted app, no shared
server, no new access. The app (`snowball-campaigns app`) is where you see and approve things;
Cortex Code is where you chat, draft and run Snowhouse queries.

## Rules built in (can be made stricter, never looser)

| Rule | Limit |
| --- | --- |
| New campaigns per person | 1 every 28 days (minimum 21) |
| Follow-ups per campaign | 3 max, at least 3 business days apart, same thread, stop on reply/bounce/auto-reply |
| Emails per mailbox | 300 per 24h, weekdays 9 to 5 |
| People per account per campaign | 25 (leaders first) |
| Always blocked | Salesforce opt-outs, deleted records, active/bounced Outreach sequences, unsubscribes, bounces, replies in the last 60 days, personal/disposable addresses, Snowflake employees |
| Before any send | ZeroBounce valid/catch-all, lint pass, mail-tester >= 8/10, GlockApps inbox >= 70% on the current copy |

Every email ends with "reply 'unsubscribe'" plus a postal address, and carries a `List-Unsubscribe` header.

## Install

Needs macOS, [uv](https://docs.astral.sh/uv/), Cortex Code connected to Snowhouse, a Gmail app
password (if your Workspace allows it), and ZeroBounce, mail-tester.com and GlockApps accounts.

```sh
git clone https://github.com/sfc-gh-jmillhausen/snowball-campaigns.git ~/snowball-campaigns
uv tool install --editable ~/snowball-campaigns/vendor/safe-email-send
uv tool install --editable ~/snowball-campaigns
```

In Cortex Code: Settings > Skills > Add Local Skill, pick `~/snowball-campaigns/skills`, and also
`~/snowball-campaigns/vendor/safe-email-send/skills`. Then ask Cortex Code: **"set up snowball-campaigns"**.

Update later with `git -C ~/snowball-campaigns pull` (editable installs pick it up).

## Open the app

```sh
snowball-campaigns app
```

Opens your browser on a private local page (only your laptop can reach it; the link carries a
one-time session key, so keep the terminal window open and reopen from its link if needed).

| Screen | What you do there |
| --- | --- |
| Campaigns | See every campaign, sends today vs your cap, start a new one |
| Overview | Theme, call to action, links, event, audience settings (books, customers/prospects, leads, seniority, side) |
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

## Where your data lives

- `~/.config/snowball-campaigns/`: profile, signature, sender settings
- `~/.local/share/snowball-campaigns/`: campaigns, audiences, readouts, verification cache, do-not-email list
- `~/.local/share/safe-email-send/`: the sender's queue and history
- Keychain: Gmail app password, ZeroBounce and GlockApps keys

These hold customer names and emails. Never commit them, paste them into Slack, or share the folder.

## Layout

- `src/snowball_campaigns/`: audience, guardrails, ZeroBounce, copy lint, follow-up rules, deliverability
  tests, batch building, readout and results pages; `service.py` holds every action, used by both the
  CLI (`cli.py`) and the app (`app/server.py`, stdlib HTTP server bound to 127.0.0.1 with a session token,
  plus `app/static/`, plain JS, no build step)
- `skills/`: the Cortex Code skills (setup, ideas, build, send, results)
- `vendor/safe-email-send/`: the approval-gated Gmail sender (SMTP + read-only IMAP reply watch)
- `tests/`: `uv run pytest` (offline; includes a scan that fails if personal or customer data lands in the repo)

## Not included (yet)

- Google Postmaster Tools: needs DNS access to snowflake.com (IT).
- A shared send log across teammates: each person only sees their own sends, so two people covering
  the same account can both email someone. Coordinate on shared accounts.
- Opens/clicks tracking.
