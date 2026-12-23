---
name: snowball-campaigns-reset
description: "Wipe Snowball from this Mac so setup can be tried again from scratch: an onboarding test, a fresh start, or handing the Mac to someone else. Lists what it removes and asks first. Use when someone says wipe Snowball, reset Snowball on this Mac, clean up for an onboarding test, start setup over, uninstall Snowball, or remove the kit."
---

# Wipe Snowball from this Mac

Removes only what setup put on this Mac. The app keeps everything that matters: campaigns, who got
which email, replies, bounces and the do-not-email list live in Snowhouse, so nothing is lost and
setting up again (here or on another Mac) picks it all back up. Snowflake connections, other Snowflake
tools and any development copy of the repo (`~/snowball-campaigns`) are never touched.

Same voice as setup: plain words, no commands, file paths, JSON or tool names in what you say.

## Steps
1. **List, without removing.** Run `snowball-campaigns reset`. Tell the user, in a few short bullets,
   what goes: the background connection to the app, the Gmail app code saved on this Mac, their
   Snowball settings and signature, and (unless they only want a quick re-run) the Snowball download
   itself and its skills, including this one. Mention anything under `left_alone` in plain words (for
   example "your own ZeroBounce key stays; say so if you want it gone too").
   If it returns a `warning`, approved emails are still waiting to go out and a wipe drops them. Say
   how many and stop: wait for them to send, or cancel the batch in the app, unless the user clearly
   wants to drop them (then add `--force` below).
2. **Ask once** with the question tool, three options:
   - **Wipe everything** (the default for an onboarding test): `snowball-campaigns reset --confirm RESET`
   - **Keep the download** (faster: settings, Gmail and the connection only, then setup again):
     `snowball-campaigns reset --confirm RESET --keep-install`
   - **Cancel**: nothing is removed.
   Add `--keys` only if they asked to remove their own ZeroBounce or GlockApps key.
   Never run `--confirm RESET` without that answer.
3. **Run it** and report in one or two lines what was removed. If `errors` isn't empty, say what's
   left in plain words and fix what you can.
4. **For a truly fresh start**, tell them the two things a Mac wipe can't do:
   - The Google app code still exists in their Google account. To make a new one during setup, they
     can delete the old one on [Google App passwords](https://myaccount.google.com/apppasswords)
     (optional: setup works either way).
   - To see the app's welcome screens again, an admin turns on **Test mode** (Settings, Admin) for
     their own run-through, or uses **Reset onboarding** on the People using Snowball page for
     someone else. Test mode saves nothing; turn it off when done.
5. **Start over:** to run setup again, open the Snowball app's **Settings**, find **Set up your sender
   with Cortex Code**, click **Copy prompt for Cortex Code** and paste it here (a brand-new user gets the
   same request on the last welcome screen). After a full wipe that request reinstalls everything,
   these skills included.
