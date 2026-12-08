-- Results editor: team branding and captains, kept in the database.
--
-- A team's colours and logo were a table in proleague/team-presentation.mjs,
-- matched by name. They are now rows of results_team_brands: one per
-- competition and exact team name, shared by every season and stage whose
-- team has that name, and edited by an admin in the results editor. Colours
-- are a background and a text colour, as #rrggbb. A logo is a PNG in the
-- public team-logos bucket, at <team id>/<uuid>.png for the team it was
-- uploaded from, uploaded by a results admin; the editor accepts square
-- images of at least 512 x 512 px. The logos already on the site keep their
-- /proleague/logos/ paths.
--
-- A captain belongs to a team's roster in one stage, as rosters do: the
-- public page has marked the first player listed under each team, and those
-- players become the captains. A player who leaves the team stops being its
-- captain. Setting a captain replaces the team's previous one.
--
-- Both edits are ordinary results edits: admin only, checked against the
-- current rows, logged with the rows before and after, and undoable. Undo
-- compares a logged row on the columns it recorded, so actions logged before
-- this migration stay undoable.
--
-- The editor's payload also gains each player's team_counting_rounds, so the
-- team totals it shows while scores are typed match the stroke views.
--
-- Compatible with the current site and editor: the payloads only gain fields.

-- ---------------------------------------------------------------------------
-- Team branding
-- ---------------------------------------------------------------------------

CREATE TABLE public.results_team_brands (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- A competition's key, without a reference to its row: competitions are
  -- results data, loaded after the schema, while the starting brands below are
  -- part of the schema release.
  competition_key text NOT NULL,
  team_name text NOT NULL,
  color_bg text,
  color_fg text,
  logo_path text,
  row_version bigint NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_team_brands_name_key UNIQUE (competition_key, team_name),
  CONSTRAINT results_team_brands_competition_key_check
    CHECK (competition_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT results_team_brands_name_check CHECK (btrim(team_name) <> ''),
  CONSTRAINT results_team_brands_colors_check CHECK (
    (color_bg IS NULL) = (color_fg IS NULL)
    AND (color_bg IS NULL OR color_bg ~ '^#[0-9a-f]{6}$')
    AND (color_fg IS NULL OR color_fg ~ '^#[0-9a-f]{6}$')
  ),
  CONSTRAINT results_team_brands_logo_path_check CHECK (
    logo_path IS NULL
    OR logo_path ~ '^/proleague/logos/[a-z0-9-]+\.png$'
    OR logo_path ~ '^[0-9]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$'
  )
);
-- Read and written only through the payloads and the admin function, like
-- every results table.
ALTER TABLE public.results_team_brands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.results_team_brands FROM PUBLIC, anon, authenticated;
CREATE TRIGGER results_team_brands_set_row_version
BEFORE INSERT OR UPDATE ON public.results_team_brands
FOR EACH ROW EXECUTE FUNCTION private.results_set_row_version();
CREATE TRIGGER results_team_brands_set_updated_at
BEFORE UPDATE ON public.results_team_brands
FOR EACH ROW EXECUTE FUNCTION private.results_set_updated_at();

-- The starting point: the colours and logo files the site used for each Pro
-- League team, under the team's name as the results spell it (every season
-- spells it this way). They are stored whether or not a season lists the team
-- yet, so a later season with the same name starts with them too. A season that
-- spells a name another way (the site matched names in any case) gets its own
-- copy under that spelling.
WITH brand(team_name, color_bg, color_fg, logo) AS (VALUES
  ('Animals', '#2b2020', '#ffffff', 'animals'),
  ('Terrific Tigers', '#fe6d01', '#000000', 'terrific-tigers'),
  ('Breakers', '#f1c232', '#1c4487', 'breakers'),
  ('Daggers', '#ea9999', '#1d2244', 'daggers'),
  ('Snipers', '#275318', '#ffe6cd', 'snipers'),
  ('McStrokers', '#4d94d8', '#ffffff', 'mcstrokers'),
  ('Infernix', '#f6b26b', '#000000', 'infernix'),
  ('Infernix*', '#f6b26b', '#000000', 'infernix'),
  ('Double-Eagles', '#1c4487', '#ffffff', 'double-eagles'),
  ('Phantom Troupe', '#674ea7', '#ffffff', 'phantom-troupe'),
  ('Asterism', '#ba2636', '#ffffff', 'asterism'),
  ('Carrots', '#ff9966', '#000000', 'carrots'),
  ('Spocco Cows', '#78206e', '#ffffff', 'spocco-cows'),
  ('Burgers', '#7e5444', '#ffffff', 'burgers'),
  ('Treemeisters', '#2d6316', '#ffffff', 'treemeisters'),
  ('Flag Smokers', '#03384b', '#ffffff', 'flag-smokers'),
  ('Reverie', '#d9d2e9', '#00367a', 'reverie'),
  ('Delirium', '#86c7f5', '#052741', 'delirium')
)
INSERT INTO public.results_team_brands (competition_key, team_name, color_bg, color_fg, logo_path)
SELECT 'proleague', named.team_name, brand.color_bg, brand.color_fg, '/proleague/logos/' || brand.logo || '.png'
FROM brand
JOIN (
  SELECT brand.team_name AS key, brand.team_name FROM brand
  UNION
  SELECT brand.team_name, team.name
  FROM public.results_teams AS team
  JOIN public.results_editions AS ed ON ed.id = team.edition_id AND ed.competition_key = 'proleague'
  JOIN brand ON upper(btrim(team.name)) = upper(brand.team_name)
) AS named ON named.key = brand.team_name
ON CONFLICT (competition_key, team_name) DO NOTHING;

