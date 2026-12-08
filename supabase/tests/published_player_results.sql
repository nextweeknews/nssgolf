\set ON_ERROR_STOP on
\echo 1..5
BEGIN;

-- 1. Grants are checked before any call: calling a function as an API role
-- without EXECUTE is not something this suite should ever do.
DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT has_function_privilege(api_role, 'public.published_player_results(text,text[])', 'EXECUTE')
      OR NOT has_function_privilege(api_role, 'private.published_player_results(text,text[])', 'EXECUTE') THEN
      RAISE EXCEPTION '% cannot execute published_player_results', api_role;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM pg_proc AS proc, aclexplode(proc.proacl) AS acl
    WHERE proc.proname = 'published_player_results' AND acl.grantee = 0
  ) THEN
    RAISE EXCEPTION 'PUBLIC can execute published_player_results';
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.published_player_results(text,text[])'::regprocedure)
    OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'private.published_player_results(text,text[])'::regprocedure)
    OR EXISTS (
      SELECT 1 FROM pg_proc
      WHERE proname = 'published_player_results'
        AND NOT ('search_path=""' = ANY (COALESCE(proconfig, '{}')))
    ) THEN
    RAISE EXCEPTION 'published_player_results has the wrong security or search_path';
  END IF;
  IF has_table_privilege('anon', 'public.results_entrants', 'SELECT')
    OR has_table_privilege('authenticated', 'public.results_entrants', 'SELECT')
    OR has_schema_privilege('anon', 'private', 'USAGE') THEN
    RAISE EXCEPTION 'the API roles gained access to the raw results tables';
  END IF;
END;
$$;
\echo ok 1 - only the API roles can execute it, and the raw tables stay closed

-- Invented fixtures. A tournament with a published, a draft and a locked
-- edition, the same player (by Discord ID) in each, and private sentinels.
INSERT INTO public.results_competitions (competition_key, display_name, kind, sort_order)
VALUES ('player-results-test', 'Player results test', 'tournament', 900);
INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('proleague', 'Pro League', 'league')
ON CONFLICT (competition_key) DO NOTHING;

INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status, settings)
SELECT 'player-results-test', state, state, 1, state, '{"private_note":"private-sentinel"}'
FROM unnest(ARRAY['published','draft','locked']) state;

INSERT INTO public.results_stages (edition_id, stage_key, label, format, rules)
SELECT id, 'bracket', 'Bracket', 'bracket', '{"first_to":{"R1":2},"private_rule":"private-sentinel"}'
FROM public.results_editions WHERE competition_key = 'player-results-test';

INSERT INTO public.results_entrants (edition_id, name_key, display_name, discord_user_id, details)
SELECT edition.id, entrant.name_key,
  CASE WHEN edition.status = 'published' THEN entrant.display_name ELSE 'Private player' END,
  entrant.discord_user_id,
  '{"signup":{"contact":"private-sentinel"},"note":"private-sentinel"}'
FROM public.results_editions AS edition,
  (VALUES ('marlow', 'Marlow Finch', '900000000000000001'),
          ('tessaly', 'Tessaly Brook', '900000000000000002'),
          ('quorra', 'Quorra Vane', '900000000000000003')) AS entrant(name_key, display_name, discord_user_id)
WHERE edition.competition_key = 'player-results-test';

-- Marlow plays Tessaly; Quorra plays Tessaly in a match Marlow is not in.
INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, match_number, round_code,
  a_entrant_id, b_entrant_id, score_a, score_b, notes, details)
SELECT stage.edition_id, stage.id, pairing.match_key, pairing.sort_order, pairing.sort_order, 'R1',
  (SELECT id FROM public.results_entrants WHERE edition_id = stage.edition_id AND name_key = pairing.a),
  (SELECT id FROM public.results_entrants WHERE edition_id = stage.edition_id AND name_key = pairing.b),
  2, 1, 'private-sentinel', '{"note":"private-sentinel","a_seed":1}'
