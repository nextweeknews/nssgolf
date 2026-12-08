-- Both records surfaces use this confirmed Discord role-to-score mapping.
CREATE VIEW public.nssr_personal_best_scores WITH (security_invoker = true) AS
SELECT * FROM (VALUES
  ('1577519094826143804', '18-hole', -31),
  ('1579654720631476386', '18-hole', -30),
  ('1572788785215701052', '18-hole', -29),
  ('1568279248861536376', '18-hole', -28),
  ('1565142583158775929', '18-hole', -27),
  ('1568282162480947305', '18-hole', -26),
  ('1568282244349698138', '18-hole', -25),
  ('1575367753521692692', '9-hole',  -17),
  ('1570343209845137478', 'Global',   74),
  ('1562947056983871548', 'Global',   70),
  ('1562946796572119143', 'Global',   66),
  ('1562947796741390426', 'Global',   62)
) AS scores(role_id, category, score);

REVOKE ALL ON public.nssr_personal_best_scores FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.nssr_personal_best_scores TO anon, authenticated;

GRANT SELECT (role_id, name) ON public.nssr_discord_roles TO anon, authenticated;
CREATE POLICY read_current_personal_best_roles ON public.nssr_discord_roles
FOR SELECT TO anon, authenticated USING (
  is_current_role AND role_id IN (SELECT role_id FROM public.nssr_personal_best_scores)
);

GRANT SELECT (role_id, discord_user_id) ON public.nssr_discord_member_roles TO anon, authenticated;
CREATE POLICY read_current_personal_best_holders ON public.nssr_discord_member_roles
FOR SELECT TO anon, authenticated USING (
  role_id IN (SELECT role_id FROM public.nssr_discord_roles)
  AND discord_user_id IN (SELECT discord_user_id FROM public.nssr_discord_guild_members WHERE is_current_member)
);

-- The three roster tables are each constrained to the NSSR guild. Empty roles
-- still appear on the board. Both joins respect the reader's roster policies.
CREATE VIEW public.nssr_qualified_personal_bests WITH (security_invoker = true) AS
SELECT scores.role_id, scores.category, scores.score, roles.name,
       member.discord_user_id, member.display_name, member.username, member.avatar_url, member.server_avatar_url
FROM public.nssr_personal_best_scores scores
JOIN public.nssr_discord_roles roles USING (role_id)
LEFT JOIN public.nssr_discord_member_roles assignment USING (role_id)
LEFT JOIN public.nssr_discord_guild_members member USING (discord_user_id);

REVOKE ALL ON public.nssr_qualified_personal_bests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.nssr_qualified_personal_bests TO anon, authenticated;
