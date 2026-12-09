// The Super League playoffs as the Super League page and the homepage show them: the Division 1 bracket
// (two semi-finals, the championship and 3rd place) beside the Division 1/2 and 2/3 matchups. Both pages
// read the same published playoff rows (readSuperLeagueSeason(...).playoffs) and draw them with this markup.

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const statValue = (value, placeholder) => {
  const text = String(value ?? "").trim();
  return text === "" ? placeholder : escapeHtml(text);
};

const numericScore = (value) => {
  const text = String(value ?? "").trim();
  if (text === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};

// Which side won a round (lower is better); a tie counts for both.
function roundWinner(a, b) {
  const x = numericScore(a);
  const y = numericScore(b);
  if (x === null || y === null) return { a: false, b: false };
  return { a: x <= y, b: y <= x };
}

export function isQfPlayerName(name) {
  return /^QF\b/i.test(String(name ?? "").trim());
}

export function placeholderPlayerClass(name) {
  const value = String(name ?? "").trim();
  if (value === "Qualifier") return " player-placeholder player-placeholder-qualifier";
  if (value === "Promotion") return " player-placeholder player-placeholder-promotion";
  return "";
}

// A published playoff row: each side's seed, name, three rounds, games won and result.
export function parsePlayoffRows(values) {
  return (values || []).map((row = []) => ({
    p1: {
      seed: String(row[2] ?? "").trim(),
      name: String(row[3] ?? "").trim(),
      rounds: [row[4], row[5], row[6]],
      gamesWon: row[7],
      result: String(row[10] ?? "").trim().toUpperCase(),
    },
    p2: {
      seed: String(row[11] ?? "").trim(),
      name: String(row[12] ?? "").trim(),
      rounds: [row[13], row[14], row[15]],
      gamesWon: row[16],
      result: String(row[19] ?? "").trim().toUpperCase(),
    },
  }));
}

// One match card. `playerLabel(name)` draws a player's name (a button on the Super League page, a link
// on the homepage); `showSeeds` adds the seed column; the highlights colour the winner and loser rows.
export function matchupCardHtml(matchup, { playerLabel, showSeeds = false, winnerHighlight = "", loserHighlight = "" } = {}) {
  const rounds = [0, 1, 2].map((i) => roundWinner(matchup.p1.rounds[i], matchup.p2.rounds[i]));
  const p1Won = matchup.p1.result === "W";
  const p2Won = matchup.p2.result === "W";
  const row = (side, won, lost, mine, theirs) => {
    const highlight = won ? winnerHighlight : (lost ? loserHighlight : "");
    const label = String(side.name ?? "").trim() ? playerLabel(side.name) : "TBD";
    return `<div class="match-row${won ? " winner" : ""}${highlight ? ` ${highlight}` : ""}">
        ${showSeeds ? `<div class="match-seed">${statValue(side.seed, "—")}</div>` : ""}
        <div class="match-player${isQfPlayerName(side.name) ? " qf-player" : ""}${placeholderPlayerClass(side.name)}">${label}</div>
        <div class="match-stats">
          <div class="stat games">${statValue(side.gamesWon, "–")}</div>
          ${rounds.map((round, i) => `<span class="round-score${!round[mine] && round[theirs] ? " losing-score" : ""}">${statValue(side.rounds[i], "–")}</span>`).join("")}
        </div>
      </div>`;
  };
  return `<article class="match-card">${row(matchup.p1, p1Won, p2Won, "a", "b")}${row(matchup.p2, p2Won, p1Won, "b", "a")}${matchup.isVoid ? '<p class="match-label">Void · player withdrawn</p>' : ""}</article>`;
}

export function labeledMatchHtml(matchup, label, options = {}) {
  return `<section class="match-labeled"><p class="match-label">${escapeHtml(label)}</p>${matchupCardHtml(matchup, { showSeeds: true, ...options })}</section>`;
}

// The six playoff matches, slotted into the bracket's places. Fewer than six means no playoffs yet.
export function playoffSlotsHtml(matchups, playerLabel) {
  if (!matchups || matchups.length < 6) return null;
  const match = (i, label, options = {}) => labeledMatchHtml(matchups[i], label, { playerLabel, ...options });
  return {
    semifinals: match(0, "Division 1 Semi-Final") + match(1, "Division 1 Semi-Final"),
    championship: match(2, "Division 1 Championship", { winnerHighlight: "highlight-gold", loserHighlight: "highlight-silver" }),
    thirdPlace: match(3, "Division 1 3rd Place", { winnerHighlight: "highlight-bronze" }),
    oneOffs: match(4, "Division 1/2 Playoff") + match(5, "Division 2/3 Playoff"),
  };
}

// The whole playoffs layout, for a page that draws it in one go (the homepage).
export function playoffsLayoutHtml(matchups, playerLabel) {
  const slots = playoffSlotsHtml(matchups, playerLabel);
  if (!slots) return "";
  return `<section class="playoffs-layout" aria-label="Playoff matchups">
      <div class="playoffs-main">
        <h3 class="playoffs-title">Division 1 Playoffs</h3>
        <div class="playoff-bracket-row">
          <div class="playoff-semifinals">${slots.semifinals}</div>
          <div class="playoff-connector" aria-hidden="true">
            <span class="playoff-connector-line top"></span>
            <span class="playoff-connector-line bottom"></span>
            <span class="playoff-connector-line vertical"></span>
            <span class="playoff-connector-line to-final"></span>
          </div>
          <div class="playoff-finals">
            <div class="playoff-championship-slot">${slots.championship}</div>
            <div>${slots.thirdPlace}</div>
          </div>
        </div>
      </div>
      <div class="playoff-oneoffs">${slots.oneOffs}</div>
    </section>`;
}

// Centres the championship between the semi-finals and draws the lines joining them. The connector stays
// hidden until its anchors are measured, and while the layout stacks (where the connector is not shown).
export function positionPlayoffConnector(bracketRow) {
  const semifinalsEl = bracketRow?.querySelector(".playoff-semifinals");
  const championshipEl = bracketRow?.querySelector(".playoff-championship-slot");
  const connectorEl = bracketRow?.querySelector(".playoff-connector");
  if (!bracketRow || !semifinalsEl || !championshipEl || !connectorEl) return;

  connectorEl.classList.remove("is-positioned");
  bracketRow.style.setProperty("--playoff-finals-offset", "0px");

  if (getComputedStyle(connectorEl).display === "none") return;

  const semifinalMatches = semifinalsEl.querySelectorAll(".match-labeled");
  const championshipMatch = championshipEl.querySelector(".match-labeled");
  if (semifinalMatches.length < 2 || !championshipMatch) return;

  const topSemiRect = semifinalMatches[0].getBoundingClientRect();
  const bottomSemiRect = semifinalMatches[1].getBoundingClientRect();
  const champRect = championshipMatch.getBoundingClientRect();
  if (!topSemiRect.height || !bottomSemiRect.height || !champRect.height) return;

  const targetChampCenter = (topSemiRect.top + topSemiRect.height / 2 + bottomSemiRect.top + bottomSemiRect.height / 2) / 2;
  const currentChampCenter = champRect.top + champRect.height / 2;
  bracketRow.style.setProperty("--playoff-finals-offset", `${targetChampCenter - currentChampCenter}px`);

  const rowRect = bracketRow.getBoundingClientRect();
  const topSemiRectShifted = semifinalMatches[0].getBoundingClientRect();
  const bottomSemiRectShifted = semifinalMatches[1].getBoundingClientRect();
  const champRectShifted = championshipMatch.getBoundingClientRect();

  const connectorYOffset = 8;
  bracketRow.style.setProperty("--semi-top-center", `${topSemiRectShifted.top + topSemiRectShifted.height / 2 - rowRect.top + connectorYOffset}px`);
  bracketRow.style.setProperty("--semi-bottom-center", `${bottomSemiRectShifted.top + bottomSemiRectShifted.height / 2 - rowRect.top + connectorYOffset}px`);
  bracketRow.style.setProperty("--champ-center", `${champRectShifted.top + champRectShifted.height / 2 - rowRect.top + connectorYOffset}px`);
  connectorEl.classList.add("is-positioned");
}