FROM public.results_stages AS stage
JOIN public.results_editions AS edition ON edition.id = stage.edition_id
CROSS JOIN (VALUES ('m1', 1, 'marlow', 'tessaly'), ('m2', 2, 'quorra', 'tessaly')) AS pairing(match_key, sort_order, a, b)
WHERE edition.competition_key = 'player-results-test';

-- A published Pro League edition with two teams of two. Zephyr Quill has no
-- Discord ID and is found by league name; Linked Quill has the same name key
-- spelled differently but a Discord ID, so must never be matched by name.
INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status, settings)
VALUES ('proleague', 'player-results-test', 'Player results test', 999, 'published',
  '{"championship":{"champion":"Kestrel","qualified":[{"slot":"1","team":"Kestrel","note":"private-sentinel"}]},"private_note":"private-sentinel"}');

INSERT INTO public.results_stages (edition_id, stage_key, label, format, rules)
SELECT id, 'stage-1', 'Stage 1', 'stroke', '{}' FROM public.results_editions
WHERE competition_key = 'proleague' AND edition_key = 'player-results-test';

INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
SELECT stage.id, round.key, round.grp, round.ord, round.key
FROM public.results_stages AS stage
JOIN public.results_editions AS edition ON edition.id = stage.edition_id
CROSS JOIN (VALUES ('1-1', 'level-1', 1), ('1-2', 'level-1', 2)) AS round(key, grp, ord)
WHERE edition.competition_key = 'proleague' AND edition.edition_key = 'player-results-test';

INSERT INTO public.results_teams (edition_id, team_key, name, sort_order, details)
SELECT edition.id, team.key, team.name, team.ord, '{"note":"private-sentinel"}'
FROM public.results_editions AS edition
CROSS JOIN (VALUES ('kestrel', 'Kestrel', 1), ('heron', 'Heron', 2)) AS team(key, name, ord)
WHERE edition.competition_key = 'proleague' AND edition.edition_key = 'player-results-test';

INSERT INTO public.results_entrants (edition_id, name_key, display_name, discord_user_id, team_id, details)
SELECT edition.id, player.name_key, player.display_name, player.discord_user_id,
  (SELECT id FROM public.results_teams WHERE edition_id = edition.id AND team_key = player.team_key),
  '{"note":"private-sentinel"}'
FROM public.results_editions AS edition
CROSS JOIN (VALUES ('zephyrquill', 'Zephyr Quill', NULL, 'kestrel'),
                   ('oriannedell', 'Orianne Dell', NULL, 'kestrel'),
                   ('linkedquill', 'Zephyr_Quill', '900000000000000004', 'heron'),
                   ('bramwellsage', 'Bramwell Sage', NULL, 'heron')) AS player(name_key, display_name, discord_user_id, team_key)
WHERE edition.competition_key = 'proleague' AND edition.edition_key = 'player-results-test';

INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, team_id, slot, details)
SELECT stage.edition_id, stage.id, 'player-' || entrant.name_key, entrant.id, entrant.team_id, entrant.id::integer, '{"note":"private-sentinel"}'
FROM public.results_stages AS stage
JOIN public.results_editions AS edition ON edition.id = stage.edition_id
JOIN public.results_entrants AS entrant ON entrant.edition_id = edition.id
WHERE edition.competition_key = 'proleague' AND edition.edition_key = 'player-results-test';

INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, team_id, slot)
SELECT stage.edition_id, stage.id, 'team-' || team.team_key, team.id, team.sort_order
FROM public.results_stages AS stage
JOIN public.results_editions AS edition ON edition.id = stage.edition_id
JOIN public.results_teams AS team ON team.edition_id = edition.id
WHERE edition.competition_key = 'proleague' AND edition.edition_key = 'player-results-test';

INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
SELECT entry.edition_id, entry.stage_id, entry.entrant_id, round.round_key,
  -2 - (entry.entrant_id % 5)::integer - round.round_order
