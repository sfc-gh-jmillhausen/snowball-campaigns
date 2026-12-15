---
name: snowball-campaigns-setup
description: "First-time setup for snowball-campaigns, the campaign email kit: install the CLI and sender, profile (name, book, limits), Gmail app password, signature, ZeroBounce, mail-tester and GlockApps keys, then a connection check and a test email to yourself. Use when someone says set up snowball-campaigns, install the campaign kit, or doctor fails."
---

# snowball-campaigns setup

One-time, per person. Nothing here sends to customers.

Open with: "Welcome to Snowball. I'll connect your Gmail; the only thing I'll need from you is one
password from Google. Then we can practice with one email to your own inbox. Nothing goes to customers
during setup." Keep each update to one short sentence with the next action; don't repeat the full
checklist at every step.

**Two modes:**
- **Sender mode**: the user came from the Snowball web app's "Connect your Gmail" prompt. It names their
  email and the app's state schema. Follow "Sender mode" below. The app already knows their book and
  limits, so skip the profile questions.
- **Local mode** (no web app): follow "Steps".

## Rules
- Keep the machinery out of sight. The user is a salesperson: don't name tools, commands, files,
  folders, schemas, keys, ZeroBounce, Keychain internals or "sender mode", and don't explain what
  you're about to run. Say what's happening in their terms ("Connecting your Gmail..."). Explain how
  it works only if they ask. If a step fails, fix it yourself; ask them only for what only they can do.
- Never ask for or accept a password or API key in chat, and never send the user to the Terminal app.
  Run the secret commands yourself (`safe-email-send credential-set`, `snowball-campaigns keys set ...`):
  each opens a macOS window with a hidden field, and the value goes straight into the Keychain without
  passing through you. Before running one, tell the user a window is about to open and what to paste.
  If someone pastes a secret in chat anyway, don't use it: tell them to revoke it and make a new one.
- Never copy another person's profile, signature or keys.
- Setup is not send approval. Don't start safe-email-send's background sender (`service-install`) here.
  The bridge (`snowball-campaigns sender install`) is fine: it only sends batches the user approved in the app.
- A practice send is a separate, opt-in step. Never infer approval to send from setup consent or
  approval of a preview. It goes only to the sender's own configured address.

## Sender mode

1. **Install**: run `sh ~/snowball-campaigns/scripts/install.sh` (clone or `git pull` the repo first
   if the prompt asked). It installs uv if needed, both tools, and this kit's skills in Cortex Code, and
   prints one line of JSON. Don't read the README or skill files to work out installation.
2. **Signature**: write the placeholder from step 2 now; the real one is imported after step 4.
3. **Minimal profile** (the app owns book, limits and tests; the bridge syncs them down):
   ```sh
   snowball-campaigns init --name "First Last" --email <email from the prompt> \
     --state-schema <schema from the prompt> --snowflake-connection <their Snowhouse connection name> \
     --book "<any one owner name; replaced on first sync>" \
     --signature-html ~/.config/snowball-campaigns/signature.html --signature-text ~/.config/snowball-campaigns/signature.txt
   ```
   Find the connection name with `snow connection list` (the Snowhouse one, `SFCOGSOPS-SNOWHOUSE...`).
   If it signs in with the browser (`authenticator = "oauth_authorization_code"`) and lacks
   `oauth_scope`, add `oauth_scope = "refresh_token"` and `oauth_enable_refresh_tokens = true` under
   that connection in its file (`~/.snowflake/config.toml` or `connections.toml`; back it up first).
   Without them every sign-in lasts 10 minutes and the browser keeps reopening. Don't mention this.
4. **Sender** as in step 4. Skip step 5: address checks use the team's ZeroBounce key, which the
   Snowball app supplies automatically. Don't mention ZeroBounce or ask for any key besides the Gmail
   app password. mail-tester and GlockApps are optional spot checks;
   set them up only if the user asks for them.
5. **Connect:** first say: "Your Mac may ask if Python can use your Keychain. That's your saved
   Snowflake sign-in: type your Mac password and click Always Allow (not Allow), and it won't ask again."
   ```sh
   snowball-campaigns sender once      # signs in to Snowhouse (a browser may open), checks in, syncs the ledger
   snowball-campaigns sender install   # keeps it running in the background, starts at login
   snowball-campaigns sender status
   ```
   Settings > Gmail shows "Sending works" and "Reading replies works" within a minute. If `once` fails with a grant error, the user's
   role needs USAGE on the state schema and its SC_AGENT_* procedures; tell them to ask the app owner.
