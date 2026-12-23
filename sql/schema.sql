-- Snowball Campaigns shared state. Run in the schema the app's SC_STATE_SCHEMA names, as the app's owner role.
-- Every row is keyed by OWNER_EMAIL. The web app writes with owner's rights and filters on the
-- signed-in user; the laptop sender only goes through the SC_AGENT_* procedures, which resolve the
-- caller from CURRENT_USER() so nobody can read or write another person's rows.

CREATE TABLE IF NOT EXISTS SC_PROFILE (
  OWNER_EMAIL STRING NOT NULL PRIMARY KEY,
  LOGIN STRING, NAME STRING, FIRST_NAME STRING, INTRO STRING,
  TIMEZONE STRING DEFAULT 'America/Los_Angeles',
  BOOK ARRAY,                     -- account owner names whose accounts this person emails
  ROLE STRING,                    -- SE | AE | SE+AE, detected from Salesforce data
  LIMITS VARIANT,                 -- stricter-only overrides of the defaults
  REQUIRED_TESTS ARRAY,
  TEST_ONBOARDING BOOLEAN DEFAULT FALSE,   -- testing aid: show the first sign-in on every page load
  SIGNATURE_HTML STRING, SIGNATURE_TEXT STRING, SIGNATURE_AT TIMESTAMP_TZ,  -- copied from Gmail Sent mail by the sender
  IMPORT_RULES ARRAY,             -- legacy source_id prefixes mapped to campaigns
  ONBOARDED_AT TIMESTAMP_TZ, UPDATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(),
  LAST_SEEN_AT TIMESTAMP_TZ          -- last time they opened the app (for the People using Snowball page)
);

CREATE TABLE IF NOT EXISTS SC_CAMPAIGN (
  OWNER_EMAIL STRING NOT NULL, CAMPAIGN_ID STRING NOT NULL,
  SPEC VARIANT NOT NULL, ARCHIVED BOOLEAN DEFAULT FALSE,
  CREATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(), UPDATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(),
  PRIMARY KEY (OWNER_EMAIL, CAMPAIGN_ID));

CREATE TABLE IF NOT EXISTS SC_AUDIENCE (
  OWNER_EMAIL STRING NOT NULL, CAMPAIGN_ID STRING NOT NULL,
  DATA VARIANT NOT NULL,          -- {loaded_at, included[], excluded[], warnings[], summary}
  LOADED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(),
  PRIMARY KEY (OWNER_EMAIL, CAMPAIGN_ID));

-- PREVIEW (sender built it, guardrails applied; older app versions only) -> APPROVED (you, on that exact digest)
--   -> CLAIMED (sender picked it up) -> QUEUED (in safe-email-send) | FAILED | CANCELLED
-- Sends are approved in Cortex Code: the kit previews, you say yes there, and it pushes the batch already
-- QUEUED with APPROVED_BY = your login (approved_batches below).
CREATE TABLE IF NOT EXISTS SC_BATCH (
  OWNER_EMAIL STRING NOT NULL, BATCH_ID STRING NOT NULL, CAMPAIGN_ID STRING, STEP INT,
  KIND STRING DEFAULT 'campaign', -- campaign | test
  MESSAGES VARIANT NOT NULL,      -- [{to, subject, text, html, source_id, in_reply_to?, references?}]
  DIGEST STRING NOT NULL,         -- sha256 of the messages the user previewed
  STATE STRING NOT NULL, DETAIL VARIANT,
  APPROVED_AT TIMESTAMP_TZ, APPROVED_BY STRING, UPDATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(),
  PRIMARY KEY (OWNER_EMAIL, BATCH_ID));

-- Mirror of the sender's own ledger (safe-email-send messages / events). No message bodies.
CREATE TABLE IF NOT EXISTS SC_MESSAGE (
  OWNER_EMAIL STRING NOT NULL, MESSAGE_ID STRING NOT NULL,
  SOURCE_ID STRING, RECIPIENT STRING, SUBJECT STRING, STATE STRING, REASON STRING,
  LAST_ATTEMPT_AT FLOAT, BATCH_ID STRING, UPDATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(),
  PRIMARY KEY (OWNER_EMAIL, MESSAGE_ID));

CREATE TABLE IF NOT EXISTS SC_EVENT (
  OWNER_EMAIL STRING NOT NULL, SEQ INT NOT NULL, TYPE STRING, MESSAGE_ID STRING, AT FLOAT, DATA VARIANT,
  PRIMARY KEY (OWNER_EMAIL, SEQ));

