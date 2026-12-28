-- Grants the read-only role readonly_checks SELECT on every table in schema
-- public, leaving out the columns that hold credentials, payment provider ids
-- or a value that works as one: the anon_id cookie claims a held deck, an
-- upload's object_id downloads a connector deck, a job's object_id names the
-- workspace /download/:id serves without a session, an error event's url can
-- hold a share or download link, a recovery_url opens a Stripe checkout, a
-- Dropbox upload's link opens the user's file, a user's signup_origin can
-- hold the share or password reset token of the page they landed on,
-- an upload's key and its copy in deck_shares.upload_key carry the deck's
-- object_id in its storage name, a held deck's storage_key, a chat
-- attachment's s3_key and a mind map cleanup's object_key are the bucket keys
-- of a user's stored file, and a mind map's data and an image occlusion
-- draft's images hold image keys inside the user's own content.
-- hidden_table_columns hides a column on one table only, where the same name
-- elsewhere is safe to read. It fails closed: a
-- column ending in _hash, _token or _secret is hidden
-- too unless readable_hash_columns names it as the hash of a value that is not
-- a secret (an email, an IP, an error message), which ops reads to group rows.
-- Migrations run it through applyReadonlyGrants in
-- migrations/support/readonlyGrants.js when they add a table or a hidden
-- column, so it must stay one statement with no psql meta-commands; the
-- database owner can also run it by hand. Idempotent: a table
-- that gained a hidden column loses its whole-table grant. Views and
-- materialized views get nothing from this script, because a view can expose a
-- hidden column under another name; it prints a NOTICE for each one, and a view
-- is granted by hand after reading its definition. It does not create the role
-- and holds no secret. It is never run through scripts/prod-sql.sh, whose
-- pre-flight refuses it.
DO $grants$
DECLARE
  hidden_columns text[] := ARRAY[
    'password', 'reset_token', 'token', 'refresh_token', 'anki_connect_api_key',
    'token_hash', 'key_hash', 'code_hash', 'code_challenge', 'stripe_customer_id',
    'stripe_session_id', 'checkout_session_id', 'session_id',
    'day_pass_payment_intent_id', 'stripe_payment_intent_id', 'stripe_subscription_id',
    'payment_intent_id', 'state_hash', 'handoff_hash', 'challenge', 'pending_grant',
    'recovery_url', 'anon_id', 'anonymous_id'
  ];
  hidden_table_columns text[] := ARRAY[
    'subscriptions.payload', 'subscriptions_developer.payload', 'uploads.object_id',
    'jobs.object_id', 'error_events.url', 'dropbox_uploads.link', 'users.signup_origin',
    'uploads.key', 'deck_shares.upload_key', 'held_decks.storage_key',
    'chat_attachments.s3_key', 'mindmap_storage_cleanups.object_key',
    'mindmaps.data', 'io_drafts.images'
  ];
  hidden_suffix text := '(_hash|_token|_secret)$';
  readable_hash_columns text[] := ARRAY[
    'subject_hash', 'message_hash', 'ip_hash', 'email_hash', 'buyer_email_hash',
    'content_hash'
  ];
  relation record;
  visible_columns text;
  present_hidden_columns text;
BEGIN
  FOR relation IN
    SELECT c.oid, c.relname, c.relkind
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
    ORDER BY c.relname
  LOOP
    IF relation.relkind IN ('v', 'm') THEN
      RAISE NOTICE 'skipped view public.%: grant it by hand after reading its definition', relation.relname;
      CONTINUE;
    END IF;

    SELECT pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum)
    INTO present_hidden_columns
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = relation.oid AND a.attnum > 0 AND NOT a.attisdropped
      AND (a.attname = ANY (hidden_columns)
        OR (relation.relname || '.' || a.attname) = ANY (hidden_table_columns)
        OR (a.attname ~ hidden_suffix AND NOT (a.attname = ANY (readable_hash_columns))));

    IF present_hidden_columns IS NULL THEN
      EXECUTE pg_catalog.format('GRANT SELECT ON public.%I TO readonly_checks', relation.relname);
    ELSE
      SELECT pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum)
      INTO visible_columns
      FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = relation.oid AND a.attnum > 0 AND NOT a.attisdropped
        AND NOT (a.attname = ANY (hidden_columns)
          OR (relation.relname || '.' || a.attname) = ANY (hidden_table_columns)
          OR (a.attname ~ hidden_suffix AND NOT (a.attname = ANY (readable_hash_columns))));

      EXECUTE pg_catalog.format('REVOKE SELECT ON public.%I FROM readonly_checks', relation.relname);
      EXECUTE pg_catalog.format('REVOKE SELECT (%s) ON public.%I FROM readonly_checks', present_hidden_columns, relation.relname);
      IF visible_columns IS NOT NULL THEN
        EXECUTE pg_catalog.format('GRANT SELECT (%s) ON public.%I TO readonly_checks', visible_columns, relation.relname);
      END IF;
    END IF;
  END LOOP;
END
$grants$;
