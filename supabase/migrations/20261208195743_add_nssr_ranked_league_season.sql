-- The NSSR Ranked League's current season, set in Season Configuration beside
-- the NSS Ranked League's (ranked_league_season).
--
--   update_season_configuration(6 seasons, expected)  saves every season,
--     NSSR included, and logs each change
--   update_season_configuration(5 arguments)          the earlier call, kept for
--     pages loaded before this release: it keeps the NSSR season as it is
--   undo_season_configuration_action                   also restores the NSSR
--     season; an action logged before it existed leaves the season as it is
--   list_admin_actions, list_admin_action_logs         an action stays undoable
--     while the seasons it logged are current (list_admin_action_logs, kept
--     for earlier pages, now links to the admin dashboard, where Season
--     Configuration lives)

ALTER TABLE public.season_configuration
  ADD COLUMN nssr_ranked_league_season smallint NOT NULL DEFAULT 1,
  ADD CONSTRAINT season_configuration_nssr_ranked_season_check CHECK (nssr_ranked_league_season BETWEEN 1 AND 99);

GRANT SELECT (nssr_ranked_league_season) ON TABLE public.season_configuration TO anon, authenticated;

-- A save can now change five values.
ALTER TABLE private.season_configuration_action_logs
  DROP CONSTRAINT season_configuration_logs_changes_check,
  ADD CONSTRAINT season_configuration_logs_changes_check
    CHECK (jsonb_typeof(changes) = 'array' AND jsonb_array_length(changes) BETWEEN 1 AND 5);

