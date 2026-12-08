"use strict";

require("dotenv").config();

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  PermissionFlagsBits,
  SlashCommandBuilder,
  WebhookClient,
  escapeMarkdown,
} = require("discord.js");
const { createClient } = require("@supabase/supabase-js");
const {
  GLOBAL_RANK_FIELD_LABELS,
  GLOBAL_RANKS_NO_CS,
  GLOBAL_RANKS_WITH_CS,
  RANK_OPERATION_CONFIGS,
  applyRankUpdate,
  changedFieldsFromUpdate,
  normalizeDiscordId,
  normalizeRankInput,
  orderRankValuesDescending,
} = require("./global-ranks-core");
const {
  LEADERBOARD_FILENAMES,
  createLeaderboardImageLoader,
  buildMessagePayload: buildSuperLeagueMessagePayload,
  findSuperLeagueDisplayMessageInPages,
  isSuperLeagueDisplayMessage,
  loadSuperLeagueStandings,
} = require("./super-league-standings");

const token = process.env.DISCORD_BOT_TOKEN;
const { discordServers } = require("./discord-servers");
const servers = discordServers(process.env);
const supabaseUrl = process.env.NSSGOLF_SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseServiceRoleKey =
  process.env.NSSGOLF_SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;
const superLeagueStandingsChannelId = normalizeDiscordId(
  process.env.NSSGOLF_SUPER_LEAGUE_CHANNEL_ID || "1556768965894873169"
);
const superLeagueRefreshIntervalMs = 5 * 60 * 1000;
const loadLeaderboardImages = createLeaderboardImageLoader();
let superLeagueDisplayMessageId = null;
let superLeagueDisplayOperation = Promise.resolve();

const missingSetupMessage =
  "Apply the repository Supabase migrations for this project, then rerun the bot.";

const leaderboardMessageAuthorName = "nssgolf.com Global Ranks";
const leaderboardMessageAvatarUrl =
  process.env.NSSGOLF_GLOBAL_RANKS_AVATAR_URL ||
  "https://www.nssgolf.com/logos/golf.png";
const recordsButtonTealColor = 0x2dd4bf;

const rankDisplayConfigs = {
  current_global_rank: {
    commandName: "display_global_ranks",
    title: GLOBAL_RANK_FIELD_LABELS.current_global_rank,
    rankOrder: GLOBAL_RANKS_WITH_CS,
  },
  max_global_rank_no_cs: {
    commandName: "display_global_max_nocs",
    title: GLOBAL_RANK_FIELD_LABELS.max_global_rank_no_cs,
    rankOrder: GLOBAL_RANKS_NO_CS,
  },
  max_global_rank_cs: {
    commandName: "display_global_max_cs",
    title: "Max. Rank (Cloud Saves)",
    rankOrder: GLOBAL_RANKS_WITH_CS,
  },
};

const slashSetCommandOperations = {
  set_rank_nocs: "rank_no_cs",
  set_rank_cs: "rank_cs",
  set_max_nocs: "max_no_cs",
  set_max_cs: "max_cs",
};

const messageCommandOperations = {
  ranknocs: "rank_no_cs",
  rankcs: "rank_cs",
  maxnocs: "max_no_cs",
  maxcs: "max_cs",
};

const signupCreateRoleOptionCount = 5;
const signupManageRoleOptionCount = 4;

if (!token) {
  console.error(
    "Missing DISCORD_BOT_TOKEN. Configure it before starting the bot."
  );
  process.exit(1);
}

if (!supabaseUrl || !supabaseServiceRoleKey) {
  console.error(
    "Missing NSSGOLF_SUPABASE_URL or NSSGOLF_SUPABASE_SERVICE_ROLE_KEY. The global ranks bot writes to Supabase."
  );
  process.exit(1);
}

