ALTER TABLE public.player_custom_urls
  ADD CONSTRAINT player_custom_urls_ranked_route_check CHECK (slug <> 'ranked');

-- Only these six published Ranked seasons back the public archive.
CREATE OR REPLACE FUNCTION private.published_archived_rankings(p_competition text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'season', r.season, 'position', r."position", 'rank', r.rank,
      'discord_user_id', r.discord_user_id, 'player_name', r.player_name, 'rating', r.rating)
    ORDER BY r.season, r."position"), '[]'::jsonb)
  FROM public.results_archived_rankings r
  WHERE p_competition = 'ranked' AND r.competition_key = 'ranked' AND r.season BETWEEN 1 AND 6;
$$;
