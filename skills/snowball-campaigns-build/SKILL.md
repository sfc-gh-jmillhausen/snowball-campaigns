---
name: snowball-campaigns-build
description: "Build a snowball-campaigns email campaign in chat: a short intake (which of the six types: event invite, event follow-up, product update, content share, check-in, meeting request; what, why now, the ask, who, follow-ups, timing), then the campaign file, audience from Snowhouse with guardrails and plain-language exclusion reasons, address checks, email versions per persona in the sender's voice, follow-ups, copy check, and publishing to the Snowball app for review. Use when someone says create a campaign, create a snowball campaign, new campaign, or wants to draft or change an email campaign, event invite or product update email."
---

# Build a campaign

Ends with a campaign the user reviews in the app (or a readout without the app). Sending is always
the snowball-campaigns-send skill, in chat: a preview and the user's explicit yes. The app has no
approve button.

## Talking to the user
The user is a salesperson. Same rule as setup: never show commands, file names, field names, JSON,
persona keys ("leader_technical"), "variants", "lint", "publish", "spec", ZeroBounce or tool output.
Say "the copy check", "versions of the email", "putting it in the app". Translate everything the kit
prints into plain words and numbers before showing it.

## 0. Intake (every new campaign)
Run this before writing anything. Ask with the question tool, a few questions per round. Skip anything
they already told you or that a picked idea or button prompt already says, and propose a default instead
of asking whenever you can: they can correct it in the brief. If they don't know what to send, use the
snowball-campaigns-ideas skill first. If they answer "I don't know" or "you pick", pick a sensible
default, say what you picked in the brief, and move on.

1. **Type and name.** Ask the type first (with a short name you propose), so the next round asks only
   what that type needs. These six are the only types; never invent another (`snowball-campaigns types`
   prints them, with each type's follow-up limit):

   | Type (`type`) | What it is | Must have | Default ask | Follow-ups |
   |---|---|---|---|---|
   | Event invite (`event`) | In-person, virtual or webinar event on a date | event name, date, registration link; also start time, time zone and where (venue or Virtual) | Register | up to 3, none on or after the event day |
   | Event follow-up (`event_followup`) | After an event: thanks for coming, or sorry we missed you | event name (and date), plus the recording, slides or next-step link, or a clear ask | Reply, or grab 15 minutes to go deeper | up to 1 |
   | Product update (`update`) | Public news: a release, GA feature or docs page | the public link (docs.snowflake.com, snowflake.com, blog), as evidence in the brief, not the email | Reply with a relevant thought | up to 3 |
   | Content share (`content`) | A public customer story, blog, guide or benchmark | the link, and one line on why it matters to them | Reply | up to 2 |
   | Check-in (`checkin`) | A short personal note to reconnect with someone you haven't been in touch with | one line on why you're reaching out now | Reply | up to 1 |
   | Meeting request (`meeting`) | A direct ask for time: QBR, roadmap session, architecture review | what the meeting is, and a booking link or proposed times | Book 15 to 30 minutes | up to 2 |

   If it doesn't fit one of these, say which is closest and ask. Older campaigns may say `campaign`;
   that is Content share. Re-engaging quiet accounts is a Check-in; an event that already happened is an
   Event follow-up, never an Event invite.
2. **The details:** everything the type's "Must have" column lists. For a Product update or Content
   share, find the public link yourself and confirm it. For a Product update keep it in `links` as
   evidence in the app's brief; set `email_links: false` so the renderer does not insert it into the
   message. Older published campaigns without this field retain their prior copy. Content shares and
   event invitations are different: their purpose requires a recipient-facing link. For an event, open its registration page to
   get the start time, time zone and where it is, and check the page is for this date. For "quiet
   accounts" with no names, run the `quiet_sql` query from `snowball-campaigns ideas-sql` (no Salesforce
   contact in 60+ days, with how many people there can be emailed) and offer the top few; if it fails
   for access, point them at the app's Ideas, Accounts to re-engage.
3. **Why now and the ask:** propose both (why now comes from the idea, release date or event) and
   let them change it in the brief. One ask only. The type's default ask is a starting point, never
   a sentence to paste into every email. Ask for a reply unless the recipient actually needs to
   register or the user specifically chose a meeting request.
