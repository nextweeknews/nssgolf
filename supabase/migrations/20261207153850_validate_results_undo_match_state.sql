-- The undo log is inserted after every restored row, including games restored
-- before their parent match. Validate the final state once, in the same transaction.
ALTER FUNCTION private.results_check_undo_withdrawn_opponents() RENAME TO results_validate_undo_match_state;
ALTER TRIGGER results_check_undo_withdrawn_opponents ON private.results_admin_action_logs
  RENAME TO results_validate_undo_match_state;

CREATE OR REPLACE FUNCTION private.results_validate_undo_match_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  affected public.results_matches%ROWTYPE;
BEGIN
  FOR affected IN
    WITH changes AS (
      SELECT value AS change FROM jsonb_array_elements(NEW.changes)
    ), affected_matches (id) AS (
      SELECT (change->>'id')::bigint FROM changes WHERE change->>'table' = 'results_matches'
      UNION
      SELECT COALESCE(change->'after'->>'match_id', change->'before'->>'match_id')::bigint
      FROM changes WHERE change->>'table' = 'results_match_games'
      UNION
      -- A restored withdrawal can affect an opponent's match that the
      -- original action never touched because it was already void.
      SELECT match.id
      FROM changes
      JOIN public.results_stage_entries AS entry ON entry.id = (change->>'id')::bigint
      JOIN public.results_matches AS match ON match.stage_id = entry.stage_id
        AND entry.entrant_id IN (match.a_entrant_id, match.b_entrant_id)
      WHERE change->>'table' = 'results_stage_entries' AND entry.withdrawn
    )
    SELECT match.* FROM affected_matches
    JOIN public.results_matches AS match USING (id)
    ORDER BY match.id FOR UPDATE OF match
  LOOP
    IF affected.outcome = 'void' THEN
      IF EXISTS (SELECT 1 FROM public.results_match_games WHERE match_id = affected.id) THEN
        RAISE EXCEPTION 'This undo would leave game scores on a void match.' USING ERRCODE = '55000';
      END IF;
    ELSIF private.results_match_has_withdrawn_side(affected) THEN
      RAISE EXCEPTION 'A player in a match this undo would restore is still withdrawn.' USING ERRCODE = '55000';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