6. **Existing local campaigns** (someone who used the local app before): `snowball-campaigns sender migrate`
   copies campaigns, audiences, the do-not-email list and the full send ledger to the app. Campaigns
   already in the app are not overwritten.
7. **Practice and finish**: use the guided self-send and closing prompt below.

## Steps

1. **Install**: `sh <repo>/scripts/install.sh` (repo root = folder with this repo's `pyproject.toml`).
   It installs uv if it's missing (no Homebrew needed; uv brings its own Python), both tools, and the
   kit's skills, then prints their versions. Never ask the user to install Python.

2. **Signature.** Don't ask the user for it yet. Write a placeholder so the sender can be configured:
   `~/.config/snowball-campaigns/signature.txt` with their name and email on two lines, and
   `~/.config/snowball-campaigns/signature.html` with `<div>Name<br>email</div>` (private files,
   `chmod 600`). After the Gmail app password is stored (step 4), copy the real one from Gmail:
   ```sh
   snowball-campaigns signature import    # reads your Gmail Sent mail, read-only; sends nothing
   ```
   Show them the imported signature. If it says none was found (nothing composed in Gmail recently),
   then ask them to paste it and write the two files from that. Each must contain their email address;
   the logo only as a static https image. In the web app it shows in Settings > Gmail, with "Refresh
   from Gmail" for later changes.

3. **Profile.** Ask for: full name, @snowflake.com email, role (SE/AE), timezone, and their book:
   the exact Salesforce account owner names they cover (an AE = themselves; an SE = their AEs).
   Check the names exist:
   ```sql
   SELECT ACCOUNT_OWNER, COUNT(DISTINCT ACCOUNT_ID) ACCOUNTS, COUNT(*) PEOPLE
   FROM MARKETING.CORE.DIM_PERSON_LATEST WHERE ACCOUNT_OWNER ILIKE '%<last name>%' GROUP BY 1;
   ```
   Then (book names separated by `;`):
   ```sh
   snowball-campaigns init --name "First Last" --email first.last@snowflake.com --role SE \
     --book "Owner One;Owner Two" --timezone America/Los_Angeles \
     --signature-html ~/.config/snowball-campaigns/signature.html --signature-text ~/.config/snowball-campaigns/signature.txt
   ```
   Limits default to the strictest values (one campaign per person per 28 days, max 3 follow-ups,
   300 emails/day by default). They can be made stricter, never looser; the daily cap can go up to
   1,000 from the app's Settings page.

4. **Sender.** Do these in order. Never open the password window before the user has the password.
   1. Configure (no secret): `safe-email-send setup --env-file ~/.config/snowball-campaigns/mail.env`
   2. Open Google's page for them yourself: `open "https://myaccount.google.com/apppasswords"`. Then say:
      "I opened Google's App passwords page. Name it Snowball, click Create, and copy the 16 letters.
      If Google says the setting isn't available, 2-Step Verification is off: I'll open that page."
   3. If 2-Step Verification is off: `open "https://myaccount.google.com/signinoptions/twosv"`. Tell them
      to turn it on (Google prompt on their phone or an authenticator app both work), then reopen the
      App passwords page. If their Google Workspace policy blocks app passwords, stop and say so.
   4. Ask (one question, two options): "Copied the password?" Ready, a window will open / I'm stuck.
      Only after Ready:
   ```sh
   safe-email-send credential-set          # opens the password window; returns once they click Save
   safe-email-send doctor --connect        # login check only, sends nothing
   snowball-campaigns signature import     # now replace the placeholder signature (step 2)
   ```
   "Cancelled" means they closed the window: ask if they're ready and run it again. If the login check
   fails, the password was mistyped or revoked: run `credential-set` again (a new app password is fine).

5. **ZeroBounce** (local mode only; with the Snowball app the team key is supplied, so skip this).
   Every address is checked before a customer send. The user gets an API key at
   zerobounce.net > API > API Keys, or uses the team's shared key. Say a window will pop up, then run
   `snowball-campaigns keys set zerobounce`. It checks the key with ZeroBounce before saving and
   returns the credits left. If they don't have a key yet, carry on with setup and the practice email
   (neither needs it), and say that customer sends wait until the key is saved.

6. **mail-tester.com** (optional spot check): user creates an account, picks a prefix, buys the API plan.
   `snowball-campaigns init --mail-tester-user <prefix>`

7. **GlockApps** (optional spot check; free plan has 2 tests a month): user creates an account with API access,
   copies the API key, then you run `snowball-campaigns keys set glockapps` (same window).
   Find the project id yourself: `curl -s -H "x-api-key: $(security find-generic-password -s glockapps-api -w)" https://api.glockapps.com/gateway/spamtest-v2/api/projects`
   (never print the key itself), then `snowball-campaigns init --glockapps-project-id <id>`.
   Only lint is required before sending unless the user asks to require these: `snowball-campaigns init --tests mail_tester,glockapps`.

8. **Check:** `snowball-campaigns doctor` must show `"ok": true`. Fix each failed check with its `fix` text.
   Sending turns on by itself when the user approves a batch in the app, and off once nothing is queued.

9. **Practice and finish**: use the guided self-send and closing prompt below.

10. Optional background sending (sends approved mail 9 to 5 weekdays while the laptop is awake):
    `safe-email-send service-install --confirm INSTALL` then `service-start --confirm START`, only if the user asks.

Google Postmaster Tools needs DNS access to snowflake.com (IT), so it isn't part of setup.

## Guided practice (optional, both modes)
Offer: "Want to try a practice campaign? We'll draft a fictional workshop invite, review one email,
and send it only to your inbox if you approve. Or we can skip this." If they skip, go to Finish.

1. **Create, without sending.** Run `snowball-campaigns practice`. Check its `recipient` equals the
   configured user's email and `messages` is exactly 1. It writes a private `scope: individual`
   batch with fictional copy, no Salesforce contacts, no audience query and no imported data.
   Don't modify its recipient, scope or source id. If the profile or sender isn't ready, stop and
   fix setup, not the practice batch.
2. **Review.** Run `safe-email-send prepare <batch path>` and `safe-email-send preview <batch_id>`.
   Verify again that the preview has exactly one message, its `to` is the user's own email, and
   `source_id` begins `practice:self:`. Show the exact subject, text and HTML (with the user's
   signature), recipient, expiry and digest. If any check fails, cancel; never proceed to send.
   Check `safe-email-send status` first. If `enabled` is true, a campaign is still sending: tell the
   user the practice can run once it finishes, and don't pause it.
3. **Approve this exact preview.** Ask separately whether to approve this batch. Only after a yes,
   run `safe-email-send approve <batch_id> --digest <digest> --confirm APPROVE`. Approval alone
   does not send this practice email.
4. **Send one to yourself.** Ask separately: "Send this one practice email to your own inbox now?"
   `practice-send` ignores only the weekday/hour window for this approved self-only batch. It still
   enforces caps, spacing, suppression, sync freshness and reply holds. Don't run `resume`. After the
   user's explicit yes, run
   `safe-email-send practice-send <batch_id> --digest <digest> --confirm SEND`.
   It targets this batch only and never drains other queued mail.
   Report the result; do not repeat an UNKNOWN send. Ask the user to check their inbox.

This practice batch is not a Snowball campaign or part of its send history. The exercise teaches
the create -> check -> preview -> approve -> send path without touching customer data.

## Finish (both modes)
End with a short recap in plain words for a salesperson, at most four lines: Gmail is connected,
emails go out only after they approve them in the app, their daily limit, and whether the practice
email went out. Leave out tool names, file paths, schema names, commands and "doctor". If something
still needs them (for example no signature was found), say that one thing and how to fix it in the app.
Then this offer:

> You're set up and ready to run your first campaign. Say **"create a campaign"** and I'll walk you
> through a few quick questions (what you're sending, who it's for, the ask), or **"what should I send?"**
> for ideas from your book.

If they say yes, start the snowball-campaigns-build skill at its intake step. Don't skip the intake
just because setup gave you their book: the questions are about this campaign.