FROM public.results_stage_entries AS entry
JOIN public.results_stage_rounds AS round ON round.stage_id = entry.stage_id
JOIN public.results_editions AS edition ON edition.id = entry.edition_id
WHERE edition.competition_key = 'proleague' AND edition.edition_key = 'player-results-test'
  AND entry.entrant_id IS NOT NULL;

-- 2. Published editions only, with only the selected fields.
DO $$
DECLARE
  payload jsonb;
  edition_slice jsonb;
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', api_role);
    payload := public.published_player_results('900000000000000001');
    IF jsonb_array_length(payload) <> 1
      OR payload->0->'edition'->>'competition_key' IS DISTINCT FROM 'player-results-test'
      OR payload->0->'edition'->>'edition_key' IS DISTINCT FROM 'published' THEN
      RAISE EXCEPTION '% received an edition other than the published one: %', current_user, payload;
    END IF;
    IF payload::text LIKE '%private-sentinel%' OR payload::text LIKE '%Private player%' THEN
      RAISE EXCEPTION '% received private or unpublished data', current_user;
    END IF;
    edition_slice := payload->0;
    IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(edition_slice) key) IS DISTINCT FROM ARRAY[
        'bracket_state','edition','entrants','match_game_results','match_games','matches',
        'player_entrant_ids','round_robin_standings','stage_entries','stage_rounds','stages',
        'stroke_player_group_totals','stroke_player_totals','stroke_rounds',
        'stroke_team_group_totals','stroke_team_totals','teams'] THEN
      RAISE EXCEPTION 'unexpected edition keys: %', (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(edition_slice) key);
    END IF;
    IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(edition_slice->'entrants'->0) key) IS DISTINCT FROM ARRAY[
        'discord_user_id','display_name','id','name_key','seed','sort_order','team_id'] THEN
      RAISE EXCEPTION 'unexpected entrant fields';
    END IF;
    IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(edition_slice->'edition') key) IS DISTINCT FROM ARRAY[
        'competition_key','edition_key','label','ordinal','settings','status'] THEN
      RAISE EXCEPTION 'unexpected edition fields';
    END IF;
    -- Marlow's match and opponent only; Quorra's match is not Marlow's.
    IF jsonb_array_length(edition_slice->'matches') <> 1
      OR edition_slice->'matches'->0->>'match_key' IS DISTINCT FROM 'm1'
      OR (SELECT array_agg(value->>'display_name' ORDER BY value->>'display_name')
          FROM jsonb_array_elements(edition_slice->'entrants')) IS DISTINCT FROM ARRAY['Marlow Finch','Tessaly Brook'] THEN
      RAISE EXCEPTION 'unexpected matches or entrants: %', edition_slice;
    END IF;
    RESET ROLE;
  END LOOP;
END;
$$;
\echo ok 2 - both API roles see only the published edition and the selected fields

-- 3. An unknown player is an empty list; malformed input is rejected.
DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', api_role);
    IF public.published_player_results('900000000000000099') <> '[]'::jsonb
      OR public.published_player_results(NULL) <> '[]'::jsonb
      OR public.published_player_results('', ARRAY['', '!!']) <> '[]'::jsonb
      OR public.published_player_results(NULL, ARRAY['Nobody Here']) <> '[]'::jsonb THEN
      RAISE EXCEPTION 'an unknown player returned results';
    END IF;
    BEGIN
      PERFORM public.published_player_results('not-a-discord-id');
      RAISE EXCEPTION 'a malformed Discord ID was accepted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
    BEGIN
      PERFORM public.published_player_results(NULL, array_fill('name'::text, ARRAY[21]));
      RAISE EXCEPTION 'more than 20 names were accepted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
    BEGIN
      PERFORM public.published_player_results(NULL, ARRAY[repeat('n', 101)]);
      RAISE EXCEPTION 'an overlong name was accepted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
    RESET ROLE;
  END LOOP;
END;
$$;
\echo ok 3 - an unknown player is empty and malformed input is rejected

