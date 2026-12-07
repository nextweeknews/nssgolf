-- The site-wide Action Logs page reads one list of admin actions. Until now
-- that list (public.list_admin_action_logs, relayed by the Worker) held the
-- Google Sheet editor's saves, whose undo wrote back to the sheet. Results are
-- now edited in Supabase, so this adds the list the page reads directly:
--
--   results        the Results Editor's log (private.results_admin_action_logs),
--                  undone with public.results_admin_undo
--   visibility     audited visibility changes, as before
--   configuration  season configuration changes, as before
--   sheet          saves made in the retired Google Sheet editor, kept as
--                  read-only history: they can no longer be undone
--
-- public.list_admin_action_logs is left as it is so the page deployed before
-- this release keeps working; it is removed with the Worker's sheet routes.

CREATE FUNCTION public.list_admin_actions(
  p_limit integer DEFAULT 50,
  p_before_created_at timestamp with time zone DEFAULT NULL,
  p_before_action_id uuid DEFAULT NULL
)
RETURNS TABLE (
  action_id uuid,
  source text,
  action_type text,
  status text,
  event_key text,
  event_display_name text,
  edition_label text,
  summary text,
  actor_discord_user_id text,
  actor_username text,
  changes jsonb,
  change_count integer,
  target_action_id uuid,
  error_message text,
  created_at timestamp with time zone,
  undone_at timestamp with time zone,
  undone_by_action_id uuid,
  can_undo boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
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
          SELECT jsonb_build_object(
            'rankedLeagueSeason', configuration.ranked_league_season,
            'shotgunProLeagueSeason', configuration.shotgun_pro_league_season,
            'shotgunProLeagueStage', configuration.shotgun_pro_league_stage,
            'superLeagueSeason', configuration.super_league_season
          )
          FROM public.season_configuration AS configuration
          WHERE configuration.id = 'current'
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

REVOKE ALL ON FUNCTION public.list_admin_actions(integer, timestamp with time zone, uuid)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_admin_actions(integer, timestamp with time zone, uuid)
TO authenticated;