CREATE TABLE IF NOT EXISTS SC_DNE (
  OWNER_EMAIL STRING NOT NULL, EMAIL STRING NOT NULL, REASON STRING,
  ADDED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(), PRIMARY KEY (OWNER_EMAIL, EMAIL));

-- ZeroBounce results, written by the sender (the API isn't reachable from Snowflake)
CREATE TABLE IF NOT EXISTS SC_VERIFY (
  OWNER_EMAIL STRING NOT NULL, EMAIL STRING NOT NULL, STATUS STRING, SUB_STATUS STRING, CHECKED_AT TIMESTAMP_TZ,
  PRIMARY KEY (OWNER_EMAIL, EMAIL));

-- Keys shared with everyone using the app (e.g. the team's ZeroBounce key). Grant nothing on this
-- table: senders read it only through SC_AGENT_KEY, and only the owner's role can write it. If the
-- schema has future grants, revoke them here after creating it (SHOW GRANTS ON TABLE SC_TEAM_KEY).
CREATE TABLE IF NOT EXISTS SC_TEAM_KEY (
  NAME STRING NOT NULL PRIMARY KEY, VALUE STRING NOT NULL, SET_BY STRING,
  SET_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP());

-- Work the app asks the sender to do: verify (ZeroBounce), test (mail-tester / GlockApps), sync
CREATE TABLE IF NOT EXISTS SC_JOB (
  OWNER_EMAIL STRING NOT NULL, JOB_ID STRING NOT NULL, KIND STRING NOT NULL, CAMPAIGN_ID STRING,
  PAYLOAD VARIANT, STATE STRING NOT NULL DEFAULT 'PENDING', RESULT VARIANT,
  CREATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(), UPDATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(),
  PRIMARY KEY (OWNER_EMAIL, JOB_ID));

-- Deliverability results per rendered copy (hash), so editing the copy resets them
CREATE TABLE IF NOT EXISTS SC_TEST_RESULT (
  OWNER_EMAIL STRING NOT NULL, CAMPAIGN_ID STRING NOT NULL, STEP INT NOT NULL, COPY_HASH STRING NOT NULL,
  TEST STRING NOT NULL, RESULT VARIANT, AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(),
  PRIMARY KEY (OWNER_EMAIL, CAMPAIGN_ID, STEP, COPY_HASH, TEST));

CREATE TABLE IF NOT EXISTS SC_BOARD (
  OWNER_EMAIL STRING NOT NULL, CAMPAIGN_ID STRING NOT NULL, DATA VARIANT,
  UPDATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(), PRIMARY KEY (OWNER_EMAIL, CAMPAIGN_ID));

CREATE TABLE IF NOT EXISTS SC_ORG (
  OWNER_EMAIL STRING NOT NULL, DATA VARIANT,     -- {org: {...}, linkedin: {...}}
  UPDATED_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP(), PRIMARY KEY (OWNER_EMAIL));

CREATE TABLE IF NOT EXISTS SC_HEARTBEAT (
  OWNER_EMAIL STRING NOT NULL PRIMARY KEY, HOST STRING, VERSION STRING, STATUS VARIANT,
  SEEN_AT TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP());

-- Caller's email from their Snowhouse login. Owner's rights procedures still see the caller in CURRENT_USER().
CREATE OR REPLACE PROCEDURE SC_WHOAMI()
RETURNS STRING LANGUAGE SQL EXECUTE AS OWNER
AS
$$
BEGIN
  LET em STRING := (SELECT LOWER(MAX(WORK_EMAIL)) FROM MDM.MDM_INTERFACES.DIM_EMPLOYEE
                     WHERE UPPER(SNOWHOUSE_LOGIN_NAME) = UPPER(CURRENT_USER()) AND IS_ACTIVE);
  RETURN em;
END;
$$;

-- Sender pull: the caller's approved batches and pending jobs. Claims them so two laptops don't both send.
CREATE OR REPLACE PROCEDURE SC_AGENT_PULL()
RETURNS VARIANT LANGUAGE SQL EXECUTE AS OWNER
AS
$$
BEGIN
  LET em STRING := (SELECT LOWER(MAX(WORK_EMAIL)) FROM MDM.MDM_INTERFACES.DIM_EMPLOYEE
                     WHERE UPPER(SNOWHOUSE_LOGIN_NAME) = UPPER(CURRENT_USER()) AND IS_ACTIVE);
  IF (em IS NULL) THEN
    RETURN OBJECT_CONSTRUCT('error', 'No active employee record for this Snowhouse login');
  END IF;
  UPDATE SC_BATCH SET STATE = 'CLAIMED', UPDATED_AT = CURRENT_TIMESTAMP()
    WHERE OWNER_EMAIL = :em AND STATE = 'APPROVED';
  UPDATE SC_JOB SET STATE = 'CLAIMED', UPDATED_AT = CURRENT_TIMESTAMP()
    WHERE OWNER_EMAIL = :em AND STATE = 'PENDING';
  LET out VARIANT := (SELECT OBJECT_CONSTRUCT(
      'email', :em,
      'profile', (SELECT OBJECT_CONSTRUCT_KEEP_NULL('name', NAME, 'first_name', FIRST_NAME, 'timezone', TIMEZONE,
                          'book', BOOK, 'limits', LIMITS, 'required_tests', REQUIRED_TESTS, 'import_rules', IMPORT_RULES)
                  FROM SC_PROFILE WHERE OWNER_EMAIL = :em),
      'batches', (SELECT ARRAY_AGG(OBJECT_CONSTRUCT('batch_id', BATCH_ID, 'campaign_id', CAMPAIGN_ID, 'step', STEP,
                          'kind', KIND, 'messages', MESSAGES, 'digest', DIGEST))
                  FROM SC_BATCH WHERE OWNER_EMAIL = :em AND STATE = 'CLAIMED'),
      'jobs', (SELECT ARRAY_AGG(OBJECT_CONSTRUCT('job_id', JOB_ID, 'kind', KIND, 'campaign_id', CAMPAIGN_ID, 'payload', PAYLOAD))
               FROM SC_JOB WHERE OWNER_EMAIL = :em AND STATE = 'CLAIMED'),
      -- Campaigns whose follow-ups were approved to send on schedule
      'series', (SELECT ARRAY_AGG(SPEC) FROM SC_CAMPAIGN WHERE OWNER_EMAIL = :em AND NOT COALESCE(ARCHIVED, FALSE)
                   AND IS_OBJECT(SPEC:series:steps) AND ARRAY_SIZE(OBJECT_KEYS(SPEC:series:steps)) > 0),
      'dne', (SELECT ARRAY_AGG(OBJECT_CONSTRUCT('email', EMAIL, 'reason', REASON)) FROM SC_DNE WHERE OWNER_EMAIL = :em),
      'event_seq', (SELECT COALESCE(MAX(SEQ), 0) FROM SC_EVENT WHERE OWNER_EMAIL = :em)));
  RETURN out;
END;
$$;

-- One of the caller's campaigns, for `snowball-campaigns pull` and `publish` in Cortex Code.
CREATE OR REPLACE PROCEDURE SC_AGENT_CAMPAIGN(P VARIANT)
RETURNS VARIANT LANGUAGE SQL EXECUTE AS OWNER
AS
$$
BEGIN
  LET em STRING := (SELECT LOWER(MAX(WORK_EMAIL)) FROM MDM.MDM_INTERFACES.DIM_EMPLOYEE
                     WHERE UPPER(SNOWHOUSE_LOGIN_NAME) = UPPER(CURRENT_USER()) AND IS_ACTIVE);
  IF (em IS NULL) THEN
    RETURN OBJECT_CONSTRUCT('error', 'No active employee record for this Snowhouse login');
  END IF;
  LET cid STRING := :P:id::STRING;
  RETURN OBJECT_CONSTRUCT_KEEP_NULL('spec', (SELECT MAX(SPEC) FROM SC_CAMPAIGN
    WHERE OWNER_EMAIL = :em AND CAMPAIGN_ID = :cid AND NOT COALESCE(ARCHIVED, FALSE)));
END;
$$;

-- Sender push: heartbeat, ledger mirror, ZeroBounce results, batch and job outcomes, do-not-email adds.
CREATE OR REPLACE PROCEDURE SC_AGENT_PUSH(P VARIANT)
RETURNS VARIANT LANGUAGE SQL EXECUTE AS OWNER
AS
$$
BEGIN
  LET em STRING := (SELECT LOWER(MAX(WORK_EMAIL)) FROM MDM.MDM_INTERFACES.DIM_EMPLOYEE
                     WHERE UPPER(SNOWHOUSE_LOGIN_NAME) = UPPER(CURRENT_USER()) AND IS_ACTIVE);
  IF (em IS NULL) THEN
    RETURN OBJECT_CONSTRUCT('error', 'No active employee record for this Snowhouse login');
  END IF;

  MERGE INTO SC_HEARTBEAT t USING (SELECT :em AS E, :P:heartbeat AS H) s ON t.OWNER_EMAIL = s.E
    WHEN MATCHED AND s.H IS NOT NULL THEN UPDATE SET HOST = s.H:host::STRING, VERSION = s.H:version::STRING,
      STATUS = s.H:status, SEEN_AT = CURRENT_TIMESTAMP()
    WHEN NOT MATCHED AND s.H IS NOT NULL THEN INSERT (OWNER_EMAIL, HOST, VERSION, STATUS)
      VALUES (s.E, s.H:host::STRING, s.H:version::STRING, s.H:status);

  MERGE INTO SC_MESSAGE t USING (
      SELECT :em AS E, f.value:message_id::STRING AS MID, f.value AS V FROM TABLE(FLATTEN(INPUT => :P:messages)) f
      WHERE f.value:message_id IS NOT NULL QUALIFY ROW_NUMBER() OVER (PARTITION BY f.value:message_id::STRING ORDER BY f.index DESC) = 1) s
    ON t.OWNER_EMAIL = s.E AND t.MESSAGE_ID = s.MID
    WHEN MATCHED THEN UPDATE SET SOURCE_ID = s.V:source_id::STRING, RECIPIENT = LOWER(s.V:recipient::STRING),
      SUBJECT = s.V:subject::STRING, STATE = s.V:state::STRING, REASON = s.V:reason::STRING,
      LAST_ATTEMPT_AT = s.V:last_attempt_at::FLOAT, BATCH_ID = s.V:batch_id::STRING, UPDATED_AT = CURRENT_TIMESTAMP()
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, MESSAGE_ID, SOURCE_ID, RECIPIENT, SUBJECT, STATE, REASON, LAST_ATTEMPT_AT, BATCH_ID)
      VALUES (s.E, s.MID, s.V:source_id::STRING, LOWER(s.V:recipient::STRING), s.V:subject::STRING, s.V:state::STRING,
              s.V:reason::STRING, s.V:last_attempt_at::FLOAT, s.V:batch_id::STRING);

  MERGE INTO SC_EVENT t USING (
      SELECT :em AS E, f.value:seq::INT AS ESEQ, f.value AS V FROM TABLE(FLATTEN(INPUT => :P:events)) f
      WHERE f.value:seq IS NOT NULL QUALIFY ROW_NUMBER() OVER (PARTITION BY f.value:seq::INT ORDER BY f.index DESC) = 1) s
    ON t.OWNER_EMAIL = s.E AND t.SEQ = s.ESEQ
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, SEQ, TYPE, MESSAGE_ID, AT, DATA)
      VALUES (s.E, s.ESEQ, s.V:type::STRING, s.V:message_id::STRING, s.V:at::FLOAT, s.V:data);

  MERGE INTO SC_VERIFY t USING (
      SELECT :em AS E, LOWER(f.value:email::STRING) AS EM, f.value AS V FROM TABLE(FLATTEN(INPUT => :P:verify)) f
      WHERE f.value:email IS NOT NULL QUALIFY ROW_NUMBER() OVER (PARTITION BY LOWER(f.value:email::STRING) ORDER BY f.index DESC) = 1) s
    ON t.OWNER_EMAIL = s.E AND t.EMAIL = s.EM
    WHEN MATCHED THEN UPDATE SET STATUS = s.V:status::STRING, SUB_STATUS = s.V:sub_status::STRING,
      CHECKED_AT = s.V:checked_at::TIMESTAMP_TZ
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, EMAIL, STATUS, SUB_STATUS, CHECKED_AT)
      VALUES (s.E, s.EM, s.V:status::STRING, s.V:sub_status::STRING, s.V:checked_at::TIMESTAMP_TZ);

  MERGE INTO SC_DNE t USING (
      SELECT :em AS E, LOWER(f.value:email::STRING) AS EM, MAX(f.value:reason::STRING) AS R
      FROM TABLE(FLATTEN(INPUT => :P:dne)) f WHERE f.value:email IS NOT NULL GROUP BY 1, 2) s
    ON t.OWNER_EMAIL = s.E AND t.EMAIL = s.EM
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, EMAIL, REASON) VALUES (s.E, s.EM, s.R);

  -- One-time migration from a laptop: campaigns and settings it already has. Never overwrites the app.
  MERGE INTO SC_CAMPAIGN t USING (
      SELECT :em AS E, f.value:id::STRING AS ID, f.value AS V FROM TABLE(FLATTEN(INPUT => :P:campaigns)) f
      WHERE f.value:id IS NOT NULL) s
    ON t.OWNER_EMAIL = s.E AND t.CAMPAIGN_ID = s.ID
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, CAMPAIGN_ID, SPEC) VALUES (s.E, s.ID, s.V);

  -- Campaigns Cortex Code created or changed (`snowball-campaigns publish`). The app's approvals
  -- (series) and import record always come from the app's copy, never from the laptop.
  MERGE INTO SC_CAMPAIGN t USING (
      SELECT :em AS E, f.value:id::STRING AS ID, OBJECT_DELETE(f.value, 'series', 'imported') AS V
      FROM TABLE(FLATTEN(INPUT => :P:campaign_updates)) f
      WHERE IS_OBJECT(f.value) AND RLIKE(f.value:id::STRING, '[a-z0-9][a-z0-9-]{2,60}')) s
    ON t.OWNER_EMAIL = s.E AND t.CAMPAIGN_ID = s.ID
    WHEN MATCHED AND NOT COALESCE(t.ARCHIVED, FALSE) THEN UPDATE SET
      SPEC = OBJECT_INSERT(OBJECT_INSERT(s.V, 'series', t.SPEC:series), 'imported', t.SPEC:imported),
      UPDATED_AT = CURRENT_TIMESTAMP()
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, CAMPAIGN_ID, SPEC) VALUES (s.E, s.ID, s.V);

  -- Follow-up approvals given in Cortex Code (`snowball-campaigns approve`, `approve-followups`,
  -- `stop-followups`): {campaign_id, series} sets SPEC:series; series null stops every follow-up.
  UPDATE SC_CAMPAIGN t SET
      SPEC = IFF(IS_NULL_VALUE(s.SER), OBJECT_DELETE(t.SPEC, 'series'), OBJECT_INSERT(t.SPEC, 'series', s.SER, TRUE)),
      UPDATED_AT = CURRENT_TIMESTAMP()
    FROM (SELECT f.value:campaign_id::STRING AS CID, f.value:series AS SER
          FROM TABLE(FLATTEN(INPUT => :P:series_updates)) f
          WHERE f.value:campaign_id IS NOT NULL AND f.value:series IS NOT NULL
            AND (IS_NULL_VALUE(f.value:series) OR IS_OBJECT(f.value:series:steps))) s
    WHERE t.OWNER_EMAIL = :em AND t.CAMPAIGN_ID = s.CID AND NOT COALESCE(t.ARCHIVED, FALSE);

  MERGE INTO SC_PROFILE t USING (SELECT :em AS E, :P:profile_seed AS S WHERE :P:profile_seed IS NOT NULL) s
    ON t.OWNER_EMAIL = s.E
    WHEN MATCHED THEN UPDATE SET IMPORT_RULES = s.S:import_rules, UPDATED_AT = CURRENT_TIMESTAMP()
    -- A new profile starts with no book: the app fills in the books Salesforce assigns (and only those),
    -- so a local profile can't pick one.
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, LOGIN, NAME, FIRST_NAME, INTRO, TIMEZONE, ROLE, BOOK, LIMITS, REQUIRED_TESTS, IMPORT_RULES)
      VALUES (s.E, UPPER(CURRENT_USER()), s.S:name::STRING, s.S:first_name::STRING, s.S:intro::STRING, s.S:timezone::STRING,
              s.S:role::STRING, ARRAY_CONSTRUCT(), s.S:limits, s.S:required_tests, s.S:import_rules);

  -- The signature the sender copied from the user's Gmail Sent mail (shown in Settings).
  UPDATE SC_PROFILE SET SIGNATURE_HTML = :P:signature:html::STRING, SIGNATURE_TEXT = :P:signature:text::STRING,
    SIGNATURE_AT = :P:signature:imported_at::TIMESTAMP_TZ, UPDATED_AT = CURRENT_TIMESTAMP()
    WHERE OWNER_EMAIL = :em AND :P:signature:html IS NOT NULL;

  -- New previews from the sender (older app versions). Approval was a separate step in the app, on this digest.
  MERGE INTO SC_BATCH t USING (
      SELECT :em AS E, f.value AS V FROM TABLE(FLATTEN(INPUT => :P:new_batches)) f) s
    ON t.OWNER_EMAIL = s.E AND t.BATCH_ID = s.V:batch_id::STRING
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, BATCH_ID, CAMPAIGN_ID, STEP, KIND, MESSAGES, DIGEST, STATE, DETAIL)
      VALUES (s.E, s.V:batch_id::STRING, s.V:campaign_id::STRING, s.V:step::INT, s.V:kind::STRING, s.V:messages,
              s.V:digest::STRING, 'PREVIEW', s.V:detail);

  -- Scheduled follow-ups the sender queued under an approval already given in the app (SPEC:series).
  MERGE INTO SC_BATCH t USING (
      SELECT :em AS E, f.value AS V FROM TABLE(FLATTEN(INPUT => :P:auto_batches)) f
      WHERE f.value:state::STRING IN ('QUEUED', 'FAILED')) s
    ON t.OWNER_EMAIL = s.E AND t.BATCH_ID = s.V:batch_id::STRING
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, BATCH_ID, CAMPAIGN_ID, STEP, KIND, MESSAGES, DIGEST, STATE, DETAIL, APPROVED_AT, APPROVED_BY)
      VALUES (s.E, s.V:batch_id::STRING, s.V:campaign_id::STRING, s.V:step::INT, 'campaign', s.V:messages,
              s.V:digest::STRING, s.V:state::STRING, s.V:detail, CURRENT_TIMESTAMP(), 'scheduled follow-up');

  -- Batches you approved in Cortex Code: the kit showed the preview, you said yes, it queued them.
  MERGE INTO SC_BATCH t USING (
      SELECT :em AS E, f.value AS V FROM TABLE(FLATTEN(INPUT => :P:approved_batches)) f
      WHERE f.value:state::STRING IN ('QUEUED', 'FAILED')) s
    ON t.OWNER_EMAIL = s.E AND t.BATCH_ID = s.V:batch_id::STRING
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, BATCH_ID, CAMPAIGN_ID, STEP, KIND, MESSAGES, DIGEST, STATE, DETAIL, APPROVED_AT, APPROVED_BY)
      VALUES (s.E, s.V:batch_id::STRING, s.V:campaign_id::STRING, s.V:step::INT, 'campaign', s.V:messages,
              s.V:digest::STRING, s.V:state::STRING, s.V:detail, CURRENT_TIMESTAMP(), UPPER(CURRENT_USER()));

  -- Only the sender's own transitions; a batch the user cancelled in the app stays cancelled.
  UPDATE SC_BATCH t SET STATE = s.ST, DETAIL = s.D, UPDATED_AT = CURRENT_TIMESTAMP()
    FROM (SELECT f.value:batch_id::STRING AS BID, f.value:state::STRING AS ST, f.value:detail AS D
          FROM TABLE(FLATTEN(INPUT => :P:batches)) f) s
    WHERE t.OWNER_EMAIL = :em AND t.BATCH_ID = s.BID AND t.STATE IN ('CLAIMED', 'QUEUED')
      AND s.ST IN ('QUEUED', 'FAILED', 'APPROVED', 'CANCELLED', 'SENT');

  UPDATE SC_JOB t SET STATE = s.ST, RESULT = s.R, UPDATED_AT = CURRENT_TIMESTAMP()
    FROM (SELECT f.value:job_id::STRING AS JID, f.value:state::STRING AS ST, f.value:result AS R
          FROM TABLE(FLATTEN(INPUT => :P:jobs)) f) s
    WHERE t.OWNER_EMAIL = :em AND t.JOB_ID = s.JID AND s.ST IN ('DONE', 'FAILED', 'WAITING', 'PENDING');

  MERGE INTO SC_AUDIENCE t USING (
      SELECT :em AS E, f.value:campaign_id::STRING AS CID, f.value:data AS D
      FROM TABLE(FLATTEN(INPUT => :P:audiences)) f WHERE f.value:campaign_id IS NOT NULL) s
    ON t.OWNER_EMAIL = s.E AND t.CAMPAIGN_ID = s.CID
    WHEN MATCHED THEN UPDATE SET DATA = s.D, LOADED_AT = CURRENT_TIMESTAMP()
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, CAMPAIGN_ID, DATA) VALUES (s.E, s.CID, s.D);

  MERGE INTO SC_TEST_RESULT t USING (
      SELECT :em AS E, f.value AS V FROM TABLE(FLATTEN(INPUT => :P:tests)) f) s
    ON t.OWNER_EMAIL = s.E AND t.CAMPAIGN_ID = s.V:campaign_id::STRING AND t.STEP = s.V:step::INT
       AND t.COPY_HASH = s.V:copy_hash::STRING AND t.TEST = s.V:test::STRING
    WHEN MATCHED THEN UPDATE SET RESULT = s.V:result, AT = CURRENT_TIMESTAMP()
    WHEN NOT MATCHED THEN INSERT (OWNER_EMAIL, CAMPAIGN_ID, STEP, COPY_HASH, TEST, RESULT)
      VALUES (s.E, s.V:campaign_id::STRING, s.V:step::INT, s.V:copy_hash::STRING, s.V:test::STRING, s.V:result);

  RETURN OBJECT_CONSTRUCT('ok', TRUE, 'email', :em);
