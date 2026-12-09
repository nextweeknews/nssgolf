-- Super League Season 3 (June to August 2024), published as edition
-- superleague/3 in the layout of the imported Seasons 4 to 7: a regular
-- season played as a round robin in three divisions of eight, decided by
-- games, and the Division 1 playoff (two semifinals, the final and the
-- match for 3rd place).
--
-- Source, read on 9 December 2026: challonge.com/SLS3D1/groups (Division 1
-- regular season), challonge.com/SLS3D1 (Division 1 playoff),
-- challonge.com/SLS3D2 and challonge.com/SLS3D3. Each division is seven
-- weeks of four matches; each player's number is their Challonge seed,
-- counted on through the divisions (Division 2 is 9 to 16, Division 3 is 17
-- to 24) as in later seasons, and match keys are w<week>-<number>-<number>.
--
-- Scores. Challonge lists shots under par, so 12 there is -12 here and a
-- negative Challonge score (over par) is positive here. A match is the best
-- of three rounds, as in Season 5: the third round is played only when the
-- first two are split, and Challonge shows an unplayed third round as 0-0,
-- which is left out rather than stored as two even-par rounds. A played
-- round can be 0 (Division 1, week 7: 0 against +3). The stage rules are
-- those of Seasons 4 to 6: the lower round wins, and the difference counts
-- each round at no worse than -5.
--
-- Decisions for this import:
-- * echa1469 (Division 2) forfeited all seven matches and is stored as
--   withdrawn, so those matches are void and count for nobody, as for
--   withdrawals since Season 4. Division 2 records are out of six.
-- * Division 2, week 5, kashipanmh3g v jason_75 has no rounds and Challonge
--   gives it to kashipanmh3g: a forfeit by jason_75, a win with no games or
--   difference (see 20261209043746_count_round_robin_forfeits.sql).
-- * Players are linked by Discord user ID from the Season 3 division list;
--   busykinka is linked to their current account. oepsen has no known ID
--   and is stored by name only.
--
-- A plain insert: if a Season 3 edition already exists, this stops.

INSERT INTO public.results_competitions (competition_key, display_name, kind, route_path, sort_order)
VALUES ('superleague', 'Super League', 'league', '/superleague/', 20)
ON CONFLICT (competition_key) DO NOTHING;

CREATE TEMPORARY TABLE sl3_entrants (
  display_name text PRIMARY KEY, discord_user_id text, sort_order integer NOT NULL
);
CREATE TEMPORARY TABLE sl3_divisions (
  display_name text PRIMARY KEY, group_key text NOT NULL, slot integer NOT NULL, withdrawn boolean NOT NULL
);
CREATE TEMPORARY TABLE sl3_matches (
  stage_key text NOT NULL, match_key text NOT NULL, sort_order integer NOT NULL, match_number integer,
  round_code text, group_key text, week integer, a_name text NOT NULL, b_name text NOT NULL,
  outcome text NOT NULL, forfeit_side text, details jsonb, PRIMARY KEY (stage_key, match_key)
);
CREATE TEMPORARY TABLE sl3_games (
  stage_key text NOT NULL, match_key text NOT NULL, game_number integer NOT NULL,
  score_a integer NOT NULL, score_b integer NOT NULL, PRIMARY KEY (stage_key, match_key, game_number)
);

INSERT INTO pg_temp.sl3_entrants (display_name, discord_user_id, sort_order) VALUES
  ('busykinka', '1389171874508046378', 1),
  ('isuc_golfing', '1238837920258068481', 2),
  ('Rohan', '807995974735364097', 3),
  ('t_hassy', '1070307517353181204', 4),
  ('duncan_1314', '509341854937120781', 5),
  ('purin_no_kiwami', '667730028716359700', 6),
  ('ingrid_nss', '1078696748219904092', 7),
  ('shironeko_miaoi', '883428508821520395', 8),
  ('jason_75', '1086668707536830567', 9),
  ('haru_hamazushi', '818485805701529620', 10),
  ('echa1469', '394384004389928961', 11),
  ('oepsen', NULL, 12),
  ('kashipanmh3g', '799843235509174282', 13),
  ('Leo', '704437241744982197', 14),
  ('CamRoni', '781175014237929563', 15),
  ('Joe', '456226577798135808', 16),
  ('ole233', '1229485637598707835', 17),
  ('mshake_', '1077940286816256040', 18),
  ('noptoch1s', '1070771859362156574', 19),
  ('Noelle', '107971238021849088', 20),
  ('yamachan_15', '1093855855612547083', 21),
  ('Jahn', '730107877884166275', 22),
  ('Vlek', '181103575953309706', 23),
  ('unclewheelchair', '393242300425437205', 24);