CREATE FUNCTION public.update_season_configuration(
  p_ranked_league_season integer,
  p_nssr_ranked_league_season integer,
  p_shotgun_pro_league_season integer,
  p_shotgun_pro_league_stage integer,
  p_super_league_season integer,
  p_expected_configuration jsonb
)
RETURNS TABLE(
  action_id uuid,
  ranked_league_season smallint,
  nssr_ranked_league_season smallint,
  shotgun_pro_league_season smallint,
  shotgun_pro_league_stage smallint,
  super_league_season smallint,
  updated_at timestamp with time zone
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  current_configuration public.season_configuration%ROWTYPE;
  saved_configuration public.season_configuration%ROWTYPE;
  inserted_action private.season_configuration_action_logs%ROWTYPE;
  before_configuration jsonb;
  after_configuration jsonb;
  configuration_changes jsonb := '[]'::jsonb;
  item record;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_ranked_league_season IS NULL
    OR p_nssr_ranked_league_season IS NULL
    OR p_shotgun_pro_league_season IS NULL
    OR p_shotgun_pro_league_stage IS NULL
    OR p_super_league_season IS NULL
    OR p_ranked_league_season NOT BETWEEN 7 AND 99
    OR p_nssr_ranked_league_season NOT BETWEEN 1 AND 99
    OR p_shotgun_pro_league_season NOT BETWEEN 1 AND 99
    OR p_shotgun_pro_league_stage NOT BETWEEN 1 AND 3
    OR p_super_league_season NOT BETWEEN 1 AND 99
  THEN
    RAISE EXCEPTION 'The NSS Ranked League must be Season 7 or later. Other seasons must be between 1 and 99, and the Pro League stage must be between 1 and 3.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('season-configuration', 0));

  SELECT configuration.*
  INTO current_configuration
  FROM public.season_configuration AS configuration
  WHERE configuration.id = 'current'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Season configuration is unavailable.' USING ERRCODE = '55000';
  END IF;

  before_configuration := jsonb_build_object(
    'rankedLeagueSeason', current_configuration.ranked_league_season,
    'nssrRankedLeagueSeason', current_configuration.nssr_ranked_league_season,
    'shotgunProLeagueSeason', current_configuration.shotgun_pro_league_season,
    'shotgunProLeagueStage', current_configuration.shotgun_pro_league_stage,
    'superLeagueSeason', current_configuration.super_league_season
  );
  IF p_expected_configuration IS NULL
    OR jsonb_typeof(p_expected_configuration) <> 'object'
    OR before_configuration IS DISTINCT FROM p_expected_configuration
  THEN
    RAISE EXCEPTION 'Season configuration changed since this page was loaded. Reload before saving.'
      USING ERRCODE = '55000';
  END IF;
  after_configuration := jsonb_build_object(
    'rankedLeagueSeason', p_ranked_league_season,
    'nssrRankedLeagueSeason', p_nssr_ranked_league_season,
    'shotgunProLeagueSeason', p_shotgun_pro_league_season,
    'shotgunProLeagueStage', p_shotgun_pro_league_stage,
    'superLeagueSeason', p_super_league_season
  );

  -- One logged change per value that changes, in the order the editor lists them.
  FOR item IN
    SELECT *
    FROM (VALUES
      (1, 'rankedLeagueSeason', 'season-configuration:ranked-league-season', 'NSS Ranked League', 'Season'),
      (2, 'nssrRankedLeagueSeason', 'season-configuration:nssr-ranked-league-season', 'NSSR Ranked League', 'Season'),
      (3, 'shotgunProLeagueSeason', 'season-configuration:shotgun-pro-league-season', 'Shotgun Pro League', 'Season'),
      (4, 'shotgunProLeagueStage', 'season-configuration:shotgun-pro-league-stage', 'Shotgun Pro League', 'Stage'),
      (5, 'superLeagueSeason', 'season-configuration:super-league-season', 'Super League', 'Season')
    ) AS field(position, field_key, range_key, league, header)
    ORDER BY field.position
  LOOP
    IF before_configuration->item.field_key IS DISTINCT FROM after_configuration->item.field_key THEN
      configuration_changes := configuration_changes || jsonb_build_array(jsonb_build_object(
        'range', item.range_key,
        'before', jsonb_build_array(jsonb_build_array(before_configuration->item.field_key)),
        'after', jsonb_build_array(jsonb_build_array(after_configuration->item.field_key)),
        'playerName', item.league,
        'headers', jsonb_build_array(item.header)
      ));
    END IF;
  END LOOP;

  IF jsonb_array_length(configuration_changes) = 0 THEN
    RAISE EXCEPTION 'There are no season configuration changes to save.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.season_configuration AS configuration
  SET
    ranked_league_season = p_ranked_league_season,
    nssr_ranked_league_season = p_nssr_ranked_league_season,
    shotgun_pro_league_season = p_shotgun_pro_league_season,
    shotgun_pro_league_stage = p_shotgun_pro_league_stage,
    super_league_season = p_super_league_season,
    updated_at = statement_timestamp(),
    updated_by_user_id = actor.actor_user_id
  WHERE configuration.id = 'current'
  RETURNING configuration.* INTO saved_configuration;

  INSERT INTO private.season_configuration_action_logs (
    action_type,
    actor_user_id,
    actor_discord_user_id,
    actor_username,
    changes,
    before_configuration,
    after_configuration
  ) VALUES (
    'configuration',
    actor.actor_user_id,
    actor.actor_discord_user_id,
    actor.actor_username,
    configuration_changes,
    before_configuration,
    after_configuration
  )
  RETURNING * INTO inserted_action;

  RETURN QUERY SELECT
    inserted_action.id,
    saved_configuration.ranked_league_season,
    saved_configuration.nssr_ranked_league_season,
    saved_configuration.shotgun_pro_league_season,
    saved_configuration.shotgun_pro_league_stage,
    saved_configuration.super_league_season,
    saved_configuration.updated_at;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_season_configuration(integer, integer, integer, integer, integer, jsonb)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_season_configuration(integer, integer, integer, integer, integer, jsonb)
TO authenticated;

-- The earlier call, from a page loaded before this release: the NSSR season
-- stays as it is, and the page's expected seasons are read with it.
CREATE OR REPLACE FUNCTION public.update_season_configuration(
  p_ranked_league_season integer,
  p_shotgun_pro_league_season integer,
  p_shotgun_pro_league_stage integer,
  p_super_league_season integer,
  p_expected_configuration jsonb
)
RETURNS TABLE(
  action_id uuid,
  ranked_league_season smallint,
  shotgun_pro_league_season smallint,
  shotgun_pro_league_stage smallint,
  super_league_season smallint,
  updated_at timestamp with time zone
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  current_nssr smallint;
BEGIN
  SELECT configuration.nssr_ranked_league_season INTO current_nssr
  FROM public.season_configuration AS configuration
  WHERE configuration.id = 'current';

  RETURN QUERY
  SELECT saved.action_id, saved.ranked_league_season, saved.shotgun_pro_league_season,
         saved.shotgun_pro_league_stage, saved.super_league_season, saved.updated_at
  FROM public.update_season_configuration(
    p_ranked_league_season,
    current_nssr::integer,
    p_shotgun_pro_league_season,
    p_shotgun_pro_league_stage,
    p_super_league_season,
    CASE WHEN jsonb_typeof(p_expected_configuration) = 'object'
      THEN p_expected_configuration || jsonb_build_object('nssrRankedLeagueSeason', current_nssr)
      ELSE p_expected_configuration END
  ) AS saved;
END;
$$;

-- Undo restores the NSSR season too. An action logged before the NSSR season
-- was configured names only the other seasons, so only those are compared and
-- restored.
CREATE OR REPLACE FUNCTION public.undo_season_configuration_action(p_action_id uuid)
RETURNS TABLE(
  action_id uuid,
  ranked_league_season smallint,
  shotgun_pro_league_season smallint,
  shotgun_pro_league_stage smallint,
  super_league_season smallint,
  updated_at timestamp with time zone
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  target_action private.season_configuration_action_logs%ROWTYPE;
  undo_action private.season_configuration_action_logs%ROWTYPE;
  current_configuration public.season_configuration%ROWTYPE;
  saved_configuration public.season_configuration%ROWTYPE;
  current_configuration_json jsonb;
  undo_changes jsonb;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('season-configuration', 0));

  SELECT log.*
  INTO target_action
  FROM private.season_configuration_action_logs AS log
  WHERE log.id = p_action_id
  FOR UPDATE;

  IF NOT FOUND
    OR target_action.action_type <> 'configuration'
    OR target_action.status <> 'succeeded'
    OR target_action.undone_by_action_id IS NOT NULL
    OR EXISTS (
      SELECT 1
      FROM private.season_configuration_action_logs AS prior_undo
      WHERE prior_undo.target_action_id = target_action.id
    )
  THEN
    RAISE EXCEPTION 'This season configuration change cannot be undone.' USING ERRCODE = '55000';
  END IF;

  SELECT configuration.*
  INTO current_configuration
  FROM public.season_configuration AS configuration
  WHERE configuration.id = 'current'
  FOR UPDATE;

  current_configuration_json := jsonb_build_object(
    'rankedLeagueSeason', current_configuration.ranked_league_season,
    'nssrRankedLeagueSeason', current_configuration.nssr_ranked_league_season,
    'shotgunProLeagueSeason', current_configuration.shotgun_pro_league_season,
    'shotgunProLeagueStage', current_configuration.shotgun_pro_league_stage,
    'superLeagueSeason', current_configuration.super_league_season
  );
  IF (
    SELECT jsonb_object_agg(field.key, current_configuration_json->field.key)
    FROM jsonb_object_keys(target_action.after_configuration) AS field(key)
  ) IS DISTINCT FROM target_action.after_configuration THEN
    RAISE EXCEPTION 'Season configuration changed after this action and cannot be safely undone.'
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.season_configuration AS configuration
  SET
    ranked_league_season = (target_action.before_configuration->>'rankedLeagueSeason')::smallint,
    nssr_ranked_league_season = COALESCE(
      (target_action.before_configuration->>'nssrRankedLeagueSeason')::smallint,
      configuration.nssr_ranked_league_season
    ),
    shotgun_pro_league_season = (target_action.before_configuration->>'shotgunProLeagueSeason')::smallint,
    shotgun_pro_league_stage = (target_action.before_configuration->>'shotgunProLeagueStage')::smallint,
    super_league_season = (target_action.before_configuration->>'superLeagueSeason')::smallint,
    updated_at = statement_timestamp(),
    updated_by_user_id = actor.actor_user_id
  WHERE configuration.id = 'current'
  RETURNING configuration.* INTO saved_configuration;

  SELECT jsonb_agg(
    jsonb_build_object(
      'range', item.value->>'range',
      'before', item.value->'after',
      'after', item.value->'before',
      'playerName', item.value->>'playerName',
      'headers', item.value->'headers'
    )
    ORDER BY item.ordinality
  )
  INTO undo_changes
  FROM jsonb_array_elements(target_action.changes) WITH ORDINALITY AS item(value, ordinality);

  INSERT INTO private.season_configuration_action_logs (
    action_type,
    actor_user_id,
    actor_discord_user_id,
    actor_username,
    changes,
    before_configuration,
    after_configuration,
    target_action_id
  ) VALUES (
    'undo',
    actor.actor_user_id,
    actor.actor_discord_user_id,
    actor.actor_username,
    undo_changes,
    target_action.after_configuration,
    target_action.before_configuration,
    target_action.id
  )
  RETURNING * INTO undo_action;

  UPDATE private.season_configuration_action_logs AS original
  SET
    undone_at = statement_timestamp(),
    undone_by_action_id = undo_action.id
  WHERE original.id = target_action.id;

  RETURN QUERY SELECT
    undo_action.id,
    saved_configuration.ranked_league_season,
    saved_configuration.shotgun_pro_league_season,
    saved_configuration.shotgun_pro_league_stage,
    saved_configuration.super_league_season,
    saved_configuration.updated_at;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This season configuration change has already been undone.' USING ERRCODE = '55000';
END;
$$;

-- Season Configuration now lives on the admin dashboard. A configuration
-- action stays undoable while the seasons it set (the keys it logged) are
-- still current.
CREATE OR REPLACE FUNCTION public.list_admin_action_logs(p_limit integer DEFAULT 50, p_before_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_action_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(action_id uuid, action_type text, status text, event_key text, event_display_name text, route_path text, actor_user_id uuid, actor_discord_user_id text, actor_username text, changes jsonb, target_action_id uuid, error_message text, created_at timestamp with time zone, completed_at timestamp with time zone, undone_at timestamp with time zone, undone_by_action_id uuid, can_undo boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'Log limit must be between 1 and 200.' USING ERRCODE = '22023';
  END IF;

  IF (p_before_created_at IS NULL) <> (p_before_action_id IS NULL) THEN
    RAISE EXCEPTION 'Log cursor is incomplete.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT combined.*
  FROM (
    SELECT
      log.id AS action_id,
      log.action_type,
      log.status,
      log.event_key,
      log.event_display_name,
      log.route_path,
      log.actor_user_id,
      log.actor_discord_user_id,
      log.actor_username,
      CASE
        WHEN log.action_type = 'undo' THEN (
          SELECT jsonb_agg(
            undo_change.value || jsonb_strip_nulls(jsonb_build_object(
              'playerName', target_change.value->'playerName',
              'headers', target_change.value->'headers'
            ))
            ORDER BY undo_change.ordinality
          )
          FROM jsonb_array_elements(log.changes) WITH ORDINALITY AS undo_change(value, ordinality)
          LEFT JOIN private.tournament_result_action_logs AS target_log
            ON target_log.id = log.target_action_id
          LEFT JOIN LATERAL (
            SELECT item.value
            FROM jsonb_array_elements(target_log.changes) AS item(value)
            WHERE item.value->>'range' = undo_change.value->>'range'
            LIMIT 1
          ) AS target_change ON true
        )
        ELSE log.changes
      END AS changes,
      log.target_action_id,
      log.error_message,
      log.created_at,
      log.completed_at,
      log.undone_at,
      log.undone_by_action_id,
      log.action_type = 'edit'
        AND log.status = 'succeeded'
        AND log.undone_by_action_id IS NULL
        AND event.edit_enabled
        AND NOT event.archived
        AND NOT EXISTS (
          SELECT 1
          FROM private.tournament_result_action_logs AS undo_log
          WHERE undo_log.target_action_id = log.id
            AND undo_log.action_type = 'undo'
            AND undo_log.status IN ('pending', 'succeeded')
        ) AS can_undo
    FROM private.tournament_result_action_logs AS log
    JOIN public.tournament_admin_events AS event
      ON event.event_key = log.event_key

    UNION ALL

    SELECT
      log.id AS action_id,
      log.action_type,
      log.status,
      log.surface_key AS event_key,
      log.surface_display_name AS event_display_name,
      log.route_path,
      log.actor_user_id,
      log.actor_discord_user_id,
      log.actor_username,
      jsonb_build_array(jsonb_build_object(
        'range', log.surface_key || ':' || log.target_key,
        'before', jsonb_build_array(jsonb_build_array(CASE WHEN log.before_hidden THEN 'Hidden' ELSE 'Visible' END)),
        'after', jsonb_build_array(jsonb_build_array(CASE WHEN log.after_hidden THEN 'Hidden' ELSE 'Visible' END)),
        'playerName', log.player_name,
        'headers', jsonb_build_array(log.field_label)
      )) AS changes,
      log.target_action_id,
      NULL::text AS error_message,
      log.created_at,
      log.completed_at,
      log.undone_at,
      log.undone_by_action_id,
      log.action_type = 'visibility'
        AND log.status = 'succeeded'
        AND log.undone_by_action_id IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM private.admin_visibility_action_logs AS undo_log
          WHERE undo_log.target_action_id = log.id
        ) AS can_undo
    FROM private.admin_visibility_action_logs AS log

    UNION ALL

    SELECT
      log.id AS action_id,
      log.action_type,
      log.status,
      'season-configuration'::text AS event_key,
      'Season Configuration'::text AS event_display_name,
      '/admin/'::text AS route_path,
      log.actor_user_id,
      log.actor_discord_user_id,
      log.actor_username,
      log.changes,
      log.target_action_id,
      NULL::text AS error_message,
      log.created_at,
      log.completed_at,
      log.undone_at,
      log.undone_by_action_id,
      log.action_type = 'configuration'
        AND log.status = 'succeeded'
        AND log.undone_by_action_id IS NULL
        AND log.after_configuration = (
          SELECT jsonb_object_agg(field.key, current_values.configuration->field.key)
          FROM (
            SELECT jsonb_build_object(
              'rankedLeagueSeason', configuration.ranked_league_season,
              'nssrRankedLeagueSeason', configuration.nssr_ranked_league_season,
              'shotgunProLeagueSeason', configuration.shotgun_pro_league_season,
              'shotgunProLeagueStage', configuration.shotgun_pro_league_stage,
              'superLeagueSeason', configuration.super_league_season
            ) AS configuration
            FROM public.season_configuration AS configuration
            WHERE configuration.id = 'current'
          ) AS current_values
          CROSS JOIN LATERAL jsonb_object_keys(log.after_configuration) AS field(key)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM private.season_configuration_action_logs AS newer_action
          WHERE newer_action.action_type = 'configuration'
            AND newer_action.undone_by_action_id IS NULL
            AND (newer_action.created_at, newer_action.id) > (log.created_at, log.id)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM private.season_configuration_action_logs AS undo_log
          WHERE undo_log.target_action_id = log.id
        ) AS can_undo
    FROM private.season_configuration_action_logs AS log
  ) AS combined
  WHERE p_before_created_at IS NULL
    OR (combined.created_at, combined.action_id) < (p_before_created_at, p_before_action_id)
  ORDER BY combined.created_at DESC, combined.action_id DESC
  LIMIT p_limit;
END;
$$;

-- The Action Logs page: the same undo eligibility.
CREATE OR REPLACE FUNCTION public.list_admin_actions(p_limit integer DEFAULT 50, p_before_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_action_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(action_id uuid, source text, action_type text, status text, event_key text, event_display_name text, edition_label text, summary text, actor_discord_user_id text, actor_username text, changes jsonb, change_count integer, target_action_id uuid, error_message text, created_at timestamp with time zone, undone_at timestamp with time zone, undone_by_action_id uuid, can_undo boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'Log limit must be between 1 and 200.' USING ERRCODE = '22023';
  END IF;

  IF (p_before_created_at IS NULL) <> (p_before_action_id IS NULL) THEN
    RAISE EXCEPTION 'Log cursor is incomplete.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT combined.*
  FROM (
    -- Results Editor. Each change is one row before and after; a long save
    -- lists its first 25 rows and change_count gives the total. can_undo is
    -- the rule of public.results_admin_actions; whether the rows still hold
    -- the logged values is checked by the undo itself.
    SELECT
      log.id AS action_id,
      'results'::text AS source,
      log.action_type,
      log.status,
      log.competition_key AS event_key,
      competition.display_name AS event_display_name,
      edition.label AS edition_label,
      log.summary,
      log.actor_discord_user_id,
      log.actor_username,
      (
        SELECT COALESCE(jsonb_agg(item.value ORDER BY item.ordinality), '[]'::jsonb)
        FROM jsonb_array_elements(log.changes) WITH ORDINALITY AS item(value, ordinality)
        WHERE item.ordinality <= 25
      ) AS changes,
      jsonb_array_length(log.changes) AS change_count,
      log.target_action_id,
      NULL::text AS error_message,
      log.created_at,
      log.undone_at,
      log.undone_by_action_id,
      log.action_type <> 'undo'
        AND log.undone_by_action_id IS NULL
        AND (edition.status <> 'locked' OR log.action_type = 'edition_status') AS can_undo
    FROM private.results_admin_action_logs AS log
    JOIN public.results_editions AS edition
      ON edition.id = log.edition_id
    JOIN public.results_competitions AS competition
      ON competition.competition_key = log.competition_key

    UNION ALL

    -- Google Sheet editor history. Nothing here can be undone: the results
    -- no longer live in the sheet.
    SELECT
      log.id AS action_id,
      'sheet'::text AS source,
      log.action_type,
      log.status,
      log.event_key,
      log.event_display_name,
      NULL::text AS edition_label,
      NULL::text AS summary,
      log.actor_discord_user_id,
      log.actor_username,
      CASE
        WHEN log.action_type = 'undo' THEN (
          SELECT jsonb_agg(
            undo_change.value || jsonb_strip_nulls(jsonb_build_object(
              'playerName', target_change.value->'playerName',
              'headers', target_change.value->'headers'
            ))
            ORDER BY undo_change.ordinality
          )
          FROM jsonb_array_elements(log.changes) WITH ORDINALITY AS undo_change(value, ordinality)
          LEFT JOIN private.tournament_result_action_logs AS target_log
            ON target_log.id = log.target_action_id
          LEFT JOIN LATERAL (
            SELECT item.value
            FROM jsonb_array_elements(target_log.changes) AS item(value)
            WHERE item.value->>'range' = undo_change.value->>'range'
            LIMIT 1
          ) AS target_change ON true
        )
        ELSE log.changes
      END AS changes,
      NULL::integer AS change_count,
      log.target_action_id,
      log.error_message,
      log.created_at,
      log.undone_at,
      log.undone_by_action_id,
      false AS can_undo
    FROM private.tournament_result_action_logs AS log

    UNION ALL

    SELECT
      log.id AS action_id,
      'visibility'::text AS source,
      log.action_type,
      log.status,
      log.surface_key AS event_key,
      log.surface_display_name AS event_display_name,
      NULL::text AS edition_label,
      NULL::text AS summary,
      log.actor_discord_user_id,
      log.actor_username,
      jsonb_build_array(jsonb_build_object(
        'range', log.surface_key || ':' || log.target_key,
        'before', jsonb_build_array(jsonb_build_array(CASE WHEN log.before_hidden THEN 'Hidden' ELSE 'Visible' END)),
        'after', jsonb_build_array(jsonb_build_array(CASE WHEN log.after_hidden THEN 'Hidden' ELSE 'Visible' END)),
        'playerName', log.player_name,
        'headers', jsonb_build_array(log.field_label)
      )) AS changes,
      NULL::integer AS change_count,
      log.target_action_id,
      NULL::text AS error_message,
      log.created_at,
      log.undone_at,
      log.undone_by_action_id,
      log.action_type = 'visibility'
        AND log.status = 'succeeded'
        AND log.undone_by_action_id IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM private.admin_visibility_action_logs AS undo_log
          WHERE undo_log.target_action_id = log.id
        ) AS can_undo
    FROM private.admin_visibility_action_logs AS log

    UNION ALL

    SELECT
      log.id AS action_id,
      'configuration'::text AS source,
      log.action_type,
      log.status,
      'season-configuration'::text AS event_key,
      'Season Configuration'::text AS event_display_name,
      NULL::text AS edition_label,
      NULL::text AS summary,
      log.actor_discord_user_id,
      log.actor_username,
      log.changes,
      NULL::integer AS change_count,
      log.target_action_id,
      NULL::text AS error_message,
      log.created_at,
      log.undone_at,
      log.undone_by_action_id,
      log.action_type = 'configuration'
        AND log.status = 'succeeded'
        AND log.undone_by_action_id IS NULL
        AND log.after_configuration = (
          SELECT jsonb_object_agg(field.key, current_values.configuration->field.key)
          FROM (
            SELECT jsonb_build_object(
              'rankedLeagueSeason', configuration.ranked_league_season,
              'nssrRankedLeagueSeason', configuration.nssr_ranked_league_season,
              'shotgunProLeagueSeason', configuration.shotgun_pro_league_season,
              'shotgunProLeagueStage', configuration.shotgun_pro_league_stage,
              'superLeagueSeason', configuration.super_league_season
            ) AS configuration
            FROM public.season_configuration AS configuration
            WHERE configuration.id = 'current'
          ) AS current_values
          CROSS JOIN LATERAL jsonb_object_keys(log.after_configuration) AS field(key)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM private.season_configuration_action_logs AS newer_action
          WHERE newer_action.action_type = 'configuration'
            AND newer_action.undone_by_action_id IS NULL
            AND (newer_action.created_at, newer_action.id) > (log.created_at, log.id)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM private.season_configuration_action_logs AS undo_log
          WHERE undo_log.target_action_id = log.id
        ) AS can_undo
    FROM private.season_configuration_action_logs AS log
  ) AS combined
  WHERE p_before_created_at IS NULL
    OR (combined.created_at, combined.action_id) < (p_before_created_at, p_before_action_id)
  ORDER BY combined.created_at DESC, combined.action_id DESC
  LIMIT p_limit;
END;
$$;
