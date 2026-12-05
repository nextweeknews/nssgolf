-- Results database, phase one: raw-input tables for league and tournament
-- results (see docs/tournament-results-database.md).
--
-- Only values an admin types are stored here. Totals, standings, winners and
-- bracket advancement are calculated by the views and functions in the next
-- migration and are never written to these tables.
--
-- Access model: every table has RLS enabled with no policy and no browser
-- grant, so anon and authenticated sessions can neither read nor write. The
-- importer uses the service role. Public read functions and admin write RPCs
-- arrive in later phases.

CREATE FUNCTION private.results_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = statement_timestamp();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.results_set_updated_at() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Competitions, editions and stages
-- ---------------------------------------------------------------------------

CREATE TABLE public.results_competitions (
  competition_key  text PRIMARY KEY,
  display_name     text NOT NULL,
  kind             text NOT NULL,
  route_path       text,
  sort_order       integer NOT NULL DEFAULT 0,
  created_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_competitions_key_check
    CHECK (competition_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT results_competitions_display_name_check CHECK (btrim(display_name) <> ''),
  CONSTRAINT results_competitions_kind_check CHECK (kind IN ('league', 'tournament')),
  CONSTRAINT results_competitions_route_path_check
    CHECK (route_path IS NULL OR route_path ~ '^/[a-z0-9/_.-]*$')
);

CREATE TABLE public.results_editions (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  competition_key  text NOT NULL
    REFERENCES public.results_competitions (competition_key) ON UPDATE CASCADE ON DELETE RESTRICT,
  edition_key      text NOT NULL,
  label            text NOT NULL,
  ordinal          integer NOT NULL,
  status           text NOT NULL DEFAULT 'draft',
  settings         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_editions_natural_key UNIQUE (competition_key, edition_key),
  CONSTRAINT results_editions_key_check CHECK (edition_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT results_editions_label_check CHECK (btrim(label) <> ''),
  CONSTRAINT results_editions_status_check CHECK (status IN ('draft', 'published', 'locked')),
  CONSTRAINT results_editions_settings_check CHECK (jsonb_typeof(settings) = 'object')
);

CREATE TABLE public.results_stages (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  edition_id  bigint NOT NULL REFERENCES public.results_editions (id) ON DELETE CASCADE,
  stage_key   text NOT NULL,
  label       text NOT NULL,
  format      text NOT NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  rules       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at  timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_stages_natural_key UNIQUE (edition_id, stage_key),
  CONSTRAINT results_stages_edition_id_key UNIQUE (edition_id, id),
  CONSTRAINT results_stages_key_check CHECK (stage_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT results_stages_label_check CHECK (btrim(label) <> ''),
  CONSTRAINT results_stages_format_check
    CHECK (format IN ('stroke', 'bracket', 'round_robin', 'field')),
  CONSTRAINT results_stages_rules_check CHECK (jsonb_typeof(rules) = 'object')
);

-- The round columns of a stroke stage (for example 1-1 … 4-2, or a level and
-- round), in display order. round_group is the week or level a round counts
-- towards.
CREATE TABLE public.results_stage_rounds (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stage_id     bigint NOT NULL REFERENCES public.results_stages (id) ON DELETE CASCADE,
  round_key    text NOT NULL,
  round_group  text,
  round_order  integer NOT NULL,
  label        text NOT NULL,
  created_at   timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at   timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_stage_rounds_natural_key UNIQUE (stage_id, round_key),
  CONSTRAINT results_stage_rounds_order_key UNIQUE (stage_id, round_order),
  CONSTRAINT results_stage_rounds_key_check CHECK (btrim(round_key) <> ''),
  CONSTRAINT results_stage_rounds_group_check CHECK (round_group IS NULL OR btrim(round_group) <> ''),
  CONSTRAINT results_stage_rounds_label_check CHECK (btrim(label) <> '')
);

-- ---------------------------------------------------------------------------
-- Teams and entrants (per edition)
-- ---------------------------------------------------------------------------

CREATE TABLE public.results_teams (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  edition_id  bigint NOT NULL REFERENCES public.results_editions (id) ON DELETE CASCADE,
  team_key    text NOT NULL,
  name        text NOT NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at  timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_teams_natural_key UNIQUE (edition_id, team_key),
  CONSTRAINT results_teams_edition_id_key UNIQUE (edition_id, id),
  CONSTRAINT results_teams_key_check CHECK (btrim(team_key) <> ''),
  CONSTRAINT results_teams_name_check CHECK (btrim(name) <> ''),
  CONSTRAINT results_teams_details_check CHECK (jsonb_typeof(details) = 'object')
);

-- display_name is kept exactly as the sheet shows it. name_key is the
-- case-folded, whitespace-collapsed name and is the natural key inside an
-- edition, matching the case-insensitive lookups the sheets use. Identity
-- across editions comes from discord_user_id.
CREATE TABLE public.results_entrants (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  edition_id       bigint NOT NULL REFERENCES public.results_editions (id) ON DELETE CASCADE,
  name_key         text NOT NULL,
  display_name     text NOT NULL,
  discord_user_id  text,
  team_id          bigint,
  seed             integer,
  sort_order       integer NOT NULL DEFAULT 0,
  details          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_entrants_natural_key UNIQUE (edition_id, name_key),
  CONSTRAINT results_entrants_edition_id_key UNIQUE (edition_id, id),
  CONSTRAINT results_entrants_team_fkey
    FOREIGN KEY (edition_id, team_id) REFERENCES public.results_teams (edition_id, id),
  CONSTRAINT results_entrants_name_key_check CHECK (btrim(name_key) <> ''),
  CONSTRAINT results_entrants_display_name_check CHECK (btrim(display_name) <> ''),
  CONSTRAINT results_entrants_discord_user_id_check
    CHECK (discord_user_id IS NULL OR discord_user_id ~ '^[0-9]{5,25}$'),
  CONSTRAINT results_entrants_seed_check CHECK (seed IS NULL OR seed > 0),
  CONSTRAINT results_entrants_details_check CHECK (jsonb_typeof(details) = 'object')
);

CREATE INDEX results_entrants_discord_user_id_idx
  ON public.results_entrants (discord_user_id)
  WHERE discord_user_id IS NOT NULL;
CREATE INDEX results_entrants_team_idx
  ON public.results_entrants (edition_id, team_id)
  WHERE team_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Head-to-head matches
-- ---------------------------------------------------------------------------

-- Each side is one of: an entrant, a team, a bye, or the winner or loser of an
-- earlier match in the same edition (a feeder link). Scores are integers;
-- text typed into a score cell (F, W, -) is kept beside them so a page can
-- print it back. A forfeit is an explicit outcome naming the forfeiting side.
-- A void match has no winner and no games and counts for nothing: every
-- match of a player who withdraws from a round robin is void.
CREATE TABLE public.results_matches (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  edition_id       bigint NOT NULL,
  stage_id         bigint NOT NULL,
  match_key        text NOT NULL,
  sort_order       integer NOT NULL,
  match_number     integer,
  round_code       text,
  group_key        text,
  week             integer,
  a_entrant_id     bigint,
  a_team_id        bigint,
  a_from_match_id  bigint,
  a_from_outcome   text,
  a_is_bye         boolean NOT NULL DEFAULT false,
  b_entrant_id     bigint,
  b_team_id        bigint,
  b_from_match_id  bigint,
  b_from_outcome   text,
  b_is_bye         boolean NOT NULL DEFAULT false,
  score_a          integer,
  score_b          integer,
  score_a_text     text,
  score_b_text     text,
  outcome          text NOT NULL DEFAULT 'normal',
  forfeit_side     text,
  winner_override  text,
  notes            text,
  details          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_matches_natural_key UNIQUE (stage_id, match_key),
  CONSTRAINT results_matches_edition_id_key UNIQUE (edition_id, id),
  CONSTRAINT results_matches_stage_fkey
    FOREIGN KEY (edition_id, stage_id) REFERENCES public.results_stages (edition_id, id) ON DELETE CASCADE,
  CONSTRAINT results_matches_a_entrant_fkey
    FOREIGN KEY (edition_id, a_entrant_id) REFERENCES public.results_entrants (edition_id, id),
  CONSTRAINT results_matches_b_entrant_fkey
    FOREIGN KEY (edition_id, b_entrant_id) REFERENCES public.results_entrants (edition_id, id),
  CONSTRAINT results_matches_a_team_fkey
    FOREIGN KEY (edition_id, a_team_id) REFERENCES public.results_teams (edition_id, id),
  CONSTRAINT results_matches_b_team_fkey
    FOREIGN KEY (edition_id, b_team_id) REFERENCES public.results_teams (edition_id, id),
  CONSTRAINT results_matches_a_from_match_fkey
    FOREIGN KEY (edition_id, a_from_match_id) REFERENCES public.results_matches (edition_id, id),
  CONSTRAINT results_matches_b_from_match_fkey
    FOREIGN KEY (edition_id, b_from_match_id) REFERENCES public.results_matches (edition_id, id),
  CONSTRAINT results_matches_key_check CHECK (btrim(match_key) <> ''),
  CONSTRAINT results_matches_a_source_check
    CHECK (num_nonnulls(a_entrant_id, a_team_id, a_from_match_id) + a_is_bye::integer <= 1),
  CONSTRAINT results_matches_b_source_check
    CHECK (num_nonnulls(b_entrant_id, b_team_id, b_from_match_id) + b_is_bye::integer <= 1),
  CONSTRAINT results_matches_a_feeder_check
    CHECK ((a_from_match_id IS NULL) = (a_from_outcome IS NULL)
      AND (a_from_outcome IS NULL OR a_from_outcome IN ('winner', 'loser'))
      AND (a_from_match_id IS NULL OR a_from_match_id <> id)),
  CONSTRAINT results_matches_b_feeder_check
    CHECK ((b_from_match_id IS NULL) = (b_from_outcome IS NULL)
      AND (b_from_outcome IS NULL OR b_from_outcome IN ('winner', 'loser'))
      AND (b_from_match_id IS NULL OR b_from_match_id <> id)),
  CONSTRAINT results_matches_outcome_check CHECK (outcome IN ('normal', 'forfeit', 'void')),
  CONSTRAINT results_matches_forfeit_check
    CHECK ((outcome = 'forfeit') = (forfeit_side IS NOT NULL)
      AND (forfeit_side IS NULL OR forfeit_side IN ('a', 'b'))),
  CONSTRAINT results_matches_winner_override_check
    CHECK (winner_override IS NULL OR winner_override IN ('a', 'b')),
  CONSTRAINT results_matches_details_check CHECK (jsonb_typeof(details) = 'object')
);

CREATE INDEX results_matches_stage_order_idx ON public.results_matches (stage_id, sort_order);
CREATE INDEX results_matches_a_entrant_idx ON public.results_matches (edition_id, a_entrant_id)
  WHERE a_entrant_id IS NOT NULL;
CREATE INDEX results_matches_b_entrant_idx ON public.results_matches (edition_id, b_entrant_id)
  WHERE b_entrant_id IS NOT NULL;
CREATE INDEX results_matches_a_team_idx ON public.results_matches (edition_id, a_team_id)
  WHERE a_team_id IS NOT NULL;
CREATE INDEX results_matches_b_team_idx ON public.results_matches (edition_id, b_team_id)
  WHERE b_team_id IS NOT NULL;
CREATE INDEX results_matches_a_from_match_idx ON public.results_matches (edition_id, a_from_match_id)
  WHERE a_from_match_id IS NOT NULL;
CREATE INDEX results_matches_b_from_match_idx ON public.results_matches (edition_id, b_from_match_id)
  WHERE b_from_match_id IS NOT NULL;

CREATE TABLE public.results_match_games (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id      bigint NOT NULL REFERENCES public.results_matches (id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'round',
  game_number   integer NOT NULL,
  score_a       integer,
  score_b       integer,
  score_a_text  text,
  score_b_text  text,
  created_at    timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at    timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_match_games_natural_key UNIQUE (match_id, kind, game_number),
  CONSTRAINT results_match_games_kind_check CHECK (kind IN ('round', 'sudden_death', 'set')),
  CONSTRAINT results_match_games_number_check CHECK (game_number > 0),
  CONSTRAINT results_match_games_value_check
    CHECK (num_nonnulls(score_a, score_b, score_a_text, score_b_text) > 0)
);

-- ---------------------------------------------------------------------------
-- Stage entries: fields, seeds, rosters, groups and typed standings
-- ---------------------------------------------------------------------------

-- A row places an entrant, a team, or the winner or loser of a match into a
-- stage. A player row may also name the team the player belongs to in that
-- stage, because Pro League rosters change between stages. display_name
-- overrides the entrant's edition name where one tab spells it differently.
-- withdrawn marks an entrant or team that left the stage: it stays listed,
-- flagged, and takes no place in the standings.
CREATE TABLE public.results_stage_entries (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  edition_id     bigint NOT NULL,
  stage_id       bigint NOT NULL,
  entry_key      text NOT NULL,
  entrant_id     bigint,
  team_id        bigint,
  from_match_id  bigint,
  from_outcome   text,
  group_key      text,
  seed           integer,
  slot           integer,
  display_name   text,
  withdrawn      boolean NOT NULL DEFAULT false,
  typed_points   integer,
  typed_diff     integer,
  typed_record   text,
  details        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at     timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_stage_entries_natural_key UNIQUE (stage_id, entry_key),
  CONSTRAINT results_stage_entries_stage_fkey
    FOREIGN KEY (edition_id, stage_id) REFERENCES public.results_stages (edition_id, id) ON DELETE CASCADE,
  CONSTRAINT results_stage_entries_entrant_fkey
    FOREIGN KEY (edition_id, entrant_id) REFERENCES public.results_entrants (edition_id, id),
  CONSTRAINT results_stage_entries_team_fkey
    FOREIGN KEY (edition_id, team_id) REFERENCES public.results_teams (edition_id, id),
  CONSTRAINT results_stage_entries_from_match_fkey
    FOREIGN KEY (edition_id, from_match_id) REFERENCES public.results_matches (edition_id, id),
  CONSTRAINT results_stage_entries_key_check CHECK (btrim(entry_key) <> ''),
  CONSTRAINT results_stage_entries_subject_check
    CHECK (num_nonnulls(entrant_id, team_id, from_match_id) >= 1
      AND NOT (entrant_id IS NOT NULL AND from_match_id IS NOT NULL)),
  CONSTRAINT results_stage_entries_feeder_check
    CHECK ((from_match_id IS NULL) = (from_outcome IS NULL)
      AND (from_outcome IS NULL OR from_outcome IN ('winner', 'loser'))),
  CONSTRAINT results_stage_entries_withdrawn_check CHECK (NOT withdrawn OR from_match_id IS NULL),
  CONSTRAINT results_stage_entries_seed_check CHECK (seed IS NULL OR seed > 0),
  CONSTRAINT results_stage_entries_display_name_check
    CHECK (display_name IS NULL OR btrim(display_name) <> ''),
  CONSTRAINT results_stage_entries_details_check CHECK (jsonb_typeof(details) = 'object')
);

CREATE UNIQUE INDEX results_stage_entries_entrant_key
  ON public.results_stage_entries (stage_id, entrant_id)
  WHERE entrant_id IS NOT NULL;
CREATE UNIQUE INDEX results_stage_entries_team_key
  ON public.results_stage_entries (stage_id, team_id)
  WHERE entrant_id IS NULL AND from_match_id IS NULL;
CREATE INDEX results_stage_entries_stage_team_idx
  ON public.results_stage_entries (stage_id, team_id)
  WHERE team_id IS NOT NULL;
CREATE INDEX results_stage_entries_entrant_idx
  ON public.results_stage_entries (edition_id, entrant_id)
  WHERE entrant_id IS NOT NULL;
CREATE INDEX results_stage_entries_team_idx
  ON public.results_stage_entries (edition_id, team_id)
  WHERE team_id IS NOT NULL;
CREATE INDEX results_stage_entries_from_match_idx
  ON public.results_stage_entries (edition_id, from_match_id)
  WHERE from_match_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Stroke rounds and archived leaderboards
-- ---------------------------------------------------------------------------

-- One player's score for one round column. A blank cell has no row.
CREATE TABLE public.results_stroke_rounds (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  edition_id  bigint NOT NULL,
  stage_id    bigint NOT NULL,
  entrant_id  bigint NOT NULL,
  round_key   text NOT NULL,
  score       integer NOT NULL,
  created_at  timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at  timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_stroke_rounds_natural_key UNIQUE (stage_id, entrant_id, round_key),
  CONSTRAINT results_stroke_rounds_stage_fkey
    FOREIGN KEY (edition_id, stage_id) REFERENCES public.results_stages (edition_id, id) ON DELETE CASCADE,
  CONSTRAINT results_stroke_rounds_entrant_fkey
    FOREIGN KEY (edition_id, entrant_id) REFERENCES public.results_entrants (edition_id, id),
  CONSTRAINT results_stroke_rounds_round_fkey
    FOREIGN KEY (stage_id, round_key) REFERENCES public.results_stage_rounds (stage_id, round_key)
    ON UPDATE CASCADE
);

CREATE INDEX results_stroke_rounds_entrant_idx
  ON public.results_stroke_rounds (edition_id, entrant_id);
CREATE INDEX results_stroke_rounds_round_idx
  ON public.results_stroke_rounds (stage_id, round_key);

-- A finished leaderboard kept as it was published (Ranked Seasons 1-6).
-- position is the row order in the archive; rank is the number shown.
CREATE TABLE public.results_archived_rankings (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  competition_key  text NOT NULL
    REFERENCES public.results_competitions (competition_key) ON UPDATE CASCADE ON DELETE RESTRICT,
  season           integer NOT NULL,
  "position"       integer NOT NULL,
  rank             integer,
  discord_user_id  text,
  player_name      text NOT NULL,
  rating           numeric,
  created_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  updated_at       timestamp with time zone NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT results_archived_rankings_natural_key UNIQUE (competition_key, season, "position"),
  CONSTRAINT results_archived_rankings_season_check CHECK (season > 0),
  CONSTRAINT results_archived_rankings_position_check CHECK ("position" > 0),
  CONSTRAINT results_archived_rankings_rank_check CHECK (rank IS NULL OR rank > 0),
  CONSTRAINT results_archived_rankings_player_name_check CHECK (btrim(player_name) <> ''),
  CONSTRAINT results_archived_rankings_discord_user_id_check
    CHECK (discord_user_id IS NULL OR discord_user_id ~ '^[0-9]{5,25}$')
);

CREATE INDEX results_archived_rankings_discord_user_id_idx
  ON public.results_archived_rankings (discord_user_id)
  WHERE discord_user_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Row security, grants and bookkeeping triggers
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  results_table text;
BEGIN
  FOREACH results_table IN ARRAY ARRAY[
    'results_competitions',
    'results_editions',
    'results_stages',
    'results_stage_rounds',
    'results_teams',
    'results_entrants',
    'results_matches',
    'results_match_games',
    'results_stage_entries',
    'results_stroke_rounds',
    'results_archived_rankings'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', results_table);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', results_table);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', results_table);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.results_set_updated_at()',
      results_table || '_set_updated_at',
      results_table
    );
  END LOOP;
END;
$$;