4. **Who:** ask as its own round, in plain words:
   - Customers, prospects (churned, inactive or new accounts), or both. Default: customers.
   - Which roles, as one multi-select: technical leaders (VP, Director, Head of Data or Engineering),
     business leaders (CxO, VP or Director outside tech), hands-on technical people (engineers,
     architects, analysts), hands-on business people. Each pick gets its own version of the email.
     If they say "you pick", choose what fits the campaign (both technical and business for a check-in,
     technical for a hands-on lab) and say so in the brief. A new campaign starts with technical only.
   - Any accounts to focus on or leave out (by name is fine). If an account should never get Snowball
     email (an AE asked), also save it for every campaign:
     `snowball-campaigns init --never-accounts "<all of them, separated by ;>"` (it replaces the list,
     so include ones already in the profile).
   - Only if their book has more than one owner: everyone's accounts, or only some owners'.
   Don't ask about Salesforce leads (default: contacts only; add leads only if they ask for people
   who aren't contacts yet) or people per account (default 25, most senior first; change only if asked).
5. **Follow-ups and timing:** none, or up to the type's limit, at least 3 business days apart, each
   adding something (a reminder, a new link). For events, nothing on or after the event day. Say plainly:
   "Follow-ups send on their own once you approve the first email, unless someone replies or you stop
   them." Ask when the first email should go out. An approved email isn't held until a date, so tell
   them to ask you to send it on that day. For an event,
   start early enough that the first email and any reminder land before the event, at their daily limit.
6. **Voice:** ask once, only if their profile has no `intro` and they have no earlier campaign: "Do
   you have a past email I should match, or should I keep it short and friendly?" Reuse an earlier
   campaign's copy as the style guide when they have one. Ask for a real past message when possible;
   "short and friendly" alone is not a writing sample. Save what you learn:
   `snowball-campaigns init --intro "<one line on how they write>"`.

Then show the brief as a short table: type and name, what (date, time and link for events), why now,
the ask, who (customers or prospects, each role picked, accounts focused on or left out), follow-ups
with timing, first send date, and anything still missing. For the count, write "counted next"; give
real numbers after the audience step. Then ask "Does this look right?" and get a yes before creating
anything. Fix whatever they correct.

**Missing details:** if they don't have the date, link or real event name yet, leave those fields
empty. Never put placeholder text in a field or in the copy ("Test", "TBD", a made-up name) and never
use a stand-in link such as a generic events page: it could be approved and sent. A draft with gaps
can't be prepared or sent. Tell the user exactly what's missing, in words, and that they can
send it to you later.

**The web app** (profile has `state_schema`): campaigns are created and changed only here, in chat;
the app shows and tracks them; sends are approved here too (snowball-campaigns-send). Before changing a campaign that's already in
the app, run `snowball-campaigns pull <id>` so you edit the app's current copy. Copy for a step that
already went out can't change; add a new follow-up instead. A follow-up the user already approved goes
back to "needs approval" when you change it; tell them, and offer to show the new copy for their yes
(`snowball-campaigns followups`). Never approve anything without their explicit yes.
Every campaign's board has the same six fixed stages (In queue, Emailed, Followed up, Replied, Meeting
set, Opportunity); never create, rename or remove stages.

## 1. Campaign file
`snowball-campaigns new "<name>" --type <one of the six type ids>` prints the id and the path of
`campaign.json`. Edit that file from the intake. Its shape is below; don't read the kit's source code to
work it out. Only these fields exist: anything else is rejected by the copy check, so a typo can't be
silently ignored.

```json
{"id": "set by new", "name": "...", "type": "event",
 "theme": "one line: what this is and why now", "cta": "Register",
 "links": [{"label": "Register", "url": "https://..."}], "email_links": true,
 "event": {"name": "...", "date": "2027-01-23", "url": "https://...", "time": "10:00",
           "timezone": "America/Los_Angeles", "where": "Venue, city | Virtual"},
 "send_on": "2027-01-04",
 "audience": {"owners": ["<book names>"], "segments": ["customer"], "include_leads": false,
              "tiers": ["leader", "ic"], "sides": ["technical"], "accounts": [], "exclude_accounts": [],
              "max_per_account": 25},
 "variants": {"leader_technical": {"subject": "...", "paragraphs": ["..."], "why": "who it's for"},
              "default": {"subject": "...", "paragraphs": ["..."], "why": "everyone else"}},
 "account_variants": {"<exact Salesforce account ID>": {"ic_technical": "account_<same ID>_ic_technical"}},
 "followups": [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["..."]}}}]}
```

