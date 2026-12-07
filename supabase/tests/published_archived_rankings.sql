\set ON_ERROR_STOP on
\echo 1..2
BEGIN;
INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('archive-test', 'Archive test', 'league'), ('ranked', 'Ranked', 'league')
ON CONFLICT (competition_key) DO NOTHING;

DELETE FROM public.results_archived_rankings WHERE competition_key = 'ranked';

INSERT INTO public.results_archived_rankings (competition_key, season, "position", rank, discord_user_id, player_name, rating)
VALUES ('ranked', 2, 1, 1, '123456789012345678', 'Second season leader', 1650),
       ('ranked', 1, 2, 2, NULL, 'Runner-up', 1500.5),
       ('ranked', 1, 1, 1, '223456789012345678', 'First season leader', 1700),
       ('ranked', 7, 1, 1, NULL, 'Outside the archive', 1500),
       ('archive-test', 1, 1, 1, NULL, 'Other competition', 1500);

DO $$
DECLARE
  payload jsonb;
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', api_role);
    payload := public.published_archived_rankings('ranked');
    IF jsonb_array_length(payload) <> 3
      OR payload->0->>'player_name' IS DISTINCT FROM 'First season leader'
      OR payload->1->>'player_name' IS DISTINCT FROM 'Runner-up'
      OR payload->2->>'season' IS DISTINCT FROM '2'
      OR (payload->1->>'rating')::numeric <> 1500.5
      OR payload->1->'discord_user_id' <> 'null'::jsonb
      OR payload->0 ? 'id' OR payload->0 ? 'created_at' THEN
      RAISE EXCEPTION '% received an incomplete or misordered archive: %', current_user, payload;
    END IF;
    IF public.published_archived_rankings('archive-test') <> '[]'::jsonb THEN
      RAISE EXCEPTION '% received archived rows for a different competition', current_user;
    END IF;
    RESET ROLE;
  END LOOP;
END;
$$;
\echo ok 1 - both API roles read an archive in season and position order with its public fields

DO $$
BEGIN
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM 1 FROM public.results_archived_rankings LIMIT 1;
    RAISE EXCEPTION 'anon read the archived rankings table directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM private.published_archived_rankings('archive-test');
    RAISE EXCEPTION 'anon called the private helper directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
END;
$$;
\echo ok 2 - the table and the private helper stay closed to the API roles
ROLLBACK;
