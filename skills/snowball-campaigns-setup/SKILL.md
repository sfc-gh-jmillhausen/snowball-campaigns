---
name: snowball-campaigns-setup
description: "First-time setup for snowball-campaigns, the campaign email kit: install the CLI and sender, profile (name, book, limits), Gmail app password, signature, ZeroBounce, mail-tester and GlockApps keys, then a connection check and a test email to yourself. Use when someone says set up snowball-campaigns, install the campaign kit, or doctor fails."
---

# snowball-campaigns setup

One-time, per person, about 15 minutes. Nothing here sends to customers.

## Rules
- Never ask for or accept a password or API key in chat. The user stores secrets in their own Terminal (suggest `! <command>` so it runs in this session's terminal, hidden prompt only).
- Never copy another person's profile, signature or keys.
- Setup is not send approval. Don't start the background sender here.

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
   300 emails/day). They can be made stricter, never looser.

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

6. **mail-tester.com** (required): user creates an account, picks a prefix, buys the API plan.
   `snowball-campaigns init --mail-tester-user <prefix>`

7. **GlockApps** (required by default): user creates an account with API access (paid or pay-per-test),
   copies the API key, then `security add-generic-password -s glockapps-api -a "$USER" -w`.
   Find the project id: `curl -s -H "x-api-key: $(security find-generic-password -s glockapps-api -w)" https://api.glockapps.com/gateway/spamtest-v2/api/projects`
   (run it in their Terminal; don't echo the key), then `snowball-campaigns init --glockapps-project-id <id>`.
   If they choose to skip GlockApps for now: `snowball-campaigns init --tests mail_tester` (lint always stays on). Say that this lowers the bar.

8. **Check:** `snowball-campaigns doctor` must show `"ok": true`. Fix each failed check with its `fix` text.
   The app's Setup screen shows the same checklist: `snowball-campaigns app`.

9. **Self-test email.** Build a one-message batch to the user's own address, `safe-email-send prepare`,
   `preview`, show it, approve on their OK, `safe-email-send send-now --confirm SEND`. Confirm it arrived.

10. Optional background sending (sends approved mail 9 to 5 weekdays while the laptop is awake):
    `safe-email-send service-install --confirm INSTALL` then `service-start --confirm START`, only if the user asks.

Google Postmaster Tools needs DNS access to snowflake.com (IT), so it isn't part of setup.
