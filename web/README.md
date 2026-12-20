# Snowball Campaigns (web app)

The Snowhouse-hosted front door for Snowball Campaigns. Each SE or AE signs in with their Snowflake
login and sees only their own book: see each campaign Cortex Code built, every email and who gets it,
and track replies on a pipeline board. Sends are approved in Cortex Code, not here (the app keeps only
Cancel batch and Stop follow-ups). Nothing sends from Snowflake. Sending runs
on each person's Mac through the sender bridge (`snowball-campaigns sender`), with their own Gmail.

## How it fits together

| Piece | Where | Does |
| --- | --- | --- |
| This app (Next.js, SAR) | Snowhouse `APPS.PUBLIC`, owner role `SALES_ENGINEER` | UI, campaign state, copy check, Cortex drafting, cancel and stop |
| State tables `SC_*` | `SC_STATE_SCHEMA` (set in the deploy manifest) | Campaigns, audiences, batches, sender ledger mirror, jobs |
| Sender bridge | Each user's Mac (launchd) | Audience query and guardrails, ZeroBounce, tests, sending, reply sync |

- **Identity:** the ingress header `sf-context-current-user`, mapped to an email by
  `MDM.MDM_INTERFACES.DIM_EMPLOYEE`. Every state query filters on that email server-side.
- **Your accounts:** revenue accounts and their AE/lead SE from
  `SALES.RAVEN.D_SALESFORCE_ACCOUNT_CUSTOMERS`, employee names from
  `SALES.RAVEN.RAVEN_EMPLOYEE_WITH_REPORTING_CHAIN`, and contact counts and org charts from
  `SALES.RAVEN.DIM_PERSON_LATEST_VIEW`. The app's owner role can read these; it can't read
  `MARKETING.CORE.DIM_PERSON_LATEST`, so audiences are built by the bridge under the user's own login.
- **Guardrails:** one source of truth, the Python kit (`src/snowball_campaigns/guardrails.py`), run by
  the bridge when it builds the audience, builds a batch, and again right before it sends.
- **Bridge access:** `SC_AGENT_PULL` / `SC_AGENT_PUSH` are owner's-rights procedures that resolve the
  caller with `CURRENT_USER()`, so a laptop can only read and write its own rows.
- **Parity:** `lib/render.ts`, `lib/lint.ts` and `lib/hash.ts` mirror the Python renderer, copy check and
  copy hash. `__tests__/lib/parity.test.ts` compares them on fixtures from `scripts/parity_fixture.py`.

## Run and deploy

```sh
npm ci --include=dev
SC_STATE_SCHEMA=DB.SCHEMA npm run dev      # uses your default Snowflake connection
npm test && npx tsc --noEmit && npm run build
```

For a named local Snowhouse profile, run
`SC_STATE_SCHEMA=DB.SCHEMA SC_DEV_CONNECTION=<connection-name> SC_DEV_ROLE=<role> npm run dev -- -p 8000`
and open `http://localhost:8000/welcome`. This selects the local role only; deployed apps
still use their service identity. The first OAuth connection may take a minute. If it fails,
the welcome page shows a retry button instead of continuing to spin.

Deploy: copy `app.template.yml` to `app.yml` (untracked) and set `SC_STATE_SCHEMA`, run
`snow app setup --app-name=snowball_campaigns --role SALES_ENGINEER`, then `snow app deploy`. Create the
tables first by running `../sql/schema.sql` in that schema as the owner role. Users need USAGE on the
schema and the `SC_AGENT_*` procedures for their bridge to connect.

Pitfalls: keep `next.config.mjs`'s workspace-root pin; never fall back to a default identity when the
ingress header is missing; Next.js route and page files may only export route handlers and the page.

## Design

The hosted app follows the original local Snowball UI: cool gray background, white cards, Snowflake
blue accents, Lato, and an icon rail that slides open on hover. New users get a full-page onboarding
flow. The campaign, audience, send and board pages use the same visual language as the local app.
The sender badge reports the latest laptop check-in, and each batch shows when it was prepared.
