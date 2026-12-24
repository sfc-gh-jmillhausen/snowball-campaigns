---
name: snowball-campaigns-setup
description: "First-time setup and onboarding for snowball-campaigns, the campaign email kit: install, profile, Gmail app password, signature, connecting to the Snowball web app, a readiness check, an optional practice email to yourself, a short tour of the app, then the first campaign. Use when someone says set up Snowball or snowball-campaigns, connect my Gmail, install the campaign kit, show me around Snowball, or doctor fails."
---

# Snowball setup and onboarding

One-time, per person. Nothing here sends to customers. The goal: the person ends up connected, knows
their way around the app, and is starting their first campaign, without ever seeing the machinery.

Open with: "Welcome to Snowball. I'll set everything up and connect your Gmail. The only thing I need
from you is a one-time app code from Google (not your Google password). Then I'll show you around and
we can make your first campaign. Nothing goes to customers during setup."

## Rules
- **Keep the machinery out of sight.** The user is a salesperson. In what you say, never name tools,
  commands, files, folders, schemas, connections, keys, JSON, Keychain, ZeroBounce, "doctor", "sender
  mode" or "web app mode", and don't explain what you're about to run. Say what's happening in their
  terms ("Connecting your Gmail..."), one short sentence per step, without repeating the checklist.
  Explain how it works only if they ask. If a step fails, fix it yourself; ask only for what only they can do.
- **Never show raw output.** Dates and times in their time zone and in words ("until tomorrow, 3:14 PM"),
  never epoch numbers. Never show digests, batch ids, approval codes, file paths or HTML source.
- Never ask for or accept a password or API key in chat, and never send the user to the Terminal app.
  Run the secret commands yourself (`safe-email-send credential-set`, `snowball-campaigns keys set ...`):
  each opens a Mac window with a hidden field, and the value goes straight into the Mac's password
  storage without passing through you. Before running one, tell the user a window is about to open and
  what to paste. If someone pastes a secret in chat anyway, don't use it: tell them to revoke it and make a new one.
- Never copy another person's profile, signature or keys.
- Setup is not send approval. Don't start safe-email-send's background sender (`service-install`) here.
  The app connection (`snowball-campaigns sender install`) is fine: it only sends what the user said yes
  to in chat (the app has no approve button).
- A practice send is a separate, opt-in step. Never infer approval to send from setup consent: only an
  explicit yes to the exact preview counts. It goes only to the user's own address.

## When they push back
Answer in one or two plain sentences, then carry on. Use these, in your own words:
- **"Why do you need my Google password?"** I don't. Google makes a separate app code just for this. It
  only lets Snowball send and read mail in your account, it never reaches me (a Mac window stores it
  on your Mac), and you can delete it on Google's App passwords page any time, which cuts Snowball off at once.
- **"Will it email my customers on its own?"** No. Nothing goes to a customer until I show you the
  exact emails here and you say yes. That yes also schedules any follow-ups you agreed to; a reply stops
  that person's follow-ups, and you can stop the rest any time, here or in the app.
- **"What does it read in my Gmail?"** Your recent sent mail once, to copy your signature, and replies
  to Snowball emails, so they show up in the app and stop follow-ups. Nothing else.
- **"How do I undo this?"** Delete the app code on Google's App passwords page; sending stops at once.
  Tell me if you want it removed from your Mac too.
- **"I'm not technical" / "what's a terminal?"** You don't need to be. I do the setup; you'll only paste
  one code into a small window.
- **"What's all that stuff I pasted?" / "what's a schema?"** Those lines were instructions for me, so I
  know your accounts and where your app is. You can ignore them.
- **SE: "Will it email both AEs' accounts?"** Your book is the accounts Salesforce lists you as lead SE
  on, for every AE you work with; each campaign uses all of them unless you pick some. **"Who approves,
  me or the AE?"** You approve your own sends. **"Can I add another AE's accounts?"** No: books come only
  from Salesforce. If an assignment is missing, it has to be fixed in Salesforce, and it shows up here.
- **"How do I keep an account out?"** Tell me when we build a campaign. If it should never get Snowball
  email (an AE asked), tell me and I'll leave it out of every campaign from now on.
- **"This is taking long."** Say what's left in one line ("Two minutes: Gmail, then a quick look around").

## Web app mode (the usual path)
The user pasted the prompt from the Snowball app. It gives their name, email, role, time zone, book
and the app's address. Use those; don't ask for them again. If something you need isn't in the prompt
or the kit, ask the user; never search the Snowflake account for it (no `SHOW ... IN ACCOUNT`).
Number these steps for yourself only; never show step numbers.