function decodeJwtPayload(tokenValue) {
  const parts = tokenValue.split(".");
  if (parts.length !== 3) {
    return null;
  }

  try {
    const normalizedPayload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const paddedPayload = normalizedPayload.padEnd(
      normalizedPayload.length + ((4 - (normalizedPayload.length % 4)) % 4),
      "="
    );
    return JSON.parse(Buffer.from(paddedPayload, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function assertSupabaseElevatedKey(keyValue) {
  const trimmedKey = String(keyValue || "").trim();

  if (trimmedKey.startsWith("sb_publishable_")) {
    throw new Error(
      "NSSGOLF_SUPABASE_SERVICE_ROLE_KEY is a publishable key. Use a Supabase secret key (sb_secret_...) or legacy service_role JWT key."
    );
  }

  if (trimmedKey.startsWith("sb_secret_")) {
    return;
  }

  const jwtPayload = decodeJwtPayload(trimmedKey);
  if (!jwtPayload) {
    throw new Error(
      "NSSGOLF_SUPABASE_SERVICE_ROLE_KEY is not a recognized Supabase secret key or legacy service_role JWT key."
    );
  }

  if (jwtPayload.role !== "service_role") {
    throw new Error(
      `NSSGOLF_SUPABASE_SERVICE_ROLE_KEY uses the '${jwtPayload.role || "unknown"}' role. Use the legacy service_role JWT key, not the anon key.`
    );
  }
}

assertSupabaseElevatedKey(supabaseServiceRoleKey);

const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

function isMissingSupabaseTableError(error) {
  return /schema cache|could not find the table|does not exist/i.test(
    error?.message || ""
  );
}

function throwSupabaseError(context, error) {
  if (isMissingSupabaseTableError(error)) {
    throw new Error(`${context}: ${error.message}. ${missingSetupMessage}`);
  }

  throw new Error(`${context}: ${error.message}`);
}

function chunkRows(rows, size = 500) {
  const chunks = [];
  for (let index = 0; index < rows.length; index += size) {
    chunks.push(rows.slice(index, index + size));
  }
  return chunks;
}

function numberedOptionName(baseName, index) {
  return index === 1 ? baseName : `${baseName}_${index}`;
}

function addNumberedRoleOptions(command, baseName, description, count) {
  for (let index = 1; index <= count; index += 1) {
    const optionName = numberedOptionName(baseName, index);
    command.addRoleOption((option) =>
      option
        .setName(optionName)
        .setDescription(index === 1 ? description : `${description} (${index})`)
    );
  }

  return command;
}

function roleIdsFromOptions(options, baseName, count) {
  const roleIds = [];
  for (let index = 1; index <= count; index += 1) {
    const role = options.getRole(numberedOptionName(baseName, index));
    const roleId = normalizeDiscordId(role?.id);
    if (roleId && !roleIds.includes(roleId)) {
      roleIds.push(roleId);
    }
  }

  return roleIds;
}

function firstSharedRoleId(leftRoleIds, rightRoleIds) {
  return (leftRoleIds || []).find((roleId) => (rightRoleIds || []).includes(roleId)) || null;
}

function roleIdsAreEqual(leftRoleIds, rightRoleIds) {
  const left = leftRoleIds || [];
  const right = rightRoleIds || [];
  return left.length === right.length && left.every((roleId, index) => roleId === right[index]);
}

function applyRoleListChanges(existingRoleIds, { addRoleIds = [], removeRoleIds = [], clear = false } = {}) {
  const nextRoleIds = clear ? [] : [...(existingRoleIds || [])];
  for (const roleId of removeRoleIds) {
    const index = nextRoleIds.indexOf(roleId);
    if (index !== -1) {
      nextRoleIds.splice(index, 1);
    }
  }

  for (const roleId of addRoleIds) {
    if (!nextRoleIds.includes(roleId)) {
      nextRoleIds.push(roleId);
    }
  }

  return nextRoleIds;
}

function slashCommands(server) {
  const displayCommands = Object.values(rankDisplayConfigs).map((config) =>
    new SlashCommandBuilder()
      .setName(config.commandName)
      .setDescription(`Create or refresh the ${config.title} display.`)
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  );

  const setCommands = Object.entries(slashSetCommandOperations).map(
    ([commandName, operation]) => {
      const config = RANK_OPERATION_CONFIGS[operation];
      return new SlashCommandBuilder()
        .setName(commandName)
        .setDescription(`Set a player's ${config.currentLabel || config.maxLabel}.`)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addUserOption((option) =>
          option
            .setName("player")
            .setDescription("The Discord player to update.")
            .setRequired(true)
        )
        .addStringOption((option) =>
          option
            .setName("rank")
            .setDescription("Rank value, for example S9, ∞3, inf3, or remove.")
            .setRequired(true)
        );
    }
  );

  const signupCreateCommand = new SlashCommandBuilder()
    .setName("signup_create")
    .setDescription("Create a signup event.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((option) =>
      option
        .setName("event_name")
        .setDescription("The event name.")
        .setRequired(true)
    );
  addNumberedRoleOptions(
    signupCreateCommand,
    "required_role",
    "Optional role required to sign up.",
    signupCreateRoleOptionCount
  );
  addNumberedRoleOptions(
    signupCreateCommand,
    "blocked_role",
    "Optional role not permitted to sign up.",
    signupCreateRoleOptionCount
  );
  signupCreateCommand.addIntegerOption((option) =>
    option
      .setName("deadline")
      .setDescription("Optional signup deadline as a Unix timestamp in seconds.")
      .setMinValue(1)
  );

  const signupManageCommand = new SlashCommandBuilder()
    .setName("signup_manage")
    .setDescription("Update signup event settings.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((option) =>
      option
        .setName("event_name")
        .setDescription("The current event name.")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("new_event_name")
        .setDescription("Optional new event name.")
    );
  addNumberedRoleOptions(
    signupManageCommand,
    "required_role",
    "Add a role required to sign up.",
    signupManageRoleOptionCount
  );
  addNumberedRoleOptions(
    signupManageCommand,
    "blocked_role",
    "Add a role not permitted to sign up.",
    signupManageRoleOptionCount
  );
  addNumberedRoleOptions(
    signupManageCommand,
    "remove_required_role",
    "Remove a role from the required list.",
    signupManageRoleOptionCount
  );
  addNumberedRoleOptions(
    signupManageCommand,
    "remove_blocked_role",
    "Remove a role from the not-permitted list.",
    signupManageRoleOptionCount
  );
  signupManageCommand
    .addBooleanOption((option) =>
      option
        .setName("clear_required_role")
        .setDescription("Remove all required signup roles.")
    )
    .addBooleanOption((option) =>
      option
        .setName("clear_blocked_roles")
        .setDescription("Remove all roles from the not-permitted list.")
    )
    .addIntegerOption((option) =>
      option
        .setName("deadline")
        .setDescription("Optional new signup deadline as a Unix timestamp in seconds.")
        .setMinValue(1)
    )
    .addBooleanOption((option) =>
      option
        .setName("clear_deadline")
        .setDescription("Remove the signup deadline.")
    );

  const signupCommands = [
    signupCreateCommand,
    new SlashCommandBuilder()
      .setName("signup_display")
      .setDescription("Post a signup display for an event.")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addStringOption((option) =>
        option
          .setName("event_name")
          .setDescription("The event name.")
          .setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("signup_add")
      .setDescription("Manually add a user to a signup event.")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addStringOption((option) =>
        option
          .setName("event_name")
          .setDescription("The event name.")
          .setRequired(true)
      )
      .addUserOption((option) =>
        option
          .setName("player")
          .setDescription("The Discord user to add.")
          .setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("signup_remove")
      .setDescription("Manually remove a user from a signup event.")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addStringOption((option) =>
        option
          .setName("event_name")
          .setDescription("The event name.")
          .setRequired(true)
      )
      .addUserOption((option) =>
        option
          .setName("player")
          .setDescription("The Discord user to remove.")
          .setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("signup_delete")
      .setDescription("Delete a signup event and its signups.")
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .addStringOption((option) =>
        option
          .setName("event_name")
          .setDescription("The event name.")
          .setRequired(true)
      ),
    signupManageCommand,
  ];

  const superLeagueCommand = new SlashCommandBuilder()
    .setName("display_super_league")
    .setDescription("Create or refresh the auto-updating Super League standings.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

  const commands = [...displayCommands, ...setCommands, ...signupCommands];
  if (server.hasSuperLeague) commands.push(superLeagueCommand);
  return commands.map((command) => command.toJSON());
}

async function registerSlashCommands(server) {
  await client.application.commands.set(slashCommands(server), server.guildId);
}

function memberIsRankAdmin(server, member) {
  if (!member) {
    return false;
  }

  if (typeof member.permissions?.has === "function" && member.permissions.has(PermissionFlagsBits.Administrator)) {
    return true;
  }

  if (member.permissions) {
    try {
      if ((BigInt(member.permissions) & PermissionFlagsBits.Administrator) !== 0n) {
        return true;
      }
    } catch {}
  }

  if (!server.adminRoleId) {
    return false;
  }

  if (member.roles?.cache?.has(server.adminRoleId)) {
    return true;
  }

  return Array.isArray(member.roles) && member.roles.includes(server.adminRoleId);
}

function displayNameForMemberRow(member) {
  return (
    String(member?.display_name || "").trim() ||
    String(member?.username || "").trim() ||
    normalizeDiscordId(member?.discord_user_id) ||
    "Player"
  );
}

function escapedDisplayName(name) {
  return escapeMarkdown(String(name || "Player").trim(), {
    codeBlock: true,
    inlineCode: true,
    bold: true,
    italic: true,
    underline: true,
    strikethrough: true,
    spoiler: true,
    codeBlockContent: true,
    inlineCodeContent: true,
  });
}

function normalizeEventName(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ");
  if (!name) {
    throw new Error("Include an event name.");
  }

  if (name.length > 100) {
    throw new Error("Event names must be 100 characters or fewer.");
  }

  return name;
}

function eventNameKey(value) {
  return normalizeEventName(value).toLowerCase();
}

function deadlineAtFromUnix(unixTimestamp) {
  if (unixTimestamp == null) {
    return null;
  }

  if (!Number.isSafeInteger(unixTimestamp) || unixTimestamp <= 0) {
    throw new Error("Deadline must be a positive Unix timestamp in seconds.");
  }

  if (unixTimestamp > 9999999999) {
    throw new Error("Deadline should be a Unix timestamp in seconds, not milliseconds.");
  }

  const deadline = new Date(unixTimestamp * 1000);
  if (Number.isNaN(deadline.getTime())) {
    throw new Error("Deadline must be a valid Unix timestamp in seconds.");
  }

  if (deadline.getTime() <= Date.now()) {
    throw new Error("Deadline must be in the future.");
  }

  return deadline.toISOString();
}

function unixTimestampFromIso(value) {
  if (!value) {
    return null;
  }

  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : Math.floor(time / 1000);
}

function signupDeadlineHasPassed(event) {
  const unixTimestamp = unixTimestampFromIso(event?.deadline_at);
  return unixTimestamp != null && unixTimestamp <= Math.floor(Date.now() / 1000);
}

function formatSignupDeadlineLine(event) {
  const unixTimestamp = unixTimestampFromIso(event?.deadline_at);
  if (unixTimestamp == null) {
    return null;
  }

  return signupDeadlineHasPassed(event)
    ? `Closed <t:${unixTimestamp}:F>`
    : `Closes <t:${unixTimestamp}:F>`;
}

function memberHasRole(member, roleId) {
  const cleanRoleId = normalizeDiscordId(roleId);
  if (!cleanRoleId) {
    return true;
  }

  if (member?.roles?.cache?.has(cleanRoleId)) {
    return true;
  }

  return Array.isArray(member?.roles) && member.roles.includes(cleanRoleId);
}

function memberBlockedRoleIds(member, roleIds) {
  return (roleIds || []).filter((roleId) => memberHasRole(member, roleId));
}

function formatRoleList(roleIds) {
  const cleanRoleIds = (roleIds || []).map(normalizeDiscordId).filter(Boolean);
  return cleanRoleIds.length
    ? cleanRoleIds.map((roleId) => `<@&${roleId}>`).join(", ")
    : "none";
}

async function upsertDiscordMember(server, guildMember) {
  if (guildMember?.guild?.id !== server.guildId || !guildMember?.user?.id) {
    throw new Error("Member does not belong to the selected Discord server.");
  }

  const row = {
    guild_id: guildMember.guild.id,
    discord_user_id: guildMember.user.id,
    username: guildMember.user.username,
    global_name: guildMember.user.globalName,
    discriminator: guildMember.user.discriminator,
    is_bot: guildMember.user.bot,
    display_name: guildMember.displayName || guildMember.user.username,
    nickname: guildMember.nickname,
    avatar_url: guildMember.user.displayAvatarURL({ size: 256, extension: "png" }),
    server_avatar_url: guildMember.displayAvatarURL({ size: 256, extension: "png" }),
    joined_at: guildMember.joinedAt ? guildMember.joinedAt.toISOString() : null,
    is_current_member: true,
    last_scanned_at: new Date().toISOString(),
  };

  const { error } = await supabase
    .from(server.membersTable)
    .upsert(row, { onConflict: "guild_id,discord_user_id" });

  if (error) {
    throwSupabaseError("Discord member upsert failed", error);
  }
}

async function fetchGuildMember(server, discordUserId) {
  const guild = await client.guilds.fetch(server.guildId);
  return guild.members.fetch(discordUserId);
}

async function loadSignupEventByName(server, name) {
  const { data, error } = await supabase
    .from("events")
    .select("id,guild_id,name,required_role_id,deadline_at,created_by_discord_user_id,created_at,updated_at")
    .eq("guild_id", server.guildId)
    .eq("name_key", eventNameKey(name))
    .maybeSingle();

  if (error) {
    throwSupabaseError("Signup event lookup failed", error);
  }

  return data || null;
}

async function loadSignupEventById(server, eventId) {
  const { data, error } = await supabase
    .from("events")
    .select("id,guild_id,name,required_role_id,deadline_at,created_by_discord_user_id,created_at,updated_at")
    .eq("guild_id", server.guildId)
    .eq("id", eventId)
    .maybeSingle();

  if (error) {
    throwSupabaseError("Signup event lookup failed", error);
  }

  return data || null;
}

async function createSignupEvent(server, { name, requiredRoleIds = [], deadlineAt, createdByDiscordUserId }) {
  const { data, error } = await supabase
    .from("events")
    .insert({
      guild_id: server.guildId,
      name,
      required_role_id: requiredRoleIds[0] || null,
      deadline_at: deadlineAt,
      created_by_discord_user_id: createdByDiscordUserId,
    })
    .select("id,guild_id,name,required_role_id,deadline_at,created_by_discord_user_id,created_at,updated_at")
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new Error(`A signup event named "${name}" already exists.`);
    }

    throwSupabaseError("Signup event creation failed", error);
  }

  return data;
}

async function loadRequiredRoleIds(eventId) {
  const { data, error } = await supabase
    .from("event_required_roles")
    .select("role_id")
    .eq("event_id", eventId)
    .order("created_at", { ascending: true });

  if (error) {
    throwSupabaseError("Required signup roles lookup failed", error);
  }

  return (data || []).map((row) => normalizeDiscordId(row.role_id)).filter(Boolean);
}

async function addRequiredRole(server, event, roleId) {
  const cleanRoleId = normalizeDiscordId(roleId);
  if (!cleanRoleId) {
    throw new Error("Choose a valid required role.");
  }

  const { error } = await supabase
    .from("event_required_roles")
    .upsert(
      {
        event_id: event.id,
        guild_id: server.guildId,
        role_id: cleanRoleId,
      },
      { onConflict: "event_id,role_id" }
    );

  if (error) {
    throwSupabaseError("Required signup role save failed", error);
  }
}

async function clearRequiredRoles(event) {
  const { error } = await supabase
    .from("event_required_roles")
    .delete()
    .eq("event_id", event.id);

  if (error) {
    throwSupabaseError("Required signup roles clear failed", error);
  }
}

async function replaceRequiredRoles(server, event, roleIds) {
  await clearRequiredRoles(event);
  for (const roleId of roleIds) {
    await addRequiredRole(server, event, roleId);
  }
}

async function loadBlockedRoleIds(eventId) {
  const { data, error } = await supabase
    .from("event_blocked_roles")
    .select("role_id")
    .eq("event_id", eventId)
    .order("created_at", { ascending: true });

  if (error) {
    throwSupabaseError("Blocked signup roles lookup failed", error);
  }

  return (data || []).map((row) => normalizeDiscordId(row.role_id)).filter(Boolean);
}

async function addBlockedRole(server, event, roleId) {
  const cleanRoleId = normalizeDiscordId(roleId);
  if (!cleanRoleId) {
    throw new Error("Choose a valid blocked role.");
  }

  const { error } = await supabase
    .from("event_blocked_roles")
    .upsert(
      {
        event_id: event.id,
        guild_id: server.guildId,
        role_id: cleanRoleId,
      },
      { onConflict: "event_id,role_id" }
    );

  if (error) {
    throwSupabaseError("Blocked signup role save failed", error);
  }
}

async function removeBlockedRole(event, roleId) {
  const cleanRoleId = normalizeDiscordId(roleId);
  if (!cleanRoleId) {
    throw new Error("Choose a valid blocked role to remove.");
  }

  const { error } = await supabase
    .from("event_blocked_roles")
    .delete()
    .eq("event_id", event.id)
    .eq("role_id", cleanRoleId);

  if (error) {
    throwSupabaseError("Blocked signup role removal failed", error);
  }
}

async function clearBlockedRoles(event) {
  const { error } = await supabase
    .from("event_blocked_roles")
    .delete()
    .eq("event_id", event.id);

  if (error) {
    throwSupabaseError("Blocked signup roles clear failed", error);
  }
}

async function replaceBlockedRoles(server, event, roleIds) {
  await clearBlockedRoles(event);
  for (const roleId of roleIds) {
    await addBlockedRole(server, event, roleId);
  }
}

async function updateSignupEvent(server, event, updates) {
  const { data, error } = await supabase
    .from("events")
    .update(updates)
    .eq("guild_id", server.guildId)
    .eq("id", event.id)
    .select("id,guild_id,name,required_role_id,deadline_at,created_by_discord_user_id,created_at,updated_at")
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new Error(`A signup event named "${updates.name}" already exists.`);
    }

    throwSupabaseError("Signup event update failed", error);
  }

  return data;
}

async function deleteSignupEvent(server, event) {
  const { error } = await supabase
    .from("events")
    .delete()
    .eq("guild_id", server.guildId)
    .eq("id", event.id);

  if (error) {
    throwSupabaseError("Signup event deletion failed", error);
  }
}

async function loadSignupRows(eventId) {
  const { data, error } = await supabase
    .from("event_signups")
    .select("event_id,event_name,discord_user_id,username,display_name,signed_up_at")
    .eq("event_id", eventId)
    .order("signed_up_at", { ascending: true });

  if (error) {
    throwSupabaseError("Signup rows lookup failed", error);
  }

  return data || [];
}

async function loadSignupRow(eventId, discordUserId) {
  const { data, error } = await supabase
    .from("event_signups")
    .select("event_id,discord_user_id")
    .eq("event_id", eventId)
    .eq("discord_user_id", discordUserId)
    .maybeSingle();

  if (error) {
    throwSupabaseError("Signup row lookup failed", error);
  }

  return data || null;
}

async function insertSignupRow(server, event, guildMember) {
  const { error } = await supabase
    .from("event_signups")
    .insert({
      event_id: event.id,
      event_name: event.name,
      guild_id: server.guildId,
      discord_user_id: guildMember.user.id,
      username: guildMember.user.username,
      display_name: guildMember.displayName || guildMember.user.username,
    });

  if (error) {
    if (error.code === "23505") {
      throw new Error("You're already signed up for this event.");
    }

    throwSupabaseError("Signup creation failed", error);
  }
}

async function deleteSignupRow(eventId, discordUserId) {
  const { data, error } = await supabase
    .from("event_signups")
    .delete()
    .eq("event_id", eventId)
    .eq("discord_user_id", discordUserId)
    .select("event_id,discord_user_id");

  if (error) {
    throwSupabaseError("Signup removal failed", error);
  }

  return (data || []).length > 0;
}

async function loadSettingsByDiscordId(server, discordUserId) {
  const { data, error } = await supabase
    .from(server.ranksTable)
    .select("discord_user_id,current_global_rank,max_global_rank_no_cs,max_global_rank_cs")
    .eq("discord_user_id", discordUserId)
    .maybeSingle();

  if (error) {
    throwSupabaseError("Player settings lookup failed", error);
  }

  return data || null;
}

async function loadProfileUserIdByDiscordId(discordUserId) {
  const { data, error } = await supabase
    .from("profiles")
    .select("user_id,discord_user_id")
    .eq("discord_user_id", discordUserId)
    .maybeSingle();

  if (error) {
    throwSupabaseError("Profile lookup failed", error);
  }

  return data?.user_id || "";
}

async function ensureSettingsRow(server, discordUserId) {
  const existingSettings = await loadSettingsByDiscordId(server, discordUserId);
  if (existingSettings) {
    return existingSettings;
  }

  const identity = { discord_user_id: discordUserId };
  if (server.ranksTable === "player_settings") {
    identity.user_id = (await loadProfileUserIdByDiscordId(discordUserId)) || null;
  }
  const { data, error } = await supabase
    .from(server.ranksTable)
    .insert(identity)
    .select("discord_user_id,current_global_rank,max_global_rank_no_cs,max_global_rank_cs")
    .single();

  if (error) {
    if (error.code === "23505") {
      return loadSettingsByDiscordId(server, discordUserId);
    }

    throwSupabaseError("Player settings creation failed", error);
  }

  return data;
}

async function saveSettings(server, discordUserId, settings) {
  const payload = {
    current_global_rank: settings.current_global_rank,
    max_global_rank_no_cs: settings.max_global_rank_no_cs,
    max_global_rank_cs: settings.max_global_rank_cs,
  };

  const { data, error } = await supabase
    .from(server.ranksTable)
    .update(payload)
    .eq("discord_user_id", discordUserId)
    .select("discord_user_id,current_global_rank,max_global_rank_no_cs,max_global_rank_cs")
    .single();

  if (error) {
    throwSupabaseError("Player settings update failed", error);
  }

  return data;
}

function formatUpdateMessage(discordUserId, updateResult) {
  const changes = updateResult?.changes || [];
  if (!changes.length) {
    return `<@${discordUserId}> No global rank changes were needed.`;
  }

  const changeText = changes
    .map((change) =>
      change.removed
        ? `${change.label} removed`
        : `${change.label} updated to **${change.rank}**`
    )
    .join("; ");

  return `<@${discordUserId}> ${changeText}`;
}

function formatMessageCommandUpdate(discordUserId, operation, updateResult) {
  const settings = updateResult?.settings || {};
  const config = {
    rank_no_cs: {
      label: "Global rank (no CS)",
      field: "current_global_rank",
    },
    rank_cs: {
      label: "Global rank (CS)",
      field: "current_global_rank",
    },
    max_no_cs: {
      label: "Global max rank (no CS)",
      field: "max_global_rank_no_cs",
    },
    max_cs: {
      label: "Global max rank (CS)",
      field: "max_global_rank_cs",
    },
  }[operation];

  const rank = settings[config?.field] || updateResult?.changes?.[0]?.rank || "";
  const removed = updateResult?.changes?.some(
    (change) => change.field === config?.field && change.removed
  );

  if (config && removed) {
    return `<@${discordUserId}> removed ${config.label}`;
  }

  if (!config || !rank) {
    return formatUpdateMessage(discordUserId, updateResult);
  }

  return `<@${discordUserId}> updated ${config.label} to **${rank}**`;
}

function parseMessageCommand(content) {
  const match = String(content || "").match(/^!(ranknocs|rankcs|maxnocs|maxcs)(?:\s+([\s\S]+))?$/i);
  if (!match) {
    return null;
  }

  return {
    command: match[1].toLowerCase(),
    rankText: String(match[2] || "").trim(),
  };
}

async function rankForOperation(existingSettings, operation, rankText) {
  if (rankText) {
    return rankText;
  }

  if (operation === "max_no_cs" || operation === "max_cs") {
    const currentRank = normalizeRankInput(existingSettings?.current_global_rank);
    if (currentRank) {
      return currentRank;
    }
  }

  throw new Error(
    "Include a rank value, like S9 or inf3, or type remove. For max commands, you can also set your current rank first."
  );
}

async function applyPlayerRankOperation(server, discordUserId, operation, rankText) {
  const settings = await ensureSettingsRow(server, discordUserId);
  const rankValue = await rankForOperation(settings, operation, rankText);
  const updateResult = applyRankUpdate(settings, operation, rankValue);
  await saveSettings(server, discordUserId, updateResult.settings);
  return updateResult;
}

async function loadHiddenRankDiscordIds(server, rankKey) {
  const { data, error } = await supabase
    .from(server.moderationTable)
    .select("discord_user_id")
    .eq("rank_key", rankKey);

  if (error) {
    throwSupabaseError("Global rank moderation lookup failed", error);
  }

  return new Set(
    (data || [])
      .map((row) => normalizeDiscordId(row.discord_user_id))
      .filter(Boolean)
  );
}

async function loadRankRows(server, rankKey, rankOrder) {
  const [hiddenDiscordIds, settingsResponse] = await Promise.all([
    loadHiddenRankDiscordIds(server, rankKey),
    supabase
      .from(server.ranksTable)
      .select(`discord_user_id,${rankKey}`)
      .not(rankKey, "is", null),
  ]);

  const { data: settingsRows, error: settingsError } = settingsResponse;
  if (settingsError) {
    throwSupabaseError("Global rank settings lookup failed", settingsError);
  }

  const cleanSettingsRows = (settingsRows || [])
    .map((row) => ({
      discord_user_id: normalizeDiscordId(row.discord_user_id),
      rank: normalizeRankInput(row[rankKey], rankOrder),
    }))
    .filter((row) => row.discord_user_id && row.rank && !hiddenDiscordIds.has(row.discord_user_id));

  const memberIds = [...new Set(cleanSettingsRows.map((row) => row.discord_user_id))];
  const memberRows = [];

  for (const idChunk of chunkRows(memberIds)) {
    if (!idChunk.length) {
      continue;
    }

    const { data, error } = await supabase
      .from(server.membersTable)
      .select("discord_user_id,username,display_name,is_current_member")
      .eq("guild_id", server.guildId)
      .in("discord_user_id", idChunk);

    if (error) {
      throwSupabaseError("Discord members lookup failed", error);
    }

    memberRows.push(...(data || []));
  }

  const membersById = new Map(
    memberRows
      .filter((member) => member.is_current_member !== false)
      .map((member) => [normalizeDiscordId(member.discord_user_id), member])
  );

  return cleanSettingsRows
    .map((row) => ({
      ...row,
      member: membersById.get(row.discord_user_id),
    }))
    .filter((row) => row.member);
}

function chunkRankSections(sections, maxLength = 3800) {
  const chunks = [];
  let currentChunk = "";

  for (const section of sections) {
    const nextChunk = currentChunk ? `${currentChunk}\n${section}` : section;
    if (nextChunk.length <= maxLength) {
      currentChunk = nextChunk;
      continue;
    }

    if (currentChunk) {
      chunks.push(currentChunk);
    }

    currentChunk = section.length > maxLength ? `${section.slice(0, maxLength - 3)}...` : section;
  }

  if (currentChunk) {
    chunks.push(currentChunk);
  }

  return chunks.length ? chunks : ["_No players listed yet._"];
}

function appendGlobalRanksLink(server, description) {
  return `${description}\n\n[View all Global Rank data at nssgolf.com](${server.recordsUrl})`;
}

async function buildRankEmbeds(server, rankKey) {
  const config = rankDisplayConfigs[rankKey];
  if (!config) {
    throw new Error(`Unknown rank display key: ${rankKey}`);
  }

  const rows = await loadRankRows(server, rankKey, config.rankOrder);
  const rankValues = orderRankValuesDescending(
    rows.map((row) => row.rank),
    config.rankOrder
  );
  const sections = rankValues.map((rank) => {
    const names = rows
      .filter((row) => row.rank === rank)
      .map((row) => escapedDisplayName(displayNameForMemberRow(row.member)))
      .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: "base" }));

    return `**${rank}**\n${names.join("\n")}`;
  });

  const descriptionChunks = chunkRankSections(sections);
  return descriptionChunks.slice(0, 10).map((description, index) => {
    const title =
      descriptionChunks.length > 1
        ? `${config.title} (${index + 1}/${Math.min(descriptionChunks.length, 10)})`
        : config.title;

    return new EmbedBuilder()
      .setTitle(title)
      .setColor(recordsButtonTealColor)
      .setDescription(appendGlobalRanksLink(server, description))
      .setFooter({ text: GLOBAL_RANK_FIELD_LABELS[rankKey] })
      .setTimestamp(new Date());
  });
}

async function loadDisplayRow(server, channelId, rankKey) {
  const { data, error } = await supabase
    .from("discord_global_rank_display_messages")
    .select("guild_id,channel_id,rank_key,webhook_id,webhook_token,message_id")
    .eq("guild_id", server.guildId)
    .eq("channel_id", channelId)
    .eq("rank_key", rankKey)
    .maybeSingle();

  if (error) {
    throwSupabaseError("Global rank display lookup failed", error);
  }

  return data || null;
}

async function saveDisplayRow(row) {
  const { error } = await supabase
    .from("discord_global_rank_display_messages")
    .upsert(row, { onConflict: "guild_id,channel_id,rank_key" });

  if (error) {
    throwSupabaseError("Global rank display save failed", error);
  }
}

async function deleteDisplayRow(row) {
  const { error } = await supabase
    .from("discord_global_rank_display_messages")
    .delete()
    .eq("guild_id", row.guild_id)
    .eq("channel_id", row.channel_id)
    .eq("rank_key", row.rank_key);

  if (error) {
    throwSupabaseError("Global rank display cleanup failed", error);
  }
}

function webhookClientForRow(row) {
  return new WebhookClient({
    id: row.webhook_id,
    token: row.webhook_token,
  });
}

const displayPermissionChecks = [
  ["View Channel", PermissionFlagsBits.ViewChannel],
  ["Send Messages", PermissionFlagsBits.SendMessages],
  ["Embed Links", PermissionFlagsBits.EmbedLinks],
  ["Manage Webhooks", PermissionFlagsBits.ManageWebhooks],
];

const signupDisplayPermissionChecks = [
  ["View Channel", PermissionFlagsBits.ViewChannel],
  ["Send Messages", PermissionFlagsBits.SendMessages],
  ["Embed Links", PermissionFlagsBits.EmbedLinks],
  ["Read Message History", PermissionFlagsBits.ReadMessageHistory],
];

function missingDisplayPermissions(channel) {
  const permissions = channel?.permissionsFor?.(client.user);
  if (!permissions) {
    return ["View Channel", "Send Messages", "Embed Links", "Manage Webhooks"];
  }

  return displayPermissionChecks
    .filter(([, permission]) => !permissions.has(permission))
    .map(([label]) => label);
}

function assertDisplayPermissions(channel) {
  const missingPermissions = missingDisplayPermissions(channel);
  if (!missingPermissions.length) {
    return;
  }

  throw new Error(
    `I need these channel permissions to create the public leaderboard webhook message: ${missingPermissions.join(", ")}.`
  );
}

function missingSignupDisplayPermissions(channel) {
  const permissions = channel?.permissionsFor?.(client.user);
  if (!permissions) {
    return signupDisplayPermissionChecks.map(([label]) => label);
  }

  return signupDisplayPermissionChecks
    .filter(([, permission]) => !permissions.has(permission))
    .map(([label]) => label);
}

function assertSignupDisplayPermissions(channel) {
  const missingPermissions = missingSignupDisplayPermissions(channel);
  if (!missingPermissions.length) {
    return;
  }

  throw new Error(
    `I need these channel permissions to create the signup display message: ${missingPermissions.join(", ")}.`
  );
}

async function editDisplayRow(row, embeds) {
  const webhookClient = webhookClientForRow(row);
  await webhookClient.editMessage(row.message_id, {
    embeds,
    allowedMentions: { parse: [] },
  });
}

async function deleteDisplayMessage(row) {
  const webhookClient = webhookClientForRow(row);
  await webhookClient.deleteMessage(row.message_id);
}

async function ensureWebhook(channel) {
  if (!channel || typeof channel.createWebhook !== "function") {
    throw new Error("Use this command in a server text channel where the bot can manage webhooks.");
  }

  assertDisplayPermissions(channel);

  const webhookName = leaderboardMessageAuthorName;
  const webhooks = await channel.fetchWebhooks();
  const existingWebhook = webhooks.find(
    (webhook) =>
      webhook.owner?.id === client.user.id &&
      webhook.name === webhookName &&
      webhook.token
  );

  if (existingWebhook) {
    return existingWebhook;
  }

  return channel.createWebhook({
    name: webhookName,
    avatar: leaderboardMessageAvatarUrl,
    reason: "Create NSS Golf global rank display messages.",
  });
}

async function createOrUpdateDisplay(server, channel, rankKey, createdByDiscordUserId) {
  const embeds = await buildRankEmbeds(server, rankKey);
  const existingRow = await loadDisplayRow(server, channel.id, rankKey);

  if (existingRow) {
    try {
      await deleteDisplayMessage(existingRow);
    } catch (error) {
      console.warn(
        `Unable to delete existing ${rankKey} display ${existingRow.message_id}; creating a replacement.`,
        error
      );
    }

    await deleteDisplayRow(existingRow);
  }

  const webhook = await ensureWebhook(channel);
  if (!webhook?.id || !webhook?.token) {
    throw new Error("Unable to create a usable webhook for this channel.");
  }

  const message = await webhook.send({
    username: leaderboardMessageAuthorName,
    avatarURL: leaderboardMessageAvatarUrl,
    embeds,
    allowedMentions: { parse: [] },
    wait: true,
  });

  await saveDisplayRow({
    guild_id: server.guildId,
    channel_id: channel.id,
    rank_key: rankKey,
    webhook_id: webhook.id,
    webhook_token: webhook.token,
    message_id: message.id,
    created_by_discord_user_id: createdByDiscordUserId,
  });

  return { action: existingRow ? "recreated" : "created", messageId: message.id };
}

async function loadDisplayRowsForFields(server, rankKeys) {
  const cleanRankKeys = [...new Set(rankKeys.filter((rankKey) => rankDisplayConfigs[rankKey]))];
  if (!cleanRankKeys.length) {
    return [];
  }

  const { data, error } = await supabase
    .from("discord_global_rank_display_messages")
    .select("guild_id,channel_id,rank_key,webhook_id,webhook_token,message_id")
    .eq("guild_id", server.guildId)
    .in("rank_key", cleanRankKeys);

  if (error) {
    throwSupabaseError("Global rank display lookup failed", error);
  }

  return data || [];
}

async function refreshDisplaysForFields(server, rankKeys) {
  const rows = await loadDisplayRowsForFields(server, rankKeys);

  for (const row of rows) {
    try {
      const embeds = await buildRankEmbeds(server, row.rank_key);
      await editDisplayRow(row, embeds);
    } catch (error) {
      console.warn(`Unable to refresh rank display ${row.message_id}.`, error);
    }
  }
}

const displayRefreshTimers = new Map();

function scheduleDisplayRefreshForField(server, rankKey) {
  const timerKey = `${server.guildId}:${rankKey}`;
  if (!rankDisplayConfigs[rankKey] || displayRefreshTimers.has(timerKey)) {
    return;
  }

  const timer = setTimeout(() => {
    displayRefreshTimers.delete(timerKey);
    void refreshDisplaysForFields(server, [rankKey]).catch((error) => {
      console.warn(`Unable to refresh ${rankKey} display after moderation change.`, error);
    });
  }, 300);

  displayRefreshTimers.set(timerKey, timer);
}

function rankKeyFromModerationPayload(payload) {
  return payload?.new?.rank_key || payload?.old?.rank_key || "";
}

function subscribeGlobalRankModerationChanges(server) {
  return supabase
    .channel(`rank-moderation-${server.guildId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: server.moderationTable,
      },
      (payload) => {
        const rankKey = rankKeyFromModerationPayload(payload);
        if (!rankKey) {
          return;
        }

        scheduleDisplayRefreshForField(server, rankKey);
      }
    )
    .subscribe((status, error) => {
      if (error) {
        console.warn("Global rank moderation realtime subscription error.", error);
        return;
      }

      console.log(`Global rank moderation realtime subscription status: ${status}`);
    });
}

function signupEventIdFromPayload(payload) {
  return payload?.new?.event_id || payload?.old?.event_id || "";
}

function subscribeSignupChanges(server) {
  return supabase
    .channel(`event-signups-${server.guildId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "event_signups",
      },
      (payload) => {
        const changedGuild = payload.new?.guild_id || payload.old?.guild_id;
        if (changedGuild && changedGuild !== server.guildId) return;
        const eventId = signupEventIdFromPayload(payload);
        if (!eventId) {
          return;
        }

        scheduleSignupDisplayRefresh(server, eventId);
      }
    )
    .subscribe((status, error) => {
      if (error) {
        console.warn("Signup realtime subscription error.", error);
        return;
      }

      console.log(`Signup realtime subscription status: ${status}`);
    });
}

function buildSignupEmbed(event, signupRows) {
  const lines = [`**Sign-ups for ${escapedDisplayName(event.name)}:**`];
  const deadlineLine = formatSignupDeadlineLine(event);
  if (deadlineLine) {
    lines.push(deadlineLine);
  }

  const signupLines = (signupRows || []).map((row) =>
    escapedDisplayName(row.display_name || row.username || row.discord_user_id)
  );

  if (signupLines.length) {
    lines.push(signupLines.join("\n"));
  }

  return new EmbedBuilder().setDescription(lines.join("\n"));
}

function signupActionRows(event) {
  const disabled = signupDeadlineHasPassed(event);
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`signup:join:${event.id}`)
        .setLabel("Sign up")
        .setStyle(ButtonStyle.Success)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`signup:leave:${event.id}`)
        .setLabel("Remove me")
        .setStyle(ButtonStyle.Danger)
        .setDisabled(disabled)
    ),
  ];
}