END;
$$;

-- A shared key for a registered sender (someone with a Snowball profile). Never logged by the kit.
CREATE OR REPLACE PROCEDURE SC_AGENT_KEY(P VARIANT)
RETURNS VARIANT LANGUAGE SQL EXECUTE AS OWNER
AS
$$
BEGIN
  LET em STRING := (SELECT LOWER(MAX(WORK_EMAIL)) FROM MDM.MDM_INTERFACES.DIM_EMPLOYEE
                     WHERE UPPER(SNOWHOUSE_LOGIN_NAME) = UPPER(CURRENT_USER()) AND IS_ACTIVE);
  IF (em IS NULL) THEN
    RETURN OBJECT_CONSTRUCT('error', 'No active employee record for this Snowhouse login');
  END IF;
  LET registered INT := (SELECT COUNT(*) FROM SC_PROFILE WHERE OWNER_EMAIL = :em);
  IF (registered = 0) THEN
    RETURN OBJECT_CONSTRUCT('error', 'Open the Snowball app once to set up your profile');
  END IF;
  LET nm STRING := P:name::STRING;
  IF (nm IS NULL OR nm NOT IN ('zerobounce')) THEN
    RETURN OBJECT_CONSTRUCT('error', 'Unknown key');
  END IF;
  RETURN OBJECT_CONSTRUCT('key', (SELECT MAX(VALUE) FROM SC_TEAM_KEY WHERE NAME = :nm));