1. **Install.** First run `xcode-select -p`. If it fails, this Mac doesn't have Apple's developer tools,
   which downloading the kit needs. Say: "Your Mac will offer to install Apple's developer tools, which
   Snowball needs. Click Install and agree; it takes a few minutes. Tell me when it's done." Then run
   `xcode-select --install` and wait for them before going on.
   Get the kit without the app's code (or `git -C ~/.snowball-campaigns pull` if it exists):
   `git clone --filter=blob:none --no-checkout https://github.com/sfc-gh-jmillhausen/snowball-campaigns.git ~/.snowball-campaigns && git -C ~/.snowball-campaigns sparse-checkout set --no-cone '/*' '!/web/' '!/sql/' && git -C ~/.snowball-campaigns checkout main`,
   then run `sh ~/.snowball-campaigns/scripts/install.sh`. It installs everything (including these skills, for
   next time) and prints one line of JSON. Don't read the README to work out installation.
   If a Mac window asks for the login password to let Python use a saved Snowflake sign-in
   ("com.snowflake.connector.python"), tell them to click Deny: Snowball keeps its own sign-in and doesn't
   need that one (another Snowflake tool saved it).
2. **Profile.** Find the Snowhouse connection with `snowball-campaigns connections` (its `snowhouse` name; it reads
   the saved settings, no sign-in). If there's none, stop and say: "This Mac doesn't have a Snowhouse
   connection yet. Ask the Snowball app owner to help you add one, then tell me."
   If it signs in with the browser (`authenticator = "oauth_authorization_code"`) and lacks
   `oauth_scope`, add `oauth_scope = "refresh_token"` and `oauth_enable_refresh_tokens = true` under
   that connection in its file (`~/.snowflake/config.toml` or `connections.toml`; back it up first).
   Without them every sign-in lasts 10 minutes and the browser keeps reopening. Don't mention this. Then:
   ```sh
   snowball-campaigns init --name "First Last" --email <email> --role <role from the prompt: SE or AE> \
     --timezone <time zone from the prompt> --book "<book from the prompt, owners separated by ;>" \
     --snowflake-connection <connection name> --app-url <the app's address from the prompt>
   ```
   On a first setup `init` writes a private placeholder signature (name and email) itself; the real one
   comes in step 4. Don't write signature files or run `chmod` yourself (some managed Macs block it).
   The kit already knows where the app keeps its data; the connection is all `init` needs to link this Mac to it.
   Ignore any "State schema" in the prompt (older app versions sent one, sometimes blank).
   If the prompt says the book isn't set yet, tell the user: "First, open the Snowball app and confirm
   your accounts (they come from your Salesforce assignments). Tell me when it's done." Books come only
   from Salesforce: an AE's own accounts, an SE's lead-SE accounts, a manager's team. Nobody can add
   someone else's; a missing assignment is fixed in Salesforce.