async function signupMessagePayload(event) {
  const signupRows = await loadSignupRows(event.id);
  return {
    embeds: [buildSignupEmbed(event, signupRows)],
    components: signupActionRows(event),
    allowedMentions: { parse: [] },
  };
}

async function loadSignupDisplayRow(server, channelId, eventId) {
  const { data, error } = await supabase
    .from("event_signup_display_messages")
    .select("event_id,guild_id,channel_id,message_id,created_by_discord_user_id")
    .eq("guild_id", server.guildId)
    .eq("channel_id", channelId)
    .eq("event_id", eventId)
    .maybeSingle();

  if (error) {
    throwSupabaseError("Signup display lookup failed", error);
  }

  return data || null;
}

async function loadSignupDisplayRows(server, eventId) {
  const { data, error } = await supabase
    .from("event_signup_display_messages")
    .select("event_id,guild_id,channel_id,message_id,created_by_discord_user_id")
    .eq("guild_id", server.guildId)
    .eq("event_id", eventId);

  if (error) {
    throwSupabaseError("Signup display lookup failed", error);
  }

  return data || [];
}

async function saveSignupDisplayRow(row) {
  const { error } = await supabase
    .from("event_signup_display_messages")
    .upsert(row, { onConflict: "event_id,channel_id" });

  if (error) {
    throwSupabaseError("Signup display save failed", error);
  }
}

