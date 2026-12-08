import { buildAuthRedirectTo, createBrowserSupabaseClient } from "/auth/supabase-auth.js?v=20260817-singleton";
import { tournamentEditorUrlForUser } from "/admin/tournament-results-core.mjs?v=20260817-all-years";
// The loader never blocks this module, so the account menu does not wait for the season request.
import { loadSeasonConfiguration } from "/season-configuration-loader.mjs";
import { mountEventsSidebar, setCommunityMemberships } from "/site-events.js?v=94a25d8e45f7";
import { playerUrlPathForSlug } from "/settings-data.js";

const supabase = createBrowserSupabaseClient();
const LOGOUT_HOME_PATH = "/lightningcup/index.html";
const SAVED_ACCOUNT_KEY = "nssgolf.topbarAccount.v1";
// A repeated sign-in event for the account already shown looks it up again at most this often.
const ACCOUNT_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const EMBEDDED = new URLSearchParams(globalThis.location.search).get("embed") === "1";
const PAGE_NAV_GROUPS = [
  [
    ["Home", "/index.html"],
  ],
  [
    ["NSSR Golf Ranked", "/ranked/resort/"],
    ["NSS Golf Ranked", "/ranked/"],
    ["Shotgun Pro League", "/proleague/index.html"],
    ["Super League", "/superleague/index.html"],
  ],
  [
    ["World Open", "/worldopen/index.html"],
    ["Lightning Cup", "/lightningcup/index.html"],
    ["The Noptational", "/noptational.html"],
    ["World Championship", "/championship.html"],
    ["World Golf Masters", "/masters.html"],
    ["World Cup", "/worldcup.html"],
  ],
];
const PRIVATE_AFTER_LOGOUT_PATHS = new Set([
  "/admin",
  "/admin/",
  "/admin-settings.html",
  "/admin/tournament-results",
  "/admin/tournament-results.html",
  "/build.html",
  "/player-settings.html",
]);

function normalizeText(value){
  return String(value || "").trim();
}

function normalizeDiscordId(value){
  return normalizeText(value).replace(/[^\d]/g, "");
}

function getCurrentInternalPath(){
  const location = globalThis.location;
  return `${location?.pathname || "/"}${location?.search || ""}${location?.hash || ""}`;
}

function shouldReturnHomeAfterLogout(){
  return PRIVATE_AFTER_LOGOUT_PATHS.has(globalThis.location?.pathname || "");
}

function returnHomeAfterLogout(){
  globalThis.location.href = LOGOUT_HOME_PATH;
}

function getMetadataName(user){
  const metadata = user?.user_metadata && typeof user.user_metadata === "object" ? user.user_metadata : {};
  return normalizeText(
    metadata.full_name ||
    metadata.name ||
    metadata.global_name ||
    metadata.preferred_username ||
    metadata.user_name ||
    metadata.username
  );
}

function getDiscordIdentity(user){
  const identities = Array.isArray(user?.identities) ? user.identities : [];
  return identities.find((identity) => normalizeText(identity?.provider).toLowerCase() === "discord") || null;
}

function getDiscordIdFromUser(user){
  const identity = getDiscordIdentity(user);
  return normalizeDiscordId(
    identity?.provider_id ||
    identity?.identity_data?.provider_id ||
    identity?.identity_data?.sub ||
    identity?.identity_data?.id ||
    user?.user_metadata?.provider_id ||
    user?.user_metadata?.sub
  );
}

function getAvatarUrlFromUser(user){
  const metadata = user?.user_metadata && typeof user.user_metadata === "object" ? user.user_metadata : {};
  const identity = getDiscordIdentity(user);
  const identityData = identity?.identity_data && typeof identity.identity_data === "object" ? identity.identity_data : {};
  return normalizeText(
    metadata.avatar_url ||
    metadata.picture ||
    metadata.image_url ||
    identityData.avatar_url ||
    identityData.picture ||
    identityData.image_url
  );
}