INSERT INTO pg_temp.sl3_divisions (display_name, group_key, slot, withdrawn) VALUES
  ('busykinka', '1', 1, false),
  ('isuc_golfing', '1', 2, false),
  ('Rohan', '1', 3, false),
  ('t_hassy', '1', 4, false),
  ('duncan_1314', '1', 5, false),
  ('purin_no_kiwami', '1', 6, false),
  ('ingrid_nss', '1', 7, false),
  ('shironeko_miaoi', '1', 8, false),
  ('jason_75', '2', 9, false),
  ('haru_hamazushi', '2', 10, false),
  ('echa1469', '2', 11, true),
  ('oepsen', '2', 12, false),
  ('kashipanmh3g', '2', 13, false),
  ('Leo', '2', 14, false),
  ('CamRoni', '2', 15, false),
  ('Joe', '2', 16, false),
  ('ole233', '3', 17, false),
  ('mshake_', '3', 18, false),
  ('noptoch1s', '3', 19, false),
  ('Noelle', '3', 20, false),
  ('yamachan_15', '3', 21, false),
  ('Jahn', '3', 22, false),
  ('Vlek', '3', 23, false),
  ('unclewheelchair', '3', 24, false);

INSERT INTO pg_temp.sl3_matches (stage_key, match_key, sort_order, match_number, round_code, group_key, week, a_name, b_name, outcome, forfeit_side, details) VALUES
  ('regular', 'w1-8-1', 2, NULL, NULL, '1', 1, 'shironeko_miaoi', 'busykinka', 'normal', NULL, NULL),
  ('regular', 'w1-2-7', 3, NULL, NULL, '1', 1, 'isuc_golfing', 'ingrid_nss', 'normal', NULL, NULL),
  ('regular', 'w1-3-6', 4, NULL, NULL, '1', 1, 'Rohan', 'purin_no_kiwami', 'normal', NULL, NULL),
  ('regular', 'w1-4-5', 5, NULL, NULL, '1', 1, 't_hassy', 'duncan_1314', 'normal', NULL, NULL),
  ('regular', 'w1-16-9', 6, NULL, NULL, '2', 1, 'Joe', 'jason_75', 'normal', NULL, NULL),
  ('regular', 'w1-10-15', 7, NULL, NULL, '2', 1, 'haru_hamazushi', 'CamRoni', 'normal', NULL, NULL),
  ('regular', 'w1-11-14', 8, NULL, NULL, '2', 1, 'echa1469', 'Leo', 'void', NULL, NULL),
  ('regular', 'w1-12-13', 9, NULL, NULL, '2', 1, 'oepsen', 'kashipanmh3g', 'normal', NULL, NULL),
  ('regular', 'w1-24-17', 10, NULL, NULL, '3', 1, 'unclewheelchair', 'ole233', 'normal', NULL, NULL),
  ('regular', 'w1-18-23', 11, NULL, NULL, '3', 1, 'mshake_', 'Vlek', 'normal', NULL, NULL),
  ('regular', 'w1-19-22', 12, NULL, NULL, '3', 1, 'noptoch1s', 'Jahn', 'normal', NULL, NULL),
  ('regular', 'w1-20-21', 13, NULL, NULL, '3', 1, 'Noelle', 'yamachan_15', 'normal', NULL, NULL),
  ('regular', 'w2-6-4', 14, NULL, NULL, '1', 2, 'purin_no_kiwami', 't_hassy', 'normal', NULL, NULL),
  ('regular', 'w2-5-8', 15, NULL, NULL, '1', 2, 'duncan_1314', 'shironeko_miaoi', 'normal', NULL, NULL),
  ('regular', 'w2-7-3', 16, NULL, NULL, '1', 2, 'ingrid_nss', 'Rohan', 'normal', NULL, NULL),
  ('regular', 'w2-1-2', 17, NULL, NULL, '1', 2, 'busykinka', 'isuc_golfing', 'normal', NULL, NULL),
  ('regular', 'w2-14-12', 18, NULL, NULL, '2', 2, 'Leo', 'oepsen', 'normal', NULL, NULL),
  ('regular', 'w2-13-16', 19, NULL, NULL, '2', 2, 'kashipanmh3g', 'Joe', 'normal', NULL, NULL),
  ('regular', 'w2-15-11', 20, NULL, NULL, '2', 2, 'CamRoni', 'echa1469', 'void', NULL, NULL),
  ('regular', 'w2-9-10', 21, NULL, NULL, '2', 2, 'jason_75', 'haru_hamazushi', 'normal', NULL, NULL),
  ('regular', 'w2-22-20', 22, NULL, NULL, '3', 2, 'Jahn', 'Noelle', 'normal', NULL, NULL),
  ('regular', 'w2-21-24', 23, NULL, NULL, '3', 2, 'yamachan_15', 'unclewheelchair', 'normal', NULL, NULL),
  ('regular', 'w2-23-19', 24, NULL, NULL, '3', 2, 'Vlek', 'noptoch1s', 'normal', NULL, NULL),
  ('regular', 'w2-17-18', 25, NULL, NULL, '3', 2, 'ole233', 'mshake_', 'normal', NULL, NULL),
  ('regular', 'w3-4-7', 26, NULL, NULL, '1', 3, 't_hassy', 'ingrid_nss', 'normal', NULL, NULL),
  ('regular', 'w3-3-1', 27, NULL, NULL, '1', 3, 'Rohan', 'busykinka', 'normal', NULL, NULL),
  ('regular', 'w3-8-2', 28, NULL, NULL, '1', 3, 'shironeko_miaoi', 'isuc_golfing', 'normal', NULL, NULL),
  ('regular', 'w3-5-6', 29, NULL, NULL, '1', 3, 'duncan_1314', 'purin_no_kiwami', 'normal', NULL, NULL),
  ('regular', 'w3-12-15', 30, NULL, NULL, '2', 3, 'oepsen', 'CamRoni', 'normal', NULL, NULL),
  ('regular', 'w3-11-9', 31, NULL, NULL, '2', 3, 'echa1469', 'jason_75', 'void', NULL, NULL),
  ('regular', 'w3-16-10', 32, NULL, NULL, '2', 3, 'Joe', 'haru_hamazushi', 'normal', NULL, NULL),
  ('regular', 'w3-13-14', 33, NULL, NULL, '2', 3, 'kashipanmh3g', 'Leo', 'normal', NULL, NULL),
  ('regular', 'w3-20-23', 34, NULL, NULL, '3', 3, 'Noelle', 'Vlek', 'normal', NULL, NULL),
  ('regular', 'w3-19-17', 35, NULL, NULL, '3', 3, 'noptoch1s', 'ole233', 'normal', NULL, NULL),
  ('regular', 'w3-24-18', 36, NULL, NULL, '3', 3, 'unclewheelchair', 'mshake_', 'normal', NULL, NULL),
  ('regular', 'w3-21-22', 37, NULL, NULL, '3', 3, 'yamachan_15', 'Jahn', 'normal', NULL, NULL),
  ('regular', 'w4-2-3', 38, NULL, NULL, '1', 4, 'isuc_golfing', 'Rohan', 'normal', NULL, NULL),
  ('regular', 'w4-7-5', 39, NULL, NULL, '1', 4, 'ingrid_nss', 'duncan_1314', 'normal', NULL, NULL),
  ('regular', 'w4-1-4', 40, NULL, NULL, '1', 4, 'busykinka', 't_hassy', 'normal', NULL, NULL),
  ('regular', 'w4-6-8', 41, NULL, NULL, '1', 4, 'purin_no_kiwami', 'shironeko_miaoi', 'normal', NULL, NULL),
  ('regular', 'w4-10-11', 42, NULL, NULL, '2', 4, 'haru_hamazushi', 'echa1469', 'void', NULL, NULL),
  ('regular', 'w4-15-13', 43, NULL, NULL, '2', 4, 'CamRoni', 'kashipanmh3g', 'normal', NULL, NULL),
  ('regular', 'w4-9-12', 44, NULL, NULL, '2', 4, 'jason_75', 'oepsen', 'normal', NULL, NULL),
  ('regular', 'w4-14-16', 45, NULL, NULL, '2', 4, 'Leo', 'Joe', 'normal', NULL, NULL),
  ('regular', 'w4-18-19', 46, NULL, NULL, '3', 4, 'mshake_', 'noptoch1s', 'normal', NULL, NULL),
  ('regular', 'w4-23-21', 47, NULL, NULL, '3', 4, 'Vlek', 'yamachan_15', 'normal', NULL, NULL),
  ('regular', 'w4-17-20', 48, NULL, NULL, '3', 4, 'ole233', 'Noelle', 'normal', NULL, NULL),
  ('regular', 'w4-22-24', 49, NULL, NULL, '3', 4, 'Jahn', 'unclewheelchair', 'normal', NULL, NULL),
  ('regular', 'w5-6-7', 50, NULL, NULL, '1', 5, 'purin_no_kiwami', 'ingrid_nss', 'normal', NULL, NULL),
  ('regular', 'w5-4-2', 51, NULL, NULL, '1', 5, 't_hassy', 'isuc_golfing', 'normal', NULL, NULL),
  ('regular', 'w5-5-1', 52, NULL, NULL, '1', 5, 'duncan_1314', 'busykinka', 'normal', NULL, NULL),
  ('regular', 'w5-8-3', 53, NULL, NULL, '1', 5, 'shironeko_miaoi', 'Rohan', 'normal', NULL, NULL),
  ('regular', 'w5-14-15', 54, NULL, NULL, '2', 5, 'Leo', 'CamRoni', 'normal', NULL, NULL),
  ('regular', 'w5-12-10', 55, NULL, NULL, '2', 5, 'oepsen', 'haru_hamazushi', 'normal', NULL, NULL),
  ('regular', 'w5-13-9', 56, NULL, NULL, '2', 5, 'kashipanmh3g', 'jason_75', 'forfeit', 'b', NULL),
  ('regular', 'w5-16-11', 57, NULL, NULL, '2', 5, 'Joe', 'echa1469', 'void', NULL, NULL),
  ('regular', 'w5-22-23', 58, NULL, NULL, '3', 5, 'Jahn', 'Vlek', 'normal', NULL, NULL),
  ('regular', 'w5-20-18', 59, NULL, NULL, '3', 5, 'Noelle', 'mshake_', 'normal', NULL, NULL),
  ('regular', 'w5-21-17', 60, NULL, NULL, '3', 5, 'yamachan_15', 'ole233', 'normal', NULL, NULL),
  ('regular', 'w5-24-19', 61, NULL, NULL, '3', 5, 'unclewheelchair', 'noptoch1s', 'normal', NULL, NULL),
  ('regular', 'w6-2-5', 62, NULL, NULL, '1', 6, 'isuc_golfing', 'duncan_1314', 'normal', NULL, NULL),
  ('regular', 'w6-1-6', 63, NULL, NULL, '1', 6, 'busykinka', 'purin_no_kiwami', 'normal', NULL, NULL),
  ('regular', 'w6-7-8', 64, NULL, NULL, '1', 6, 'ingrid_nss', 'shironeko_miaoi', 'normal', NULL, NULL),
  ('regular', 'w6-3-4', 65, NULL, NULL, '1', 6, 'Rohan', 't_hassy', 'normal', NULL, NULL),
  ('regular', 'w6-10-13', 66, NULL, NULL, '2', 6, 'haru_hamazushi', 'kashipanmh3g', 'normal', NULL, NULL),
  ('regular', 'w6-9-14', 67, NULL, NULL, '2', 6, 'jason_75', 'Leo', 'normal', NULL, NULL),
  ('regular', 'w6-15-16', 68, NULL, NULL, '2', 6, 'CamRoni', 'Joe', 'normal', NULL, NULL),
  ('regular', 'w6-11-12', 69, NULL, NULL, '2', 6, 'echa1469', 'oepsen', 'void', NULL, NULL),
  ('regular', 'w6-18-21', 70, NULL, NULL, '3', 6, 'mshake_', 'yamachan_15', 'normal', NULL, NULL),
  ('regular', 'w6-17-22', 71, NULL, NULL, '3', 6, 'ole233', 'Jahn', 'normal', NULL, NULL),
  ('regular', 'w6-23-24', 72, NULL, NULL, '3', 6, 'Vlek', 'unclewheelchair', 'normal', NULL, NULL),
  ('regular', 'w6-19-20', 73, NULL, NULL, '3', 6, 'noptoch1s', 'Noelle', 'normal', NULL, NULL),
  ('regular', 'w7-5-3', 74, NULL, NULL, '1', 7, 'duncan_1314', 'Rohan', 'normal', NULL, NULL),
  ('regular', 'w7-8-4', 75, NULL, NULL, '1', 7, 'shironeko_miaoi', 't_hassy', 'normal', NULL, NULL),
  ('regular', 'w7-6-2', 76, NULL, NULL, '1', 7, 'purin_no_kiwami', 'isuc_golfing', 'normal', NULL, NULL),
  ('regular', 'w7-7-1', 77, NULL, NULL, '1', 7, 'ingrid_nss', 'busykinka', 'normal', NULL, NULL),
  ('regular', 'w7-13-11', 78, NULL, NULL, '2', 7, 'kashipanmh3g', 'echa1469', 'void', NULL, NULL),
  ('regular', 'w7-16-12', 79, NULL, NULL, '2', 7, 'Joe', 'oepsen', 'normal', NULL, NULL),
  ('regular', 'w7-14-10', 80, NULL, NULL, '2', 7, 'Leo', 'haru_hamazushi', 'normal', NULL, NULL),
  ('regular', 'w7-15-9', 81, NULL, NULL, '2', 7, 'CamRoni', 'jason_75', 'normal', NULL, NULL),
  ('regular', 'w7-21-19', 82, NULL, NULL, '3', 7, 'yamachan_15', 'noptoch1s', 'normal', NULL, NULL),
  ('regular', 'w7-24-20', 83, NULL, NULL, '3', 7, 'unclewheelchair', 'Noelle', 'normal', NULL, NULL),
  ('regular', 'w7-22-18', 84, NULL, NULL, '3', 7, 'Jahn', 'mshake_', 'normal', NULL, NULL),
  ('regular', 'w7-23-17', 85, NULL, NULL, '3', 7, 'Vlek', 'ole233', 'normal', NULL, NULL),
  ('playoffs', 'p1', 87, 1, NULL, NULL, NULL, 't_hassy', 'busykinka', 'normal', NULL, '{"a_seed": 1, "b_seed": 4}'),
  ('playoffs', 'p2', 88, 2, NULL, NULL, NULL, 'isuc_golfing', 'ingrid_nss', 'normal', NULL, '{"a_seed": 2, "b_seed": 3}'),
  ('playoffs', 'p3', 89, 3, NULL, NULL, NULL, 'busykinka', 'isuc_golfing', 'normal', NULL, '{"a_seed": 4, "b_seed": 2}'),
  ('playoffs', 'p4', 90, 4, NULL, NULL, NULL, 't_hassy', 'ingrid_nss', 'normal', NULL, '{"a_seed": 1, "b_seed": 3}');