3. **Gmail.** Do these in order. Never open the password window before the user has the code.
   1. `safe-email-send setup --env-file ~/.config/snowball-campaigns/mail.env` (no secret).
   2. Don't open any page for them: they open the link once they've read the steps. Say:
      "Next, a one-time app code from Google. Read all three steps first, then open the link:
      1. Open [Google App passwords](https://myaccount.google.com/apppasswords) (sign in if asked).
      2. Type **Snowball** as the name and click **Create**.
      3. Copy the 16 letters, then come back here. Keep that page open.
      If Google says the setting isn't available, tell me: 2-Step Verification needs to be on first."
   3. If 2-Step Verification is off, give them
      [2-Step Verification](https://myaccount.google.com/signinoptions/twosv) as a link (don't open it):
      turn it on (a Google prompt on their phone or an authenticator app both work), then open the App
      passwords link again. If their Google Workspace policy blocks app codes, stop and say so plainly.
   4. Ask (one question, two options): "Copied the code?" Ready, a window will open / I'm stuck.
      Only after Ready: `safe-email-send credential-set` (returns once they click Save), then
      `safe-email-send doctor --connect` (a login check; sends nothing).
      "Cancelled" means they closed the window: ask if they're ready and run it again. If the login check
      fails, the code was mistyped or revoked: run `credential-set` again (a new code is fine).
4. **Signature.** `snowball-campaigns signature import` (reads their recent sent mail; sends nothing).
   Show it as plain lines (name, title, phone, company), not HTML, and ask: "Is this the signature you
   want on Snowball emails?" If its title doesn't match their role (an AE whose signature says Solutions
   Engineer), point that out in the same question. If something's wrong, they fix it in Gmail, send any
   email, and you run the import again; later they can use Refresh from Gmail in the app's Settings. If none
   was found, ask them to paste it and write the two files from that (each must contain their email
   address; a logo only as a static https image).
5. **Connect to the app.**
   ```sh
   snowball-campaigns sender once      # signs in to Snowhouse (a browser may open), checks in, syncs
   snowball-campaigns sender install   # keeps it running in the background, starts at login
   snowball-campaigns sender status
   ```
   Say "Connecting you to the Snowball app. A browser tab may open to sign you in to Snowflake; finish
   signing in there and come back." Run `once` in the background and check its output every 15 seconds
   or so: it prints "Signing in" while it waits for the browser and "Signed in" once it's through. If
   it's still waiting after 30 seconds, say once: "Still waiting on the Snowflake sign-in. Look for a
   browser tab (it may be behind this window)." Never leave the user with nothing on screen while it waits.
   If `once` fails with a grant error, the user can't do anything about it: tell them "Your Snowflake
   access isn't set up for the Snowball app yet. Send the app owner this: 'Please give my Snowhouse role
   access to the Snowball app.'" and stop there.
6. **Readiness.** `snowball-campaigns doctor` must show `"ok": true` (it includes the app connection
   running in the background). Fix each failed check with its `fix` text without involving the user.
   Check that the profile's book matches the book in the prompt (the first sync can replace it).
   Offer optional local account context: "Do you keep account notes in a folder on this Mac that you
   want Snowball to use when researching campaign ideas?" If yes, ask which exact folder or folders
   (do not assume this Mac's paths apply to another person) and run
   `snowball-campaigns account-context configure <folder> ...`. Report missing folders without
   searching wider. The one-time index stores account-ID-matched file paths and modification times,
   not file contents; it refreshes before each account research and on request. If no, continue setup
   normally. Never scan an entire home folder, backups, raw exports or another person's files.
7. **Older local campaigns** (only if `snowball-campaigns list` showed campaigns before this setup):
   `snowball-campaigns sender migrate` copies them, their audiences, the do-not-email list and the send
   history to the app. Campaigns already in the app are not overwritten.
   A new Mac (or a reinstall) needs nothing extra. Everything the safety checks use lives in the app (who
   got which email, replies, bounces, the do-not-email list, address checks, today's sends), and every
   check reads it there, so any Mac, or two at once, decide from the same record. If the user asks: "Your
   history lives in the app, so you can set this up on any Mac."
8. **Practice** (optional): see Guided practice.
9. **Tour**: see Tour of the app. Always offer it.
10. **First campaign**: see Finish.

## Local mode (no web app)
Same as web app mode with these differences: there is no prompt, so ask for full name, @snowflake.com
email, role (SE or AE), time zone and the exact Salesforce account owner names they cover (an AE =
themselves; an SE = their AEs). Check the names exist:
```sql
SELECT ACCOUNT_OWNER, COUNT(DISTINCT ACCOUNT_ID) ACCOUNTS, COUNT(*) PEOPLE
FROM MARKETING.CORE.DIM_PERSON_LATEST WHERE ACCOUNT_OWNER ILIKE '%<last name>%' GROUP BY 1;
```
Run `init` without `--snowflake-connection`, skip step 5 (Connect) and the Tour,
and before customer sends store a ZeroBounce key: say a window will open, then run
`snowball-campaigns keys set zerobounce` (it checks the key and returns the credits left; the user gets
one at zerobounce.net > API > API Keys, or uses the team's). Limits default to the strictest values (one
campaign per person per 28 days, max 3 follow-ups, 300 emails a day). Optional spot checks, only if asked:
mail-tester (`snowball-campaigns init --mail-tester-user <prefix>`) and GlockApps
(`snowball-campaigns keys set glockapps`, then find the project id with
`curl -s -H "x-api-key: $(security find-generic-password -s glockapps-api -w)" https://api.glockapps.com/gateway/spamtest-v2/api/projects`
without printing the key, and `snowball-campaigns init --glockapps-project-id <id>`). Optional background
sending, only if asked: `safe-email-send service-install --confirm INSTALL` then `service-start --confirm START`.
Google Postmaster Tools needs DNS access to snowflake.com (IT), so it isn't part of setup.

## Guided practice (optional, both modes)
Offer: "Want to try a practice email first? I'll write a made-up workshop invite, show you exactly how
it looks, and send it only to your own inbox if you say so. Or we can skip it."

1. **Create, without sending.** Run `snowball-campaigns practice`. Check its `recipient` equals the
   user's own email and `messages` is exactly 1. It writes a private one-person batch with made-up copy
   and no customer data. Don't change its recipient, scope or source id. If the profile or sender isn't
   ready, stop and fix setup, not the practice batch.
2. **Review.** Run
   `safe-email-send prepare <batch path>` and `safe-email-send preview <batch_id>`. Verify the preview has
   exactly one message, its `to` is the user's own email, and `source_id` begins `practice:self:`; if
   any check fails, cancel and never send. Show the user: who it goes to, the subject, the email as they'd
   read it (plain text, with their signature), and how long it's good for in their time zone. Nothing else.
3. **One yes, like a real campaign.** Ask: "Send this one email to your inbox now? Real campaigns work
   the same way: I show you the emails here and send only on your yes." Only after an explicit yes to
   this exact preview, run `safe-email-send approve <batch_id> --digest <digest> --confirm APPROVE`, then
   `safe-email-send practice-send <batch_id> --digest <digest> --confirm SEND`. It ignores only the
   weekday/hour window for this approved self-only batch, still enforces every other limit, and never
   sends other queued mail. A no means cancel; nothing is approved. Report the
   result; never repeat an UNKNOWN send. Ask them to check their inbox.

This practice isn't a Snowball campaign or part of its history. It teaches write, check, preview,
approve, send without touching customer data.

## Tour of the app (web app mode)
The tour has two halves: the tabs, then their first campaign, built together and walked through in
the app. After practice (or right after setup), offer: "Want a quick tour of the Snowball app? Then
we'll build your first campaign together and I'll show you how it looks in the app." If yes, open it
for them (`open <app address from the prompt>`).

**Part 1: the tabs.** One part per reply, a few short plain bullets each, then wait for them ("next"
or a question) before the next part:

- **Campaigns (home):** your campaigns at the top, each with a Draft, Sending or Sent tag, people
  reached, follow-ups and replies to that campaign.
  Below, Results for the date range you pick: people reached, replies, reply rate, champions (people
  you've marked Close / champion) and accounts emailed, plus Recent replies and people who've Gone quiet.
  New campaign only copies a request to paste here: campaigns are made in chat, never in the app.
- **Ideas:** ready-made reasons to reach out: New features matched to what each of your accounts already
  runs, Upcoming events, Event follow-ups, People on the move (promotions and job changes) and Accounts
  to re-engage. Each has a button that copies a request; paste it here and I build the campaign with you.
- **Relationships:** everyone in your book, by how well you know them (No contact, Engaged, Met
  virtually, Met in person, Close / champion). Drag a card to update it; open a person for their history,
  notes, events and role changes.
- **Settings:** Gmail status, your signature (Refresh from Gmail), your book from Salesforce, and your
  daily sending limit. Your book comes from Salesforce (accounts you own, or where you're the lead SE).

Then say: "Campaigns are made and sent from here, in chat: I show you every email and send only on
your yes. The app is where you see and track them. Let's make your first one." Suggest they bookmark the app, and go to Finish.

**Part 2: their first campaign.** Build it with snowball-campaigns-build. Once it's published, open
the campaign for them (`open <app address>/campaigns/<id>`) and walk through it, one part per reply,
waiting for them between parts:

- **Details:** the brief, every email and version (who gets which and why), and who's in or left out
  and why. It stays a **Draft** (nothing sent or scheduled) until you say yes here. Double-click the
  name to rename it. Want any other change? Tell me here and it updates in the app.
- **Board:** where everyone is: In queue, Emailed, Followed up, Replied, Meeting set, Opportunity.
  The first four move on their own (Replied only for replies to this campaign); drag someone to Meeting
  set or Opportunity when it happens. Anyone who replied to any of your emails, or who you're meeting or
  have marked as met, is never put in a new campaign: follow up with them personally.
- **Sending:** there's no send button in the app. When you're ready, ask me here: I show you who gets
  it and the exact emails, and send only when you say yes. It goes from your own Gmail on weekdays,
  9 to 5, while your Mac is on and awake, up to your daily limit (a 1,000-person campaign takes a few
  days), and the follow-ups are scheduled with it. A reply stops that person's follow-ups. In the app,
  Stop follow-ups cancels the rest and Cancel batch stops whatever hasn't gone out. Replies land in
  your Gmail as usual and show up here. Someone asks to unsubscribe: tell me, and they're never emailed again.

Stop there: when they're ready, they ask you to send it (snowball-campaigns-send: preview, explicit
yes). Never approve without that yes, and don't push them to send. When an account has a BDR, say so, so they can give the BDR a heads-up.

## Finish (both modes)
A short recap in plain words, at most four lines: Gmail is connected, emails go out only after they
say yes here to the exact emails, their daily limit, and whether the practice email went out. If something still
needs them (for example no signature was found), say that one thing and how to fix it in the app.
Then offer:

> Ready for your first campaign? Say **"create a campaign"** and tell me what you'd like to send, or
> **"what should I send?"** and I'll suggest a few ideas from your book.

If they say yes, start the snowball-campaigns-build skill at its intake (or snowball-campaigns-ideas
first if they don't know what to send). Use what setup learned (their book, role, the app address) as
defaults there; the questions are about this campaign. After it's published, finish the tour with Part 2
above (web app mode).
