-- Homepage sections, ordered from the admin dashboard's Homepage section.
--
--   homepage_configuration         one public row: the sections the homepage shows,
--     in order. The Ranked League and Shotgun Pro League are always among them;
--     the Super League and each tournament (shown with its latest published
--     edition) can be placed anywhere or left out.
--   update_homepage_configuration  the admin-only save, checked against the order
--     the admin's page loaded, and logged
--   list_admin_actions             lists homepage saves on the Action Logs page (a
--     later save sets the order back, so they are not undone there)

-- The sections the homepage can show.
CREATE FUNCTION private.homepage_section_label(p_section text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_section
    WHEN 'ranked' THEN 'Ranked League'
    WHEN 'proleague' THEN 'Shotgun Pro League'
    WHEN 'superleague' THEN 'Super League'
    WHEN 'worldopen' THEN 'World Open'
    WHEN 'lightningcup' THEN 'Lightning Cup'
    WHEN 'noptational' THEN 'The Noptational'
    WHEN 'championship' THEN 'World Championship'
    WHEN 'masters' THEN 'World Golf Masters'
    WHEN 'worldcup' THEN 'World Cup'
  END;
$$;

REVOKE ALL ON FUNCTION private.homepage_section_label(text) FROM PUBLIC, anon, authenticated;

-- Whether a list of sections can be shown: known sections, each once, with the
-- Ranked League and Shotgun Pro League included.
CREATE FUNCTION private.homepage_sections_valid(p_sections text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT p_sections IS NOT NULL
    AND cardinality(p_sections) BETWEEN 2 AND 9
    AND 'ranked' = ANY (p_sections)
    AND 'proleague' = ANY (p_sections)
    AND (SELECT count(DISTINCT section) FROM unnest(p_sections) AS section) = cardinality(p_sections)
    AND (SELECT bool_and(private.homepage_section_label(section) IS NOT NULL) FROM unnest(p_sections) AS section);
$$;

REVOKE ALL ON FUNCTION private.homepage_sections_valid(text[]) FROM PUBLIC, anon, authenticated;

CREATE TABLE public.homepage_configuration (
  id                  text PRIMARY KEY,
  sections            text[] NOT NULL DEFAULT ARRAY['ranked', 'proleague', 'superleague']::text[],
  updated_at          timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_by_user_id  uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  CONSTRAINT homepage_configuration_singleton_check CHECK (id = 'current'),
  CONSTRAINT homepage_configuration_sections_check CHECK (private.homepage_sections_valid(sections))
);

-- The homepage as it is today: Ranked League, Shotgun Pro League, Super League.
INSERT INTO public.homepage_configuration (id) VALUES ('current');

ALTER TABLE public.homepage_configuration ENABLE ROW LEVEL SECURITY;
CREATE POLICY homepage_configuration_public_read
ON public.homepage_configuration
FOR SELECT
TO anon, authenticated
USING (id = 'current');

-- Everyone can read the order; only update_homepage_configuration changes it.
REVOKE ALL ON TABLE public.homepage_configuration FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, sections) ON TABLE public.homepage_configuration TO anon, authenticated;
GRANT ALL ON TABLE public.homepage_configuration TO service_role;

CREATE TABLE private.homepage_configuration_action_logs (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action_type            text NOT NULL DEFAULT 'configuration',
  status                 text NOT NULL DEFAULT 'succeeded',
  actor_user_id          uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  actor_discord_user_id  text NOT NULL,
  actor_username         text NOT NULL,
  changes                jsonb NOT NULL,
  before_sections        text[] NOT NULL,
  after_sections         text[] NOT NULL,
  created_at             timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT homepage_configuration_logs_action_type_check CHECK (action_type = 'configuration'),
  CONSTRAINT homepage_configuration_logs_status_check CHECK (status = 'succeeded'),
  CONSTRAINT homepage_configuration_logs_changes_check
    CHECK (jsonb_typeof(changes) = 'array' AND jsonb_array_length(changes) = 1)
);

ALTER TABLE private.homepage_configuration_action_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.homepage_configuration_action_logs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.homepage_configuration_action_logs TO service_role;

CREATE INDEX homepage_configuration_action_logs_created_at_idx
ON private.homepage_configuration_action_logs (created_at DESC);

CREATE FUNCTION public.update_homepage_configuration(
  p_sections text[],
  p_expected_sections text[]
)
RETURNS TABLE (
  action_id uuid,
  sections text[],
  updated_at timestamp with time zone
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  current_configuration public.homepage_configuration%ROWTYPE;
  saved_configuration public.homepage_configuration%ROWTYPE;
  inserted_action private.homepage_configuration_action_logs%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF NOT private.homepage_sections_valid(p_sections) THEN
    RAISE EXCEPTION 'The homepage shows the Ranked League and Shotgun Pro League, with each other section at most once.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('homepage-configuration', 0));

  SELECT configuration.*
  INTO current_configuration
  FROM public.homepage_configuration AS configuration
  WHERE configuration.id = 'current'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Homepage configuration is unavailable.' USING ERRCODE = '55000';
  END IF;

  IF p_expected_sections IS NULL OR current_configuration.sections IS DISTINCT FROM p_expected_sections THEN
    RAISE EXCEPTION 'The homepage sections changed since this page was loaded. Reload before saving.'
      USING ERRCODE = '55000';
  END IF;

  IF current_configuration.sections = p_sections THEN
    RAISE EXCEPTION 'There are no homepage changes to save.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.homepage_configuration AS configuration
  SET
    sections = p_sections,
    updated_at = statement_timestamp(),
    updated_by_user_id = actor.actor_user_id
  WHERE configuration.id = 'current'
  RETURNING configuration.* INTO saved_configuration;

  INSERT INTO private.homepage_configuration_action_logs (
    actor_user_id,
    actor_discord_user_id,
    actor_username,
    changes,
    before_sections,
    after_sections
  ) VALUES (
    actor.actor_user_id,
    actor.actor_discord_user_id,
    actor.actor_username,
    jsonb_build_array(jsonb_build_object(
      'range', 'homepage-configuration:sections',
      'before', jsonb_build_array(jsonb_build_array((
        SELECT string_agg(private.homepage_section_label(section), ', ' ORDER BY position)
        FROM unnest(current_configuration.sections) WITH ORDINALITY AS item(section, position)
      ))),
      'after', jsonb_build_array(jsonb_build_array((
        SELECT string_agg(private.homepage_section_label(section), ', ' ORDER BY position)
        FROM unnest(p_sections) WITH ORDINALITY AS item(section, position)
      ))),
      'playerName', 'Homepage',
      'headers', jsonb_build_array('Sections')
    )),
    current_configuration.sections,
    p_sections
  )
  RETURNING * INTO inserted_action;

  RETURN QUERY SELECT inserted_action.id, saved_configuration.sections, saved_configuration.updated_at;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_homepage_configuration(text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_homepage_configuration(text[], text[]) TO authenticated;

-- The Action Logs page lists homepage saves beside the other admin actions.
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

    UNION ALL

    -- Homepage controls. A later save sets them back, so nothing here is undone.
    SELECT
      log.id AS action_id,
      'homepage'::text AS source,
      log.action_type,
      log.status,
      'homepage-configuration'::text AS event_key,
      'Homepage'::text AS event_display_name,
      NULL::text AS edition_label,
      NULL::text AS summary,
      log.actor_discord_user_id,
      log.actor_username,
      log.changes,
      NULL::integer AS change_count,
      NULL::uuid AS target_action_id,
      NULL::text AS error_message,
      log.created_at,
      NULL::timestamp with time zone AS undone_at,
      NULL::uuid AS undone_by_action_id,
      false AS can_undo
    FROM private.homepage_configuration_action_logs AS log
  ) AS combined
  WHERE p_before_created_at IS NULL
    OR (combined.created_at, combined.action_id) < (p_before_created_at, p_before_action_id)
  ORDER BY combined.created_at DESC, combined.action_id DESC
  LIMIT p_limit;
END;
$$;
