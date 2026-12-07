-- A stroke score belongs to an entrant in this stage. Undo can restore a
-- cleared score only while that entry exists, including under concurrent edits.
BEGIN;

ALTER TABLE public.results_stage_entries
  ADD CONSTRAINT results_stage_entries_stage_entrant_key UNIQUE (stage_id, entrant_id);
-- The new key also permits multiple team or feeder entries with a NULL entrant.
DROP INDEX public.results_stage_entries_entrant_key;

ALTER TABLE public.results_stroke_rounds
  ADD CONSTRAINT results_stroke_rounds_stage_entry_fkey
  FOREIGN KEY (stage_id, entrant_id)
  REFERENCES public.results_stage_entries (stage_id, entrant_id);

COMMIT;
