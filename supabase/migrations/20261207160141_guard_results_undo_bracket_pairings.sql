-- A match row stores a feeder reference even when the winner behind that
-- reference changes. Keep the actual pairing with each bracket score edit.
ALTER TABLE private.results_admin_action_logs ADD COLUMN bracket_pairing jsonb;

CREATE FUNCTION private.results_guard_bracket_undo()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  first_change jsonb := NEW.changes->0;
  match_id_to_check bigint;
  original_pairing jsonb;
  current_pairing jsonb;
BEGIN
  IF NEW.action_type = 'undo' THEN
    SELECT log.changes->0, log.bracket_pairing INTO first_change, original_pairing
    FROM private.results_admin_action_logs AS log
    WHERE log.id = NEW.target_action_id AND log.action_type IN ('match_result', 'match_games');
    IF NOT FOUND THEN RETURN NEW; END IF;
  END IF;

  -- Each of these two RPCs edits one match. A result edit logs its match
  -- first. All items in a games edit refer to the same parent, even deletions.
  match_id_to_check := CASE first_change->>'table'
    WHEN 'results_matches' THEN (first_change->>'id')::bigint
    WHEN 'results_match_games' THEN COALESCE(first_change->'after'->>'match_id', first_change->'before'->>'match_id')::bigint
  END;

  IF EXISTS (
    SELECT 1 FROM public.results_matches AS match
    JOIN public.results_stages AS stage ON stage.id = match.stage_id
    WHERE match.id = match_id_to_check AND match.edition_id = NEW.edition_id
      AND (stage.format = 'bracket' OR match.a_from_match_id IS NOT NULL OR match.b_from_match_id IS NOT NULL)
  ) THEN
    SELECT jsonb_build_object(
      'a', jsonb_build_array(side.a_entrant_id, side.a_team_id, side.a_is_bye, side.a_pending_match_id, side.a_pending_outcome),
      'b', jsonb_build_array(side.b_entrant_id, side.b_team_id, side.b_is_bye, side.b_pending_match_id, side.b_pending_outcome)
    ) INTO STRICT current_pairing
    FROM public.results_bracket_state(NEW.edition_id) AS side
    WHERE side.match_id = match_id_to_check;
  END IF;

  IF NEW.action_type <> 'undo' THEN
    NEW.bracket_pairing := current_pairing;
  ELSIF original_pairing IS DISTINCT FROM current_pairing THEN
    -- A missing historical snapshot cannot establish who played. The
    -- exception also rolls back the score/game changes already made by undo.
    RAISE EXCEPTION 'The original bracket pairing cannot be confirmed for this match. Undo was refused.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.results_guard_bracket_undo() FROM PUBLIC, anon, authenticated;

-- Match saves and game edits (including undo) hold their parent match lock
-- through this audit insert. Feeder changes also update that same match.
CREATE TRIGGER results_guard_bracket_undo
BEFORE INSERT ON private.results_admin_action_logs
FOR EACH ROW WHEN (NEW.action_type IN ('match_result', 'match_games', 'undo'))
EXECUTE FUNCTION private.results_guard_bracket_undo();
