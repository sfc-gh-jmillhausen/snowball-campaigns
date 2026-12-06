---
name: snowball-campaigns-results
description: "Report snowball-campaigns campaign results: people emailed, replies, meetings, registrations, bounces, unsubscribes, and opportunities created at emailed accounts since the first send, as an HTML report to share with a manager. Use when someone asks how their campaigns did, for campaign results, ROI, or a readout for leadership."
---

# Results

1. `safe-email-send sync` (read-only inbox check) so replies and bounces are current.
2. Log outcomes the user tells you about: `snowball-campaigns outcome <id> <email> meeting|registered|opportunity --note "..."`.
   Ask once whether any replies turned into meetings or event registrations.
3. Opportunities: `snowball-campaigns opps-sql` prints a query over
   `SNOW_CERTIFIED.SALESFORCE_OPPORTUNITY.DD_SALESFORCE_OPPORTUNITY` for accounts emailed, since the first send.
   Run it with the Snowflake SQL tool and save the one-row result to a file.
4. `snowball-campaigns report --opps <result file> --window "<window from opps-sql>"` writes `results.html`.
   Open it (`open <path>`) and summarize in 3 to 5 lines: people emailed, reply rate, meetings,
   registrations, new opps at touched accounts.

How to talk about it:
- Reply rate counts human replies (auto-replies are separate). Opens aren't tracked.
- Opportunities at touched accounts are correlation, not attribution. Say that.
- The report lists names of campaigns only, not people. To share it beyond the user's manager, remove
  anything customer-specific first. It can be published as a private CoWork artifact with
  `cortex artifact publish <path>` and shared only when the user names who should see it.
