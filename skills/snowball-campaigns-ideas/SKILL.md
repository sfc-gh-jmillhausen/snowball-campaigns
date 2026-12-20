---
name: snowball-campaigns-ideas
description: "Suggest 3-5 email campaigns for the user's book with snowball-campaigns: upcoming Snowflake events and webinars, new features matched to what their accounts run, quiet accounts to reconnect with, and account signals, each with who it's for and a rough audience size. Use when someone asks what campaign to send, what to email their accounts about, or for campaign ideas."
---

# Campaign ideas

Output: 3 to 5 ideas the user can pick from, in plain words (no commands, field names or query
output). Each idea: a name, its type (one of the six in `snowball-campaigns types`: Event invite, Event
follow-up, Product update, Content share, Check-in, Meeting request; never another), a one-line hook,
who it's for in plain words ("technical leaders", "hands-on data engineers"), which accounts, a rough
audience size, and the public link it would use. Then offer to build the one they pick
(snowball-campaigns-build skill), carrying over everything the idea already settles.

The app's Ideas page has the same ideas with their data already matched (New features by what each
account runs, Upcoming events, Event follow-ups, People on the move, Accounts to re-engage); its buttons
copy a ready request into chat. If the user came from there, build from that request instead.

## Gather (read-only)
1. `snowball-campaigns doctor` (stop and run setup if there's no profile).
2. `snowball-campaigns ideas-sql --days 60` prints three queries. Run the ones that fit what the user
   asked for (all three when they have no preference) with the Snowflake SQL tool:
   - `events_sql`: upcoming public events and webinars with registration links. Customer-only,
     partner, user-group and invite-only hospitality (suites, games, dinners, retreats) events, LinkedIn
     posts and stale links are already left out. Prefer events in the book's cities and webinars
     matching the book's roles. Open the page you'd use to confirm the date and get the start time.
   - `book_sql`: accounts in the book with people, leads, builders, leaders and emailable counts.
   - `quiet_sql`: customer accounts nobody has contacted in 60+ days (Salesforce last contact), with
     how many people there can be emailed (at least 3) and how many are leaders, quietest first:
     Check-in ideas. If it fails for access, say the app's Accounts to re-engage has them.
3. New features: when the user wants a Product update, point them at the app's Ideas, New features
   (each feature with the accounts already running what it builds on). In chat, search the Snowflake
   documentation (the docs search tool, "release notes <month> <year>") for the last 30 days and pick
   GA or public preview features that fit the book's roles. Only public, linkable features; give each
   idea its docs link.
4. Product usage, when the user has access to it in Snowhouse or names a signal (a migration, an AI
   project): use it only to choose which accounts and people get an idea. Never put it in the copy:
   emails must not say "we noticed", quote or hint at their usage, spend or consumption (the copy check blocks it).

## Rules for ideas
- Each idea has one clear reason to send now: an event date, a launch, a quarter start, or for a
  Check-in, how long it's been since anyone was in touch.
- Respect limits: anyone emailed by this user in the last 28 days drops out automatically, so say
  sizes are before that check.
- Prospects (churned, inactive or new accounts, plus leads) suit events and broad updates; customers
  suit feature updates, enablement and check-ins.
- Don't promise anything Snowflake hasn't committed to; no pricing or discounts.