-- Logos: public to read, uploaded only by results admins, PNG only.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('team-logos', 'team-logos', true, 5242880, ARRAY['image/png'])
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public, file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE POLICY "results admins upload team logos"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'team-logos'
  AND name ~ '^[0-9]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$'
  AND (SELECT public.is_tournament_result_admin())
);

-- ---------------------------------------------------------------------------
-- Captains
-- ---------------------------------------------------------------------------

ALTER TABLE public.results_stage_entries
  ADD COLUMN is_captain boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT results_stage_entries_captain_check
    CHECK (NOT is_captain OR (entrant_id IS NOT NULL AND team_id IS NOT NULL));
CREATE UNIQUE INDEX results_stage_entries_captain_key
  ON public.results_stage_entries (stage_id, team_id) WHERE is_captain;

-- A player moved to another team (or made solo) is no longer the captain,
-- unless the same update sets the flag itself, as undo does.
CREATE FUNCTION private.results_clear_moved_captain()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.team_id IS DISTINCT FROM OLD.team_id AND NEW.is_captain AND OLD.is_captain THEN
    NEW.is_captain := false;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER results_stage_entries_clear_moved_captain
BEFORE UPDATE OF team_id ON public.results_stage_entries
FOR EACH ROW EXECUTE FUNCTION private.results_clear_moved_captain();

-- The captains the public page showed: the first player listed under each
-- team in each Pro League stage.
UPDATE public.results_stage_entries AS entry
SET is_captain = true
FROM (
  SELECT DISTINCT ON (player.stage_id, player.team_id) player.id
  FROM public.results_stage_entries AS player
  JOIN public.results_editions AS ed ON ed.id = player.edition_id
  JOIN public.results_stages AS stage ON stage.id = player.stage_id
  WHERE ed.competition_key = 'proleague' AND stage.format = 'stroke'
    AND player.entrant_id IS NOT NULL AND player.team_id IS NOT NULL
  ORDER BY player.stage_id, player.team_id, player.slot NULLS LAST, player.id
) AS first_listed
WHERE entry.id = first_listed.id;

ALTER TABLE private.results_admin_action_logs
  DROP CONSTRAINT results_admin_action_logs_action_type_check,
  ADD CONSTRAINT results_admin_action_logs_action_type_check
    CHECK (action_type IN (
      'match_result', 'match_games', 'stroke_rounds', 'entry_withdrawal', 'entry_standings',
      'stage_entry_added', 'edition_status', 'edition_completion', 'undo',
      'entry_team', 'player_alias', 'team_details', 'entry_captain'
    ));

