-- Publish the archived ranked leaderboards (Ranked Seasons 1-6) to the site.
-- The ranked pages and player profiles read them here instead of from the
-- spreadsheet they were imported from. Like published_tournament_results, the
-- API roles call a wrapper and get no access to the results tables themselves.

CREATE FUNCTION private.published_archived_rankings(p_competition text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'season', r.season, 'position', r."position", 'rank', r.rank,
      'discord_user_id', r.discord_user_id, 'player_name', r.player_name, 'rating', r.rating)
    ORDER BY r.season, r."position"), '[]'::jsonb)
  FROM public.results_archived_rankings r
  WHERE r.competition_key = p_competition;
$$;

CREATE FUNCTION public.published_archived_rankings(p_competition text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN private.published_archived_rankings(p_competition);

REVOKE ALL ON FUNCTION private.published_archived_rankings(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.published_archived_rankings(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.published_archived_rankings(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.published_archived_rankings(text) TO anon, authenticated, service_role;