async function deleteSignupDisplayRow(row) {
  const { error } = await supabase
    .from("event_signup_display_messages")
    .delete()
    .eq("event_id", row.event_id)
    .eq("channel_id", row.channel_id);

  if (error) {
    throwSupabaseError("Signup display cleanup failed", error);
  }
}

async function fetchSignupDisplayMessage(server, row) {
  const channel = await client.channels.fetch(row.channel_id);
  if (!channel || channel.guildId !== server.guildId || typeof channel.messages?.fetch !== "function") {
    throw new Error("Signup display channel is no longer a readable text channel.");
  }

  return channel.messages.fetch(row.message_id);
}

async function deleteSignupDisplayMessage(server, row) {
  const message = await fetchSignupDisplayMessage(server, row);
  await message.delete();
}

async function editSignupDisplayRow(server, row, event) {
  const message = await fetchSignupDisplayMessage(server, row);
  await message.edit(await signupMessagePayload(event));
}

async function createOrUpdateSignupDisplay(server, channel, event, createdByDiscordUserId, initialMessage) {
  if (!channel || typeof channel.send !== "function") {
    throw new Error("Use this command in a server text channel where the bot can send messages.");
  }

  assertSignupDisplayPermissions(channel);
  const existingRow = await loadSignupDisplayRow(server, channel.id, event.id);

  if (existingRow) {
    try {
      await deleteSignupDisplayMessage(server, existingRow);
    } catch (error) {
      console.warn(
        `Unable to delete existing signup display ${existingRow.message_id}; creating a replacement.`,
        error
      );
    }

    await deleteSignupDisplayRow(existingRow);
  }

  const message = initialMessage || (await channel.send(await signupMessagePayload(event)));
  await saveSignupDisplayRow({
    event_id: event.id,
    guild_id: server.guildId,
    channel_id: channel.id,
    message_id: message.id,
    created_by_discord_user_id: createdByDiscordUserId,
  });

  return { action: existingRow ? "recreated" : "created", messageId: message.id };
}

