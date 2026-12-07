-- Results database admin editing, part one: row versions and the audit log.
-- (docs/tournament-results-database.md, section 4.)
--
-- Row versions. Every row an admin can edit carries row_version, taken from
-- one private sequence on every insert and update, whoever writes the row
-- (admin functions, the importer, the service role). A save names the
-- version it read and is refused if the row has moved on. Because the
-- sequence never repeats, a row that is deleted and written again gets a new
-- version, so a stale save cannot mistake it for the row it read. A change
-- to the games of a match moves the match's version, so the match version
-- guards the whole result: match fields and games together.
--
-- Audit log. private.results_admin_action_logs is a sibling of
-- private.tournament_result_action_logs rather than an extension of it. The
-- sheet log is keyed to tournament_admin_events, records sheet ranges as
-- value grids, and has a pending/succeeded/failed lifecycle because the write
-- happens in Google between two database calls. A results database save is
-- one transaction, so its log row is written in the same transaction as the
-- rows it changes and is always 'succeeded'. Each change records the table,
-- the row id and the whole row before and after, so undo can check the rows
-- and restore them. Keeping the tables apart lets the sheet log retire with
-- the sheet routes.

CREATE SEQUENCE private.results_row_version_seq AS bigint;
REVOKE ALL ON SEQUENCE private.results_row_version_seq FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.results_set_row_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.row_version := pg_catalog.nextval('private.results_row_version_seq');
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.results_set_row_version() FROM PUBLIC, anon, authenticated;

-- A write to a game moves the version of its match. The update fires the
-- match's own row-version trigger; a match already removed by a cascade is
-- simply not found.
CREATE FUNCTION private.results_touch_match_for_game()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    UPDATE public.results_matches AS match
    SET row_version = match.row_version
    WHERE match.id = OLD.match_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.match_id IS DISTINCT FROM OLD.match_id) THEN
    UPDATE public.results_matches AS match
    SET row_version = match.row_version
    WHERE match.id = NEW.match_id;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.results_touch_match_for_game() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  versioned_table text;
BEGIN
  FOREACH versioned_table IN ARRAY ARRAY[
    'results_editions',
    'results_matches',
    'results_stage_entries',
    'results_stroke_rounds'
  ]
  LOOP
    -- The default numbers the existing rows; afterwards only the trigger
    -- assigns versions, so no API role needs the sequence.
    EXECUTE format(
      'ALTER TABLE public.%I ADD COLUMN row_version bigint NOT NULL DEFAULT pg_catalog.nextval(%L)',
      versioned_table,
      'private.results_row_version_seq'
    );
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN row_version DROP DEFAULT', versioned_table);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.results_set_row_version()',
      versioned_table || '_set_row_version',
      versioned_table
    );
  END LOOP;
END;
$$;

CREATE TRIGGER results_match_games_touch_match
AFTER INSERT OR UPDATE OR DELETE ON public.results_match_games
FOR EACH ROW EXECUTE FUNCTION private.results_touch_match_for_game();

-- ---------------------------------------------------------------------------
-- Completion
-- ---------------------------------------------------------------------------

-- When an admin marked a stroke-play event or season complete. Null means not
-- marked. A match event needs no mark: it is finished when every match is
-- decided. Completion does not lock anything; the editor asks for
-- confirmation before changing a completed edition.
ALTER TABLE public.results_editions ADD COLUMN completed_at timestamp with time zone;

-- ---------------------------------------------------------------------------
-- Audit log
-- ---------------------------------------------------------------------------

CREATE TABLE private.results_admin_action_logs (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action_type            text NOT NULL,
  status                 text NOT NULL DEFAULT 'succeeded',
  edition_id             bigint NOT NULL REFERENCES public.results_editions (id) ON DELETE RESTRICT,
  competition_key        text NOT NULL,
  edition_key            text NOT NULL,
  summary                text NOT NULL,
  actor_user_id          uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  actor_discord_user_id  text NOT NULL,
  actor_username         text NOT NULL,
  changes                jsonb NOT NULL,
  target_action_id       uuid REFERENCES private.results_admin_action_logs (id) ON DELETE RESTRICT,
  created_at             timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  undone_at              timestamp with time zone,
  undone_by_action_id    uuid REFERENCES private.results_admin_action_logs (id) ON DELETE RESTRICT,
  CONSTRAINT results_admin_action_logs_action_type_check
    CHECK (action_type IN (
      'match_result', 'match_games', 'stroke_rounds', 'entry_withdrawal', 'entry_standings',
      'stage_entry_added', 'edition_status', 'edition_completion', 'undo'
    )),
  CONSTRAINT results_admin_action_logs_status_check CHECK (status = 'succeeded'),
  CONSTRAINT results_admin_action_logs_summary_check CHECK (btrim(summary) <> ''),
  CONSTRAINT results_admin_action_logs_changes_check
    CHECK (jsonb_typeof(changes) = 'array' AND jsonb_array_length(changes) BETWEEN 1 AND 1000),
  CONSTRAINT results_admin_action_logs_target_check CHECK (
    (action_type <> 'undo' AND target_action_id IS NULL)
    OR (action_type = 'undo' AND target_action_id IS NOT NULL)
  ),
  CONSTRAINT results_admin_action_logs_undone_check CHECK (
    (undone_by_action_id IS NULL AND undone_at IS NULL)
    OR (undone_by_action_id IS NOT NULL AND undone_at IS NOT NULL AND action_type <> 'undo')
  )
);

ALTER TABLE private.results_admin_action_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.results_admin_action_logs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.results_admin_action_logs TO service_role;

CREATE INDEX results_admin_action_logs_edition_created_at_idx
  ON private.results_admin_action_logs (edition_id, created_at DESC, id DESC);
CREATE INDEX results_admin_action_logs_created_at_idx
  ON private.results_admin_action_logs (created_at DESC, id DESC);
CREATE INDEX results_admin_action_logs_actor_idx
  ON private.results_admin_action_logs (actor_user_id);
CREATE UNIQUE INDEX results_admin_action_logs_one_undo_idx
  ON private.results_admin_action_logs (target_action_id)
  WHERE action_type = 'undo';
CREATE INDEX results_admin_action_logs_undone_by_idx
  ON private.results_admin_action_logs (undone_by_action_id)
  WHERE undone_by_action_id IS NOT NULL;
