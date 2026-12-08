"use strict";

const NSSR_GUILD_ID = "1550493522451234847";

function discordServers(env) {
  const guildId = env.DISCORD_GUILD_ID;
  if (!/^\d+$/.test(guildId || "") || guildId === NSSR_GUILD_ID) {
    throw new Error("DISCORD_GUILD_ID must identify the original NSS Golf server.");
  }
  const nssGolf = {
    guildId,
    adminRoleId: env.DISCORD_ADMIN_ROLE_ID || "1069007873985740890",
    membersTable: "discord_guild_members",
    ranksTable: "player_settings",
    moderationTable: "player_global_rank_moderation",
    recordsUrl: "https://nssgolf.com/records.html?view=global-ranks",
    hasSuperLeague: true,
  };
  const nssr = {
    guildId: NSSR_GUILD_ID,
    adminRoleId: env.NSSR_DISCORD_ADMIN_ROLE_ID || null,
    membersTable: "nssr_discord_guild_members",
    ranksTable: "nssr_player_ranks",
    moderationTable: "nssr_global_rank_moderation",
    recordsUrl: "https://nssgolf.com/records.html?view=global-ranks&server=nssr",
    hasSuperLeague: false,
  };
  return new Map([nssGolf, nssr].map(server => [server.guildId, server]));
}

module.exports = { NSSR_GUILD_ID, discordServers };