-- 4. Pro League by league name, never matching an entrant with a Discord ID.
DO $$
DECLARE
  payload jsonb;
  edition_slice jsonb;
BEGIN
  SET LOCAL ROLE anon;
  payload := public.published_player_results(NULL, ARRAY['zephyr quill']);
  RESET ROLE;
  IF jsonb_array_length(payload) <> 1 THEN
    RAISE EXCEPTION 'expected one Pro League edition, got %', jsonb_array_length(payload);
  END IF;
  edition_slice := payload->0;
  IF edition_slice->'edition'->>'edition_key' IS DISTINCT FROM 'player-results-test'
    OR payload::text LIKE '%private-sentinel%'
    OR edition_slice->'edition'->'settings'->'championship' IS DISTINCT FROM
      '{"champion":"Kestrel","qualified":[{"slot":"1","team":"Kestrel"}]}'::jsonb THEN
    RAISE EXCEPTION 'unexpected Pro League edition: %', edition_slice->'edition';
  END IF;
  IF jsonb_array_length(edition_slice->'player_entrant_ids') <> 1
    OR (SELECT display_name FROM public.results_entrants
        WHERE id = (edition_slice->'player_entrant_ids'->>0)::bigint) IS DISTINCT FROM 'Zephyr Quill' THEN
    RAISE EXCEPTION 'the name matched the wrong entrant';
  END IF;
  -- The player's team and team-mate, not the other team.
  IF (SELECT array_agg(value->>'name' ORDER BY value->>'name') FROM jsonb_array_elements(edition_slice->'teams'))
      IS DISTINCT FROM ARRAY['Kestrel']
    OR (SELECT array_agg(value->>'display_name' ORDER BY value->>'display_name') FROM jsonb_array_elements(edition_slice->'entrants'))
      IS DISTINCT FROM ARRAY['Orianne Dell','Zephyr Quill']
    OR jsonb_array_length(edition_slice->'stroke_rounds') <> 2
    OR jsonb_array_length(edition_slice->'stroke_player_totals') <> 1 THEN
    RAISE EXCEPTION 'unexpected Pro League rows: %', edition_slice;
  END IF;
  -- The inline team totals equal the view's rows for that team.
  IF edition_slice->'stroke_team_totals' IS DISTINCT FROM (
    SELECT jsonb_agg(to_jsonb(row_data) ORDER BY row_data.list_position) FROM (
      SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.players, r.counted_rounds, r.total, r.total_rank, r.list_position
      FROM public.results_stroke_team_totals AS r
      JOIN public.results_teams AS team ON team.id = r.team_id
      WHERE team.team_key = 'kestrel'
        AND r.stage_id = (edition_slice->'stages'->0->>'id')::bigint
    ) AS row_data) THEN
    RAISE EXCEPTION 'team totals differ from results_stroke_team_totals: %', edition_slice->'stroke_team_totals';
  END IF;

  -- The linked entrant is found by Discord ID instead.
  SET LOCAL ROLE anon;
  payload := public.published_player_results('900000000000000004');
  RESET ROLE;
  IF jsonb_array_length(payload) <> 1
    OR (SELECT display_name FROM public.results_entrants
        WHERE id = (payload->0->'player_entrant_ids'->>0)::bigint) IS DISTINCT FROM 'Zephyr_Quill' THEN
    RAISE EXCEPTION 'the linked entrant was not found by Discord ID';
  END IF;
END;
$$;
\echo ok 4 - Pro League names match only entrants without a Discord ID

-- 5. Unpublishing an edition removes it from the read.
UPDATE public.results_editions SET status = 'locked'
WHERE competition_key = 'player-results-test' AND edition_key = 'published';
DO $$
BEGIN
  SET LOCAL ROLE anon;
  IF public.published_player_results('900000000000000001') <> '[]'::jsonb THEN
    RAISE EXCEPTION 'a locked edition was returned';
  END IF;
  RESET ROLE;
END;
$$;
\echo ok 5 - a locked edition disappears from the read
ROLLBACK;
