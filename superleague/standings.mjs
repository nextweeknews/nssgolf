// Shared by the full Super League standings and homepage previews.
    function numOrZero(value){
      const n = Number(String(value ?? "").trim());
      return Number.isFinite(n) ? n : 0;
    }

    function formatDiff(value){
      const n = numOrZero(value);
      if(n > 0) return `+${n}`;
      if(n < 0) return `${n}`;
      return "0";
    }

    function normalizeDivisionValue(value){
      const divText = String(value ?? "").trim();
      const match = divText.match(/(\d+)/);
      return match ? match[1] : divText;
    }

    function comparePctDesc(aWins, aLosses, bWins, bLosses){
      const aTotal = aWins + aLosses;
      const bTotal = bWins + bLosses;
      if(aTotal === 0 && bTotal === 0) return 0;
      if(aTotal === 0) return bWins > 0 ? 1 : -1;
      if(bTotal === 0) return aWins > 0 ? -1 : 1;

      const left = aWins * bTotal;
      const right = bWins * aTotal;
      if(left === right) return 0;
      return left > right ? -1 : 1;
    }

    function compareRoundDiffDesc(aWins, aLosses, bWins, bLosses){
      const aDiff = aWins - aLosses;
      const bDiff = bWins - bLosses;
      if(aDiff !== bDiff) return bDiff - aDiff;
      return 0;
    }

    function getHeadToHeadOutcome(headToHeadMap, playerA, playerB){
      const aKey = String(playerA ?? "").trim().toUpperCase();
      const bKey = String(playerB ?? "").trim().toUpperCase();
      if(!aKey || !bKey) return null;

      const aVs = headToHeadMap.get(aKey);
      if(aVs?.has(bKey)) return aVs.get(bKey);

      const bVs = headToHeadMap.get(bKey);
      if(bVs?.has(aKey)) return bVs.get(aKey) === 1 ? -1 : 1;
      return null;
    }

    export function buildHeadToHeadByDivision(scheduleRows){
      const byDivision = new Map();

      scheduleRows.forEach((row = []) => {
        const division = normalizeDivisionValue(row[1]);
        const p1Name = String(row[3] ?? "").trim();
        const p2Name = String(row[12] ?? "").trim();
        const p1Result = String(row[10] ?? "").trim().toUpperCase();
        const p2Result = String(row[19] ?? "").trim().toUpperCase();

        if(!division || !p1Name || !p2Name) return;
        if(!((p1Result === "W" && p2Result === "L") || (p1Result === "L" && p2Result === "W"))) return;

        if(!byDivision.has(division)) byDivision.set(division, new Map());
        const divisionMap = byDivision.get(division);

        const p1Key = p1Name.toUpperCase();
        const p2Key = p2Name.toUpperCase();
        if(!divisionMap.has(p1Key)) divisionMap.set(p1Key, new Map());
        if(!divisionMap.has(p2Key)) divisionMap.set(p2Key, new Map());

        const p1Won = p1Result === "W";
        divisionMap.get(p1Key).set(p2Key, p1Won ? 1 : -1);
        divisionMap.get(p2Key).set(p1Key, p1Won ? -1 : 1);
      });

      return byDivision;
    }

    function computeHeadToHeadPct(row, group, headToHeadMap){
      let wins = 0;
      let losses = 0;

      group.forEach((other) => {
        if(other.playerKey === row.playerKey) return;
        const outcome = getHeadToHeadOutcome(headToHeadMap, row.playerKey, other.playerKey);
        if(outcome === 1) wins += 1;
        if(outcome === -1) losses += 1;
      });

      const played = wins + losses;
      if(played === 0) return null;
      return wins / played;
    }

    export function rankDivisionRows(rows, divisionTitle, headToHeadByDivision, useHeadToHead = true){
      const divisionKey = normalizeDivisionValue(divisionTitle);
      const headToHeadMap = headToHeadByDivision.get(divisionKey) || new Map();

      const withKeys = rows.map((row) => ({ ...row, playerKey: row.player.toUpperCase() }));
      withKeys.sort((a, b) => comparePctDesc(a.matchesWon, a.matchesLost, b.matchesWon, b.matchesLost));

      const ranked = [];
      for(let i = 0; i < withKeys.length;){
        const group = [withKeys[i]];
        let j = i + 1;
        while(
          j < withKeys.length &&
          comparePctDesc(
            withKeys[i].matchesWon,
            withKeys[i].matchesLost,
            withKeys[j].matchesWon,
            withKeys[j].matchesLost,
          ) === 0
        ){
          group.push(withKeys[j]);
          j += 1;
        }

        if(group.length === 2){
          const h2h = getHeadToHeadOutcome(headToHeadMap, group[0].playerKey, group[1].playerKey);
          if(useHeadToHead && h2h === -1){
            group.reverse();
            group[0].tied = false;
            group[1].tied = false;
          }else if(useHeadToHead && h2h === 1){
            group[0].tied = false;
            group[1].tied = false;
          }else{
            const gamesCmp = compareRoundDiffDesc(group[0].gamesWon, group[0].gamesLost, group[1].gamesWon, group[1].gamesLost);
            if(gamesCmp > 0) group.reverse();
            if(gamesCmp !== 0){
              group[0].tied = false;
              group[1].tied = false;
            }else if(group[0].diff !== group[1].diff){
              if(group[0].diff > group[1].diff) group.reverse();
              group[0].tied = false;
              group[1].tied = false;
            }else{
              group[0].tied = true;
              group[1].tied = true;
            }
          }
        }else if(group.length > 2){
          const withHeadToHead = group.map((row) => ({
            ...row,
            headToHeadPct: useHeadToHead ? computeHeadToHeadPct(row, group, headToHeadMap) : null,
          }));

          const uniqueHeadToHeadPcts = new Set(withHeadToHead.map((row) => row.headToHeadPct));
          const canUseHeadToHead = useHeadToHead && !(uniqueHeadToHeadPcts.size === 1 && uniqueHeadToHeadPcts.has(null));

          withHeadToHead.sort((a, b) => {
            if(canUseHeadToHead){
              const aPct = a.headToHeadPct;
              const bPct = b.headToHeadPct;
              if(aPct !== bPct){
                if(aPct === null) return 1;
                if(bPct === null) return -1;
                return bPct - aPct;
              }
            }

            const gamesCmp = compareRoundDiffDesc(a.gamesWon, a.gamesLost, b.gamesWon, b.gamesLost);
            if(gamesCmp !== 0) return gamesCmp;
            if(a.diff !== b.diff) return a.diff - b.diff;
            return a.sourceOrder - b.sourceOrder;
          });

          for(let k = 0; k < withHeadToHead.length; k += 1){
            const current = withHeadToHead[k];
            const prev = withHeadToHead[k - 1];
            if(!prev){
              current.tied = false;
              continue;
            }
            const sameHeadToHead = !useHeadToHead || current.headToHeadPct === prev.headToHeadPct;
            const sameGames = compareRoundDiffDesc(current.gamesWon, current.gamesLost, prev.gamesWon, prev.gamesLost) === 0;
            const sameDiff = current.diff === prev.diff;
            current.tied = sameHeadToHead && sameGames && sameDiff;
            if(current.tied) prev.tied = true;
          }

          group.splice(0, group.length, ...withHeadToHead);
        }else{
          group[0].tied = false;
        }

        ranked.push(...group);
        i = j;
      }

      let displayRank = 1;
      ranked.forEach((row, idx) => {
        if(idx > 0){
          const prev = ranked[idx - 1];
          const samePrimary = comparePctDesc(row.matchesWon, row.matchesLost, prev.matchesWon, prev.matchesLost) === 0;
          const sameGames = compareRoundDiffDesc(row.gamesWon, row.gamesLost, prev.gamesWon, prev.gamesLost) === 0;
          if(!(row.tied && prev.tied && samePrimary && sameGames && row.diff === prev.diff)){
            displayRank = idx + 1;
          }
        }
        row.rank = row.tied ? `T${displayRank}` : String(displayRank);
      });

      const rankCounts = new Map();
      ranked.forEach((row) => {
        const rankValue = String(row.rank ?? "").trim();
        const rankNumber = rankValue.startsWith("T") ? rankValue.slice(1) : rankValue;
        if(!rankNumber) return;
        rankCounts.set(rankNumber, (rankCounts.get(rankNumber) || 0) + 1);
      });
      ranked.forEach((row) => {
        const rankValue = String(row.rank ?? "").trim();
        if(!rankValue.startsWith("T")) return;
        const rankNumber = rankValue.slice(1);
        if(rankCounts.get(rankNumber) === 1) row.rank = rankNumber;
      });

      return ranked;
    }

    export function mapRows(values){
      return values
        .map((row = [], idx) => {
          const player = String(row[0] ?? "").trim();
          const matchesWon = numOrZero(row[1]);
          const matchesLost = numOrZero(row[2]);
          const gamesWon = numOrZero(row[3]);
          const gamesLost = numOrZero(row[4]);
          const diff = row[5];

          return {
            player,
            matchesWon,
            matchesLost,
            gamesWon,
            gamesLost,
            diff: numOrZero(diff),
            withdrawn: row[6] === true,
            sourceOrder: idx,
            matches: `${matchesWon}-${matchesLost}`,
            games: `${gamesWon}-${gamesLost}`,
            diffText: formatDiff(diff),
          };
        })
        .filter((row) => row.player !== "");
    }