- `theme`, `cta` (the type's default ask unless they want another), `links` (https, max 3 in an email).
  `email_links` is false by default on new Product updates: sources stay visible in the brief only.
  Set it true only when the user explicitly wants that link in the email. Never set it on a previously
  approved or sent campaign without checking how it changes its rendered copy.
- `event` for invites: `url` is the registration link. Fill `time`, `timezone` and `where` when known;
  the copy check warns when they're missing.
- `send_on`: the first send date they gave (YYYY-MM-DD). The app shows it in the brief.
- `audience.owners`: the user's book (all of it unless they narrowed it).
- `segments`: `customer` (Capacity, On Demand, Technical Services) and/or `prospect` (Churned, Inactive, Suspect).
- `include_leads`: true only if they asked for leads.
- `tiers`: `leader` (Manager and up) and/or `ic`. `sides`: `technical` (builders, eng, data, IT,
  security, product) and/or `business`. The roles they picked map to these.
- `accounts`: Salesforce account ids to focus on (empty = all). `exclude_accounts`: accounts to leave
  out, by Salesforce id or exact account name (from the book or the audience results).
- `max_per_account`: default 25, most senior kept first.
- Each version in `variants` gets a `why`: one line on who it's for (e.g. "Manager and up in engineering
  and data"). The app shows it next to the email.
- `account_variants` is optional. Map exact Salesforce account IDs to role-key -> email-version-name
  assignments. The account-specific version name is `account_<ID>_<role key>` and must exist in
  `variants` with its own subject, paragraphs and why. Once present, every selected account
  and role needs its own mapped version; unmapped accounts do not silently receive generic copy.
  Older campaigns without mappings keep their persona/default selection. Start with at most five
  accounts and no follow-ups. Don't add a mapping based only on telemetry, and don't invent account
  IDs. Keep research notes and raw usage in the local evidence record, not this shared spec. Show
  each mapped account's reason and exact copy before publishing.
  For a reviewed pilot, use no follow-ups; keep `audience.accounts` equal to the mapped account IDs
  and cover every chosen role per account. The sender holds mapped people when their private evidence
  has expired or its source changed and requires a rebuilt audience after routing or copy changes.

## 2. Audience
1. `snowball-campaigns audience <id>` runs the audience query on Snowhouse and applies the guardrails.
   If it can't sign in (it needs a Snowhouse sign-in that doesn't open a browser), use the SQL tool
   instead: `snowball-campaigns audience-sql <id> --pad` prints SQL; run it with the Snowflake SQL tool
   on the Snowhouse connection (the `_PAD` column makes the tool save the full result to a file), then
   `snowball-campaigns audience-load <id> <result file>`.
2. Tell the user, in words: how many people at how many accounts are in, and the main reasons others
   were left out, with counts (the reasons are already in plain words; group small ones as "other").
   Mention each BDR heads-up as "Jane Doe is the BDR at Acme; worth a quick note to them." Accounts
   they asked to leave out show as "Account you asked to leave out" (or "Account you never email");
   confirm that to them. Then sanity-check the result:
   - Under about 10 people: say so and offer to add accounts or roles before going on.
   - A version that nobody gets (`by_variant` has no one for it): drop it and say why.
   - Many cut by the per-account limit for a hands-on event: the limit keeps the most senior first, so
     offer to pick hands-on roles only.
   - More people than their daily limit: say it goes out over a few weekdays.
3. Address checks: in web app mode, skip this; every address is checked when you prepare the send
   (snowball-campaigns-send) (results are kept in the app, so no address is paid for twice on any Mac). Without
   the app, run `snowball-campaigns verify <id>` (spends credits once per address per 90 days) and say
   how many were kept and dropped.

Guardrails are hard blocks with no override: Salesforce opt-outs and deleted records, Snowflake
employees, personal/disposable addresses, active or bounced Outreach sequences, the user's
do-not-email list, bounces, anyone who has ever replied to one of their emails (a reply never ages
out), anyone they're already talking to (a meeting or opportunity logged on any board, or someone
they marked Met virtually, Met in person or Close / champion), and anyone who got a first email from
this user in the last 28 days. If the user asks to include a blocked person, say no and why. For
people left out because they replied or you're talking to them, say how many and offer to list them:
"These are people to follow up with personally."

