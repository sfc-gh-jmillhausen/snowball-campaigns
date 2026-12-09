---
name: snowball-campaigns-setup
description: "First-time setup for snowball-campaigns, the campaign email kit: install the CLI and sender, profile (name, book, limits), Gmail app password, signature, ZeroBounce, mail-tester and GlockApps keys, then a connection check and a test email to yourself. Use when someone says set up snowball-campaigns, install the campaign kit, or doctor fails."
---

# snowball-campaigns setup

One-time, per person, about 15 minutes. Nothing here sends to customers.

**Two modes:**
- **Sender mode**: the user came from the Snowball web app's "Connect your Gmail" prompt. It names their
  email and the app's state schema. Follow "Sender mode" below. The app already knows their book and
  limits, so skip the profile questions.
- **Local mode** (no web app): follow "Steps".

## Rules
- Never ask for or accept a password or API key in chat. The user stores secrets in their own Terminal (suggest `! <command>` so it runs in this session's terminal, hidden prompt only).
- Never copy another person's profile, signature or keys.
- Setup is not send approval. Don't start safe-email-send's background sender (`service-install`) here.
  The bridge (`snowball-campaigns sender install`) is fine: it only sends batches the user approved in the app.

## Sender mode

1. **Install** as in step 1 below (clone or `git pull` the repo first if the prompt asked).
2. **Signature** as in step 2.
3. **Minimal profile** (the app owns book, limits and tests; the bridge syncs them down):
   ```sh
   snowball-campaigns init --name "First Last" --email <email from the prompt> \
     --state-schema <schema from the prompt> --snowflake-connection <their Snowhouse connection name> \
     --book "<any one owner name; replaced on first sync>" \
     --signature-html ~/.config/snowball-campaigns/signature.html --signature-text ~/.config/snowball-campaigns/signature.txt
   ```
   Find the connection name with `snow connection list` (the Snowhouse one, `SFCOGSOPS-SNOWHOUSE...`).
4. **Sender**, **ZeroBounce** as in steps 4 and 5. mail-tester and GlockApps are optional here; set them
   up only if the user wants to require them (Settings in the app).
5. **Connect:**
   ```sh
   snowball-campaigns sender once      # signs in to Snowhouse (a browser may open), checks in, syncs the ledger
   snowball-campaigns sender install   # keeps it running in the background, starts at login
   snowball-campaigns sender status
   ```
   The app's sender badge turns green within a minute. If `once` fails with a grant error, the user's
   role needs USAGE on the state schema and its SC_AGENT_* procedures; tell them to ask the app owner.
6. **Existing local campaigns** (someone who used the local app before): `snowball-campaigns sender migrate`
   copies campaigns, audiences, the do-not-email list and the full send ledger to the app. Campaigns
   already in the app are not overwritten.
7. **Ready for the first campaign**: see "Finish" below.

## Steps

1. **Install** (repo root = folder with this repo's `pyproject.toml`):
   ```sh
   uv tool install --editable <repo>/vendor/safe-email-send
   uv tool install --editable <repo>
   snowball-campaigns --version && safe-email-send --version
   ```
   No `uv`? `brew install uv` first.

2. **Signature.** Ask the user to paste their Gmail signature, or create two private files from it:
   `~/.config/snowball-campaigns/signature.html` (simple HTML; logo only as a static https image) and
   `~/.config/snowball-campaigns/signature.txt`. Each must contain their email address.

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
   1,000 from the app's Setup page.

4. **Sender.** Gmail app password: the user creates one at https://myaccount.google.com/apppasswords
   (needs 2-Step Verification; stop if their Google Workspace policy blocks it). Then they run:
   ```sh
   safe-email-send setup --env-file ~/.config/snowball-campaigns/mail.env
   safe-email-send credential-set          # user types it into the hidden prompt
   safe-email-send doctor --connect        # login check only, sends nothing
   ```

5. **ZeroBounce** (required, checks every address before send). User gets an API key at zerobounce.net
   (or the team's shared key), then in Terminal:
   `security add-generic-password -s zerobounce-api -a "$USER" -w`

6. **mail-tester.com** (optional spot check): user creates an account, picks a prefix, buys the API plan.
   `snowball-campaigns init --mail-tester-user <prefix>`

7. **GlockApps** (optional spot check; free plan has 2 tests a month): user creates an account with API access,
   copies the API key, then `security add-generic-password -s glockapps-api -a "$USER" -w`.
   Find the project id: `curl -s -H "x-api-key: $(security find-generic-password -s glockapps-api -w)" https://api.glockapps.com/gateway/spamtest-v2/api/projects`
   (run it in their Terminal; don't echo the key), then `snowball-campaigns init --glockapps-project-id <id>`.
   Only lint is required before sending unless the user asks to require these: `snowball-campaigns init --tests mail_tester,glockapps`.

8. **Check:** `snowball-campaigns doctor` must show `"ok": true`. Fix each failed check with its `fix` text.
   The app's Settings page shows the same checklist.

9. **Self-test email.** Build a one-message batch to the user's own address, `safe-email-send prepare`,
   `preview`, show it, approve on their OK, `safe-email-send send-now --confirm SEND`. Confirm it arrived.

10. Optional background sending (sends approved mail 9 to 5 weekdays while the laptop is awake):
    `safe-email-send service-install --confirm INSTALL` then `service-start --confirm START`, only if the user asks.

Google Postmaster Tools needs DNS access to snowflake.com (IT), so it isn't part of setup.

## Finish (both modes)
End every setup with a short recap (sender connected, ZeroBounce key stored, daily cap) and this offer:

> You're set up and ready to run your first campaign. Say **"create a campaign"** and I'll walk you
> through a few quick questions (what you're sending, who it's for, the ask), or **"what should I send?"**
> for ideas from your book.

If they say yes, start the snowball-campaigns-build skill at its intake step. Don't skip the intake
just because setup gave you their book: the questions are about this campaign.