export const FORMAT_MOVEMENT_ROWS_S6 = [
      ["1", ["D1 Playoff", "fill-gold"], ["Moves to D1", "fill-green"], ["Moves to D2", "fill-green"]],
      ["2", ["D1 Playoff", "fill-gold"], ["Moves to D1", "fill-green"], ["Moves to D2", "fill-green"]],
      ["3", ["D1 Playoff", "fill-gold"], ["Playoff for D1", "fill-blue"], ["Playoff for D2", "fill-blue"]],
      ["4", ["D1 Playoff", "fill-gold"], ["Stays in D2", ""], ["Stays in D3", ""]],
      ["5", ["Stays in D1", ""], ["Stays in D2", ""], ["Stays in D3", ""]],
      ["6", ["Stays in D1", ""], ["Stays in D2", ""], ["Stays in D3", ""]],
      ["7", ["Playoff for D1", "fill-orange"], ["Playoff for D2", "fill-orange"], ["Must re-qualify", "fill-red"]],
      ["8", ["Moves to D2", "fill-red"], ["Moves to D3", "fill-red"], ["Must re-qualify", "fill-red"]],
    ];
export const FORMAT_MOVEMENT_ROWS_S7 = [
      ["1", ["D1 Playoff", "fill-gold"], ["Moves to D1", "fill-green"], ["Moves to D2", "fill-green"]],
      ["2", ["D1 Playoff", "fill-gold"], ["Moves to D1", "fill-green"], ["Moves to D2", "fill-green"]],
      ["3", ["D1 Playoff", "fill-gold"], ["Playoff for D1", "fill-blue"], ["Playoff for D2", "fill-blue"]],
      ["4", ["D1 Playoff", "fill-gold"], ["Stays in D2", ""], ["Stays in D3", ""]],
      ["5", ["Stays in D1", ""], ["Stays in D2", ""], ["Stays in D3", ""]],
      ["6", ["Stays in D1", ""], ["Stays in D2", ""], ["Stays in D3", ""]],
      ["7", ["Stays in D1", ""], ["Stays in D2", ""], ["Must re-qualify", "fill-red"]],
      ["8", ["Playoff for D1", "fill-orange"], ["Playoff for D2", "fill-orange"], ["Must re-qualify", "fill-red"]],
      ["9", ["Moves to D2", "fill-red"], ["Moves to D3", "fill-red"], ["Must re-qualify", "fill-red"]],
      ["10", ["Moves to D2", "fill-red"], ["Moves to D3", "fill-red"], ["Must re-qualify", "fill-red"]],
    ];

    export function getDivisionRankHighlight(divisionTitle, rankPosition, seasonNumber){
      const normalized = String(divisionTitle ?? "").toLowerCase();
      const divisionIndex = normalized.includes("1") ? 1 : normalized.includes("2") ? 2 : normalized.includes("3") ? 3 : 0;
      if(!divisionIndex) return "";
      // Season 3 had no playoffs between divisions and was followed by a redraw, so only the D1 playoff places show.
      if(!hasDivisionMovement(seasonNumber)) return divisionIndex === 1 && rankPosition <= 4 ? "row-highlight-gold" : "";

      const movementRows = seasonNumber >= 7 ? FORMAT_MOVEMENT_ROWS_S7 : FORMAT_MOVEMENT_ROWS_S6;
      const formatClass = movementRows[rankPosition - 1]?.[divisionIndex]?.[1] || "";
      return formatClass ? formatClass.replace("fill-", "row-highlight-") : "";
    }

    // The standings legend the Super League page and the homepage share. The D1 playoff entry is
    // left out once the season's playoff matches exist, as the page has always done.
    // Whether a season's standings decide movement between divisions (and its playoffs include the
    // Division 1/2 and 2/3 matches). Season 3 had neither.
    export function hasDivisionMovement(seasonNumber){
      return !(Number(seasonNumber) > 0 && Number(seasonNumber) <= 3);
    }

    export function superLeagueLegendHtml({ showD1Playoff = true, showMovement = true } = {}){
      const d1Playoff = `<span class="legend-item" id="legendD1Playoff"${showD1Playoff ? "" : " hidden"}><span class="legend-swatch gold" aria-hidden="true"></span>Super League D1 Playoffs</span>`;
      if(!showMovement) return d1Playoff;
      return `${d1Playoff}
          <span class="legend-item"><span class="legend-swatch green" aria-hidden="true"></span>Moves up division</span>
          <span class="legend-item"><span class="legend-swatches" aria-hidden="true"><span class="legend-swatch blue"></span><span class="legend-swatch orange"></span></span>Playoff to move up/down division</span>
          <span class="legend-item"><span class="legend-swatch none" aria-hidden="true"></span>Remains in division, or tied between multiple outcomes</span>
          <span class="legend-item"><span class="legend-swatch red" aria-hidden="true"></span>Moves down division, or to qualifier tournament</span>`;
    }

    // Whether a season's published playoff rows include its playoff matches (the page's playoff metadata).
    export function hasSuperLeaguePlayoffs(playoffRows){
      return Array.isArray(playoffRows) && playoffRows.length >= 6;
    }

    // A division's standings as the Super League page and the homepage show them: players ranked with
    // their zone highlights, then withdrawn players, unranked, at the bottom.
    export function rankSeasonDivision(values, divisionTitle, headToHeadByDivision, seasonNumber){
      const rows = mapRows(values);
      const ranked = rankDivisionRows(rows.filter((row) => !row.withdrawn), divisionTitle, headToHeadByDivision, seasonNumber >= 6);
      applyRowHighlights(ranked, divisionTitle, seasonNumber);
      return [...ranked, ...rows.filter((row) => row.withdrawn).map((row) => ({ ...row, rank: "WD", highlightClass: "" }))];
    }

    export function applyRowHighlights(rows, divisionTitle, seasonNumber){
      for(let idx = 0; idx < rows.length;){
        const row = rows[idx];
        const isTied = String(row.rank ?? "").startsWith("T");

        if(!isTied){
          row.highlightClass = getDivisionRankHighlight(divisionTitle, idx + 1, seasonNumber);
          idx += 1;
          continue;
        }

        let end = idx + 1;
        while(end < rows.length && rows[end].rank === row.rank){
          end += 1;
        }

        const groupClasses = new Set();
        for(let pos = idx + 1; pos <= end; pos += 1){
          groupClasses.add(getDivisionRankHighlight(divisionTitle, pos, seasonNumber));
        }
        const groupHighlight = groupClasses.size === 1 ? [...groupClasses][0] : "";
        for(let i = idx; i < end; i += 1){
          rows[i].highlightClass = groupHighlight;
        }
        idx = end;
      }
    }