INSERT INTO pg_temp.sl3_games (stage_key, match_key, game_number, score_a, score_b) VALUES
  ('regular', 'w1-8-1', 1, -9, -11),
  ('regular', 'w1-8-1', 2, -7, -11),
  ('regular', 'w1-2-7', 1, -11, -10),
  ('regular', 'w1-2-7', 2, -9, -10),
  ('regular', 'w1-2-7', 3, -13, -9),
  ('regular', 'w1-3-6', 1, -13, -12),
  ('regular', 'w1-3-6', 2, -10, -9),
  ('regular', 'w1-4-5', 1, -10, -9),
  ('regular', 'w1-4-5', 2, -12, -10),
  ('regular', 'w1-16-9', 1, -14, -10),
  ('regular', 'w1-16-9', 2, -10, -8),
  ('regular', 'w1-10-15', 1, -10, -11),
  ('regular', 'w1-10-15', 2, -9, -8),
  ('regular', 'w1-10-15', 3, -13, -12),
  ('regular', 'w1-12-13', 1, -10, -11),
  ('regular', 'w1-12-13', 2, -7, -10),
  ('regular', 'w1-24-17', 1, -8, -12),
  ('regular', 'w1-24-17', 2, -9, -15),
  ('regular', 'w1-18-23', 1, -8, -5),
  ('regular', 'w1-18-23', 2, -10, -9),
  ('regular', 'w1-19-22', 1, -8, -7),
  ('regular', 'w1-19-22', 2, -12, -8),
  ('regular', 'w1-20-21', 1, -11, -10),
  ('regular', 'w1-20-21', 2, -11, -10),
  ('regular', 'w2-6-4', 1, -9, -12),
  ('regular', 'w2-6-4', 2, -11, -10),
  ('regular', 'w2-6-4', 3, -12, -11),
  ('regular', 'w2-5-8', 1, -9, -8),
  ('regular', 'w2-5-8', 2, -8, -9),
  ('regular', 'w2-5-8', 3, -9, -8),
  ('regular', 'w2-7-3', 1, -8, -12),
  ('regular', 'w2-7-3', 2, -10, -9),
  ('regular', 'w2-7-3', 3, -12, -11),
  ('regular', 'w2-1-2', 1, -11, -12),
  ('regular', 'w2-1-2', 2, -12, -13),
  ('regular', 'w2-14-12', 1, -9, -10),
  ('regular', 'w2-14-12', 2, -10, -9),
  ('regular', 'w2-14-12', 3, -12, -11),
  ('regular', 'w2-13-16', 1, -10, -9),
  ('regular', 'w2-13-16', 2, -7, -12),
  ('regular', 'w2-13-16', 3, -10, -9),
  ('regular', 'w2-9-10', 1, -11, -5),
  ('regular', 'w2-9-10', 2, -9, 4),
  ('regular', 'w2-22-20', 1, -13, -11),
  ('regular', 'w2-22-20', 2, -11, -9),
  ('regular', 'w2-21-24', 1, -8, -3),
  ('regular', 'w2-21-24', 2, -9, -5),
  ('regular', 'w2-23-19', 1, -10, -11),
  ('regular', 'w2-23-19', 2, -9, -7),
  ('regular', 'w2-23-19', 3, -6, -9),
  ('regular', 'w2-17-18', 1, -8, -10),
  ('regular', 'w2-17-18', 2, -10, -12),
  ('regular', 'w3-4-7', 1, -13, -11),
  ('regular', 'w3-4-7', 2, -10, -11),
  ('regular', 'w3-4-7', 3, -13, -12),
  ('regular', 'w3-3-1', 1, -11, -12),
  ('regular', 'w3-3-1', 2, -8, -9),
  ('regular', 'w3-8-2', 1, -9, -13),
  ('regular', 'w3-8-2', 2, -9, -11),
  ('regular', 'w3-5-6', 1, -11, -12),
  ('regular', 'w3-5-6', 2, -12, -11),
  ('regular', 'w3-5-6', 3, -9, -10),
  ('regular', 'w3-12-15', 1, -10, -9),
  ('regular', 'w3-12-15', 2, -11, -10),
  ('regular', 'w3-16-10', 1, -11, -10),
  ('regular', 'w3-16-10', 2, 0, -1),
  ('regular', 'w3-16-10', 3, -12, -10),
  ('regular', 'w3-13-14', 1, -12, -10),
  ('regular', 'w3-13-14', 2, -10, -11),
  ('regular', 'w3-13-14', 3, -10, -12),
  ('regular', 'w3-20-23', 1, -10, -7),
  ('regular', 'w3-20-23', 2, -10, -5),
  ('regular', 'w3-19-17', 1, -7, -10),
  ('regular', 'w3-19-17', 2, -9, -12),
  ('regular', 'w3-24-18', 1, -6, -10),
  ('regular', 'w3-24-18', 2, -8, -12),
  ('regular', 'w3-21-22', 1, -11, -12),
  ('regular', 'w3-21-22', 2, -11, -10),
  ('regular', 'w3-21-22', 3, -10, -12),
  ('regular', 'w4-2-3', 1, -13, -12),
  ('regular', 'w4-2-3', 2, -12, -7),
  ('regular', 'w4-7-5', 1, -9, -8),
  ('regular', 'w4-7-5', 2, -8, -14),
  ('regular', 'w4-7-5', 3, -12, -10),
  ('regular', 'w4-1-4', 1, -8, -12),
  ('regular', 'w4-1-4', 2, -10, -11),
  ('regular', 'w4-6-8', 1, -7, -8),
  ('regular', 'w4-6-8', 2, -9, -8),
  ('regular', 'w4-6-8', 3, -10, -7),
  ('regular', 'w4-15-13', 1, -11, -10),
  ('regular', 'w4-15-13', 2, -11, -12),
  ('regular', 'w4-15-13', 3, -16, -13),
  ('regular', 'w4-9-12', 1, -8, -10),
  ('regular', 'w4-9-12', 2, -8, -7),
  ('regular', 'w4-9-12', 3, -8, -9),
  ('regular', 'w4-14-16', 1, -9, -8),
  ('regular', 'w4-14-16', 2, -9, -11),
  ('regular', 'w4-14-16', 3, -8, -9),
  ('regular', 'w4-18-19', 1, -7, -6),
  ('regular', 'w4-18-19', 2, -7, -8),
  ('regular', 'w4-18-19', 3, -9, -7),
  ('regular', 'w4-23-21', 1, -8, -2),
  ('regular', 'w4-23-21', 2, -9, -10),
  ('regular', 'w4-23-21', 3, -8, -10),
  ('regular', 'w4-17-20', 1, -10, -5),
  ('regular', 'w4-17-20', 2, -11, -10),
  ('regular', 'w4-22-24', 1, -10, -7),
  ('regular', 'w4-22-24', 2, -7, -6),
  ('regular', 'w5-6-7', 1, -10, -12),
  ('regular', 'w5-6-7', 2, -5, -11),
  ('regular', 'w5-4-2', 1, -11, -10),
  ('regular', 'w5-4-2', 2, -12, -11),
  ('regular', 'w5-5-1', 1, -10, -11),
  ('regular', 'w5-5-1', 2, -11, -12),
  ('regular', 'w5-8-3', 1, -6, -10),
  ('regular', 'w5-8-3', 2, -3, -9),
  ('regular', 'w5-14-15', 1, -10, -11),
  ('regular', 'w5-14-15', 2, -10, -9),
  ('regular', 'w5-14-15', 3, -8, -11),
  ('regular', 'w5-12-10', 1, -10, -12),
  ('regular', 'w5-12-10', 2, -12, -11),
  ('regular', 'w5-12-10', 3, -12, -10),
  ('regular', 'w5-22-23', 1, -11, -8),
  ('regular', 'w5-22-23', 2, -9, -7),
  ('regular', 'w5-20-18', 1, -10, -11),
  ('regular', 'w5-20-18', 2, -12, -11),
  ('regular', 'w5-20-18', 3, -7, -6),
  ('regular', 'w5-21-17', 1, -9, -10),
  ('regular', 'w5-21-17', 2, -12, -13),
  ('regular', 'w5-24-19', 1, -7, -10),
  ('regular', 'w5-24-19', 2, -8, -10),
  ('regular', 'w6-2-5', 1, -11, -12),
  ('regular', 'w6-2-5', 2, -14, -12),
  ('regular', 'w6-2-5', 3, -11, -10),
  ('regular', 'w6-1-6', 1, -11, -10),
  ('regular', 'w6-1-6', 2, -11, -8),
  ('regular', 'w6-7-8', 1, -13, -11),
  ('regular', 'w6-7-8', 2, -6, -11),
  ('regular', 'w6-7-8', 3, -9, -8),
  ('regular', 'w6-3-4', 1, -11, -12),
  ('regular', 'w6-3-4', 2, -9, -10),
  ('regular', 'w6-10-13', 1, -9, -8),
  ('regular', 'w6-10-13', 2, -8, -12),
  ('regular', 'w6-10-13', 3, -10, -11),
  ('regular', 'w6-9-14', 1, -8, -7),
  ('regular', 'w6-9-14', 2, -13, -12),
  ('regular', 'w6-15-16', 1, -9, -10),
  ('regular', 'w6-15-16', 2, -9, -4),
  ('regular', 'w6-15-16', 3, -10, -11),
  ('regular', 'w6-18-21', 1, -9, -11),
  ('regular', 'w6-18-21', 2, -11, -9),
  ('regular', 'w6-18-21', 3, -9, -10),
  ('regular', 'w6-17-22', 1, -8, -10),
  ('regular', 'w6-17-22', 2, -9, -10),
  ('regular', 'w6-23-24', 1, -11, -9),
  ('regular', 'w6-23-24', 2, -9, -8),
  ('regular', 'w6-19-20', 1, -7, -9),
  ('regular', 'w6-19-20', 2, -10, -7),
  ('regular', 'w6-19-20', 3, -9, -10),
  ('regular', 'w7-5-3', 1, -9, -8),
  ('regular', 'w7-5-3', 2, -11, -13),
  ('regular', 'w7-5-3', 3, -10, -11),
  ('regular', 'w7-8-4', 1, -10, -11),
  ('regular', 'w7-8-4', 2, -10, -9),
  ('regular', 'w7-8-4', 3, -9, -11),
  ('regular', 'w7-6-2', 1, -8, -11),
  ('regular', 'w7-6-2', 2, -5, -13),
  ('regular', 'w7-7-1', 1, -11, -8),
  ('regular', 'w7-7-1', 2, -8, -11),
  ('regular', 'w7-7-1', 3, 0, 3),
  ('regular', 'w7-16-12', 1, -11, -9),
  ('regular', 'w7-16-12', 2, -12, -11),
  ('regular', 'w7-14-10', 1, -11, -9),
  ('regular', 'w7-14-10', 2, -11, -6),
  ('regular', 'w7-15-9', 1, -11, -9),
  ('regular', 'w7-15-9', 2, -9, -11),
  ('regular', 'w7-15-9', 3, -11, -12),
  ('regular', 'w7-21-19', 1, -6, -12),
  ('regular', 'w7-21-19', 2, -9, -10),
  ('regular', 'w7-24-20', 1, -8, -10),
  ('regular', 'w7-24-20', 2, -3, -7),
  ('regular', 'w7-22-18', 1, -11, -10),
  ('regular', 'w7-22-18', 2, -12, -11),
  ('regular', 'w7-23-17', 1, -10, -12),
  ('regular', 'w7-23-17', 2, -9, -13),
  ('playoffs', 'p1', 1, -11, -14),
  ('playoffs', 'p1', 2, -13, -12),
  ('playoffs', 'p1', 3, -9, -12),
  ('playoffs', 'p2', 1, -13, -11),
  ('playoffs', 'p2', 2, -12, -9),
  ('playoffs', 'p3', 1, -14, -15),
  ('playoffs', 'p3', 2, -8, -9),
  ('playoffs', 'p4', 1, -9, -10),
  ('playoffs', 'p4', 2, -10, -9),
  ('playoffs', 'p4', 3, -12, -10);

