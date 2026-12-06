---
name: snowball-lite-build
description: "Build a snowball-lite email campaign in chat: campaign file, audience from Snowhouse with guardrails and exclusion reasons, ZeroBounce check, persona email versions in the sender's voice, follow-ups (max 3), copy lint, and an HTML readout of who gets what and why. Use when someone wants to create, draft or change an email campaign, event invite or product update email."
---

# Build a campaign

Ends with a readout the user approves. Sending is the snowball-lite-send skill.

## 1. Campaign file
`snowball-lite new "<name>" --type event|update|campaign` prints the id and the path of
`campaign.json`. Edit that file (schema in `src/snowball_lite/spec.py` docstring):
theme, cta, links (https, max 3 in an email), `event` (name, date, url) for invites, and `audience`:
- `owners`: defaults to the user's book; narrow if asked.
- `segments`: `customer` (Capacity, On Demand, Technical Services) and/or `prospect` (Churned, Inactive, Suspect).
- `include_leads`: true to add Salesforce leads at those accounts.
- `tiers`: `ic`, `leader` (Manager and up). `sides`: `technical` (builders, eng, data, IT, security, product), `business`.
- `accounts`: optional Salesforce account ids. `max_per_account`: default 25, leaders kept first.

## 2. Audience
1. `snowball-lite audience-sql <id> --pad` prints SQL. Run it with the Snowflake SQL tool on the
   Snowhouse connection. The `_PAD` column makes the tool save the full result to a file; pass that
   file's path on. (If `snow sql` signs in without a browser for this user, `snowball-lite audience <id>` runs it directly.)
2. `snowball-lite audience-load <id> <result file>` applies the guardrails and prints included,
   excluded by reason, and BDR heads-ups. Show the user these numbers.
3. `snowball-lite verify <id>` runs ZeroBounce on the people still in (spends credits once per
   address per 90 days). Show kept/dropped.

Guardrails are hard blocks with no override: Salesforce opt-outs and deleted records, Snowflake
employees, personal/disposable addresses, active or bounced Outreach sequences, the user's
do-not-email list, bounces, replies in the last 60 days, and anyone who got a first email from
this user in the last 28 days. If the user asks to include a blocked person, say no and why.

## 3. Copy
Write `variants` keyed by persona: `leader_technical`, `leader_business`, `ic_technical`,
`ic_business`, or broader `leader`, `ic`, `technical`, `business`, and `default` as the fallback.
Each: `subject`, `paragraphs` (list of strings), `why` (who it's for, shown in the readout).
Ask the user how they normally write, or for a past email, and match that voice.

The kit adds "Hi <First>!", the campaign links, the user's first name, and a footer with the
unsubscribe line and postal address. Don't write those. `{account}` in copy becomes the company name.

Writing rules (the lint enforces most; fix copy instead of arguing with it):
- Under ~120 words. One reason to care, one ask. First line about them, not us.
- Intro line on first contact: "I'm <role> on the Snowflake account team that works with {account}."
- No em or en dashes. No "we noticed / we see your", no usage, credits, contract, renewal, churn, telemetry.
- No hype, exclamation marks after the greeting, ALL CAPS, or spam words (free, guarantee, act now, click here).
- Max 3 links, full https URLs to public pages (docs.snowflake.com, snowflake.com, event pages). No shorteners.
- Leaders: outcome and a short question. ICs: what it does and how to try it.
- Don't promise features, dates or pricing.

Follow-ups (`followups`, max 3, `after_business_days` at least 3) go in the same thread as
"Re: <subject>", only to people with no reply, bounce, auto-reply or unsubscribe. Keep each
one or two sentences and add something new (a link, a date reminder). A `default` follow-up
variant covers everyone.

## 4. Check and show
1. `snowball-lite lint <id>`: fix every error; mention warnings.
2. `snowball-lite readout <id>` writes `readout.html` (people per version, why, the exact emails,
   follow-ups, test status, who was left out and why). Open it with `open <path>` and walk the user
   through it. Iterate on copy and audience until they're happy.
3. Next: snowball-lite-send (deliverability tests, then the send).

The readout and campaign files contain customer names and emails. Keep them local
(`~/.local/share/snowball-lite`). Don't paste them into Slack or docs, and never commit them.