async function refreshSignupDisplaysForEvent(server, eventId) {
  const event = await loadSignupEventById(server, eventId);
  if (!event) {
    return;
  }

  const rows = await loadSignupDisplayRows(server, event.id);
  for (const row of rows) {
    try {
      await editSignupDisplayRow(server, row, event);
    } catch (error) {
      console.warn(`Unable to refresh signup display ${row.message_id}.`, error);
    }
  }
}

async function deleteSignupDisplaysForEvent(server, eventId) {
  const rows = await loadSignupDisplayRows(server, eventId);
  for (const row of rows) {
    try {
      await deleteSignupDisplayMessage(server, row);
    } catch (error) {
      console.warn(`Unable to delete signup display ${row.message_id}.`, error);
    }

    await deleteSignupDisplayRow(row);
  }
}

const signupDisplayRefreshTimers = new Map();

function scheduleSignupDisplayRefresh(server, eventId) {
  const timerKey = `${server.guildId}:${eventId}`;
  if (!eventId || signupDisplayRefreshTimers.has(timerKey)) {
    return;
  }

  const timer = setTimeout(() => {
    signupDisplayRefreshTimers.delete(timerKey);
    void refreshSignupDisplaysForEvent(server, eventId).catch((error) => {
      console.warn(`Unable to refresh signup displays for ${eventId}.`, error);
    });
  }, 300);

  signupDisplayRefreshTimers.set(timerKey, timer);
}