DO $migration$
DECLARE
  v_edition bigint;
  v_regular bigint;
  v_playoffs bigint;
  v_rules constant jsonb := '{"match_scoring": "games", "game_winner": "lower", "diff_cap": -5, "pending_rule": "all_blank", "blank_score": "zero"}';
BEGIN
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('superleague', '3', 'Season 3', 3, 'published')
  RETURNING id INTO v_edition;

  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (v_edition, 'regular', 'Regular season', 'round_robin', 4, v_rules)
  RETURNING id INTO v_regular;
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (v_edition, 'playoffs', 'Playoffs', 'bracket', 5, v_rules)
  RETURNING id INTO v_playoffs;

  INSERT INTO public.results_entrants (edition_id, name_key, display_name, discord_user_id, sort_order)
  SELECT v_edition, lower(player.display_name), player.display_name, player.discord_user_id, player.sort_order
  FROM pg_temp.sl3_entrants AS player;

  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, group_key, slot, withdrawn)
  SELECT v_edition, v_regular, 'entrant:' || entrant.name_key, entrant.id, division.group_key, division.slot,
         division.withdrawn
  FROM pg_temp.sl3_divisions AS division
  JOIN public.results_entrants AS entrant
    ON entrant.edition_id = v_edition AND entrant.display_name = division.display_name;

  INSERT INTO public.results_matches (
    edition_id, stage_id, match_key, sort_order, match_number, round_code, group_key, week,
    a_entrant_id, b_entrant_id, outcome, forfeit_side, details
  )
  SELECT v_edition, CASE game.stage_key WHEN 'regular' THEN v_regular ELSE v_playoffs END,
         game.match_key, game.sort_order, game.match_number, game.round_code, game.group_key, game.week,
         entrant_a.id, entrant_b.id, game.outcome, game.forfeit_side, COALESCE(game.details, '{}'::jsonb)
  FROM pg_temp.sl3_matches AS game
  JOIN public.results_entrants AS entrant_a ON entrant_a.edition_id = v_edition AND entrant_a.display_name = game.a_name
  JOIN public.results_entrants AS entrant_b ON entrant_b.edition_id = v_edition AND entrant_b.display_name = game.b_name;

  INSERT INTO public.results_match_games (match_id, kind, game_number, score_a, score_b)
  SELECT match.id, 'round', round.game_number, round.score_a, round.score_b
  FROM pg_temp.sl3_games AS round
  JOIN public.results_matches AS match
    ON match.stage_id = CASE round.stage_key WHEN 'regular' THEN v_regular ELSE v_playoffs END
   AND match.match_key = round.match_key;

  IF (SELECT count(*) FROM public.results_entrants WHERE results_entrants.edition_id = v_edition) <> 24
    OR (SELECT count(*) FROM public.results_stage_entries WHERE stage_id = v_regular) <> 24
    OR (SELECT count(*) FROM public.results_matches WHERE stage_id = v_regular) <> 84
    OR (SELECT count(*) FROM public.results_matches WHERE stage_id = v_playoffs) <> 4
    OR (SELECT count(*) FROM public.results_match_games AS round
        JOIN public.results_matches AS match ON match.id = round.match_id
        WHERE match.edition_id = v_edition) <> 195
  THEN
    RAISE EXCEPTION 'Super League Season 3 data is incomplete.';
  END IF;
END
$migration$;

DROP TABLE pg_temp.sl3_entrants, pg_temp.sl3_divisions, pg_temp.sl3_matches, pg_temp.sl3_games;
