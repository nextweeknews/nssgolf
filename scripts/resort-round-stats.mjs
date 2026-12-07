import { addRoundScore } from "../ranked/resort-stats.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

// Build a public score summary from a Team Up season export. Never publish the backup.
export function summarizeRoundScores(backup) {
  const info = backup.leaderboard_info;
  if (backup.format !== "team-up-backup" || info?.client_id !== "DISCORD|1550493522451234847" ||
      !/^season-[1-9]\d*$/.test(info.leaderboard) || !Array.isArray(backup.history)) {
    throw new Error("Expected a Resort ranked season backup");
  }
  if (backup.history.length !== info.match_count || new Set(backup.history.map(match => match.ts)).size !== info.match_count) {
    throw new Error("A complete season match history is required");
  }
  const scores = {};
  const teams = {};
  let through = 0;
  for (const match of backup.history) {
    through = Math.max(through, match.ts);
    const teammates = (match.allTeams || []).map(side => side.split("|")).filter(side => side.length > 1);
    if (teammates.length) teams[match.ts] = teammates;
    for (const [id, stats] of Object.entries(match.player_stats || {})) {
      addRoundScore(scores, id, stats);
    }
  }
  return { leaderboard: info.leaderboard, through, scores, teams };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = process.argv[2];
  if (!file) throw new Error("Pass the Team Up season backup (.json or .json.gz)");
  const bytes = await readFile(file);
  const data = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  const summary = summarizeRoundScores(JSON.parse(data.toString("utf8")));
  const output = new URL(`../ranked/resort/${summary.leaderboard}-scores.json`, import.meta.url);
  await writeFile(output, JSON.stringify(summary) + "\n");
}