function signupButtonParts(customId) {
  const match = String(customId || "").match(/^signup:(join|leave):([0-9a-f-]{36})$/i);
  if (!match) {
    return null;
  }

  return {
    action: match[1],
    eventId: match[2],
  };
}

async function handleSignupCreateInteraction(server, interaction) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can create signup events.",
      ephemeral: true,
    });
    return;
  }

  const name = normalizeEventName(interaction.options.getString("event_name", true));
  const requiredRoleIds = roleIdsFromOptions(
    interaction.options,
    "required_role",
    signupCreateRoleOptionCount
  );
  const blockedRoleIds = roleIdsFromOptions(
    interaction.options,
    "blocked_role",
    signupCreateRoleOptionCount
  );
  const deadlineAt = deadlineAtFromUnix(interaction.options.getInteger("deadline"));
  if (firstSharedRoleId(requiredRoleIds, blockedRoleIds)) {
    await interaction.reply({
      content: "The same role can't be both required and blocked.",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const event = await createSignupEvent(server, {
    name,
    requiredRoleIds,
    deadlineAt,
    createdByDiscordUserId: interaction.user.id,
  });
  for (const roleId of requiredRoleIds) {
    await addRequiredRole(server, event, roleId);
  }

  for (const roleId of blockedRoleIds) {
    await addBlockedRole(server, event, roleId);
  }

  const details = [
    `Created signup event **${escapedDisplayName(event.name)}**.`,
    requiredRoleIds.length ? `Required roles: ${formatRoleList(requiredRoleIds)}.` : null,
    blockedRoleIds.length ? `Blocked roles: ${formatRoleList(blockedRoleIds)}.` : null,
    event.deadline_at ? `Deadline: <t:${unixTimestampFromIso(event.deadline_at)}:F>.` : null,
  ].filter(Boolean);

  await interaction.editReply({
    content: details.join("\n"),
    allowedMentions: { parse: [] },
  });
}

async function handleSignupDisplayInteraction(server, interaction) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can post signup displays.",
      ephemeral: true,
    });
    return;
  }

  assertSignupDisplayPermissions(interaction.channel);
  await interaction.deferReply();
  const event = await loadSignupEventByName(server, interaction.options.getString("event_name", true));
  if (!event) {
    await interaction.editReply("No signup event with that name exists.");
    return;
  }

  const message = await interaction.editReply(await signupMessagePayload(event));
  await createOrUpdateSignupDisplay(server,
    interaction.channel,
    event,
    interaction.user.id,
    message
  );
}

async function handleSignupAddInteraction(server, interaction) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can manually add signups.",
      ephemeral: true,
    });
    return;
  }

  const targetUser = interaction.options.getUser("player", true);
  if (targetUser.bot) {
    await interaction.reply({
      content: "Signup events can only include player accounts.",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const event = await loadSignupEventByName(server, interaction.options.getString("event_name", true));
  if (!event) {
    await interaction.editReply("No signup event with that name exists.");
    return;
  }

  const targetMember = await fetchGuildMember(server, targetUser.id);
  await upsertDiscordMember(server, targetMember);
  await insertSignupRow(server, event, targetMember);
  await refreshSignupDisplaysForEvent(server, event.id);

  await interaction.editReply({
    content: `Added ${escapedDisplayName(targetMember.displayName || targetUser.username)} to **${escapedDisplayName(event.name)}**.`,
    allowedMentions: { parse: [] },
  });
}

async function handleSignupRemoveInteraction(server, interaction) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can manually remove signups.",
      ephemeral: true,
    });
    return;
  }

  const targetUser = interaction.options.getUser("player", true);
  await interaction.deferReply({ ephemeral: true });
  const event = await loadSignupEventByName(server, interaction.options.getString("event_name", true));
  if (!event) {
    await interaction.editReply("No signup event with that name exists.");
    return;
  }

  const removed = await deleteSignupRow(event.id, targetUser.id);
  if (!removed) {
    await interaction.editReply("That user is not signed up for this event.");
    return;
  }

  await refreshSignupDisplaysForEvent(server, event.id);
  await interaction.editReply({
    content: `Removed ${escapedDisplayName(targetUser.username)} from **${escapedDisplayName(event.name)}**.`,
    allowedMentions: { parse: [] },
  });
}

async function handleSignupDeleteInteraction(server, interaction) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can delete signup events.",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const event = await loadSignupEventByName(server, interaction.options.getString("event_name", true));
  if (!event) {
    await interaction.editReply("No signup event with that name exists.");
    return;
  }

  await deleteSignupDisplaysForEvent(server, event.id);
  await deleteSignupEvent(server, event);
  await interaction.editReply({
    content: `Deleted signup event **${escapedDisplayName(event.name)}** and its signups.`,
    allowedMentions: { parse: [] },
  });
}

