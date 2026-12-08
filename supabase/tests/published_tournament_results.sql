\set ON_ERROR_STOP on
\echo 1..2
BEGIN;
INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('public-results-test', 'Public results test', 'tournament');

INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status, settings)
SELECT 'public-results-test', state, state, 1, state, '{"private_note":"private-sentinel"}'
FROM unnest(ARRAY['published','draft','locked']) state;

-- A published edition that was deleted in the results editor.
INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status, settings, deleted_at)
VALUES ('public-results-test', 'deleted-0', 'Deleted', 2, 'published', '{}', now());

INSERT INTO public.results_entrants (edition_id, name_key, display_name, details)
SELECT id, 'player', CASE WHEN status = 'published' THEN 'Public player' ELSE 'Private player' END,
       '{"signup":{"contact":"private-sentinel"},"note":"private-sentinel"}'
FROM public.results_editions WHERE competition_key = 'public-results-test';

-- Execute the same assertion under each API role. The existing results_database
-- suite separately verifies that neither role can read or write the raw schema.
DO $$
DECLARE
  payload jsonb;
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', api_role);
    payload := public.published_tournament_results('public-results-test','published');
    IF payload->'entrants'->0->>'display_name' IS DISTINCT FROM 'Public player'
      OR jsonb_array_length(payload->'entrants') <> 1
      OR payload::text LIKE '%private-sentinel%' OR payload::text LIKE '%Private player%' THEN
      RAISE EXCEPTION '% received incomplete or private entrant data', current_user;
    END IF;
    IF public.published_tournament_results('public-results-test','draft') IS NOT NULL
      OR public.published_tournament_results('public-results-test','locked') IS NOT NULL
      OR public.published_tournament_results('public-results-test','missing') IS NOT NULL THEN
      RAISE EXCEPTION '% could distinguish an unpublished edition from a missing one', current_user;
    END IF;
    RESET ROLE;
  END LOOP;
END;
$$;
\echo ok 1 - both API roles see only the published edition and public fields

-- The season list holds only published editions that are not deleted.
DO $$
DECLARE
  api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', api_role);
    IF public.published_tournament_editions('public-results-test') IS DISTINCT FROM '["published"]'::jsonb
      OR public.published_tournament_editions('missing-competition') IS DISTINCT FROM '[]'::jsonb
      OR public.published_tournament_results('public-results-test','deleted-0') IS NOT NULL THEN
      RAISE EXCEPTION '% can list an unpublished or deleted edition', current_user;
    END IF;
    RESET ROLE;
  END LOOP;
END;
$$;
\echo ok 2 - both API roles list only published editions that are not deleted
ROLLBACK;
