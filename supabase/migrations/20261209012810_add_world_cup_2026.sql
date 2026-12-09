-- The 2026 NSS Golf World Cup, published as edition worldcup/2026 in the
-- results tables, laid out as the 2024 and 2025 imports are: one team per
-- country entry, two players per team linked by Discord user ID, a round-robin
-- group stage with typed standings (Pts, Diff, W-L-T) and a single-elimination
-- final stage.
--
-- 2026 differs from 2025: 24 teams in six groups of four (A to F), and a
-- knockout of 16 with no third-place match. The top two of each group go
-- through, with four wildcards (third-placed teams) in Round of 16 slots that
-- are still open; the admin fills them with results_admin_set_match_team. The
-- later rounds are feeder links, so each winner moves on as its score is saved.
--
-- Source, read on 8 December 2026: the pools of challonge.com/rxjs9swj (that
-- tournament's own bracket stage is not used) and the knockout bracket of
-- challonge.com/3a4ff6s2. Every group match played so far is here; Group B's
-- Europe 1 v China 3 is still to be played and no knockout match has a score.
-- Each player's display name is their Discord username, kept only as the
-- fallback of the pages, which show the member's server name and avatar.
-- Each team keeps its flag code in its details, as the editor's Rosters tab
-- stores a team it creates.
--
-- A plain insert: if a 2026 World Cup edition already exists, this stops.

INSERT INTO public.results_competitions (competition_key, display_name, kind, route_path, sort_order)
VALUES ('worldcup', 'World Cup', 'tournament', '/worldcup.html', 80)
ON CONFLICT (competition_key) DO NOTHING;

CREATE TEMPORARY TABLE wc2026_teams (team_name text PRIMARY KEY, sort_order integer NOT NULL, flag text NOT NULL);
CREATE TEMPORARY TABLE wc2026_players (
  team_name text NOT NULL, discord_user_id text PRIMARY KEY, display_name text NOT NULL, sort_order integer NOT NULL
);
CREATE TEMPORARY TABLE wc2026_standings (
  group_key text NOT NULL, slot integer NOT NULL, team_name text PRIMARY KEY, points integer NOT NULL,
  diff integer NOT NULL, record text NOT NULL
);
CREATE TEMPORARY TABLE wc2026_group_matches (
  match_key text PRIMARY KEY, sort_order integer NOT NULL, group_key text NOT NULL, week integer NOT NULL,
  a_team text NOT NULL, b_team text NOT NULL, score_a integer, score_b integer
);
CREATE TEMPORARY TABLE wc2026_round_one (
  match_number integer PRIMARY KEY, a_team text, a_label text, b_team text, b_label text
);

INSERT INTO pg_temp.wc2026_teams (team_name, sort_order, flag) VALUES
  ('Australia 1', 1, 'au'),
  ('Belgium 1', 2, 'be'),
  ('Canada 1', 3, 'ca'),
  ('Canada 2', 4, 'ca'),
  ('China 1', 5, 'cn'),
  ('China 2', 6, 'cn'),
  ('China 3', 7, 'cn'),
  ('Denmark 1', 8, 'dk'),
  ('England 1', 9, 'gb-eng'),
  ('England 2', 10, 'gb-eng'),
  ('England 3', 11, 'gb-eng'),
  ('Europe 1', 12, 'eu'),
  ('France 1', 13, 'fr'),
  ('Germany 1', 14, 'de'),
  ('Ireland 1', 15, 'ie'),
  ('India 1', 16, 'in'),
  ('Italy 1', 17, 'it'),
  ('Laos 1', 18, 'la'),
  ('Mexico 1', 19, 'mx'),
  ('Netherlands 1', 20, 'nl'),
  ('Taiwan 1', 21, 'tw'),
  ('USA 1', 22, 'us'),
  ('USA 2', 23, 'us'),
  ('USA 3', 24, 'us');

INSERT INTO pg_temp.wc2026_players (team_name, discord_user_id, display_name, sort_order) VALUES
  ('Australia 1', '1204020815209832478', 'danmcv23', 1),
  ('Australia 1', '1446305651037966451', 'slavo_08', 2),
  ('Belgium 1', '547122309094178817', 'balt9779', 3),
  ('Belgium 1', '107971238021849088', 'noellesnightmare', 4),
  ('Canada 1', '689611518349672458', 'mac07606', 5),
  ('Canada 1', '1394085959502659687', 'bubbles_dukes_apprentice', 6),
  ('Canada 2', '1245818341818372112', 'tonytiger112', 7),
  ('Canada 2', '1074748370746343434', 'senseigolf', 8),
  ('China 1', '1246349229165645828', 'chiyu0577_07919', 9),
  ('China 1', '509341854937120781', 'duncan_1314', 10),
  ('China 2', '1229677688025776202', 'smallwater0221', 11),
  ('China 2', '1462019554439073926', 'nss_midone', 12),
  ('China 3', '1329834112537858130', 'summer_4fire_32081', 13),
  ('China 3', '1465251207869370563', 'rezenon3ko', 14),
  ('Denmark 1', '273475947993366529', 'jonas0607', 15),
  ('Denmark 1', '1219671623397802000', 'ravello19', 16),
  ('England 1', '1325892056652185691', 'd3c3n.t', 17),
  ('England 1', '449851272271757312', 'dimonbanan.', 18),
  ('England 2', '724260509276438600', 'therealcbtv', 19),
  ('England 2', '488394520694751252', 'bigladalex', 20),
  ('England 3', '1403694438143889498', 'nssleo', 21),
  ('England 3', '601736009750806529', 'jacob1402', 22),
  ('Europe 1', '181103575953309706', 'vlek.', 23),
  ('Europe 1', '448501016619646977', 'badboyluke', 24),
  ('France 1', '1491429110344585247', 'fritox33', 25),
  ('France 1', '356074786440347651', 'leyynna', 26),
  ('Germany 1', '897819735251636265', 'incognito_0__0', 27),
  ('Germany 1', '1545662043380645910', 'nikiowen27', 28),
  ('Ireland 1', '1467505614711164958', 'imlz94', 29),
  ('Ireland 1', '1011312623108751500', 'pro_gamer123445433', 30),
  ('India 1', '807995974735364097', 'rohanisya', 31),
  ('India 1', '891799118589087754', '2toad', 32),
  ('Italy 1', '710944475853094964', 'lorenzo8pie.', 33),
  ('Italy 1', '696752368661954651', 'isokress', 34),
  ('Laos 1', '339957043911720962', 'tav3n._', 35),
  ('Laos 1', '195047358445125632', 'bobzillax', 36),
  ('Mexico 1', '1286808098702626928', 'the_online_bot', 37),
  ('Mexico 1', '1459566039984636133', 'tigernss', 38),
  ('Netherlands 1', '1400466050591752293', 'jay_dechambeau', 39),
  ('Netherlands 1', '1331010150806323223', 'sedin11', 40),
  ('Taiwan 1', '1183051773884248104', 'g5hunter_15165', 41),
  ('Taiwan 1', '1238837920258068481', 'isuc_golfing', 42),
  ('USA 1', '1060731947812388915', 'ricardobean', 43),
  ('USA 1', '1201659929421959222', 'duke07golf', 44),
  ('USA 2', '702730732220579950', 'aidankellaher', 45),
  ('USA 2', '374366832863215617', 'invintago7413', 46),
  ('USA 3', '1387551974236356760', 'chanevros', 47),
  ('USA 3', '424349799987281941', 'will2k03', 48);

INSERT INTO pg_temp.wc2026_standings (group_key, slot, team_name, points, diff, record) VALUES
  ('A', 1, 'USA 1', 9, 6, '3-0-0'),
  ('A', 2, 'Netherlands 1', 6, 0, '2-1-0'),
  ('A', 3, 'England 2', 3, -2, '1-2-0'),
  ('A', 4, 'Germany 1', 0, -4, '0-3-0'),
  ('B', 1, 'Taiwan 1', 9, 5, '3-0-0'),
  ('B', 2, 'USA 3', 6, 2, '2-1-0'),
  ('B', 3, 'China 3', 0, -3, '0-2-0'),
  ('B', 4, 'Europe 1', 0, -4, '0-2-0'),
  ('C', 1, 'China 1', 9, 4, '3-0-0'),
  ('C', 2, 'Laos 1', 6, 3, '2-1-0'),
  ('C', 3, 'Ireland 1', 3, -3, '1-2-0'),
  ('C', 4, 'Canada 2', 0, -4, '0-3-0'),
  ('D', 1, 'England 1', 9, 6, '3-0-0'),
  ('D', 2, 'France 1', 6, 2, '2-1-0'),
  ('D', 3, 'Canada 1', 3, -3, '1-2-0'),
  ('D', 4, 'India 1', 0, -5, '0-3-0'),
  ('E', 1, 'USA 2', 9, 6, '3-0-0'),
  ('E', 2, 'Denmark 1', 6, 2, '2-1-0'),
  ('E', 3, 'Belgium 1', 3, -2, '1-2-0'),
  ('E', 4, 'England 3', 0, -6, '0-3-0'),
  ('F', 1, 'Italy 1', 9, 4, '3-0-0'),
  ('F', 2, 'Mexico 1', 6, 1, '2-1-0'),
  ('F', 3, 'China 2', 3, -1, '1-2-0'),
  ('F', 4, 'Australia 1', 0, -4, '0-3-0');

INSERT INTO pg_temp.wc2026_group_matches (match_key, sort_order, group_key, week, a_team, b_team, score_a, score_b) VALUES
  ('a-md1-1', 1, 'A', 1, 'England 2', 'Netherlands 1', 1, 2),
  ('a-md1-2', 2, 'A', 1, 'Germany 1', 'USA 1', 0, 2),
  ('a-md2-1', 3, 'A', 2, 'USA 1', 'England 2', 2, 0),
  ('a-md2-2', 4, 'A', 2, 'Netherlands 1', 'Germany 1', 2, 1),
  ('a-md3-1', 5, 'A', 3, 'Germany 1', 'England 2', 1, 2),
  ('a-md3-2', 6, 'A', 3, 'Netherlands 1', 'USA 1', 0, 2),
  ('b-md1-1', 7, 'B', 1, 'China 3', 'USA 3', 0, 2),
  ('b-md1-2', 8, 'B', 1, 'Europe 1', 'Taiwan 1', 0, 2),
  ('b-md2-1', 9, 'B', 2, 'Taiwan 1', 'China 3', 2, 1),
  ('b-md2-2', 10, 'B', 2, 'USA 3', 'Europe 1', 2, 0),
  ('b-md3-1', 11, 'B', 3, 'Europe 1', 'China 3', NULL, NULL),
  ('b-md3-2', 12, 'B', 3, 'USA 3', 'Taiwan 1', 0, 2),
  ('c-md1-1', 13, 'C', 1, 'Laos 1', 'Canada 2', 2, 0),
  ('c-md1-2', 14, 'C', 1, 'Ireland 1', 'China 1', 0, 2),
  ('c-md2-1', 15, 'C', 2, 'China 1', 'Laos 1', 2, 1),
  ('c-md2-2', 16, 'C', 2, 'Canada 2', 'Ireland 1', 1, 2),
  ('c-md3-1', 17, 'C', 3, 'Ireland 1', 'Laos 1', 0, 2),
  ('c-md3-2', 18, 'C', 3, 'Canada 2', 'China 1', 1, 2),
  ('d-md1-1', 19, 'D', 1, 'France 1', 'India 1', 2, 0),
  ('d-md1-2', 20, 'D', 1, 'Canada 1', 'England 1', 0, 2),
  ('d-md2-1', 21, 'D', 2, 'England 1', 'France 1', 2, 0),
  ('d-md2-2', 22, 'D', 2, 'India 1', 'Canada 1', 1, 2),
  ('d-md3-1', 23, 'D', 3, 'Canada 1', 'France 1', 0, 2),
  ('d-md3-2', 24, 'D', 3, 'India 1', 'England 1', 0, 2),
  ('e-md1-1', 25, 'E', 1, 'Denmark 1', 'England 3', 2, 0),
  ('e-md1-2', 26, 'E', 1, 'Belgium 1', 'USA 2', 0, 2),
  ('e-md2-1', 27, 'E', 2, 'USA 2', 'Denmark 1', 2, 0),
  ('e-md2-2', 28, 'E', 2, 'England 3', 'Belgium 1', 0, 2),
  ('e-md3-1', 29, 'E', 3, 'Belgium 1', 'Denmark 1', 0, 2),
  ('e-md3-2', 30, 'E', 3, 'England 3', 'USA 2', 0, 2),
  ('f-md1-1', 31, 'F', 1, 'Mexico 1', 'China 2', 2, 1),
  ('f-md1-2', 32, 'F', 1, 'Australia 1', 'Italy 1', 1, 2),
  ('f-md2-1', 33, 'F', 2, 'Italy 1', 'Mexico 1', 2, 1),
  ('f-md2-2', 34, 'F', 2, 'China 2', 'Australia 1', 2, 0),
  ('f-md3-1', 35, 'F', 3, 'Australia 1', 'Mexico 1', 1, 2),
  ('f-md3-2', 36, 'F', 3, 'China 2', 'Italy 1', 0, 2);

INSERT INTO pg_temp.wc2026_round_one (match_number, a_team, a_label, b_team, b_label) VALUES
  (1, 'USA 1', NULL, NULL, 'Wildcard 4'),
  (2, 'USA 3', NULL, 'Laos 1', NULL),
  (3, 'England 1', NULL, NULL, 'Wildcard 1'),
  (4, 'USA 2', NULL, 'Mexico 1', NULL),
  (5, 'Taiwan 1', NULL, NULL, 'Wildcard 3'),
  (6, 'Netherlands 1', NULL, 'France 1', NULL),
  (7, 'China 1', NULL, NULL, 'Wildcard 2'),
  (8, 'Italy 1', NULL, 'Denmark 1', NULL);

DO $migration$
DECLARE
  v_edition bigint;
  v_groups bigint;
  v_finals bigint;
  v_round text;
BEGIN
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('worldcup', '2026', '2026', 2026, 'published')
  RETURNING id INTO v_edition;

  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (v_edition, 'groups', 'Group stage', 'round_robin', 1, '{"standings": "typed", "record_format": "W-L-T"}')
  RETURNING id INTO v_groups;
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (v_edition, 'finals', 'Final stage', 'bracket', 2, '{"score_required": "both"}')
  RETURNING id INTO v_finals;

  INSERT INTO public.results_teams (edition_id, team_key, name, sort_order, details)
  SELECT v_edition, lower(team_name), team_name, sort_order, jsonb_build_object('flag', flag) FROM pg_temp.wc2026_teams;

  INSERT INTO public.results_entrants (edition_id, name_key, display_name, discord_user_id, team_id, sort_order)
  SELECT v_edition, lower(player.display_name), player.display_name, player.discord_user_id, team.id, player.sort_order
  FROM pg_temp.wc2026_players AS player
  JOIN public.results_teams AS team ON team.edition_id = v_edition AND team.name = player.team_name;

  INSERT INTO public.results_stage_entries (
    edition_id, stage_id, entry_key, team_id, group_key, slot, typed_points, typed_diff, typed_record
  )
  SELECT v_edition, v_groups, 'team:' || team.team_key, team.id, standing.group_key, standing.slot,
         standing.points, standing.diff, standing.record
  FROM pg_temp.wc2026_standings AS standing
  JOIN public.results_teams AS team ON team.edition_id = v_edition AND team.name = standing.team_name;

  INSERT INTO public.results_matches (
    edition_id, stage_id, match_key, sort_order, round_code, group_key, week, a_team_id, b_team_id, score_a, score_b
  )
  SELECT v_edition, v_groups, game.match_key, game.sort_order, 'MD' || game.week, game.group_key, game.week,
         team_a.id, team_b.id, game.score_a, game.score_b
  FROM pg_temp.wc2026_group_matches AS game
  JOIN public.results_teams AS team_a ON team_a.edition_id = v_edition AND team_a.name = game.a_team
  JOIN public.results_teams AS team_b ON team_b.edition_id = v_edition AND team_b.name = game.b_team;

  -- Round of 16: matches 1 to 8, a wildcard side open and labelled.
  INSERT INTO public.results_matches (
    edition_id, stage_id, match_key, sort_order, match_number, round_code, a_team_id, b_team_id, details
  )
  SELECT v_edition, v_finals, slot.match_number::text, slot.match_number, slot.match_number, 'R16',
         team_a.id, team_b.id,
         jsonb_strip_nulls(jsonb_build_object('a_label', slot.a_label, 'b_label', slot.b_label))
  FROM pg_temp.wc2026_round_one AS slot
  LEFT JOIN public.results_teams AS team_a ON team_a.edition_id = v_edition AND team_a.name = slot.a_team
  LEFT JOIN public.results_teams AS team_b ON team_b.edition_id = v_edition AND team_b.name = slot.b_team;

  -- Quarterfinals 9 to 12, semifinals 13 and 14, final 15: the winners of
  -- matches 2n-1 and 2n meet in match 8+n, as on the Challonge bracket.
  FOR v_round IN SELECT unnest(ARRAY['QF', 'SF', 'F']) LOOP
    INSERT INTO public.results_matches (
      edition_id, stage_id, match_key, sort_order, match_number, round_code,
      a_from_match_id, a_from_outcome, b_from_match_id, b_from_outcome
    )
    SELECT v_edition, v_finals, next.number::text, next.number, next.number, next.round_code,
           feeder_a.id, 'winner', feeder_b.id, 'winner'
    FROM (VALUES (9, 'QF'), (10, 'QF'), (11, 'QF'), (12, 'QF'), (13, 'SF'), (14, 'SF'), (15, 'F')) AS next(number, round_code)
    JOIN public.results_matches AS feeder_a ON feeder_a.stage_id = v_finals AND feeder_a.match_number = (next.number - 8) * 2 - 1
    JOIN public.results_matches AS feeder_b ON feeder_b.stage_id = v_finals AND feeder_b.match_number = (next.number - 8) * 2
    WHERE next.round_code = v_round
    ORDER BY next.number;
  END LOOP;

  IF (SELECT count(*) FROM public.results_entrants WHERE results_entrants.edition_id = v_edition) <> 48
    OR (SELECT count(*) FROM public.results_stage_entries WHERE stage_id = v_groups) <> 24
    OR (SELECT count(*) FROM public.results_matches WHERE stage_id = v_groups) <> 36
    OR (SELECT count(*) FROM public.results_matches WHERE stage_id = v_finals) <> 15
  THEN
    RAISE EXCEPTION 'World Cup 2026 data is incomplete.';
  END IF;
END
$migration$;

DROP TABLE pg_temp.wc2026_teams, pg_temp.wc2026_players, pg_temp.wc2026_standings, pg_temp.wc2026_group_matches, pg_temp.wc2026_round_one;