END;
$$;

-- Everything the sender's checks read, from the app (the record), never from the Mac: the caller's send
-- history (the 28-day gap, replies, bounces, follow-up threads, today's sends), do-not-email list, which
-- older sends belong to which campaign, and address-check results. P:after pages events by SEQ (the rest
-- comes on the first page); max_seq is where a new Mac's event numbers must start so they never overwrite these.
CREATE OR REPLACE PROCEDURE SC_AGENT_HISTORY(P VARIANT)
RETURNS VARIANT LANGUAGE SQL EXECUTE AS OWNER
AS
$$
BEGIN
  LET em STRING := (SELECT LOWER(MAX(WORK_EMAIL)) FROM MDM.MDM_INTERFACES.DIM_EMPLOYEE
                    WHERE UPPER(SNOWHOUSE_LOGIN_NAME) = UPPER(CURRENT_USER()) AND IS_ACTIVE);
  IF (em IS NULL) THEN
    RETURN OBJECT_CONSTRUCT('error', 'No active employee record for this Snowhouse login');
  END IF;
  LET after INT := COALESCE(P:after::INT, 0);
  RETURN OBJECT_CONSTRUCT(
    'max_seq', (SELECT COALESCE(MAX(SEQ), 0) FROM SC_EVENT WHERE OWNER_EMAIL = :em),
    'messages', IFF(:after = 0, (SELECT COALESCE(ARRAY_AGG(OBJECT_CONSTRUCT('message_id', MESSAGE_ID, 'source_id', SOURCE_ID,
                      'recipient', RECIPIENT, 'subject', SUBJECT, 'state', STATE, 'at', LAST_ATTEMPT_AT)), ARRAY_CONSTRUCT())
                    FROM SC_MESSAGE WHERE OWNER_EMAIL = :em AND STATE IN ('ACCEPTED', 'UNKNOWN', 'IN_FLIGHT', 'QUEUED')), ARRAY_CONSTRUCT()),
    'dne', IFF(:after = 0, (SELECT COALESCE(ARRAY_AGG(OBJECT_CONSTRUCT('email', EMAIL, 'reason', REASON)), ARRAY_CONSTRUCT())
                FROM SC_DNE WHERE OWNER_EMAIL = :em), ARRAY_CONSTRUCT()),
    'import_rules', IFF(:after = 0, (SELECT COALESCE(ANY_VALUE(IMPORT_RULES::VARIANT), ARRAY_CONSTRUCT()) FROM SC_PROFILE
                                     WHERE OWNER_EMAIL = :em), ARRAY_CONSTRUCT()),
    'verify', IFF(:after = 0, (SELECT COALESCE(ARRAY_AGG(OBJECT_CONSTRUCT('email', EMAIL, 'status', STATUS, 'sub_status', SUB_STATUS,
                    'checked_at', CHECKED_AT)), ARRAY_CONSTRUCT())
                  FROM SC_VERIFY WHERE OWNER_EMAIL = :em AND CHECKED_AT >= DATEADD(day, -90, CURRENT_TIMESTAMP())), ARRAY_CONSTRUCT()),
    -- People you're already talking to: a meeting or opportunity on any board, or a relationship you set.
    'warm', IFF(:after = 0, (SELECT COALESCE(ARRAY_AGG(OBJECT_CONSTRUCT('email', EMAIL, 'why', WHY)), ARRAY_CONSTRUCT()) FROM (
                  SELECT LOWER(o.value:email::STRING) AS EMAIL, o.value:kind::STRING AS WHY
                    FROM SC_BOARD b, LATERAL FLATTEN(INPUT => b.DATA:outcomes) o
                   WHERE b.OWNER_EMAIL = :em AND o.value:kind::STRING IN ('meeting', 'opportunity')
                  UNION ALL
                  SELECT LOWER(r.key), r.value::STRING
                    FROM SC_ORG g, LATERAL FLATTEN(INPUT => g.DATA:relationship) r
                   WHERE g.OWNER_EMAIL = :em AND r.value::STRING IN ('virtual', 'in_person', 'champion'))), ARRAY_CONSTRUCT()),
    'events', (SELECT COALESCE(ARRAY_AGG(OBJECT_CONSTRUCT('seq', SEQ, 'type', TYPE, 'message_id', MESSAGE_ID, 'at', AT, 'data', DATA))
                 WITHIN GROUP (ORDER BY SEQ), ARRAY_CONSTRUCT())
               FROM (SELECT * FROM SC_EVENT WHERE OWNER_EMAIL = :em AND SEQ > :after
                       AND TYPE IN ('ACCEPTED', 'SENT_OBSERVED', 'RECONCILED_SENT', 'BOUNCE_CANDIDATE', 'REPLY_CANDIDATE',
                                    'REPLY_REVIEW', 'AUTO_REPLY')
                     ORDER BY SEQ LIMIT 2000)));
END;
$$;

-- Added after the first deploy (new installs get these from CREATE TABLE above).
ALTER TABLE SC_PROFILE ADD COLUMN IF NOT EXISTS SIGNATURE_HTML STRING;
ALTER TABLE SC_PROFILE ADD COLUMN IF NOT EXISTS SIGNATURE_TEXT STRING;
ALTER TABLE SC_PROFILE ADD COLUMN IF NOT EXISTS SIGNATURE_AT TIMESTAMP_TZ;
ALTER TABLE SC_PROFILE ADD COLUMN IF NOT EXISTS LAST_SEEN_AT TIMESTAMP_TZ;

-- Replacing a procedure drops its grants. Re-run for the role everyone signs in with, e.g.:
--   GRANT USAGE ON PROCEDURE SC_WHOAMI() TO ROLE SNOWHOUSE_BASIC_RL;
--   GRANT USAGE ON PROCEDURE SC_AGENT_PULL() TO ROLE SNOWHOUSE_BASIC_RL;
--   GRANT USAGE ON PROCEDURE SC_AGENT_PUSH(VARIANT) TO ROLE SNOWHOUSE_BASIC_RL;
--   GRANT USAGE ON PROCEDURE SC_AGENT_CAMPAIGN(VARIANT) TO ROLE SNOWHOUSE_BASIC_RL;
--   GRANT USAGE ON PROCEDURE SC_AGENT_KEY(VARIANT) TO ROLE SNOWHOUSE_BASIC_RL;
--   GRANT USAGE ON PROCEDURE SC_AGENT_HISTORY(VARIANT) TO ROLE SNOWHOUSE_BASIC_RL;
-- Then, from the owner's Mac: snowball-campaigns keys share zerobounce --role <owner role>