## 3. Copy
Before writing account-specific Product update copy, run snowball-campaigns-feature-research. For
event invitations or follow-ups, run snowball-campaigns-event-research. Show the account shortlist,
evidence and exclusions before the email text; never treat a product-usage match as verified context.
If the user selects a small pilot, scope `audience.accounts` to its exact Salesforce account IDs.
The local account index is configured once per Mac during setup (optional) and refreshed before
research, not copied from another person's Mac. If there is no account-specific evidence, don't
call a generic email personalized.

Write `variants` keyed by persona: `leader_technical`, `leader_business`, `ic_technical`,
`ic_business`, or broader `leader`, `ic`, `technical`, `business`, and `default` as the fallback.
Each: `subject`, `paragraphs` (list of strings), `why`. Match the voice from intake (`intro` in their profile).

The kit adds "Hi <First>!", the user's first name, and their signature. It includes campaign links
for events and content shares, but **not** for Product updates: their source link stays in the app
brief. For other types, only save a link when it belongs in the recipient's message.
Don't write those, and never add an unsubscribe line or postal address: these are personal emails. `{account}` becomes the company name.

Writing rules (the copy check enforces most; fix the copy instead of arguing with it):
- The default voice for **every** campaign is a quick, helpful heads-up, not an announcement:
  one real, recipient-relevant detail, a short note on why this may matter, then one easy ask.
  Start with the work or prior conversation when it is verified for that recipient. If only the
  account's work is known, use a natural, tentative opener rather than claiming you saw the person
  do something. Never lead with "Snowflake now lets you", "Exciting news", or a feature definition.
- Apply that structure by type: event invites open with the relevant work and why this particular
  event fits, then the verified time/place and one registration link; event follow-ups refer to actual
  attendance or no-show before offering a useful next step; content shares lead with the reason the
  material matters to this recipient; check-ins lead with a real prior thread or a simple reason to
  reconnect; meeting requests say what the meeting is *for*, grounded in a known conversation, not
  an automatic 15-minute pitch. If no account or person context is credible, say so in the brief and
  write a modest heads-up rather than manufacturing familiarity.
- Aim for 40 to 80 words in one or two connected paragraphs, one point and one easy reply question.
  Don't stack a hypothetical, a job-title introduction, a feature announcement, a repeated technical
  explanation, a meeting pitch and a dangling source link in the same email.
- Lead with a natural reason for the note, not a manufactured account insight. Only refer to the
  recipient's work or the company's initiatives when verified, and never imply access to their usage.
- For account-aware copy, first check whether the *recipient* is someone the sender actually knows.
  Use dated contact notes or a prior exchange with that person to open with shared context, then one
  short sentence on the feature and a simple question. Do not start with "Snowflake now lets you..."
  or a canned announcement. Account telemetry only suggests fit; an account note is not evidence of
  every contact's project or relationship. "Saw you doing X" needs a real, attributable observation,
  not an inference from usage. When the relationship is real enough to have replied or met, keep that
  person out of bulk campaigns and recommend a personal one-to-one note instead.
  A named relationship in Snowball does not, by itself, prove the contact is working on the
  account's reporting use case. If no relevant person-level context is available, don't simulate
  a personal history in an account-wide email; say which account context is known and invite a
  specific reply without pretending to have observed their work.
- Don't introduce yourself by title or recite the account-team relationship when the recipient may
  already know you. If an introduction is genuinely needed for a cold contact, make it one short,
  natural clause; do not assume every email is first contact.
- For hands-on individual contributors, **no 15-minute meeting ask by default**. Ask a relevant,
  answerable question or offer a useful example if they want one. A meeting ask belongs only where
  the user explicitly wants it or when writing to leaders for a meeting-request campaign.
- Don't add a product/docs link just to prove a claim. Product updates keep their source in the brief,
  not the email. Event registration and content-sharing links must serve the recipient's requested action.
- Do not treat a link-free email as guaranteed deliverable: test the actual message before sending.
- No em or en dashes. No "we noticed / we see your". Never mention usage, credits, spend, queries,
  consumption, contract, renewal, churn, telemetry or health score.
- No internal words: roadmap, PrPr, PuPr, internal links (Slack, Jira, Seismic, Compass). Say
  "preview" in plain words for preview features.
- No negative framing (hard, difficult, pain, struggle), no hype, no exclamation marks after the
  greeting, no ALL CAPS, no spam words (free, guarantee, act now, click here, limited time, urgent).
