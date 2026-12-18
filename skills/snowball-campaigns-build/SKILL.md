---
name: snowball-campaigns-build
description: "Build a snowball-campaigns email campaign in chat: a short intake (which of the six types: event invite, event follow-up, product update, content share, check-in, meeting request; what, why now, the ask, who, follow-ups, voice, timing), then the campaign file, audience from Snowhouse with guardrails and exclusion reasons, ZeroBounce check, persona email versions in the sender's voice, follow-ups (max 3), copy lint, and an HTML readout of who gets what and why. Use when someone says create a campaign, create a snowball campaign, new campaign, or wants to draft or change an email campaign, event invite or product update email."
---

# Build a campaign

Ends with a readout the user approves. Sending is the snowball-campaigns-send skill.

## 0. Intake (every new campaign)
Run this whenever someone asks to create a campaign, before writing anything. Ask with the question tool,
a few questions per round, and skip anything they already told you. Ask the type first, on its own
or with the name, so the next round can ask only what that type needs (no generic "Name / Link /
Date (events only)" templates). If they don't know what to send, use the snowball-campaigns-ideas skill
first.

1. **What:** which of the six campaign types it is, plus a short name. These are the only types;
   never invent another (`snowball-campaigns types` prints them):

   | Type (`type`) | What it is | Must have | Default ask |
   |---|---|---|---|
   | Event invite (`event`) | In-person, virtual or webinar event on a date | event name, date, registration link; ask for start time, time zone and where (venue or Virtual) | Register |
   | Event follow-up (`event_followup`) | After an event: thanks for coming, or sorry we missed you | event name (and date), plus the recording, slides or next-step link, or a clear ask | Reply, or grab 15 minutes to go deeper |
   | Product update (`update`) | Public news: a release, GA feature or docs page | the public link (docs.snowflake.com, snowflake.com, blog) | Reply or grab a 15-minute walkthrough |
   | Content share (`content`) | A public customer story, blog, guide or benchmark | the link, and one line on why it matters to them | Reply |
   | Check-in (`checkin`) | A short personal note to reconnect with someone you haven't been in touch with | one line on why you're reaching out now | Reply |
   | Meeting request (`meeting`) | A direct ask for time: QBR, roadmap session, architecture review | what the meeting is, and a booking link or proposed times | Book 15 to 30 minutes |

   If it doesn't fit one of these, say which is closest and ask. Older campaigns may say `campaign`;
   that is Content share. Re-engaging quiet accounts (the app's Accounts to re-engage) is usually a
   Check-in; an event that already happened is an Event follow-up, never an Event invite.
2. **The details:** everything the type's "Must have" column lists.
3. **Why now:** one line on what's in it for them. This becomes the theme.
4. **The ask:** register, reply, or grab 15 minutes. One ask only.
5. **Who:** always ask this as its own question, even if they named the accounts. Which books (default:
   all of theirs); customers, prospects or both; include Salesforce leads?; any accounts to add or
   leave out; people per account (default 25, leaders first). Then the personas, as one multi-select
   question so they see the options: technical leaders (VP, Director, Head of Data or Engineering),
   business leaders (CxO, VP or Director outside tech), technical ICs (engineers, architects,
   analysts), business ICs. Each persona they pick gets its own email version (section 4).
6. **Follow-ups:** none, or up to 3. Timing (at least 3 business days apart) and what each one adds
   (a reminder, a new link). For events, nothing after the event date.
7. **Voice:** a past email of theirs, or "like my last campaign" (reuse that campaign's copy as the
   style guide). Ask once; remember it for next time in their profile intro.
8. **Timing:** when the first email should go out, and any deadline.

Then show the whole brief as a short table in your reply, not a one-line summary: type and name,
what (with date, time and link for events), why now, the ask, who (books, customers or prospects,
each persona picked, rough count), follow-ups with timing, voice, start date, and anything still
missing. For the rough count, don't write SQL: leave it as "counted in the next step" and give the real
numbers after the audience step. Only after that, ask "Does this brief look right?" and get a yes before creating
anything. Fix whatever they correct. Once published, the app's Emails tab shows the same brief
(type, what and why now, the ask, event and links) from the campaign file.

**Missing details:** if they don't have the date, link or real event name yet, leave those fields
empty. Never put placeholder text in a field or in the copy ("Test", "TBD", a made-up name) and never
use a stand-in link such as a generic events page: it could be approved and sent. `publish` accepts a
draft with gaps and lists what's `still_needed`; the app won't prepare or send it until they're filled.
Tell the user exactly what's missing and that they can send it to you later.

**The web app** (profile has `state_schema`): campaigns are created and changed only here, in Cortex
Code; the app shows them and is where the user approves sends. Say this plainly before publishing:
"Publishing puts the campaign in the app for you to review. Nothing sends until you approve it
there." After creating or changing a campaign,
run `snowball-campaigns publish <id>` so the app has it (the audience you built goes up with it),
then point the user at the app's Emails and
Recipients tabs. Before changing a campaign that's already in the app, run
`snowball-campaigns pull <id>` so you edit the app's current copy. `publish` refuses changes to a step
that already went out; add a new follow-up instead. A follow-up the user already approved goes back
to "needs approval" in the app when you change it; tell them. Never approve anything for them.
(`sender migrate` is only the one-time move from the old local app.) Every campaign's board has the
same six fixed stages (In queue, Emailed, Followed up, Replied, Meeting set, Opportunity); never
create, rename or remove stages.

## 1. Campaign file
`snowball-campaigns new "<name>" --type event|update|content|meeting` prints the id and the path of
`campaign.json`. Edit that file from the intake answers. Its shape is below; don't read the kit's
source code to work it out:

```json
{"id": "set by new", "name": "...", "type": "event",
 "theme": "one line: what this is and why now", "cta": "Register",
 "links": [{"label": "Register", "url": "https://..."}],
 "event": {"name": "...", "date": "2027-01-23", "url": "https://...", "time": "10:00",
           "timezone": "America/Los_Angeles", "where": "Venue, city | Virtual"},
 "audience": {"owners": ["<book names>"], "segments": ["customer"], "include_leads": false,
              "tiers": ["leader", "ic"], "sides": ["technical"], "accounts": [], "max_per_account": 25},
 "variants": {"leader_technical": {"subject": "...", "paragraphs": ["..."], "why": "who it's for"},
              "default": {"subject": "...", "paragraphs": ["..."], "why": "everyone else"}},
 "followups": [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["..."]}}}]}
```

Fields: theme, cta (the type's default ask unless they want another), links (https, max 3 in an
email), `event` for invites, and `audience`:
- `owners`: defaults to the user's book; narrow if asked.
- `segments`: `customer` (Capacity, On Demand, Technical Services) and/or `prospect` (Churned, Inactive, Suspect).
- `include_leads`: true to add Salesforce leads at those accounts.
- `tiers`: `ic`, `leader` (Manager and up). `sides`: `technical` (builders, eng, data, IT, security, product), `business`.
- `accounts`: optional Salesforce account ids. `max_per_account`: default 25, leaders kept first.
- Each version in `variants` gets a `why`: one line on who it's for (e.g. "Manager and up in engineering
  and data"). The app shows it next to the email.

## 2. Audience
1. `snowball-campaigns audience-sql <id> --pad` prints SQL. Run it with the Snowflake SQL tool on the
   Snowhouse connection. The `_PAD` column makes the tool save the full result to a file; pass that
   file's path on. (If `snow sql` signs in without a browser for this user, `snowball-campaigns audience <id>` runs it directly.)
2. `snowball-campaigns audience-load <id> <result file>` applies the guardrails and prints included,
   excluded by reason, and BDR heads-ups. Show the user these numbers.
3. `snowball-campaigns verify <id>` runs ZeroBounce on the people still in (spends credits once per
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
variant covers everyone. In the web app, approving the first email schedules them, so tell the
user during intake that the follow-ups they agree to will send on their own unless they stop them.

## 4. Check and show
1. `snowball-campaigns lint <id>`: fix every error; mention warnings.
2. `snowball-campaigns publish <id>`, then point the user at the Snowball web app: the campaign's
   Emails tab shows each step, each version, who it's for and why, and the exact email; Recipients
   shows who's in and who was left out. Changes come back to you in chat: `pull`, edit, `publish`.
   (Without the web app: `snowball-campaigns app` runs the old local app, and
   `snowball-campaigns readout <id>` writes a shareable `readout.html`.)
   Iterate on copy and audience until they're happy.
3. Next: in the web app the user prepares and approves the first email themselves (approving it
   schedules the follow-ups). Without the web app, use snowball-campaigns-send.

## Continue a campaign sent before the kit
For emails already sent through safe-email-send (older Snowball campaigns, one-off sends):
1. Find the source_id prefixes: `safe-email-send messages`, group `source_id` by its leading part
   (e.g. `snowball:<campaign uuid>:`). Follow-ups may carry a suffix (`...#followup`) or their own
   prefix (e.g. `holidata-followup:<email>`, which is step 2).
2. Dry run: `snowball-campaigns import "<name>" --type event|update|content|meeting --source <prefix>
   [--source <prefix>@2] [--followup-suffix "#followup"] --dry-run`. Confirm the counts per step
   with the user, then run it without `--dry-run`.
3. It prints padded lookup SQL. Run it with the Snowflake SQL tool, then
   `snowball-campaigns import-load <id> <result file>`. This re-checks Salesforce opt-outs, Outreach
   bounces and sequences for everyone who got the original emails.
4. Steps already sent are locked: never re-sent, edited or re-tested. Add the next follow-up
   (counts toward the max of 3) in `campaign.json`, then `publish`; it replies in each person's
   real thread under the subject they actually got. Then verify (older sends may predate ZeroBounce),
   lint, test and send as usual.

The readout and campaign files contain customer names and emails. Keep them local
(`~/.local/share/snowball-campaigns`). Don't paste them into Slack or docs, and never commit them.