function createFallbackIcon(){
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M12 12.5c2.66 0 4.75-2.09 4.75-4.75S14.66 3 12 3 7.25 5.09 7.25 7.75 9.34 12.5 12 12.5zm0 2c-4.06 0-7.75 2.06-7.75 4.75V21h15.5v-1.75c0-2.69-3.69-4.75-7.75-4.75z");
  svg.appendChild(path);
  return svg;
}

function createMenuIcon(pathData){
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "user-menu-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  pathData.forEach((data) => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", data);
    svg.appendChild(path);
  });

  return svg;
}

function createMenuButton({ id, text, icon, className = "" }){
  const button = document.createElement("button");
  button.className = `user-menu-item ${className}`.trim();
  button.id = id;
  button.type = "button";
  button.setAttribute("role", "menuitem");
  button.append(createMenuIcon(icon), document.createTextNode(text));
  return button;
}

function ensurePageNavigation(){
  const select = document.querySelector(".page-nav-select");
  const container = select?.parentElement;
  if(!select || !container) return;

  const button = document.createElement("button");
  button.className = select.className;
  button.id = "topbarPageMenuBtn";
  button.type = "button";
  button.textContent = select.selectedOptions[0]?.textContent || document.title;
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");

  const dropdown = document.createElement("div");
  dropdown.className = "user-menu-dropdown page-nav-dropdown";
  dropdown.id = "topbarPageDropdown";
  dropdown.setAttribute("role", "menu");
  dropdown.setAttribute("aria-labelledby", button.id);

  PAGE_NAV_GROUPS.forEach((group, groupIndex) => {
    if(groupIndex){
      const divider = document.createElement("div");
      divider.className = "user-menu-divider";
      divider.setAttribute("aria-hidden", "true");
      dropdown.appendChild(divider);
    }

    group.forEach(([text, href]) => {
      const link = document.createElement("a");
      link.className = "user-menu-item page-nav-item";
      link.href = href;
      link.textContent = text;
      link.setAttribute("role", "menuitem");
      dropdown.appendChild(link);
    });
  });

  const setOpen = (open) => {
    dropdown.classList.toggle("is-open", open);
    button.setAttribute("aria-expanded", open ? "true" : "false");
  };

  button.addEventListener("click", () => {
    setOpen(!dropdown.classList.contains("is-open"));
  });
  dropdown.addEventListener("click", () => setOpen(false));
  document.addEventListener("click", (event) => {
    if(!container.contains(event.target)) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if(event.key !== "Escape" || !dropdown.classList.contains("is-open")) return;
    setOpen(false);
    button.focus();
  });

  select.replaceWith(button, dropdown);
}

function ensureTournamentEditLink(){
  const pageNavigation = document.querySelector(".page-nav-select");
  const container = pageNavigation?.parentElement;
  if(!container) return null;

  const existing = document.getElementById("topbarTournamentEditLink");
  if(existing) return existing;

  const link = document.createElement("a");
  link.className = "topbar-edit-link";
  link.id = "topbarTournamentEditLink";
  link.setAttribute("aria-label", "Edit tournament results");
  link.title = "Edit tournament results";
  link.hidden = true;
  link.append(createMenuIcon([
    "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497Z",
    "m15 5 4 4",
  ]));
  container.appendChild(link);
  return link;
}