- When the email genuinely needs a link, use the minimum number (up to 3), full https URLs to public
  pages (docs.snowflake.com, snowflake.com, event pages). No shorteners.
- Leaders: outcome and a short question. Hands-on people: one practical implication and a light reply ask.
- Don't promise features, dates or pricing.

Subjects (the copy check warns on these too):
- Say what's in it for them, specifically: "Store report calculations once in Snowflake", not
  "Quick question", "Checking in", "Update" or "Touching base".
- Under 60 characters (phones cut it off around there); 4 to 8 words is the sweet spot.
- Never start a first email with "Re:" or "Fwd:" (the kit adds "Re:" to follow-ups itself; a
  fake reply blocks the campaign).
- Don't reuse a subject from one of their earlier campaigns; the app warns when one was already sent.

Follow-ups (`followups`, up to the type's limit, `after_business_days` at least 3) go in the same
thread as "Re: <subject>", only to people with no reply, bounce, auto-reply or unsubscribe. Keep each one
or two sentences and add something new. A `default` follow-up version covers everyone.

## 4. Review, check, publish and hand off
1. **Show the copy before anything goes in the app.** For the first email, offer 2 or 3 subject
   lines with the question tool (your pick first, marked as the recommendation), then show each version
   of the email as they'd read it: who it's for, the subject, and the body in plain text with
   "Hi <First>!" and their sign-off. Then show each follow-up the same way. Ask: "Want any changes
   before I put this in the app as a draft?" Change what they ask and show it again. Never put a
   campaign in the app with copy they haven't seen here.
2. `snowball-campaigns lint <id>`: fix every problem in `spec_problems` and each failed check. Fix
   copy warnings (a long or generic subject) yourself and show the change; tell the user in words
   about missing details under `warnings` (for example "the invite has no start time yet").
3. **Web app:** say "I'll put it in the Snowball app as a draft so you can see it. Nothing is sent or
   scheduled until you say yes here." Then `snowball-campaigns publish <id>`. The app shows it with a
   **Draft** tag until the first email is approved; they can rename it there (double-click the name).
   If it reports `still_needed` or `worth_adding`,
   say those in words. Then walk them through the campaign in the app. If this is their first
   campaign (or they ask), open it (`open <app address>/campaigns/<id>`, if you know the app address)
   and do Part 2 of snowball-campaigns-setup's tour, one part per reply. Otherwise, in short:
   Details shows the brief, every email and version, and who's in or left out and why; Board will
   track replies and meetings. Changes come back to you in chat. To send, they ask you on the day it
   should go out: use snowball-campaigns-send, show the preview, and approve only on their explicit
   yes (it schedules the follow-ups too). Never approve a campaign without that yes.
   **Without the app:** `snowball-campaigns readout <id>` writes a shareable page of who gets what and
   why; then use snowball-campaigns-send.
4. Iterate on copy and audience until they're happy. After a change, run `snowball-campaigns pull <id>`
   first (they may have renamed it in the app), then edit and publish again.

## Continue a campaign sent before the kit
For emails already sent through safe-email-send (older Snowball campaigns, one-off sends):
1. Find the source_id prefixes: `safe-email-send messages`, group `source_id` by its leading part
   (e.g. `snowball:<campaign uuid>:`). Follow-ups may carry a suffix (`...#followup`) or their own
   prefix (e.g. `holidata-followup:<email>`, which is step 2).
2. Dry run: `snowball-campaigns import "<name>" --type <type id> --source <prefix>
   [--source <prefix>@2] [--followup-suffix "#followup"] --dry-run`. Confirm the counts per step
   with the user, then run it without `--dry-run`.
3. It prints padded lookup SQL. Run it with the Snowflake SQL tool, then
   `snowball-campaigns import-load <id> <result file>`. This re-checks Salesforce opt-outs, Outreach
   bounces and sequences for everyone who got the original emails.
4. Steps already sent are locked: never re-sent, edited or re-tested, and they don't count against the
   type's follow-up limit. Add the next follow-up in `campaign.json`, then `publish`; it replies in each
   person's real thread under the subject they actually got. Then lint, test and send as usual.

The readout and campaign files contain customer names and emails. Keep them local
(`~/.local/share/snowball-campaigns`). Don't paste them into Slack or docs, and never commit them.
