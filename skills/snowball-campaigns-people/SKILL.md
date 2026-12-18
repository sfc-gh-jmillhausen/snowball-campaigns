---
name: snowball-campaigns-people
description: "Org charts, LinkedIn status and the campaign pipeline board in snowball-campaigns: pull the user's book (Manager and up at every account they own) from Snowhouse, show or fix who reports to whom at an account, mark LinkedIn connections, and move people between pipeline stages. Use when someone asks for an org chart, account map, who's who at a customer, LinkedIn connections, a pipeline or CRM view, or to move people on a campaign board."
---

# People, org charts and the pipeline board

Everything is local to the user (`~/.local/share/snowball-campaigns/people/` and each campaign's
`board.json`). Nothing calls LinkedIn or any outside service.

## Pull or refresh the book
1. `snowball-campaigns people-sql` prints padded SQL over `MARKETING.CORE.DIM_PERSON_LATEST`
   (Manager, Director / Head of, VP, CxO / Founder at accounts the user's book owns).
2. Run it with the Snowflake SQL tool; it saves the result to a file.
3. `snowball-campaigns people-load <result file>`. Report people and accounts loaded.
   Refresh when titles look stale or the user changes their book.

## Org chart
- `snowball-campaigns people` lists accounts with counts. `snowball-campaigns people "<name or id>"`
  shows each person, their level, who they report to, and whether the user set that line.
- Reporting lines are suggested from titles and Salesforce job function. When the user corrects one
  ("Dana reports to the CDO"), find both ids in `people "<account>"` and run
  `snowball-campaigns org "<account>" <person id> --under <manager id>`.
  `--top` puts someone at the top, `--reset` restores the suggestion, `--reset-all` clears the account.
  Someone can't go under their own team; the command says so.
- In the app: People > account > Org chart. Drag a card onto their manager; Cmd+Z undoes.

## LinkedIn
- Status is set by hand: `snowball-campaigns linkedin <person id> NONE|PENDING|CONNECTED
  [--url https://www.linkedin.com/in/...]`. Only linkedin.com links are accepted.
- The app's "Find on LinkedIn" opens a LinkedIn people search in the user's browser. Don't scrape
  LinkedIn or call third-party LinkedIn APIs.

## Pipeline board
The board has exactly six stages, always in this order (`src/snowball_campaigns/board_stages.json`):

| Stage (`id`) | How someone gets there |
|---|---|
| In queue (`queue`) | Approved, not sent yet (automatic) |
| Emailed (`emailed`) | First email sent (automatic) |
| Followed up (`followed_up`) | Got at least one follow-up (automatic) |
| Replied (`replied`) | A human reply; auto-replies don't count (automatic) |
| Meeting set (`meeting`) | The user moved them, or a meeting or registration was logged |
| Opportunity (`opportunity`) | The user moved them, or an opportunity was logged |

Bounced, unsubscribed and do-not-email people sit in Stopped, which isn't a stage.

- **The stages are fixed.** Never create, rename, remove or reorder stages, and never offer to.
  Moving people is the only board action.
- Move people: `snowball-campaigns board <id> --move <email> [<email>...] --to <stage id>`, and only
  to Meeting set or Opportunity when the user says it happened. Moving there also logs that outcome
  for Results. Automatic stages fill in on their own, forward only.
- `snowball-campaigns board <campaign id>` prints stage counts.

## Contacts and relationships (web app)
The app's Contacts page is a board of how well the user knows each person, in five fixed relationships,
the only ones that exist: **No contact**, **Engaged** (a human reply, or a logged registration, meeting
or opportunity; fills in on its own), **Met virtually**, **Met in person** and **Close / champion** (the
last three only when the user sets them, by dragging a card or in its panel). Email activity (not
emailed, emailed, replied, stopped) is a filter there, not a column. Never invent another relationship.

Names, titles and LinkedIn links are customer data: keep them local, don't paste them into Slack
or docs, and never commit them.
