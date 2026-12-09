-- Which stage of the World Cup the homepage's World Cup section shows: its
-- group tables or its knockout bracket, set from the homepage layout on the
-- admin dashboard. Only the homepage reads it; the World Cup page always has
-- both stages.
--
--   homepage_configuration.world_cup_stage  public, 'groups' by default
--   update_homepage_configuration(text[], boolean, text, text[], boolean, text)
--     the admin-only save of the sections, the playoff setting and the World
--     Cup stage, checked against what the admin's page loaded, and logged
--
-- The earlier update_homepage_configuration overloads stay for pages loaded
-- before this release; they leave the World Cup stage as it is.

ALTER TABLE public.homepage_configuration
  ADD COLUMN world_cup_stage text NOT NULL DEFAULT 'groups',
  ADD CONSTRAINT homepage_configuration_world_cup_stage_check CHECK (world_cup_stage IN ('groups', 'bracket'));

GRANT SELECT (world_cup_stage) ON TABLE public.homepage_configuration TO anon, authenticated;

-- A save logs the sections, the playoff setting, the World Cup stage, or any
-- of them together.
ALTER TABLE private.homepage_configuration_action_logs
  DROP CONSTRAINT homepage_configuration_logs_changes_check,
  ADD CONSTRAINT homepage_configuration_logs_changes_check
    CHECK (jsonb_typeof(changes) = 'array' AND jsonb_array_length(changes) BETWEEN 1 AND 3);

CREATE FUNCTION public.update_homepage_configuration(
  p_sections text[],
  p_super_league_playoffs_visible boolean,
  p_world_cup_stage text,
  p_expected_sections text[],
  p_expected_super_league_playoffs_visible boolean,
  p_expected_world_cup_stage text
)
RETURNS TABLE (
  action_id uuid,
  sections text[],
  super_league_playoffs_visible boolean,
  world_cup_stage text,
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
  logged_changes jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF NOT private.homepage_sections_valid(p_sections) THEN
    RAISE EXCEPTION 'The homepage shows the Ranked League and Shotgun Pro League, with each other section at most once.'
      USING ERRCODE = '22023';
  END IF;

  IF p_super_league_playoffs_visible IS NULL THEN
    RAISE EXCEPTION 'Choose whether the homepage shows the Super League playoffs.' USING ERRCODE = '22023';
  END IF;

  IF p_world_cup_stage IS NULL OR p_world_cup_stage NOT IN ('groups', 'bracket') THEN
    RAISE EXCEPTION 'Choose whether the homepage shows the World Cup groups or bracket.' USING ERRCODE = '22023';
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

  IF p_expected_sections IS NULL
    OR p_expected_super_league_playoffs_visible IS NULL
    OR p_expected_world_cup_stage IS NULL
    OR current_configuration.sections IS DISTINCT FROM p_expected_sections
    OR current_configuration.super_league_playoffs_visible IS DISTINCT FROM p_expected_super_league_playoffs_visible
    OR current_configuration.world_cup_stage IS DISTINCT FROM p_expected_world_cup_stage
  THEN
    RAISE EXCEPTION 'The homepage sections changed since this page was loaded. Reload before saving.'
      USING ERRCODE = '55000';
  END IF;

  IF current_configuration.sections <> p_sections THEN
    logged_changes := logged_changes || jsonb_build_array(jsonb_build_object(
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
    ));
  END IF;

  IF current_configuration.super_league_playoffs_visible <> p_super_league_playoffs_visible THEN
    logged_changes := logged_changes || jsonb_build_array(jsonb_build_object(
      'range', 'homepage-configuration:super-league-playoffs',
      'before', jsonb_build_array(jsonb_build_array(
        CASE WHEN current_configuration.super_league_playoffs_visible THEN 'Shown' ELSE 'Hidden' END
      )),
      'after', jsonb_build_array(jsonb_build_array(
        CASE WHEN p_super_league_playoffs_visible THEN 'Shown' ELSE 'Hidden' END
      )),
      'playerName', 'Homepage',
      'headers', jsonb_build_array('Super League playoffs')
    ));
  END IF;

  IF current_configuration.world_cup_stage <> p_world_cup_stage THEN
    logged_changes := logged_changes || jsonb_build_array(jsonb_build_object(
      'range', 'homepage-configuration:world-cup-stage',
      'before', jsonb_build_array(jsonb_build_array(
        CASE current_configuration.world_cup_stage WHEN 'bracket' THEN 'Bracket' ELSE 'Groups' END
      )),
      'after', jsonb_build_array(jsonb_build_array(
        CASE p_world_cup_stage WHEN 'bracket' THEN 'Bracket' ELSE 'Groups' END
      )),
      'playerName', 'Homepage',
      'headers', jsonb_build_array('World Cup stage')
    ));
  END IF;

  IF jsonb_array_length(logged_changes) = 0 THEN
    RAISE EXCEPTION 'There are no homepage changes to save.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.homepage_configuration AS configuration
  SET
    sections = p_sections,
    super_league_playoffs_visible = p_super_league_playoffs_visible,
    world_cup_stage = p_world_cup_stage,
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
    logged_changes,
    current_configuration.sections,
    p_sections
  )
  RETURNING * INTO inserted_action;

  RETURN QUERY SELECT
    inserted_action.id,
    saved_configuration.sections,
    saved_configuration.super_league_playoffs_visible,
    saved_configuration.world_cup_stage,
    saved_configuration.updated_at;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_homepage_configuration(text[], boolean, text, text[], boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_homepage_configuration(text[], boolean, text, text[], boolean, text) TO authenticated;