-- ---------------------------------------------------------------------------
-- Reads: the editor's and the public payloads gain branding and captains
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.results_admin_edition(p_competition text, p_edition text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  ed public.results_editions%ROWTYPE;
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  SELECT * INTO ed
  FROM public.results_editions
  WHERE competition_key = p_competition AND edition_key = p_edition;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'edition', jsonb_build_object(
      'id', ed.id, 'competition_key', ed.competition_key, 'edition_key', ed.edition_key,
      'label', ed.label, 'ordinal', ed.ordinal, 'status', ed.status,
      'row_version', ed.row_version, 'updated_at', ed.updated_at, 'settings', ed.settings,
      'completed_at', ed.completed_at, 'completion', private.results_edition_completion(ed.id),
      'can_edit', ed.status <> 'locked'
    ),
    'stages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', stage.id, 'stage_key', stage.stage_key, 'label', stage.label, 'format', stage.format,
        'sort_order', stage.sort_order, 'rules', stage.rules
      ) ORDER BY stage.sort_order, stage.id)
      FROM public.results_stages AS stage
      WHERE stage.edition_id = ed.id
    ), '[]'::jsonb),
    'stage_rounds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_id', round.stage_id, 'round_key', round.round_key, 'round_group', round.round_group,
        'round_order', round.round_order, 'label', round.label
      ) ORDER BY round.stage_id, round.round_order)
      FROM public.results_stage_rounds AS round
      JOIN public.results_stages AS stage ON stage.id = round.stage_id
      WHERE stage.edition_id = ed.id
    ), '[]'::jsonb),
    'teams', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', team.id, 'team_key', team.team_key, 'name', team.name, 'sort_order', team.sort_order,
        'color_bg', brand.color_bg, 'color_fg', brand.color_fg, 'logo_path', brand.logo_path,
        'brand_version', brand.row_version
      ) ORDER BY team.sort_order, team.id)
      FROM public.results_teams AS team
      LEFT JOIN public.results_team_brands AS brand
        ON brand.competition_key = ed.competition_key AND brand.team_name = team.name
      WHERE team.edition_id = ed.id
    ), '[]'::jsonb),
    'entrants', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', entrant.id, 'name_key', entrant.name_key, 'display_name', entrant.display_name,
        'team_id', entrant.team_id, 'seed', entrant.seed, 'sort_order', entrant.sort_order
      ) ORDER BY entrant.sort_order, entrant.id)
      FROM public.results_entrants AS entrant
      WHERE entrant.edition_id = ed.id
    ), '[]'::jsonb),
    'stage_entries', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', entry.id, 'stage_id', entry.stage_id, 'entry_key', entry.entry_key,
        'entrant_id', entry.entrant_id, 'team_id', entry.team_id,
        'from_match_id', entry.from_match_id, 'from_outcome', entry.from_outcome,
        'group_key', entry.group_key, 'seed', entry.seed, 'slot', entry.slot,
        'display_name', entry.display_name, 'withdrawn', entry.withdrawn,
        'typed_points', entry.typed_points, 'typed_diff', entry.typed_diff,
        'typed_record', entry.typed_record, 'row_version', entry.row_version,
        'is_captain', entry.is_captain,
        -- A player whose rounds count differently toward the team total, as the stroke views read it.
        'team_counting_rounds', CASE WHEN entry.details->>'team_counting_rounds' ~ '^[0-9]+$'
          THEN (entry.details->>'team_counting_rounds')::integer END
      ) ORDER BY entry.stage_id, entry.group_key NULLS FIRST, entry.slot NULLS LAST, entry.id)
      FROM public.results_stage_entries AS entry
      WHERE entry.edition_id = ed.id
    ), '[]'::jsonb),
    'matches', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', match.id, 'stage_id', match.stage_id, 'match_key', match.match_key,
        'sort_order', match.sort_order, 'match_number', match.match_number,
        'round_code', match.round_code, 'group_key', match.group_key, 'week', match.week,
        'a_entrant_id', match.a_entrant_id, 'a_team_id', match.a_team_id,
        'a_from_match_id', match.a_from_match_id, 'a_from_outcome', match.a_from_outcome, 'a_is_bye', match.a_is_bye,
        'b_entrant_id', match.b_entrant_id, 'b_team_id', match.b_team_id,
        'b_from_match_id', match.b_from_match_id, 'b_from_outcome', match.b_from_outcome, 'b_is_bye', match.b_is_bye,
        'a_label', match.details->>'a_label', 'b_label', match.details->>'b_label',
        'score_a', match.score_a, 'score_b', match.score_b,
        'score_a_text', match.score_a_text, 'score_b_text', match.score_b_text,
        'outcome', match.outcome, 'forfeit_side', match.forfeit_side,
        'winner_override', match.winner_override, 'notes', match.notes,
        'row_version', match.row_version, 'updated_at', match.updated_at
      ) ORDER BY match.stage_id, match.sort_order, match.id)
      FROM public.results_matches AS match
      WHERE match.edition_id = ed.id
    ), '[]'::jsonb),
    'match_games', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', game.match_id, 'kind', game.kind, 'game_number', game.game_number,
        'score_a', game.score_a, 'score_b', game.score_b,
        'score_a_text', game.score_a_text, 'score_b_text', game.score_b_text
      ) ORDER BY game.match_id, game.kind, game.game_number)
      FROM public.results_match_games AS game
      JOIN public.results_matches AS match ON match.id = game.match_id
      WHERE match.edition_id = ed.id
    ), '[]'::jsonb),
    'stroke_rounds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_id', round.stage_id, 'entrant_id', round.entrant_id, 'round_key', round.round_key,
        'score', round.score, 'row_version', round.row_version
      ) ORDER BY round.stage_id, round.entrant_id, round.round_key)
      FROM public.results_stroke_rounds AS round
      WHERE round.edition_id = ed.id
    ), '[]'::jsonb),
    'match_game_results', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', result.match_id, 'stage_id', result.stage_id, 'is_pending', result.is_pending,
        'is_void', result.is_void, 'games_won_a', result.games_won_a, 'games_won_b', result.games_won_b,
        'diff_a', result.diff_a, 'diff_b', result.diff_b, 'result_a', result.result_a, 'result_b', result.result_b
      ) ORDER BY result.stage_id, result.sort_order, result.match_id)
      FROM public.results_match_game_results AS result
      WHERE result.edition_id = ed.id
    ), '[]'::jsonb),
    'round_robin_standings', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', standing.stage_entry_id, 'stage_id', standing.stage_id,
        'entrant_id', standing.entrant_id, 'group_key', standing.group_key, 'slot', standing.slot,
        'withdrawn', standing.withdrawn, 'matches_played', standing.matches_played,
        'match_wins', standing.match_wins, 'match_losses', standing.match_losses,
        'games_won', standing.games_won, 'games_lost', standing.games_lost, 'diff', standing.diff
      ) ORDER BY standing.stage_id, standing.group_key, standing.slot, standing.stage_entry_id)
      FROM public.results_round_robin_standings AS standing
      WHERE standing.edition_id = ed.id
    ), '[]'::jsonb),
    'stroke_player_totals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', total.stage_entry_id, 'stage_id', total.stage_id, 'entrant_id', total.entrant_id,
        'team_id', total.team_id, 'rounds_played', total.rounds_played, 'total', total.total,
        'total_rank', total.total_rank, 'list_position', total.list_position
      ) ORDER BY total.stage_id, total.list_position)
      FROM public.results_stroke_player_totals AS total
      WHERE total.edition_id = ed.id
    ), '[]'::jsonb),
    'stroke_player_group_totals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', total.stage_entry_id, 'stage_id', total.stage_id, 'entrant_id', total.entrant_id,
        'round_group', total.round_group, 'group_total', total.group_total
      ) ORDER BY total.stage_id, total.group_order, total.list_position)
      FROM public.results_stroke_player_group_totals AS total
      WHERE total.edition_id = ed.id
    ), '[]'::jsonb),
    'bracket_state', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', state.match_id, 'stage_id', state.stage_id,
        'a_entrant_id', state.a_entrant_id, 'a_team_id', state.a_team_id, 'a_is_bye', state.a_is_bye,
        'b_entrant_id', state.b_entrant_id, 'b_team_id', state.b_team_id, 'b_is_bye', state.b_is_bye,
        'status', state.status, 'winner_side', state.winner_side, 'display_number', state.display_number
      ) ORDER BY state.stage_id, state.sort_order, state.match_id)
      FROM public.results_bracket_state(ed.id) AS state
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.published_tournament_results(p_competition text, p_edition text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ed public.results_editions%ROWTYPE;
BEGIN
  SELECT * INTO ed FROM public.results_editions
  WHERE competition_key = p_competition AND edition_key = p_edition
    AND status = 'published';
  IF NOT FOUND THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'edition', jsonb_build_object(
      'competition_key', ed.competition_key, 'edition_key', ed.edition_key,
      'label', ed.label, 'ordinal', ed.ordinal, 'status', ed.status,
      'settings', jsonb_strip_nulls(jsonb_build_object(
        'bracket_locked', ed.settings->>'bracket_locked',
        'championship', CASE WHEN ed.competition_key = 'proleague' THEN jsonb_build_object(
          'champion', ed.settings->'championship'->>'champion',
          'qualified', ARRAY(SELECT jsonb_build_object('slot', v->>'slot', 'team', v->>'team')
            FROM jsonb_array_elements(ed.settings->'championship'->'qualified') v),
          -- The semifinal winners the results editor ticked, by team name.
          'finalists', CASE WHEN jsonb_typeof(ed.settings->'championship'->'finalists') = 'array'
            THEN ARRAY(SELECT jsonb_array_elements_text(ed.settings->'championship'->'finalists')) END
        ) END
      ))
    ),
    'stages', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_key, r.label, r.format, r.sort_order,
          jsonb_strip_nulls(jsonb_build_object('first_to',
            (SELECT jsonb_object_agg(k,v) FROM jsonb_each(r.rules->'first_to') item(k,v)
             WHERE k IN ('R1','R2','R32','R16','QF','SF','F') AND jsonb_typeof(v) = 'number'),
            'draw_released', CASE WHEN ed.competition_key = 'worldopen' THEN jsonb_strip_nulls(jsonb_build_object(
              'R1', r.rules->'draw_released'->'R1', 'R2', r.rules->'draw_released'->'R2')) END,
            'record_format', r.rules->>'record_format')) AS rules
        FROM public.results_stages r
        WHERE r.edition_id = ed.id
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'teams', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.team_key, r.name, r.sort_order, brand.color_bg, brand.color_fg, brand.logo_path
        FROM public.results_teams r
        LEFT JOIN public.results_team_brands brand
          ON brand.competition_key = ed.competition_key AND brand.team_name = r.name
        WHERE r.edition_id = ed.id
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'entrants', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.name_key, r.display_name, r.discord_user_id, r.team_id, r.seed, r.sort_order,
          (ed.competition_key = 'superleague' AND r.details ? 'signup') AS has_qualifier_signup,
          jsonb_strip_nulls(jsonb_build_object(
            'qualification', CASE WHEN ed.competition_key = 'masters' THEN r.details->>'qualification' END,
            'qualification_order', CASE WHEN ed.competition_key = 'masters' THEN r.details->'qualification_order' END,
            'qualification_list_name', CASE WHEN ed.competition_key = 'masters' THEN r.details->>'qualification_list_name' END,
            'signup', CASE WHEN ed.competition_key = 'lightningcup' AND r.details ? 'signup'
              THEN jsonb_build_object('nine_hole_best', r.details->'signup'->>'nine_hole_best',
                'eighteen_hole_best', r.details->'signup'->>'eighteen_hole_best',
                'best_rating', r.details->'signup'->>'best_rating', 'peak_rank', r.details->'signup'->>'peak_rank') END
          )) AS details
        FROM public.results_entrants r
        WHERE r.edition_id = ed.id
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'stage_entries', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_id, r.entry_key, r.entrant_id, r.team_id, r.from_match_id, r.from_outcome, r.group_key, r.seed, r.slot, r.display_name, r.withdrawn, r.typed_points, r.typed_diff, r.typed_record, r.is_captain,
          jsonb_strip_nulls(jsonb_build_object(
            'qualification', r.details->>'qualification', 'enters_at', r.details->>'enters_at',
            'field_order', r.details->'field_order',
            'points_text', r.details->>'points_text', 'diff_text', r.details->>'diff_text',
            'level_notes', (SELECT jsonb_object_agg(k,v) FROM jsonb_each_text(r.details->'level_notes') item(k,v)
              WHERE k IN ('level-1','level-2','level-3','level-4') AND lower(v) IN ('dq','forfeit'))
          )) AS details
        FROM public.results_stage_entries r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.slot NULLS LAST, r.id
      ) row_data
    ),
    'matches', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_id, r.match_key, r.sort_order, r.match_number, r.round_code, r.group_key, r.week, r.a_entrant_id, r.a_team_id, r.a_from_match_id, r.a_from_outcome, r.a_is_bye, r.b_entrant_id, r.b_team_id, r.b_from_match_id, r.b_from_outcome, r.b_is_bye, r.score_a, r.score_b, r.score_a_text, r.score_b_text, r.outcome, r.forfeit_side, r.winner_override,
          jsonb_strip_nulls(jsonb_build_object('a_seed',r.details->'a_seed','b_seed',r.details->'b_seed',
            'a_label',r.details->>'a_label','b_label',r.details->>'b_label')) AS details
        FROM public.results_matches r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.sort_order, r.id
      ) row_data
    ),
    'match_games', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.kind, r.game_number, r.score_a, r.score_b, r.score_a_text, r.score_b_text
        FROM public.results_match_games r JOIN public.results_matches m ON m.id = r.match_id
        WHERE m.edition_id = ed.id
        ORDER BY r.match_id, r.kind, r.game_number
      ) row_data
    ),
    'stage_rounds', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_id, r.round_key, r.round_group, r.round_order, r.label
        FROM public.results_stage_rounds r JOIN public.results_stages s ON s.id = r.stage_id
        WHERE s.edition_id = ed.id
        ORDER BY r.stage_id, r.round_order
      ) row_data
    ),
    'stroke_rounds', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_id, r.entrant_id, r.round_key, r.score
        FROM public.results_stroke_rounds r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.entrant_id, r.round_key
      ) row_data
    ),
    'stroke_player_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.rounds_played, r.counting_scores, r.total, r.total_rank, r.list_position, r.team_total
        FROM public.results_stroke_player_totals r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.list_position
      ) row_data
    ),
    'stroke_player_group_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.round_group, r.group_order, r.rounds_played, r.group_total, r.group_rank, r.list_position
        FROM public.results_stroke_player_group_totals r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.group_order, r.list_position
      ) row_data
    ),
    'stroke_team_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.players, r.counted_rounds, r.total, r.total_rank, r.list_position
        FROM public.results_stroke_team_totals r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.list_position
      ) row_data
    ),
    'stroke_team_group_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.round_group, r.group_order, r.group_total
        FROM public.results_stroke_team_group_totals r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.group_order, r.stage_entry_id
      ) row_data
    ),
    'match_game_results', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.stage_id, r.match_key, r.is_pending, r.is_void, r.games_won_a, r.games_won_b, r.diff_a, r.diff_b, r.result_a, r.result_b
        FROM public.results_match_game_results r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.sort_order, r.match_id
      ) row_data
    ),
    'round_robin_standings', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.group_key, r.slot, r.withdrawn, r.matches_played, r.match_wins, r.match_losses, r.games_won, r.games_lost, r.diff
        FROM public.results_round_robin_standings r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.slot, r.stage_entry_id
      ) row_data
    ),
    'entrant_seed_points', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.entrant_id, r.seed_points, r.calculated_seed
        FROM public.results_entrant_seed_points r
        WHERE r.edition_id = ed.id
        ORDER BY r.calculated_seed, r.entrant_id
      ) row_data
    ),
    'bracket_state', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.stage_id, r.match_key, r.sort_order, r.a_entrant_id, r.a_team_id, r.a_is_bye, r.a_pending_match_id, r.a_pending_outcome, r.b_entrant_id, r.b_team_id, r.b_is_bye, r.b_pending_match_id, r.b_pending_outcome, r.status, r.winner_side, r.winner_entrant_id, r.winner_team_id, r.winner_is_bye, r.loser_entrant_id, r.loser_team_id, r.loser_is_bye, r.display_number
        FROM public.results_bracket_state(ed.id) r
        ORDER BY r.stage_id, r.sort_order, r.match_id
      ) row_data
    ),
    'stage_placements', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entry_key, r.group_key, r.slot, r.from_match_id, r.from_outcome, r.entrant_id, r.team_id, r.is_bye
        FROM public.results_stage_placements(ed.id) r
        ORDER BY r.stage_id, r.slot, r.stage_entry_id
      ) row_data
    )
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Edit a team's colours and logo, for every season with the same team name
-- ---------------------------------------------------------------------------