async function handleSignupManageInteraction(server, interaction) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can manage signup events.",
      ephemeral: true,
    });
    return;
  }

  const shouldClearRequiredRoles = interaction.options.getBoolean("clear_required_role") === true;
  const shouldClearBlockedRoles = interaction.options.getBoolean("clear_blocked_roles") === true;
  const clearDeadline = interaction.options.getBoolean("clear_deadline") === true;
  const requiredRoleIdsToAdd = roleIdsFromOptions(
    interaction.options,
    "required_role",
    signupManageRoleOptionCount
  );
  const requiredRoleIdsToRemove = roleIdsFromOptions(
    interaction.options,
    "remove_required_role",
    signupManageRoleOptionCount
  );
  const blockedRoleIdsToAdd = roleIdsFromOptions(
    interaction.options,
    "blocked_role",
    signupManageRoleOptionCount
  );
  const blockedRoleIdsToRemove = roleIdsFromOptions(
    interaction.options,
    "remove_blocked_role",
    signupManageRoleOptionCount
  );
  const deadline = interaction.options.getInteger("deadline");
  if (shouldClearRequiredRoles && (requiredRoleIdsToAdd.length || requiredRoleIdsToRemove.length)) {
    await interaction.reply({
      content: "Choose clear_required_role by itself, without required_role or remove_required_role.",
      ephemeral: true,
    });
    return;
  }

  if (clearDeadline && deadline != null) {
    await interaction.reply({
      content: "Choose either deadline or clear_deadline, not both.",
      ephemeral: true,
    });
    return;
  }

  if (shouldClearBlockedRoles && (blockedRoleIdsToAdd.length || blockedRoleIdsToRemove.length)) {
    await interaction.reply({
      content: "Choose clear_blocked_roles by itself, without blocked_role or remove_blocked_role.",
      ephemeral: true,
    });
    return;
  }

  const movedRequiredRoleId = firstSharedRoleId(requiredRoleIdsToAdd, requiredRoleIdsToRemove);
  if (movedRequiredRoleId) {
    await interaction.reply({
      content: `Choose different roles for required_role and remove_required_role. ${formatRoleList([movedRequiredRoleId])} appears in both.`,
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return;
  }

  const movedBlockedRoleId = firstSharedRoleId(blockedRoleIdsToAdd, blockedRoleIdsToRemove);
  if (movedBlockedRoleId) {
    await interaction.reply({
      content: `Choose different roles for blocked_role and remove_blocked_role. ${formatRoleList([movedBlockedRoleId])} appears in both.`,
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const event = await loadSignupEventByName(server, interaction.options.getString("event_name", true));
  if (!event) {
    await interaction.editReply("No signup event with that name exists.");
    return;
  }

  const existingRequiredRoleIds = await loadRequiredRoleIds(event.id);
  const effectiveExistingRequiredRoleIds = existingRequiredRoleIds.length
    ? existingRequiredRoleIds
    : [normalizeDiscordId(event.required_role_id)].filter(Boolean);
  const existingBlockedRoleIds = await loadBlockedRoleIds(event.id);
  const finalRequiredRoleIds = applyRoleListChanges(effectiveExistingRequiredRoleIds, {
    addRoleIds: requiredRoleIdsToAdd,
    removeRoleIds: requiredRoleIdsToRemove,
    clear: shouldClearRequiredRoles,
  });
  const finalBlockedRoleIds = applyRoleListChanges(existingBlockedRoleIds, {
    addRoleIds: blockedRoleIdsToAdd,
    removeRoleIds: blockedRoleIdsToRemove,
    clear: shouldClearBlockedRoles,
  });
  const overlappingRoleId = firstSharedRoleId(finalRequiredRoleIds, finalBlockedRoleIds);
  if (overlappingRoleId) {
    await interaction.editReply({
      content: `The same role can't be both required and blocked: ${formatRoleList([overlappingRoleId])}.`,
      allowedMentions: { parse: [] },
    });
    return;
  }

  const updates = {};
  const newEventName = interaction.options.getString("new_event_name");
  if (newEventName != null) {
    updates.name = normalizeEventName(newEventName);
  }

  const requiredRolesChanged = !roleIdsAreEqual(effectiveExistingRequiredRoleIds, finalRequiredRoleIds);
  if (requiredRolesChanged || finalRequiredRoleIds[0] !== event.required_role_id) {
    updates.required_role_id = finalRequiredRoleIds[0] || null;
  }

  if (deadline != null) {
    updates.deadline_at = deadlineAtFromUnix(deadline);
  } else if (clearDeadline) {
    updates.deadline_at = null;
  }

  const blockedRolesChanged = !roleIdsAreEqual(existingBlockedRoleIds, finalBlockedRoleIds);
  if (!Object.keys(updates).length && !requiredRolesChanged && !blockedRolesChanged) {
    await interaction.editReply("No signup event settings were changed.");
    return;
  }

  const updatedEvent = Object.keys(updates).length
    ? await updateSignupEvent(server, event, updates)
    : event;
  if (requiredRolesChanged) {
    await replaceRequiredRoles(server, updatedEvent, finalRequiredRoleIds);
  }

  if (blockedRolesChanged) {
    await replaceBlockedRoles(server, updatedEvent, finalBlockedRoleIds);
  }

  const details = [
    `Updated signup event **${escapedDisplayName(updatedEvent.name)}**.`,
    `Required roles: ${formatRoleList(finalRequiredRoleIds)}.`,
    `Blocked roles: ${formatRoleList(finalBlockedRoleIds)}.`,
    updatedEvent.deadline_at
      ? `Deadline: <t:${unixTimestampFromIso(updatedEvent.deadline_at)}:F>.`
      : "Deadline: none.",
  ];

  await interaction.editReply({
    content: details.join("\n"),
    allowedMentions: { parse: [] },
  });
  await refreshSignupDisplaysForEvent(server, updatedEvent.id);
}

async function handleSignupButtonInteraction(server, interaction) {
  const button = signupButtonParts(interaction.customId);
  if (!button || interaction.guildId !== server.guildId) {
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const event = await loadSignupEventById(server, button.eventId);
  if (!event) {
    await interaction.editReply("This signup event no longer exists.");
    return;
  }

  if (signupDeadlineHasPassed(event)) {
    await refreshSignupDisplaysForEvent(server, event.id);
    const content =
      button.action === "leave"
        ? "Signups are closed. To remove yourself, contact an Admin."
        : "Signups are closed.";
    await interaction.editReply(content);
    return;
  }

  const guildMember = await fetchGuildMember(server, interaction.user.id);
  await upsertDiscordMember(server, guildMember);

  if (button.action === "join") {
    const blockedRoleIds = await loadBlockedRoleIds(event.id);
    const matchedBlockedRoleIds = memberBlockedRoleIds(guildMember, blockedRoleIds);
    if (matchedBlockedRoleIds.length) {
      await interaction.editReply({
        content: `You can't sign up for this event because you have ${formatRoleList(matchedBlockedRoleIds)}.`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    const requiredRoleIds = await loadRequiredRoleIds(event.id);
    const effectiveRequiredRoleIds = requiredRoleIds.length
      ? requiredRoleIds
      : [normalizeDiscordId(event.required_role_id)].filter(Boolean);
    const missingRequiredRoleIds = effectiveRequiredRoleIds.filter(
      (roleId) => !memberHasRole(guildMember, roleId)
    );
    if (missingRequiredRoleIds.length) {
      await interaction.editReply({
        content: `You need all of these roles to sign up for this event: ${formatRoleList(effectiveRequiredRoleIds)}.`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (await loadSignupRow(event.id, interaction.user.id)) {
      await interaction.editReply("You're already signed up for this event.");
      return;
    }

    await insertSignupRow(server, event, guildMember);
    await refreshSignupDisplaysForEvent(server, event.id);
    await interaction.editReply("You're signed up.");
    return;
  }

  const removed = await deleteSignupRow(event.id, interaction.user.id);
  if (!removed) {
    await interaction.editReply("You're not signed up for this event.");
    return;
  }

  await refreshSignupDisplaysForEvent(server, event.id);
  await interaction.editReply("Removed your signup.");
}

async function handleDisplayInteraction(server, interaction, rankKey) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can use this command.",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const result = await createOrUpdateDisplay(
    server,
    interaction.channel,
    rankKey,
    interaction.user.id
  );

  const config = rankDisplayConfigs[rankKey];
  await interaction.editReply(
    `${config.title} display ${result.action} in this channel.`
  );
}

async function loadCurrentSuperLeagueSeason() {
  const { data, error } = await supabase
    .from("season_configuration")
    .select("super_league_season")
    .eq("id", "current")
    .single();

  if (error) {
    throwSupabaseError("Super League season lookup failed", error);
  }

  const seasonNumber = Number(data?.super_league_season);
  if (!Number.isInteger(seasonNumber) || seasonNumber < 1) {
    throw new Error("Super League season configuration is invalid.");
  }
  return seasonNumber;
}

async function buildSuperLeagueDisplayMessage() {
  const seasonNumber = await loadCurrentSuperLeagueSeason();
  const divisions = await loadSuperLeagueStandings(seasonNumber, { supabase });
  const images = await loadLeaderboardImages(divisions, seasonNumber);
  return {
    ...buildSuperLeagueMessagePayload(seasonNumber),
    files: images.map((attachment, index) => ({
      attachment,
      name: LEADERBOARD_FILENAMES[index],
    })),
  };
}

async function findSuperLeagueDisplayMessage(channel) {
  if (!channel || typeof channel.messages?.fetch !== "function") {
    throw new Error("Super League standings channel is not a readable text channel.");
  }

  if (superLeagueDisplayMessageId) {
    const cachedMessage = await channel.messages.fetch(superLeagueDisplayMessageId).catch(() => null);
    if (isSuperLeagueDisplayMessage(cachedMessage, client.user.id)) {
      return cachedMessage;
    }
    superLeagueDisplayMessageId = null;
  }

  const message = await findSuperLeagueDisplayMessageInPages(
    (before) => channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }),
    client.user.id
  );
  superLeagueDisplayMessageId = message?.id || null;
  return message;
}

function queueSuperLeagueDisplayOperation(operation) {
  const result = superLeagueDisplayOperation.then(operation, operation);
  superLeagueDisplayOperation = result.catch(() => {});
  return result;
}

async function createOrUpdateSuperLeagueDisplay(channel) {
  if (!channel || typeof channel.send !== "function") {
    throw new Error("Super League standings channel is not a writable text channel.");
  }

  const existingMessage = await findSuperLeagueDisplayMessage(channel);
  const payload = await buildSuperLeagueDisplayMessage();
  if (existingMessage) {
    await existingMessage.edit({ ...payload, attachments: [] });
    return { action: "updated", messageId: existingMessage.id };
  }

  const message = await channel.send(payload);
  superLeagueDisplayMessageId = message.id;
  return { action: "created", messageId: message.id };
}

async function refreshSuperLeagueDisplay(server) {
  const channel = await client.channels.fetch(superLeagueStandingsChannelId);
  if (channel?.guildId !== server.guildId) throw new Error("Standings channel belongs to another server.");
  const message = await findSuperLeagueDisplayMessage(channel);
  if (!message) {
    console.warn("Super League auto-refresh skipped because no persistent display message exists.");
    return;
  }

  await message.edit({ ...(await buildSuperLeagueDisplayMessage()), attachments: [] });
  console.log(`Refreshed Super League standings message ${message.id}.`);
}

let superLeagueRefreshPending = false;

function scheduleSuperLeagueRefresh(server) {
  if (superLeagueRefreshPending) {
    return;
  }

  superLeagueRefreshPending = true;
  void queueSuperLeagueDisplayOperation(() => refreshSuperLeagueDisplay(server))
    .catch((error) => console.warn("Unable to refresh the Super League display.", error))
    .finally(() => {
      superLeagueRefreshPending = false;
    });
}

function startSuperLeagueRefresh(server) {
  scheduleSuperLeagueRefresh(server);
  setInterval(() => scheduleSuperLeagueRefresh(server), superLeagueRefreshIntervalMs);
}

async function handleSuperLeagueDisplayInteraction(server, interaction) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can use this command.",
      ephemeral: true,
    });
    return;
  }

  if (interaction.channelId !== superLeagueStandingsChannelId) {
    await interaction.reply({
      content: `Use this command in <#${superLeagueStandingsChannelId}>.`,
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const result = await queueSuperLeagueDisplayOperation(() =>
    createOrUpdateSuperLeagueDisplay(interaction.channel)
  );
  await interaction.editReply(`Super League display ${result.action} and will refresh every five minutes.`);
}

async function handleSetInteraction(server, interaction, operation) {
  if (!memberIsRankAdmin(server, interaction.member)) {
    await interaction.reply({
      content: "Only server admins can use this command.",
      ephemeral: true,
    });
    return;
  }

  const targetUser = interaction.options.getUser("player", true);
  const rankText = interaction.options.getString("rank", true);
  if (targetUser.bot) {
    await interaction.reply({
      content: "Global ranks can only be set for player accounts.",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply();
  const targetMember = await fetchGuildMember(server, targetUser.id);
  await upsertDiscordMember(server, targetMember);

  const updateResult = await applyPlayerRankOperation(server, targetUser.id, operation, rankText);
  const changedFields = changedFieldsFromUpdate(updateResult);
  await refreshDisplaysForFields(server, changedFields);

  await interaction.editReply({
    content: formatUpdateMessage(targetUser.id, updateResult),
    allowedMentions: { users: [targetUser.id] },
  });
}

async function handleInteraction(server, interaction) {
  if (interaction.guildId !== server.guildId) {
    return;
  }

  try {
    if (interaction.isButton()) {
      await handleSignupButtonInteraction(server, interaction);
      return;
    }

    if (!interaction.isChatInputCommand()) {
      return;
    }

    const displayEntry = Object.entries(rankDisplayConfigs).find(
      ([, config]) => config.commandName === interaction.commandName
    );
    if (displayEntry) {
      await handleDisplayInteraction(server, interaction, displayEntry[0]);
      return;
    }

    if (server.hasSuperLeague && interaction.commandName === "display_super_league") {
      await handleSuperLeagueDisplayInteraction(server, interaction);
      return;
    }

    const operation = slashSetCommandOperations[interaction.commandName];
    if (operation) {
      await handleSetInteraction(server, interaction, operation);
      return;
    }

    if (interaction.commandName === "signup_create") {
      await handleSignupCreateInteraction(server, interaction);
      return;
    }

    if (interaction.commandName === "signup_display") {
      await handleSignupDisplayInteraction(server, interaction);
      return;
    }

    if (interaction.commandName === "signup_add") {
      await handleSignupAddInteraction(server, interaction);
      return;
    }

    if (interaction.commandName === "signup_remove") {
      await handleSignupRemoveInteraction(server, interaction);
      return;
    }

    if (interaction.commandName === "signup_delete") {
      await handleSignupDeleteInteraction(server, interaction);
      return;
    }

    if (interaction.commandName === "signup_manage") {
      await handleSignupManageInteraction(server, interaction);
    }
  } catch (error) {
    console.error(error);
    const content = error?.message || "Unable to handle interaction.";
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content });
    } else {
      await interaction.reply({ content, ephemeral: true });
    }
  }
}

async function handleMessage(server, message) {
  if (message.author.bot || message.guildId !== server.guildId) {
    return;
  }

  const parsedCommand = parseMessageCommand(message.content);
  if (!parsedCommand) {
    return;
  }

  const operation = messageCommandOperations[parsedCommand.command];

  try {
    const guildMember = message.member || (await fetchGuildMember(server, message.author.id));
    await upsertDiscordMember(server, guildMember);

    const updateResult = await applyPlayerRankOperation(
      server,
      message.author.id,
      operation,
      parsedCommand.rankText
    );
    const changedFields = changedFieldsFromUpdate(updateResult);

    await message.channel.send({
      content: formatMessageCommandUpdate(message.author.id, operation, updateResult),
      allowedMentions: {
        users: [message.author.id],
      },
    });

    await refreshDisplaysForFields(server, changedFields);
  } catch (error) {
    console.error(error);
    await message.reply({
      content: `<@${message.author.id}> ${error?.message || "Unable to update global rank."}`,
      allowedMentions: {
        repliedUser: false,
        users: [message.author.id],
      },
    });
  }
}

const pendingRegistrations = new Set();
let superLeagueRefreshStarted = false;

async function activateServer(server) {
  if (!client.guilds.cache.has(server.guildId) || pendingRegistrations.has(server.guildId)) return;
  pendingRegistrations.add(server.guildId);
  try {
    await registerSlashCommands(server);
    if (server.hasSuperLeague && !superLeagueRefreshStarted) {
      superLeagueRefreshStarted = true;
      startSuperLeagueRefresh(server);
    }
    console.log(`Registered commands in guild ${server.guildId}.`);
  } catch (error) {
    console.error(`Command registration failed for ${server.guildId}. Retrying in one minute.`, error);
    setTimeout(() => {
      pendingRegistrations.delete(server.guildId);
      void activateServer(server);
    }, 60_000);
    return;
  }
  pendingRegistrations.delete(server.guildId);
}

client.once("ready", () => {
  for (const server of servers.values()) {
    subscribeGlobalRankModerationChanges(server);
    subscribeSignupChanges(server);
    void activateServer(server);
  }
});

client.on("guildCreate", guild => {
  const server = servers.get(guild.id);
  if (server) void activateServer(server);
});

client.on("interactionCreate", interaction => {
  const server = servers.get(interaction.guildId);
  if (server) void handleInteraction(server, interaction);
});

client.on("messageCreate", message => {
  const server = servers.get(message.guildId);
  if (server) void handleMessage(server, message);
});

client.login(token);
