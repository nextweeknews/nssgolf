-- Check the final state of a withdrawal undo in its own transaction. Another
-- player may have withdrawn since the original action without changing an
-- already-void match, so equality with the audit row alone is insufficient.
CREATE FUNCTION private.results_check_undo_withdrawn_opponents()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM private.results_admin_action_logs AS original
    WHERE original.id = NEW.target_action_id AND original.action_type = 'entry_withdrawal'
  ) AND EXISTS (
    SELECT 1
    FROM public.results_matches AS match
    JOIN public.results_stage_entries AS entry
      ON entry.stage_id = match.stage_id AND entry.entrant_id IN (match.a_entrant_id, match.b_entrant_id)
    WHERE entry.withdrawn AND match.outcome <> 'void'
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(NEW.changes) AS item(change)
        WHERE (item.change->>'table' = 'results_matches' AND (item.change->>'id')::bigint = match.id)
           OR (item.change->>'table' = 'results_stage_entries' AND (item.change->>'id')::bigint = entry.id)
      )
  ) THEN
    RAISE EXCEPTION 'A player in a match this undo would restore is still withdrawn.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.results_check_undo_withdrawn_opponents() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER results_check_undo_withdrawn_opponents
AFTER INSERT ON private.results_admin_action_logs
FOR EACH ROW WHEN (NEW.action_type = 'undo')
EXECUTE FUNCTION private.results_check_undo_withdrawn_opponents();
