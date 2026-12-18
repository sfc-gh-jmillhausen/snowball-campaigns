---
name: snowball-campaigns-ideas
description: "Suggest 3-5 email campaigns for the user's book with snowball-campaigns: upcoming Snowflake events and webinars, new features, and account signals, each with who it's for and a rough audience size. Use when someone asks what campaign to send, what to email their accounts about, or for campaign ideas."
---

# Campaign ideas

Output: 3 to 5 ideas the user can pick from. Each idea: name, type (one of the six in
`snowball-campaigns types`: Event invite, Event follow-up, Product update, Content share, Check-in, Meeting request;
never another),
one-line hook, who it's for (tier and side), which accounts or segment, rough audience size,
and the link it would use. Then offer to build the one they pick (snowball-campaigns-build skill).
The app's Ideas page "Run campaign idea update" button starts this skill.

## Gather (read-only)

1. `snowball-campaigns doctor` (stop and run setup if no profile).
2. `snowball-campaigns ideas-sql --days 60` prints two queries. Run both with the Snowflake SQL tool:
   - `events_sql`: upcoming events/webinars with registration links ([CERTIFIED] `SNOW_CERTIFIED.SALESFORCE_CAMPAIGN.DD_SALESFORCE_CAMPAIGN`). Prefer events in the book's cities and webinars matching the book's personas.
   - `book_sql`: accounts in the book with people, leads, builders, leaders and emailable counts.
3. New features: search Snowflake docs/release notes for the last 30 days (`cortex search docs "release notes <month>"`)
   and pick GA or public preview features that fit the book's personas. Only public, linkable features.
4. Product usage, when the user has access to it in Snowhouse or names a signal (a migration, an AI
   project): use it only to choose which accounts and people get an idea, e.g. a new feature for the
   accounts working in that area. Never put it in the copy: emails must not say "we noticed", quote
   or hint at their usage, spend or consumption (the copy check blocks it).

## Rules for ideas
- One clear reason to send now (event date, launch, quarter start). No generic "checking in".
- Respect limits: anyone emailed by this user in the last 28 days drops out automatically, so say
  sizes are before that check.
- Prospects (`segment: prospect`, churned / inactive / suspect accounts, plus leads) suit events and
  broad updates; customers suit feature updates and enablement.
- Don't promise anything Snowflake hasn't committed to; no pricing or discounts.
