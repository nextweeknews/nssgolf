export function appendHiddenTournamentRows(visibleRows = [], allRows = [], includeHidden = false){
  if(!includeHidden) return visibleRows;
  const hiddenRows = allRows
    .filter(row => row?.hidden && Number(row?.total) > 0)
    .map(row => ({ ...row, rank:"", rankLabel:"", qualified:false }));
  return [...visibleRows, ...hiddenRows];
}

// Each team occupies a heading and four player slots, including vacancies.
export function proLeagueRosterBlocks(rows, nameColumn){
  const blocks = [];
  const header = String(rows?.[0]?.[nameColumn] ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  for(let index = header === "teamplayer" ? 1 : 0; index < (rows?.length ?? 0); index += 5){
    const teamRow = rows[index];
    const teamName = String(teamRow?.[nameColumn] ?? "").trim();
    if(!teamName) continue;
    const players = rows.slice(index + 1, index + 5)
      .map(row => String(row?.[nameColumn] ?? "").trim())
      .filter(Boolean);
    blocks.push({ teamRow, teamName, players });
  }
  return blocks;
}