-- p_expected_version is the brand's row version, or null when the team name
-- has no brand yet.
CREATE FUNCTION public.results_admin_set_team_brand(
  p_team_id bigint,
  p_expected_version bigint,
  p_color_bg text,
  p_color_fg text,
  p_logo_path text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  team public.results_teams%ROWTYPE;
  before_brand public.results_team_brands%ROWTYPE;
  after_brand public.results_team_brands%ROWTYPE;
  has_brand boolean;
  new_bg text := NULLIF(lower(btrim(p_color_bg)), '');
  new_fg text := NULLIF(lower(btrim(p_color_fg)), '');
  new_logo text := NULLIF(btrim(p_logo_path), '');
  changed text[] := ARRAY[]::text[];
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_team_id IS NULL THEN
    RAISE EXCEPTION 'Team is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO team FROM public.results_teams WHERE id = p_team_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown team.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(team.edition_id);

  SELECT * INTO before_brand FROM public.results_team_brands AS brand
  WHERE brand.competition_key = edition.competition_key AND brand.team_name = team.name
  FOR UPDATE;
  has_brand := FOUND;
  IF (has_brand AND before_brand.row_version IS DISTINCT FROM p_expected_version)
    OR (NOT has_brand AND p_expected_version IS NOT NULL) THEN
    RAISE EXCEPTION 'This team''s colours or logo changed since they were loaded. Reload before saving.' USING ERRCODE = 'PT409';
  END IF;

  IF (new_bg IS NULL) <> (new_fg IS NULL) THEN
    RAISE EXCEPTION 'Set both team colours, or neither.' USING ERRCODE = '22023';
  END IF;
  IF new_bg !~ '^#[0-9a-f]{6}$' OR new_fg !~ '^#[0-9a-f]{6}$' THEN
    RAISE EXCEPTION 'Team colours are hex codes such as #1c4487.' USING ERRCODE = '22023';
  END IF;
  -- A new logo is one an admin uploaded from this team; a logo the team already has may stay.
  IF new_logo IS DISTINCT FROM before_brand.logo_path AND new_logo IS NOT NULL AND (
    new_logo !~ ('^' || team.id || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$')
    OR NOT EXISTS (
      SELECT 1 FROM storage.objects AS object
      WHERE object.bucket_id = 'team-logos' AND object.name = new_logo
    )
  ) THEN
    RAISE EXCEPTION 'Upload the logo for this team before saving it.' USING ERRCODE = '22023';
  END IF;

  IF new_bg IS DISTINCT FROM before_brand.color_bg OR new_fg IS DISTINCT FROM before_brand.color_fg THEN
    changed := array_append(changed, 'colours');
  END IF;
  IF new_logo IS DISTINCT FROM before_brand.logo_path THEN
    changed := array_append(changed, CASE WHEN new_logo IS NULL THEN 'logo removed' ELSE 'logo' END);
  END IF;
  IF cardinality(changed) = 0 THEN
    RAISE EXCEPTION 'Nothing about this team changed.' USING ERRCODE = '55000';
  END IF;

  IF has_brand THEN
    UPDATE public.results_team_brands
    SET color_bg = new_bg, color_fg = new_fg, logo_path = new_logo
    WHERE id = before_brand.id
    RETURNING * INTO after_brand;
  ELSE
    INSERT INTO public.results_team_brands (competition_key, team_name, color_bg, color_fg, logo_path)
    VALUES (edition.competition_key, team.name, new_bg, new_fg, new_logo)
    RETURNING * INTO after_brand;
  END IF;

  action_id := private.results_admin_log(
    'team_details', edition,
    format('%s: %s, in every season', team.name, array_to_string(changed, ', ')),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_team_brands', after_brand.id,
      CASE WHEN has_brand THEN to_jsonb(before_brand) END, to_jsonb(after_brand))
  );

  RETURN jsonb_build_object('action_id', action_id, 'brand_version', after_brand.row_version);
EXCEPTION
  -- Another admin gave this team name a brand at the same moment.
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This team''s colours or logo changed since they were loaded. Reload before saving.' USING ERRCODE = 'PT409';
END;
$$;

-- ---------------------------------------------------------------------------
-- Make or remove a team's captain in a stage
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.results_admin_set_captain(
  p_stage_entry_id bigint,
  p_expected_version bigint,
  p_captain boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  before_entry public.results_stage_entries%ROWTYPE;
  after_entry public.results_stage_entries%ROWTYPE;
  before_prior public.results_stage_entries%ROWTYPE;
  after_prior public.results_stage_entries%ROWTYPE;
  entry_edition_id bigint;
  player_name text;
  prior_name text;
  team_name text;
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_entry_id IS NULL OR p_expected_version IS NULL OR p_captain IS NULL THEN
    RAISE EXCEPTION 'Stage entry, expected version and captain are required.' USING ERRCODE = '22023';
  END IF;

  SELECT entry.edition_id INTO entry_edition_id
  FROM public.results_stage_entries AS entry WHERE entry.id = p_stage_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown stage entry.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(entry_edition_id);

  SELECT * INTO before_entry FROM public.results_stage_entries WHERE id = p_stage_entry_id FOR UPDATE;
  IF before_entry.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'This player''s entry changed since it was loaded. Reload before saving.' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO stage FROM public.results_stages WHERE id = before_entry.stage_id;
  IF stage.format <> 'stroke' OR before_entry.entrant_id IS NULL OR before_entry.team_id IS NULL THEN
    RAISE EXCEPTION 'Only a player on a team can be its captain.' USING ERRCODE = '22023';
  END IF;
  IF before_entry.is_captain = p_captain THEN
    RAISE EXCEPTION 'This player % the captain.', CASE WHEN p_captain THEN 'is already' ELSE 'is not' END
      USING ERRCODE = '55000';
  END IF;

  SELECT team.name INTO team_name FROM public.results_teams AS team WHERE team.id = before_entry.team_id;
  SELECT COALESCE(before_entry.display_name, entrant.display_name) INTO player_name
  FROM public.results_entrants AS entrant WHERE entrant.id = before_entry.entrant_id;

  -- One captain per team and stage: the new captain replaces the old one.
  IF p_captain THEN
    SELECT * INTO before_prior FROM public.results_stage_entries AS entry
    WHERE entry.stage_id = before_entry.stage_id AND entry.team_id = before_entry.team_id
      AND entry.is_captain AND entry.id <> before_entry.id
    FOR UPDATE;
    IF FOUND THEN
      UPDATE public.results_stage_entries SET is_captain = false
      WHERE id = before_prior.id
      RETURNING * INTO after_prior;
      SELECT COALESCE(before_prior.display_name, entrant.display_name) INTO prior_name
      FROM public.results_entrants AS entrant WHERE entrant.id = before_prior.entrant_id;
      changes := changes || private.results_change('results_stage_entries', after_prior.id, to_jsonb(before_prior), to_jsonb(after_prior));
    END IF;
  END IF;

  UPDATE public.results_stage_entries SET is_captain = p_captain
  WHERE id = p_stage_entry_id
  RETURNING * INTO after_entry;
  changes := changes || private.results_change('results_stage_entries', after_entry.id, to_jsonb(before_entry), to_jsonb(after_entry));

  action_id := private.results_admin_log(
    'entry_captain', edition,
    format('%s: %s %s', stage.label, player_name, CASE
      WHEN NOT p_captain THEN 'removed as captain of ' || team_name
      WHEN prior_name IS NOT NULL THEN 'made captain of ' || team_name || ', replacing ' || prior_name
      ELSE 'made captain of ' || team_name
    END),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object('action_id', action_id, 'row_version', after_entry.row_version);
END;
$$;

-- ---------------------------------------------------------------------------
-- Undo: teams, captains, and rows logged before a column was added
-- ---------------------------------------------------------------------------

-- A logged row matches the current row on every column the log recorded. A
-- column added since (such as a player's captaincy) was not part of
-- the logged edit, so it is not compared.
CREATE FUNCTION private.results_row_matches(p_current jsonb, p_logged jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
RETURN CASE
  WHEN p_current IS NULL OR p_logged IS NULL THEN p_current IS NULL AND p_logged IS NULL
  ELSE private.results_row_values(p_current) - ARRAY(
    SELECT current_key FROM jsonb_object_keys(p_current) AS current_keys(current_key)
    WHERE NOT p_logged ? current_key
  ) = private.results_row_values(p_logged)
END;

CREATE OR REPLACE FUNCTION private.results_admin_undo(p_action_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  target private.results_admin_action_logs%ROWTYPE;
  edition public.results_editions%ROWTYPE;
  change record;
  current_row jsonb;
  restored_row jsonb;
  undo_changes jsonb := '[]'::jsonb;
  undo_id uuid;
  row_table text;
  row_id bigint;
  alias_row jsonb;
  before_row jsonb;
  after_row jsonb;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_action_id IS NULL THEN
    RAISE EXCEPTION 'Action is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO target FROM private.results_admin_action_logs WHERE id = p_action_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This action cannot be undone.' USING ERRCODE = '55000';
  END IF;

  -- Edition first, then the log row, in the same order as every edit.
  IF target.action_type = 'edition_status' THEN
    SELECT * INTO edition FROM public.results_editions WHERE id = target.edition_id FOR UPDATE;
  ELSE
    edition := private.results_admin_edition_for_edit(target.edition_id);
  END IF;

  SELECT * INTO target FROM private.results_admin_action_logs WHERE id = p_action_id FOR UPDATE;
  IF target.action_type = 'undo' OR target.undone_by_action_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM private.results_admin_action_logs AS prior_undo WHERE prior_undo.target_action_id = target.id
  ) THEN
    RAISE EXCEPTION 'This action cannot be undone.' USING ERRCODE = '55000';
  END IF;

  FOR change IN
    SELECT item.value, item.ordinality
    FROM jsonb_array_elements(target.changes) WITH ORDINALITY AS item(value, ordinality)
    ORDER BY item.ordinality DESC
  LOOP
    row_table := change.value->>'table';
    row_id := (change.value->>'id')::bigint;
    before_row := change.value->'before';
    after_row := change.value->'after';
    IF jsonb_typeof(before_row) = 'null' THEN before_row := NULL; END IF;
    IF jsonb_typeof(after_row) = 'null' THEN after_row := NULL; END IF;

    CASE row_table
      WHEN 'results_matches' THEN
        SELECT to_jsonb(match) INTO current_row FROM public.results_matches AS match WHERE match.id = row_id FOR UPDATE;
      WHEN 'results_match_games' THEN
        SELECT to_jsonb(game) INTO current_row FROM public.results_match_games AS game WHERE game.id = row_id FOR UPDATE;
      WHEN 'results_stroke_rounds' THEN
        SELECT to_jsonb(round) INTO current_row FROM public.results_stroke_rounds AS round WHERE round.id = row_id FOR UPDATE;
      WHEN 'results_stage_entries' THEN
        SELECT to_jsonb(entry) INTO current_row FROM public.results_stage_entries AS entry WHERE entry.id = row_id FOR UPDATE;
      WHEN 'results_team_brands' THEN
        SELECT to_jsonb(brand) INTO current_row FROM public.results_team_brands AS brand WHERE brand.id = row_id FOR UPDATE;
      WHEN 'results_entrants' THEN
        SELECT to_jsonb(entrant) INTO current_row FROM public.results_entrants AS entrant WHERE entrant.id = row_id FOR UPDATE;
      WHEN 'results_editions' THEN
        SELECT to_jsonb(ed) INTO current_row FROM public.results_editions AS ed WHERE ed.id = row_id FOR UPDATE;
      WHEN 'player_league_aliases' THEN
        -- An alias is keyed by its league and name, not an id.
        alias_row := COALESCE(after_row, before_row);
        SELECT to_jsonb(alias) INTO current_row FROM public.player_league_aliases AS alias
        WHERE alias.league_key = alias_row->>'league_key' AND alias.league_player_key = alias_row->>'league_player_key'
        FOR UPDATE;
      ELSE
        RAISE EXCEPTION 'Unsupported logged table %.', row_table USING ERRCODE = '55000';
    END CASE;
    IF NOT FOUND THEN
      current_row := NULL;
    END IF;

    IF NOT private.results_row_matches(current_row, after_row) THEN
      RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
        USING ERRCODE = '55000';
    END IF;

    CASE row_table
      WHEN 'results_matches' THEN
        UPDATE public.results_matches AS match
        SET score_a = source.score_a, score_b = source.score_b,
            score_a_text = source.score_a_text, score_b_text = source.score_b_text,
            outcome = source.outcome, forfeit_side = source.forfeit_side,
            winner_override = source.winner_override
        FROM jsonb_populate_record(NULL::public.results_matches, before_row) AS source
        WHERE match.id = row_id
        RETURNING to_jsonb(match) INTO restored_row;
      WHEN 'results_match_games' THEN
        IF before_row IS NULL THEN
          DELETE FROM public.results_match_games WHERE id = row_id;
          restored_row := NULL;
        ELSIF after_row IS NULL THEN
          INSERT INTO public.results_match_games (id, match_id, kind, game_number, score_a, score_b, score_a_text, score_b_text)
          OVERRIDING SYSTEM VALUE
          SELECT source.id, source.match_id, source.kind, source.game_number,
                 source.score_a, source.score_b, source.score_a_text, source.score_b_text
          FROM jsonb_populate_record(NULL::public.results_match_games, before_row) AS source
          RETURNING to_jsonb(results_match_games) INTO restored_row;
        ELSE
          UPDATE public.results_match_games AS game
          SET score_a = source.score_a, score_b = source.score_b,
              score_a_text = source.score_a_text, score_b_text = source.score_b_text
          FROM jsonb_populate_record(NULL::public.results_match_games, before_row) AS source
          WHERE game.id = row_id
          RETURNING to_jsonb(game) INTO restored_row;
        END IF;
      WHEN 'results_stroke_rounds' THEN
        IF before_row IS NULL THEN
          DELETE FROM public.results_stroke_rounds WHERE id = row_id;
          restored_row := NULL;
        ELSIF after_row IS NULL THEN
          INSERT INTO public.results_stroke_rounds (id, edition_id, stage_id, entrant_id, round_key, score)
          OVERRIDING SYSTEM VALUE
          SELECT source.id, source.edition_id, source.stage_id, source.entrant_id, source.round_key, source.score
          FROM jsonb_populate_record(NULL::public.results_stroke_rounds, before_row) AS source
          RETURNING to_jsonb(results_stroke_rounds) INTO restored_row;
        ELSE
          UPDATE public.results_stroke_rounds AS round
          SET score = source.score
          FROM jsonb_populate_record(NULL::public.results_stroke_rounds, before_row) AS source
          WHERE round.id = row_id
          RETURNING to_jsonb(round) INTO restored_row;
        END IF;
      WHEN 'results_stage_entries' THEN
        IF before_row IS NULL THEN
          -- An added player: the entry goes, unless results were entered for it.
          IF EXISTS (
            SELECT 1 FROM public.results_stroke_rounds AS round
            WHERE round.stage_id = (after_row->>'stage_id')::bigint
              AND round.entrant_id = (after_row->>'entrant_id')::bigint
          ) THEN
            RAISE EXCEPTION 'This player has round scores. Clear them before undoing the add.'
              USING ERRCODE = '55000';
          END IF;
          DELETE FROM public.results_stage_entries WHERE id = row_id;
          restored_row := NULL;
        ELSE
          UPDATE public.results_stage_entries AS entry
          SET withdrawn = source.withdrawn, typed_points = source.typed_points,
              typed_diff = source.typed_diff, typed_record = source.typed_record,
              team_id = source.team_id,
              -- Logged before captains existed: leave the flag as it is.
              is_captain = COALESCE(source.is_captain, entry.is_captain)
          FROM jsonb_populate_record(NULL::public.results_stage_entries, before_row) AS source
          WHERE entry.id = row_id
          RETURNING to_jsonb(entry) INTO restored_row;
        END IF;
      WHEN 'results_team_brands' THEN
        IF before_row IS NULL THEN
          -- A brand the editor created: undo removes it.
          DELETE FROM public.results_team_brands WHERE id = row_id;
          restored_row := NULL;
        ELSE
          UPDATE public.results_team_brands AS brand
          SET color_bg = source.color_bg, color_fg = source.color_fg, logo_path = source.logo_path
          FROM jsonb_populate_record(NULL::public.results_team_brands, before_row) AS source
          WHERE brand.id = row_id
          RETURNING to_jsonb(brand) INTO restored_row;
        END IF;
      WHEN 'results_entrants' THEN
        IF before_row IS NULL THEN
          -- An entrant created by an add: undo removes it.
          DELETE FROM public.results_entrants WHERE id = row_id;
          restored_row := NULL;
        ELSE
          -- A player mapping: undo restores the Discord user it had.
          UPDATE public.results_entrants AS entrant
          SET discord_user_id = source.discord_user_id
          FROM jsonb_populate_record(NULL::public.results_entrants, before_row) AS source
          WHERE entrant.id = row_id
          RETURNING to_jsonb(entrant) INTO restored_row;
        END IF;
      WHEN 'results_editions' THEN
        UPDATE public.results_editions AS ed
        SET status = before_row->>'status',
            completed_at = (before_row->>'completed_at')::timestamp with time zone
        WHERE ed.id = row_id
        RETURNING to_jsonb(ed) INTO restored_row;
      WHEN 'player_league_aliases' THEN
        IF before_row IS NULL THEN
          -- An alias the editor added: undo removes it.
          DELETE FROM public.player_league_aliases AS alias
          WHERE alias.league_key = alias_row->>'league_key' AND alias.league_player_key = alias_row->>'league_player_key';
          restored_row := NULL;
        ELSE
          UPDATE public.player_league_aliases AS alias
          SET guild_id = source.guild_id, discord_user_id = source.discord_user_id, active = source.active
          FROM jsonb_populate_record(NULL::public.player_league_aliases, before_row) AS source
          WHERE alias.league_key = source.league_key AND alias.league_player_key = source.league_player_key
          RETURNING to_jsonb(alias) INTO restored_row;
        END IF;
    END CASE;

    undo_changes := undo_changes || private.results_change(row_table, row_id, current_row, restored_row);
  END LOOP;

  undo_id := private.results_admin_log(
    'undo', edition, 'Undo: ' || target.summary,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, undo_changes, target.id
  );

  UPDATE private.results_admin_action_logs
  SET undone_at = clock_timestamp(), undone_by_action_id = undo_id
  WHERE id = target.id;

  RETURN jsonb_build_object('action_id', undo_id, 'undone_action_id', target.id);
EXCEPTION
  WHEN unique_violation OR foreign_key_violation THEN
    RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
      USING ERRCODE = '55000';
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants: authenticated may call; each function refuses a non-admin itself.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION private.results_clear_moved_captain() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_row_matches(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.results_admin_set_team_brand(bigint, bigint, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_captain(bigint, bigint, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_set_team_brand(bigint, bigint, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_captain(bigint, bigint, boolean) TO authenticated;
