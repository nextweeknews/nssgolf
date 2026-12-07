-- Both editor save RPCs check the match version. A change to a feeder can
-- change a later pairing without writing that match's own score or slots.
CREATE FUNCTION private.results_touch_bracket_dependents()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  WITH RECURSIVE dependents(id) AS (
    SELECT NEW.id
    UNION
    SELECT child.id
    FROM dependents AS parent
    JOIN public.results_matches AS child
      ON child.edition_id = NEW.edition_id
      AND (child.a_from_match_id = parent.id OR child.b_from_match_id = parent.id)
  )
  UPDATE public.results_matches AS match
  SET updated_at = statement_timestamp()
  FROM dependents
  WHERE match.id = dependents.id AND match.id <> NEW.id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.results_touch_bracket_dependents() FROM PUBLIC, anon, authenticated;

-- Game changes already touch the parent's row_version explicitly. Touching
-- only updated_at on descendants runs their normal version trigger without
-- starting another traversal. UNION visits each dependent once per source.
CREATE TRIGGER results_matches_touch_bracket_dependents
AFTER UPDATE OF row_version, stage_id,
  a_entrant_id, a_team_id, a_is_bye, a_from_match_id, a_from_outcome,
  b_entrant_id, b_team_id, b_is_bye, b_from_match_id, b_from_outcome,
  score_a, score_b, score_a_text, score_b_text, outcome, forfeit_side, winner_override
ON public.results_matches
FOR EACH ROW EXECUTE FUNCTION private.results_touch_bracket_dependents();
