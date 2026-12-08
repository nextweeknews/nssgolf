const fields = "role_id,category,score,name,discord_user_id,display_name,username,avatar_url,server_avatar_url";

export async function loadNssrPersonalBests(client, discordId) {
  const rows = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    let query = client.from("nssr_qualified_personal_bests").select(fields);
    if (discordId) query = query.eq("discord_user_id", discordId);
    const { data, error } = await query.order("role_id").order("discord_user_id").range(offset, offset + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

// Strongest score first, independent of Discord's role positions or WR wording.
export function groupNssrPersonalBests(rows) {
  return ["18-hole", "9-hole", "Global"].map(title => {
    const roles = new Map();
    for (const row of rows) {
      if (row.category !== title) continue;
      if (!roles.has(row.role_id)) {
        roles.set(row.role_id, { name: row.name, score: row.score, members: [] });
      }
      if (row.discord_user_id) roles.get(row.role_id).members.push(row);
    }
    const sorted = [...roles.values()].sort((a, b) => title === "Global" ? b.score - a.score : a.score - b.score);
    return { title, roles: sorted };
  });
}
