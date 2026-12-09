// World Cup display helpers: years, flags, round names and match outcomes.
// The results themselves come from the published Supabase results, through
// readPublishedWorldCup in published-worldcup.mjs; nothing here reads a sheet.
export const WORLD_CUP_YEARS = [2026, 2025, 2024];

const TEAM_FLAG_CODES = {
  Australia: "au",
  Belgium: "be",
  Canada: "ca",
  China: "cn",
  Denmark: "dk",
  England: "gb-eng",
  Europe: "eu",
  France: "fr",
  Germany: "de",
  "Hong Kong": "hk",
  India: "in",
  Ireland: "ie",
  Italy: "it",
  Jamaica: "jm",
  Japan: "jp",
  Laos: "la",
  Mexico: "mx",
  Montenegro: "me",
  Netherlands: "nl",
  ROW: "un",
  Scotland: "gb-sct",
  "South Korea": "kr",
  Taiwan: "tw",
  USA: "us",
};

// The countries a team can play for, each with its flag: a team's name is its
// country and a number ("Japan 1"), and the pages draw its flag from that name.
export const WORLD_CUP_COUNTRIES = Object.freeze(
  Object.entries(TEAM_FLAG_CODES).map(([name, code]) => Object.freeze({ name, code }))
);

const BRACKET_ROUND_LABELS = {
  R24: "Round of 24",
  R16: "Round of 16",
  QF: "Quarterfinals",
  SF: "Semifinals",
  F: "Final",
  Final: "Final",
  "3rd": "Third Place",
};

function clean(value){
  return String(value ?? "").trim();
}

export function normalizeWorldCupDiscordId(value){
  const text = clean(value);
  const mentionMatch = text.match(/^<@!?(\d+)>$/);
  const raw = mentionMatch ? mentionMatch[1] : text;
  return /^\d{5,}$/.test(raw) ? raw : "";
}

// "USA A" (2024, 2025) and "USA 1" (2026) are both USA.
export function baseWorldCupTeamName(teamName){
  const cleanName = clean(teamName).replace(/\s+/g, " ");
  return cleanName.replace(/\s+(?:[A-H]|\d{1,2})$/i, "");
}

export function worldCupFlagCodeForTeam(teamName){
  if(/^bye$/i.test(clean(teamName))) return "";
  const base = baseWorldCupTeamName(teamName);
  return TEAM_FLAG_CODES[base] || TEAM_FLAG_CODES[clean(teamName)] || "xx";
}

export function worldCupFlagForTeam(teamName){
  return worldCupFlagCodeForTeam(teamName);
}

export function worldCupTeamParts(teamName){
  const name = clean(teamName);
  return {
    name,
    flagCode: name ? worldCupFlagCodeForTeam(name) : "",
  };
}

export function worldCupTeamLabel(teamName){
  return clean(teamName);
}

export function worldCupRoundLabel(round){
  const key = clean(round);
  return BRACKET_ROUND_LABELS[key] || key || "Round";
}

export function parseWorldCupScore(value){
  const text = clean(value);
  if(!text) return null;
  if(/^w$/i.test(text)) return { kind: "win", label: "W", number: null };
  if(/^f$/i.test(text)) return { kind: "forfeit", label: "F", number: null };
  const number = Number(text);
  if(Number.isFinite(number)) return { kind: "number", label: text, number };
  return { kind: "text", label: text, number: null };
}

// A match with any score entered. An unplayed final names no champion, even
// when both of its teams are known.
export function worldCupMatchHasScore(match){
  return Boolean(clean(match?.score1) || clean(match?.score2));
}

function compareTeamName(left, right){
  return clean(left).localeCompare(clean(right), undefined, { sensitivity: "base" }) === 0;
}

export function getWorldCupMatchSide(match, teamName){
  if(compareTeamName(match?.team1, teamName)) return "team1";
  if(compareTeamName(match?.team2, teamName)) return "team2";
  return "";
}

export function getWorldCupMatchOutcome(match, teamName){
  const side = getWorldCupMatchSide(match, teamName);
  if(!side) return null;

  const otherSide = side === "team1" ? "team2" : "team1";
  const team = match[side];
  const opponent = match[otherSide];
  const teamScore = parseWorldCupScore(match[side === "team1" ? "score1" : "score2"]);
  const opponentScore = parseWorldCupScore(match[side === "team1" ? "score2" : "score1"]);
  const opponentIsBye = /^bye$/i.test(opponent);

  let outcome = "pending";
  if(opponentIsBye){
    outcome = "bye";
  }else if(match.winnerSide !== undefined){
    if(match.winnerSide) outcome = match.winnerSide === (side === "team1" ? "a" : "b") ? "win" : "loss";
  }else if(teamScore?.kind === "win" || opponentScore?.kind === "forfeit"){
    outcome = "win";
  }else if(teamScore?.kind === "forfeit" || opponentScore?.kind === "win"){
    outcome = "loss";
  }else if(teamScore?.kind === "number" && opponentScore?.kind === "number"){
    if(teamScore.number > opponentScore.number) outcome = "win";
    if(teamScore.number < opponentScore.number) outcome = "loss";
    if(teamScore.number === opponentScore.number) outcome = "tie";
  }

  return {
    side,
    team,
    opponent,
    outcome,
    teamScore: teamScore?.label || "",
    opponentScore: opponentScore?.label || "",
    score: opponentIsBye ? "BYE" : `${teamScore?.label || "-"}-${opponentScore?.label || "-"}`,
  };
}

// Published brackets resolve forfeits and overrides even without scores. Only older
// payloads without a resolved state use scores or the historical sheet-order tiebreak.
export function getWorldCupMatchWinnerLoser(match, fallbackToSheetOrder = false){
  const first = clean(match?.team1);
  const second = clean(match?.team2);
  if(match?.winnerSide === "a") return { winner:first, loser:second };
  if(match?.winnerSide === "b") return { winner:second, loser:first };
  if(match?.winnerSide === undefined && first && second){
    if(getWorldCupMatchOutcome(match, second)?.outcome === "win") return { winner:second, loser:first };
    if(getWorldCupMatchOutcome(match, first)?.outcome === "win" || (fallbackToSheetOrder && worldCupMatchHasScore(match))){
      return { winner:first, loser:second };
    }
  }
  return { winner:"", loser:"" };
}

export function findWorldCupTeamNamesForDiscordId(data, discordId){
  const cleanDiscordId = normalizeWorldCupDiscordId(discordId);
  if(!cleanDiscordId) return [];
  return [...new Set((data?.rosterPlayers || [])
    .filter(player => normalizeWorldCupDiscordId(player.discordId) === cleanDiscordId)
    .map(player => player.team)
    .filter(Boolean))];
}

export function worldCupMatchesForTeam(data, teamName){
  const groupEntry = data?.groupByTeam?.get(teamName) || null;
  const groupMatches = (groupEntry?.group?.games || [])
    .filter(match => getWorldCupMatchSide(match, teamName))
    .map(match => ({ ...match, stage: "Group Stage", round: groupEntry.group.name }));
  const bracketMatches = (data?.bracket || [])
    .filter(match => getWorldCupMatchSide(match, teamName))
    .map(match => ({ ...match, stage: "Bracket Stage", round: worldCupRoundLabel(match.round) }));
  return { groupEntry, groupMatches, bracketMatches };
}