function ensureTopbarMenu(){
  const topbarInner = document.querySelector(".topbar-inner");
  if(!topbarInner) return null;

  const existing = document.getElementById("topbarUserMenu");
  if(existing) return existing;

  const menu = document.createElement("div");
  menu.className = "topbar-user";
  menu.id = "topbarUserMenu";
  menu.hidden = true;

  const greeting = document.createElement("span");
  greeting.className = "user-greeting";
  greeting.id = "topbarUserGreeting";

  const button = document.createElement("button");
  button.className = "user-menu-button";
  button.id = "topbarUserMenuBtn";
  button.type = "button";
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-label", "Account menu");

  const avatar = document.createElement("img");
  avatar.className = "user-menu-avatar";
  avatar.id = "topbarUserAvatar";
  avatar.alt = "";
  avatar.loading = "lazy";
  avatar.decoding = "async";
  avatar.referrerPolicy = "no-referrer";
  avatar.hidden = true;

  button.append(avatar, createFallbackIcon());

  const dropdown = document.createElement("div");
  dropdown.className = "user-menu-dropdown";
  dropdown.id = "topbarUserDropdown";
  dropdown.setAttribute("role", "menu");
  dropdown.setAttribute("aria-labelledby", "topbarUserMenuBtn");

  const viewPlayer = createMenuButton({
    id: "viewPlayerPageBtn",
    text: "View player page",
    icon: [
      "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2",
      "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
    ],
  });

  const playerSettings = createMenuButton({
    id: "playerSettingsBtn",
    text: "Player settings",
    icon: [
      "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.72l.15-.1a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z",
      "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    ],
  });

  const adminSettings = createMenuButton({
    id: "adminSettingsBtn",
    text: "Admin",
    icon: [
      "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.68 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.5 3.81 17 5 19 5a1 1 0 0 1 1 1v7Z",
      "m9 12 2 2 4-4",
    ],
  });
  adminSettings.hidden = true;

  const divider = document.createElement("div");
  divider.className = "user-menu-divider";
  divider.setAttribute("aria-hidden", "true");

  const logout = createMenuButton({
    id: "menuLogoutBtn",
    text: "Log out",
    className: "danger",
    icon: [
      "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4",
      "M16 17l5-5-5-5",
      "M21 12H9",
    ],
  });

  dropdown.append(viewPlayer, playerSettings, adminSettings, divider, logout);
  menu.append(greeting, button, dropdown);
  topbarInner.appendChild(menu);
  return menu;
}

function ensureTopbarSignInButton(){
  const topbarInner = document.querySelector(".topbar-inner");
  if(!topbarInner) return null;

  const existing = document.getElementById("topbarDiscordLoginBtn");
  if(existing) return existing;

  const button = document.createElement("button");
  button.className = "topbar-auth-button";
  button.id = "topbarDiscordLoginBtn";
  button.type = "button";

  const icon = document.createElement("img");
  icon.className = "topbar-auth-icon";
  icon.src = "/logos/discord.svg";
  icon.alt = "";
  icon.loading = "lazy";
  icon.decoding = "async";

  const label = document.createElement("span");
  label.textContent = "Sign in";

  button.append(icon, label);
  topbarInner.appendChild(button);
  return button;
}

function setMenuOpen(menu, open){
  const button = menu.querySelector("#topbarUserMenuBtn");
  const dropdown = menu.querySelector("#topbarUserDropdown");
  dropdown?.classList.toggle("is-open", open);
  button?.setAttribute("aria-expanded", open ? "true" : "false");
}

// These lookups return undefined when the request itself failed, so a saved value is not replaced by a guess.
async function getProfileForUser(user){
  if(!user?.id) return null;

  try{
    const { data, error } = await supabase
      .from("profiles")
      .select("username,discord_user_id")
      .eq("user_id", user.id)
      .maybeSingle();
    if(error) return undefined;
    return data || null;
  }catch{
    return undefined;
  }
}

async function getApprovedPlayerUrl(discordId){
  const cleanDiscordId = normalizeDiscordId(discordId);
  if(!cleanDiscordId) return "";

  try{
    const { data, error } = await supabase
      .from("player_custom_urls")
      .select("slug")
      .eq("discord_user_id", cleanDiscordId)
      .eq("status", "approved")
      .maybeSingle();
    if(error) return undefined;
    return playerUrlPathForSlug(data?.slug);
  }catch{
    return undefined;
  }
}

async function getAdminFlag(){
  try{
    const { data, error } = await supabase.rpc("is_tournament_result_admin");
    return error ? undefined : data === true;
  }catch{
    return undefined;
  }
}

// Which communities' Discord servers the player belongs to, and when they joined each (null if unknown).
// Reads only the caller's own memberships, through their live session; undefined when the lookup fails.
async function getDiscordMemberships(){
  try{
    const { data, error } = await supabase.rpc("get_my_discord_memberships");
    if(error || !Array.isArray(data)) return undefined;
    return cleanMemberships(Object.fromEntries(data.map((row) => [row?.community, row?.joined_at ?? null])));
  }catch{
    return undefined;
  }
}

function cleanMemberships(value){
  const memberships = {};
  if(!value || typeof value !== "object") return memberships;
  for(const community of ["resort", "nss"]){
    if(!Object.prototype.hasOwnProperty.call(value, community)) continue;
    const joinedAt = normalizeText(value[community]);
    memberships[community] = joinedAt && !Number.isNaN(Date.parse(joinedAt)) ? joinedAt : null;
  }
  return memberships;
}

function accountFromUser(user, profile){
  return {
    userId: user.id,
    displayName: normalizeText(profile?.username) || getMetadataName(user) || "Player",
    avatarUrl: getAvatarUrlFromUser(user),
    discordId: normalizeDiscordId(profile?.discord_user_id) || getDiscordIdFromUser(user),
    playerUrl: "",
    isAdmin: false,
    communities: {},
  };
}

// The account shown on the last page, kept so the next page can paint the menu before any request returns.
// It only decides what the menu shows: the admin pages and every write still check the account on the server.
function readSavedAccount(userId){
  try{
    const saved = JSON.parse(globalThis.localStorage?.getItem(SAVED_ACCOUNT_KEY) || "null");
    if(!saved || typeof saved !== "object" || saved.userId !== userId) return null;
    const avatarUrl = normalizeText(saved.avatarUrl);
    const playerUrl = normalizeText(saved.playerUrl);
    return {
      userId,
      displayName: normalizeText(saved.displayName) || "Player",
      avatarUrl: /^https?:\/\//i.test(avatarUrl) ? avatarUrl : "",
      discordId: normalizeDiscordId(saved.discordId),
      playerUrl: /^\/(?![\/\\])/.test(playerUrl) ? playerUrl : "",
      isAdmin: saved.isAdmin === true,
      communities: cleanMemberships(saved.communities),
    };
  }catch{
    return null;
  }
}

function saveAccount(account){
  try{
    globalThis.localStorage?.setItem(SAVED_ACCOUNT_KEY, JSON.stringify(account));
  }catch{
    // Without storage the next page paints from the session alone.
  }
}

function forgetSavedAccount(){
  try{
    globalThis.localStorage?.removeItem(SAVED_ACCOUNT_KEY);
  }catch{
    // Nothing to forget.
  }
}

// One round of lookups, all sent together. `shown` is what the menu already displays; `saved` is its stored copy, if any.
// `complete` is false when a request failed, so the result is shown but neither saved nor treated as final.
async function lookUpAccount(session, shown, saved){
  const sessionUser = session.user;
  // Passing the token keeps this request out of the client's session queue, so the others do not wait behind it.
  const userLookup = supabase.auth.getUser(session.access_token)
    .then(({ data, error }) => (!error && data?.user?.id === sessionUser.id ? data.user : undefined))
    .catch(() => undefined);
  const shownUrlLookup = shown.discordId ? getApprovedPlayerUrl(shown.discordId) : null;
  const [user, profile, isAdmin, communities] = await Promise.all([
    userLookup,
    getProfileForUser(sessionUser),
    getAdminFlag(),
    getDiscordMemberships(),
  ]);

  const account = accountFromUser(user || sessionUser, profile);
  if(!user && saved){
    account.avatarUrl = saved.avatarUrl;
    account.displayName = normalizeText(profile?.username) || saved.displayName;
    account.discordId = normalizeDiscordId(profile?.discord_user_id) || saved.discordId;
  }else if(profile === undefined && saved){
    account.displayName = saved.displayName;
    account.discordId = saved.discordId || account.discordId;
  }
  // The player page is looked up by Discord ID; ask again only if the profile gave a different one.
  const playerUrl = shownUrlLookup && account.discordId === shown.discordId
    ? await shownUrlLookup
    : await getApprovedPlayerUrl(account.discordId);
  account.playerUrl = playerUrl ?? (saved?.discordId === account.discordId ? saved.playerUrl : "");
  account.isAdmin = isAdmin ?? saved?.isAdmin ?? false;
  account.communities = communities ?? saved?.communities ?? {};
  return {
    account,
    complete: user !== undefined && profile !== undefined && playerUrl !== undefined && isAdmin !== undefined && communities !== undefined,
  };
}

function paintSignedOut(menu, signInButton, tournamentEditLink){
  if(tournamentEditLink){
    tournamentEditLink.hidden = true;
    tournamentEditLink.removeAttribute("href");
  }
  menu.hidden = true;
  menu.classList.remove("is-visible");
  setMenuOpen(menu, false);
  setCommunityMemberships({});
  if(signInButton){
    signInButton.hidden = false;
    signInButton.classList.add("is-visible");
  }
}

function paintAccount(menu, signInButton, tournamentEditLink, account){
  if(signInButton){
    signInButton.hidden = true;
    signInButton.classList.remove("is-visible");
  }

  const greeting = menu.querySelector("#topbarUserGreeting");
  const greetingName = greeting.querySelector(".user-greeting-name");
  if(!greetingName){
    greeting.replaceChildren(
      document.createTextNode("Hi, "),
      Object.assign(document.createElement("span"), { className: "user-greeting-name", textContent: account.displayName })
    );
  }else if(greetingName.textContent !== account.displayName){
    greetingName.textContent = account.displayName;
  }

  const avatar = menu.querySelector("#topbarUserAvatar");
  const button = menu.querySelector("#topbarUserMenuBtn");
  if(account.avatarUrl){
    // Leave an avatar that is already showing alone, so repainting does not reload it.
    if(avatar.getAttribute("src") !== account.avatarUrl) avatar.src = account.avatarUrl;
    avatar.hidden = false;
    button.classList.add("has-avatar");
  }else{
    avatar.hidden = true;
    avatar.removeAttribute("src");
    button.classList.remove("has-avatar");
  }

  const viewPlayer = menu.querySelector("#viewPlayerPageBtn");
  viewPlayer.disabled = !account.discordId;
  viewPlayer.dataset.playerUrl = account.playerUrl || (account.discordId ? `/player.html?id=${encodeURIComponent(account.discordId)}` : "");

  const playerSettings = menu.querySelector("#playerSettingsBtn");
  playerSettings.disabled = !account.discordId;
  playerSettings.dataset.settingsUrl = "/player-settings.html";

  const adminSettings = menu.querySelector("#adminSettingsBtn");
  adminSettings.hidden = !account.isAdmin;
  adminSettings.dataset.settingsUrl = "/admin/";

  const tournamentEditorUrl = tournamentEditorUrlForUser(
    globalThis.location?.pathname,
    account.isAdmin,
    globalThis.location?.search,
  );
  if(tournamentEditLink){
    tournamentEditLink.hidden = !tournamentEditorUrl;
    if(tournamentEditorUrl){
      tournamentEditLink.href = tournamentEditorUrl;
    }else{
      tournamentEditLink.removeAttribute("href");
    }
  }

  setCommunityMemberships(account.communities);
  menu.hidden = false;
  menu.classList.add("is-visible");
}

let paintCount = 0;
let shownSession = { userId: undefined, at: 0 };

async function paintSession(session, paint){
  const menu = ensureTopbarMenu();
  const signInButton = ensureTopbarSignInButton();
  const tournamentEditLink = ensureTournamentEditLink();
  if(!menu) return;

  if(!session?.user){
    forgetSavedAccount();
    paintSignedOut(menu, signInButton, tournamentEditLink);
    return;
  }

  // Paint at once from the last page's copy, or from the stored session on the first page after signing in.
  const saved = readSavedAccount(session.user.id);
  const shown = saved || accountFromUser(session.user, null);
  paintAccount(menu, signInButton, tournamentEditLink, shown);

  const { account, complete } = await lookUpAccount(session, shown, saved);
  // A newer paint (another account, or signing out) owns the menu now.
  if(paint !== paintCount) return;
  paintAccount(menu, signInButton, tournamentEditLink, account);
  if(complete){
    saveAccount(account);
  }else{
    // Let the next sign-in event for this account try again instead of waiting out the interval.
    shownSession.at = 0;
  }
}

// The client reports the same session several times while a page loads and again when its tab regains focus.
// Only a different account, or `refresh`, starts another round of lookups before the interval has passed.
function showSession(session, { refresh = false } = {}){
  if(EMBEDDED) return;
  const userId = session?.user?.id || "";
  const now = Date.now();
  if(!refresh && shownSession.userId === userId && (!userId || now - shownSession.at < ACCOUNT_REFRESH_INTERVAL_MS)) return;
  shownSession = { userId, at: now };
  paintCount += 1;
  void paintSession(session, paintCount);
}

async function showStoredSession(options){
  let session = null;
  try{
    const { data } = await supabase.auth.getSession();
    session = data?.session || null;
  }catch{
    // Treat an unreadable session as signed out.
  }
  showSession(session, options);
}

function bindTopbarMenu(){
  const menu = ensureTopbarMenu();
  const signInButton = ensureTopbarSignInButton();
  if(!menu || menu.dataset.bound === "true") return;
  menu.dataset.bound = "true";

  const button = menu.querySelector("#topbarUserMenuBtn");
  const avatar = menu.querySelector("#topbarUserAvatar");
  const dropdown = menu.querySelector("#topbarUserDropdown");
  const logout = menu.querySelector("#menuLogoutBtn");
  const viewPlayer = menu.querySelector("#viewPlayerPageBtn");
  const playerSettings = menu.querySelector("#playerSettingsBtn");
  const adminSettings = menu.querySelector("#adminSettingsBtn");
  let isOpen = false;
  let signInPending = false;

  avatar.addEventListener("error", () => {
    avatar.hidden = true;
    avatar.removeAttribute("src");
    button.classList.remove("has-avatar");
  });

  button.addEventListener("click", () => {
    isOpen = !isOpen;
    setMenuOpen(menu, isOpen);
  });

  document.addEventListener("click", (event) => {
    if(!isOpen) return;
    if(menu.contains(event.target)) return;
    isOpen = false;
    setMenuOpen(menu, false);
  });

  dropdown.addEventListener("click", (event) => {
    const clicked = event.target.closest("button");
    if(!clicked) return;
    if(clicked.disabled){
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    isOpen = false;
    setMenuOpen(menu, false);
  });

  viewPlayer.addEventListener("click", () => {
    const playerUrl = normalizeText(viewPlayer.dataset.playerUrl);
    if(playerUrl) window.location.href = playerUrl;
  });

  playerSettings.addEventListener("click", () => {
    const settingsUrl = normalizeText(playerSettings.dataset.settingsUrl);
    if(settingsUrl) window.location.href = settingsUrl;
  });

  adminSettings.addEventListener("click", () => {
    const settingsUrl = normalizeText(adminSettings.dataset.settingsUrl);
    if(settingsUrl) window.location.href = settingsUrl;
  });

  signInButton?.addEventListener("click", async () => {
    if(signInPending) return;
    signInPending = true;
    signInButton.disabled = true;
    try{
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "discord",
        options: { redirectTo: buildAuthRedirectTo(getCurrentInternalPath()) },
      });
      if(error) throw error;
    }catch{
      signInPending = false;
      signInButton.disabled = false;
    }
  });

  logout.addEventListener("click", async () => {
    await supabase.auth.signOut();
    menu.hidden = true;
    menu.classList.remove("is-visible");
    if(shouldReturnHomeAfterLogout()){
      forgetSavedAccount();
      returnHomeAfterLogout();
    }else{
      void showStoredSession({ refresh: true });
    }
  });
}

void loadSeasonConfiguration().then((configuration) => {
  mountEventsSidebar({
    proSeason: configuration.shotgunProLeagueSeason,
    proStage: configuration.shotgunProLeagueStage,
    rankedSeason: configuration.rankedLeagueSeason,
    resortSeason: configuration.nssrRankedLeagueSeason,
    superSeason: configuration.superLeagueSeason,
  });
});
ensurePageNavigation();
bindTopbarMenu();
void showStoredSession();

supabase.auth.onAuthStateChange((eventName, session) => {
  if(eventName === "SIGNED_OUT" && shouldReturnHomeAfterLogout()){
    forgetSavedAccount();
    returnHomeAfterLogout();
    return;
  }
  showSession(session, { refresh: eventName === "USER_UPDATED" });
});
