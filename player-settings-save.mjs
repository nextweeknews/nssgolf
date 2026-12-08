async function updatePlayerSettings(supabase, payload, discordUserId, table){
  return supabase
    .from(table)
    .update(payload)
    .eq("discord_user_id", discordUserId)
    .select("discord_user_id")
    .maybeSingle();
}

export async function savePlayerSettings(supabase, payload, discordUserId, table = "player_settings"){
  const updated = await updatePlayerSettings(supabase, payload, discordUserId, table);
  if(updated.error || updated.data) return { error: updated.error };

  const inserted = await supabase.from(table).insert({ ...payload, discord_user_id: discordUserId });
  if(!inserted.error || inserted.error.code !== "23505") return { error: inserted.error };

  const retried = await updatePlayerSettings(supabase, payload, discordUserId, table);
  return { error: retried.error || (retried.data ? null : inserted.error) };
}
