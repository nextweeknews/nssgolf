# Tournament and event results database

Design agreed on 4 December 2026, updated to describe phase one as built: the `results_*` tables, the calculations
the sheets held as formulas, the importer and the parity check. The one-time production import is described
in section 6. Section 3 describes public reads for the eight tournament pages.

Sections 1, 3, 4, 6 and 7 are the agreed design. Sections 2, 5, 8 and 9 describe what exists in this repository,
and section 10 lists where the build differs from the draft design.

## Player results

The profile calls `published_player_results(p_discord_user_id, p_proleague_names)` once for its Pro League, World Cup, World Open and Lightning Cup history. Only published editions containing that player are included. The returned rows cover the player's own entrants, their teams and opponents, and the matches they played. Pro League names from active Discord aliases can match entrants that lack a Discord ID. An unknown player returns an empty list. When a Pro League Championship team has no final scores, opening Pro League history also reads its published bracket to resolve a finalist who advanced on semifinal scores.

## 1. What the sheets contain

About 84,000 filled cells across 62 tabs in eight workbooks, of which roughly 30,000 are formulas and 31,500 are one
scratch tab. The cells fall into four groups, and only the first belongs in tables:

| Group | Examples | Treatment |
| --- | --- | --- |
| Raw inputs | Round scores, match scores, rosters, seeds, fields, typed standings | Stored in tables |
| Derived values | Totals, best-3, standings, winners, advancing players, rankings | Calculated by the database, never stored |
| Lookups | `Discord IDs` tabs, `Field!B:C`, `Global Ratings` | Folded into entrant rows and edition settings |
| Not results | `Help`, `Checklist`, `Shotgun Template`, helper tabs, Lightning Cup `Sheet6`/`Sheet7` | Not imported |

Lightning Cup `Sheet6` is a pasted export of the `bracket_picks` table that already lives in Supabase, and `Sheet7`
is a pick-share tally over it.

### Result shapes

| Shape | Where it appears |
| --- | --- |
| Head-to-head match with per-game scores | Championship, Masters (qualifiers and bracket), Lightning Cup, World Open, World Cup (group and bracket, between teams), Super League (season, playoffs, promotions, qualifier brackets) |
| Stroke leaderboard with rounds | Pro League stages, All-Stars and Championship; The Noptational |
| Group table | World Cup groups; Super League divisions |
| Field, seeds and rosters | Championship `Field`, Lightning Cup `Seeds`, World Open sign-ups, Super League qualifiers and divisions, Pro League teams, World Cup rosters |
| Archived season leaderboard | `Ranked Seasons 1-6` (stored in the World Cup workbook) |

### Irregular values the tables hold

- Forfeits written as `F` / `W` in score cells (Championship, Lightning Cup, World Cup 2024), and `Bye` as an
  opponent.
- `-` used as "not played" in Masters and Championship game cells, and a sudden-death column in Masters.
- Over-par scores in The Noptational typed as text, `(+)1` to `(+)4`. They are stored as positive integers.
- Names carrying a second handle on a new line (Noptational) and spelling differences between tabs.
- World Cup standings (`Pts`, `Diff`, `W-L-T`) are typed in, not calculated; the 2024 header reads `W-L-S`.
- Super League Season 7 placeholder matches for withdrawn players: `0, 0` against `−1, −1`, and rows of all zeros.
  They are not results: the importer stores each as a void match with no scores (decision 7 in section 7).
- Empty tabs: Pro League `Season 8, Championship`; Super League `Season 4` has matchups but no scores.

## 2. Tables

All in `public`, prefixed `results_`. Created by `supabase/migrations/20261204165103_add_results_tables.sql`.

| Table | One row per | Natural key | Notes |
| --- | --- | --- | --- |
| `results_competitions` | League or event | `competition_key` | `kind` is `league` or `tournament`; `route_path`; `sort_order` |
| `results_editions` | Season or year | `competition_key`, `edition_key` | `label`, `ordinal`, `status` (`draft` / `published` / `locked`), `settings` |
| `results_stages` | Part of an edition | `edition_id`, `stage_key` | `format` (`stroke` / `bracket` / `round_robin` / `field`), `rules` (see section 5) |
| `results_stage_rounds` | Round column of a stroke stage | `stage_id`, `round_key` | `round_group` is the week or level the round counts towards; `round_order` |
| `results_teams` | Team in an edition | `edition_id`, `team_key` | `name`, `sort_order`, `details` |
| `results_entrants` | Player in an edition | `edition_id`, `name_key` | `display_name` exactly as shown, `discord_user_id`, `team_id`, `seed`, `details` (sign-up answers, aliases) |
| `results_stage_entries` | Entrant, team or match result placed in a stage | `stage_id`, `entry_key` | `group_key` (division, group, region, week), `seed`, `slot`, `display_name`, `withdrawn`, typed standings (`typed_points`, `typed_diff`, `typed_record`), feeder link (`from_match_id`, `from_outcome`) |
| `results_matches` | Head-to-head match | `stage_id`, `match_key` | Each side is an entrant, a team, a bye, or the winner or loser of an earlier match; `score_a` / `score_b`; the text typed in a score cell; `outcome` (`normal` / `forfeit` / `void`), `forfeit_side`, `winner_override`, `notes` |
| `results_match_games` | Round, sudden-death hole or set of a match | `match_id`, `kind`, `game_number` | `score_a`, `score_b` and the text typed, if any |
| `results_stroke_rounds` | One player's score for one round | `stage_id`, `entrant_id`, `round_key` | A blank cell has no row |
| `results_archived_rankings` | Row of an archived leaderboard | `competition_key`, `season`, `position` | `rank`, `discord_user_id`, `player_name`, `rating` |

Choices that hold throughout:

- **Display names stay per edition.** The name on the entrant row keeps each page identical to its sheet. Identity
  across events comes from `discord_user_id`. Entrants with no ID in the sheets stay unlinked.
- **`name_key` is the natural key of an entrant**: the name lower-cased with white space collapsed, so the same
  player on two tabs of one workbook is one row even where the capitals differ. A spelling a tab uses that differs
  from the entrant's name is kept on that tab's stage entry (`display_name`).
- **Scores are integers.** `F`, `W` and `-` are kept as text beside the integer columns so a page can print them
  back, and a forfeit is an explicit outcome naming the side that forfeited.
- **Feeder links replace advancement formulas.** A match side, or a stage entry, records which earlier match it
  comes from and whether it takes the winner or the loser. Links may cross stages of one edition (winners bracket
  to losers bracket, brackets to divisions).
- **Every reference stays inside one edition.** Composite foreign keys carry `edition_id`, so a match cannot name an
  entrant, team or feeder match of another edition.
- **A rule is data.** What differs between competitions (how many rounds count, who wins a level score, the
  difference cap) is a key in `results_stages.rules`, read by the calculations.

### Security

Following `docs/supabase-security-model.md`: row security is enabled on all eleven tables with no policy, every
privilege is revoked from `PUBLIC`, `anon` and `authenticated`, and only `service_role` holds table privileges. The
calculation views are security-invoker views granted to `service_role` only, and `EXECUTE` on the two bracket
functions is granted to `service_role` only. The published-edition read below is the public entry point.

## 3. Published tournament pages

Masters, Championship, Noptational, World Open, Lightning Cup, World Cup, Super League and Pro League read
one edition at a time through `published_tournament_results(p_competition, p_edition)`. The same read supplies
the Championship qualification calculations and the tournament match, export and broadcast views. The browser
uses the site's publishable key. Anonymous and authenticated visitors can read an edition when its status is
`published`. A draft, locked or missing edition returns null. The function exposes selected results fields,
including the profile links and golf statistics used on the pages. Raw registrations and other private metadata
remain behind the existing table grants.

The publication migration lists the 20 verified archive editions explicitly. New editions start as drafts.
The World Open draw-release flags and seeded field order and the Masters qualification list order come from
the verified 2026 workbooks. The import adapters also retain this layout for local rehearsals.

Server-side jobs read the same database with the service-role key, through the tables and calculation views
(`bot/results-database.js`), and use `published` editions only: the Super League standings post of the Discord
global-ranks bot (`bot/super-league-standings.js`), the tournament feed of the GPI (`bot/tournament-gpi.js`, see
`docs/gpi-automation.md`) and the Pro League alias suggestions (`bot/proleague-player-aliases.js`). The Worker's
Lightning Cup live-score route takes a match's two competitors from `published_tournament_results`. The site-wide
Action Logs page lists Results Editor saves beside visibility and season-configuration changes through
`list_admin_actions` and undoes them with `results_admin_undo`; saves made in the earlier Google Sheet editor
stay in the list as history without an undo. No page, bot or Worker route used by the site reads the tournament
Google Sheets.

Player profiles, the homepage and GPI rankings have their own data sources and release scopes.

## 4. Admin editing

The Results Editor in the admin dashboard (`/admin/?section=results-editor&eventKey=<competition>`) reads and writes
this database for all eight competitions. It is the only editor: the earlier Google Sheet editor page
(`/admin/tournament-results.html`) forwards to it, and the dashboard no longer links to the spreadsheets. A save is
live on the public page at once, because both read the same rows.

Created by `supabase/migrations/20261207053744_add_results_row_versions_and_admin_log.sql` and
`20261207053746_add_results_admin_editor_functions.sql`. The page is `admin/results-database.html`; its rules are in
`admin/results-database-core.mjs` and are tested by `npm run test:results-editor` and
`supabase/tests/results_admin_editor.sql`.

| Function | Edits | Used for |
| --- | --- | --- |
| `results_admin_editions`, `results_admin_edition`, `results_admin_actions` | Nothing (reads) | Edition list, one edition's rows with row versions, the change log |
| `results_admin_set_match_games` | Games of one match | Super League rounds (they decide the result); Masters rounds and sudden death, Championship rounds and Lightning Cup sets (detail beside the match score) |
| `results_admin_set_match_result` | Score, typed score text (`F`, `W`, `-`), outcome, forfeit side, winner override | Every bracket and group match; void and forfeit in any stage |
| `results_admin_set_stroke_rounds` | Round scores of a stroke stage | Pro League, All-Stars, The Noptational |
| `results_admin_add_stroke_player` | A player entered in a stroke stage, without a team, after the last listed player | Pro League solo players |
| `results_admin_set_entry_withdrawn` | Withdrawal of a round-robin player; their matches become void | Super League |
| `results_admin_set_entry_standings` | Typed points, difference and record of a group entry | World Cup groups (`standings` = `typed`) |
| `results_admin_set_match_team` | The team in an open side of a bracket match (empty, or labelled as a slot) | World Cup 2026 wildcard places in the Round of 16 |
| `results_admin_world_cup_rosters` | A World Cup year's teams, each with its stored flag and its players (read) | The editor's World Cup Rosters tab |
| `results_admin_add_world_cup_team` | A new two-player team in a World Cup year: name, flag and both players by Discord user ID, made whole in one logged action | World Cup Rosters tab, Create team |
| `results_admin_add_world_cup_year` | The next World Cup year as a draft with no stages, so its rosters can be built before it is played (cannot be undone) | World Cup Rosters tab, Add year |
| `results_admin_set_edition_status`, `results_admin_set_edition_complete` | Draft or published; the complete mark of a stroke-play event | Every competition |
| `results_admin_undo` | The rows of one logged action, back to their values before it | Every save |

- Each function is granted to `authenticated` only and begins with `private.require_admin_actor()`: a live session, a
  canonical Discord identity, and a current administrator role from a completed member scan. The results tables keep
  deny-all RLS; nothing is written from the browser except through these functions.
- Every edited row carries a `row_version`. A save sends the version it read; if the row changed in between, the save
  is refused (`PT409`) and nothing is written, so two admins cannot overwrite each other without seeing it.
- Each save writes one row to `private.results_admin_action_logs` with the whole rows before and after. Undo restores
  them only while the rows still hold the logged values, runs once, and is itself logged. Bracket score and game
  edits also record both resolved sides. Undo requires the same sides in the same positions. Older bracket edits
  without a recorded pairing remain available as history.
- A locked edition is read-only. Editing a past season, a finished event or an earlier stage is allowed and asks for
  confirmation first.

Not built yet; these still need a migration or an import: creating a season, year, stage, round, bracket or
schedule; adding entrants to a match stage; renaming or removing entrants; teams and rosters; linking an entrant to a
Discord account; changing stage rules.

The Worker's `/admin/tournament-results` routes, `tournament_admin_events.sheet_id` and `source_ranges`, and the
Google service account are no longer used by the editor. They are retired separately, after the remaining sheet
readers (the Super League standings bot, the tournament GPI job and the World Cup data script) read this database.
Results typed into a spreadsheet after its import are not in this database and must be entered again in the editor.

## 5. Calculations

Created by `supabase/migrations/20261204165105_add_results_calculations.sql`. Nothing is stored. Each rule below
was read from the formulas in the workbook snapshots.

### Stroke stages

| Relation | Returns |
| --- | --- |
| `results_stroke_player_totals` | Per player: counting scores, total, rank, position in a sorted list |
| `results_stroke_player_group_totals` | Per player and week or level: total, rank, position |
| `results_stroke_team_totals` | Per team: sum of its players' totals, rounds counted, rank, position |
| `results_stroke_team_group_totals` | Per team and week or phase: sum of its players' group totals |

| Stage rule | Meaning | Set for |
| --- | --- | --- |
| `counting_rounds` | The lowest N rounds are summed; absent means every round | Pro League stage 3, All-Stars 2 |
| `require_counting_rounds` | Fewer than N rounds scores 0 | All-Stars |
| `blank_unplayed_total` | A player with no round has no total, instead of a total of 0 | Pro League stage |
| `total_scoring` = `none` | No player or team total | Pro League Championship |
| `group_scoring` | `sum` (default) or `min` of the rounds in a week, level or phase | `min` for Pro League Championship |
| `blank_unplayed_team_group` | A team none of whose players has a round in the phase has no phase total, instead of 0 | Pro League Championship |

A player's stage entry may also carry `details.team_counting_rounds`: that player gives the team their lowest N
rounds instead of the stage's number, while their own score is unchanged.

A total of exactly 0 that comes from real rounds is a total like any other and is ranked (decision 8). A blank
means only that nothing was played: a `sum` week or level with no round in it is always blank, and the two
`blank_unplayed` rules say the same of a stage total and of a team's phase total.

- **Pro League stage.** Player score is the sum of the three lowest rounds played (`SMALL` 1 to 3 of eight); a week
  is the sum of its two rounds; a team is the sum of its players. A player belongs to a team per stage, because
  rosters change between stages. Rankings are positions in the list sorted by total, blanks last. In Season 5 one
  team played with three scoring players and its total formula adds each one's fourth-lowest round; the importer
  reads that from the formula and sets `team_counting_rounds = 4` on those three players.
- **All-Stars.** The two lowest of four rounds, and 0 until two rounds are entered.
- **Pro League Championship.** A player's semifinal and final figures are each the lower of that phase's two
  rounds; the team figure is the sum over its players.
- **The Noptational.** The total is the sum of every round. The per-level totals on the totals tab are typed in the
  sheet, not formulas; the database derives them as the sum of the level's rounds.

### Matches decided by games

`results_match_game_results` gives, per match of a stage whose rules set `match_scoring = games`, the games won by
each side, each side's difference and `W` / `L`. `results_round_robin_standings` sums them per entrant.

| Stage rule | Meaning |
| --- | --- |
| `game_winner` | `lower` (default) or `higher` round score wins the game |
| `diff_cap` | Floor for the per-round difference; Super League uses −5 |
| `pending_rule` | `all_blank`: no result until any round score is entered. `first_blank`: no result until side A's first round is entered. The adapter picks the one the tab's formula uses |
| `blank_score` | How a blank round compares with a filled one. `zero`: as 0, which is what the cell-by-cell formulas of Seasons 4 to 6 do. `high`: above every number, which is what the range formulas of Season 7 do (`COUNTIF(M2:O2<V2:X2,TRUE)`): a `0` typed against a blank takes that game. The only real row that shows it is now a void match, so the rule is held by the synthetic fixture and the database test |

The difference always reads a blank as 0, and a match level on games is a loss for both sides.

A match whose `round_code` is `tiebreak` counts in the win–loss record of the standings but not in games won, games
lost or the difference. Season 5 has one: a match typed under the schedule, which only the win and loss formulas of
its two players were stretched to count.

A match whose `outcome` is `void` is not a match for any calculation: `results_match_game_results` returns it with
`is_void` set and no games, difference or result, and the standings count nothing from it for either player. A
stage entry marked `withdrawn` still has a row in `results_round_robin_standings`, with `withdrawn` set and an
all-zero record, so a page can list the player as withdrawn. The view calculates no rank for anyone (the sheet
lists players by their division number and does not rank them either); a page that orders a division leaves the
withdrawn rows out of the order.

### Seed points

`results_entrant_seed_points` reproduces `SUM(0 − nine-hole best, 0 − eighteen-hole best, best rating,
VLOOKUP(peak rank, Global Ratings))` from the entrant's `details.signup` and the edition setting
`global_rating_scale`, and orders seeds by points (high first), nine-hole and eighteen-hole bests (low first), best
rating (high first), then sign-up order.

### Brackets

`results_bracket_state(edition_id)` returns every match of an edition with both sides filled in through the feeder
links, its status (`pending`, `played`, `forfeit`, `bye`, `void`), winner, loser and running match number. A
match is decided, in order, by: a void match (no winner unless an override names one); a forfeit (the other side,
unless overridden); `winner_override`; the match scores; a bye. For stages scored by games, the bracket
uses the games won by each side and honors the stage's pending rule.

| Stage rule | Meaning |
| --- | --- |
| `score_required` | `both` (default): both scores must be entered. `either`: one is enough and the blank counts as 0 (Masters) |
| `tie_winner` | The side a level score goes to. The sheet formulas are `IF(a>b, player 1, player 2)`, so the importer sets `b` |

`results_stage_placements(edition_id)` returns the stage entries that are filled by a match result, for example
Super League divisions seeded from the qualifier brackets.

## 6. Rollout

1. Merge the subpage restyle, then branch this work from `main`.
2. Schema, importer and parity check, on the local stack only. **(This phase.)**
3. Read functions and page changes, one competition at a time, each behind a switch that can fall back to the sheet.
4. New admin editor for that competition.
5. Cut over per competition: freeze the sheet, run the final import, confirm parity, flip the page and editor.
   Finished events first (Masters, Championship, Noptational, World Open, Lightning Cup, World Cup), then Super
   League, then Pro League, which has the most formulas and is live.
6. Remove the Worker sheet routes, the range registry and the Google secrets once nothing reads them.

### One-time production workbook import

The manual `One-time tournament results import` workflow runs on `main` in the `github-pages` environment.
It uses the existing Supabase service credential for project `kwaprkwemtxizorpnrzq`. The eight private
December 4 exports are identified by SHA-256 in `scripts/results/production.mjs`. The website continues
to use its existing data sources.

1. Dispatch `results-import.yml` with `operation=prepare` to create the private `results-import-20261204`
   Storage bucket. Verify the linked project's ref and that ordinary API roles have no read policy on its objects.
2. From the linked clean checkout, upload each frozen workbook with the native Storage CLI. For example,
   `supabase storage cp --experimental --linked /private/path/masters.xlsx ss:///results-import-20261204/masters.xlsx`.
   Use the eight manifest names with the `.xlsx` extension. Keep the source files out of Git and Actions artifacts.
3. Dispatch `results-import.yml` with `operation=import`. All eight downloads and checksums pass before
   the first results write. The workflow claims an empty results database, loads each workbook, then reads all
   eleven results tables and compares their counts and the workbook calculations against the rehearsal.
   The expected outcome is 23,747 comparisons and 113 documented differences. Public job logs contain counts.
4. A failed or interrupted import can be resumed with **Re-run failed jobs** on the original Actions run.
   A receipt in the private bucket records the run that owns the import. After verification succeeds, further
   import dispatches only verify. For independent readback, dispatch `operation=verify`.
5. After that readback passes, remove each of the eight staged `.xlsx` objects with
   `supabase storage rm --experimental --linked ss:///results-import-20261204/<name>.xlsx`. Retain the receipt.
   Future workbook-level verification requires staging the same files again.

## 7. Decisions (agreed 4 December 2026)

1. **Ranked League:** import the archived Seasons 1–6 leaderboard only. Live TeamUp-backed seasons stay as they are.
2. **Sign-up answers:** imported as entrant details so seeds can be reproduced.
3. **Derived values:** calculated in the database, not stored.
4. **Cutover:** freeze each sheet and switch that competition in one step.
5. **Missing history:** not included. Super League Seasons 1–3 and earlier years of the single-year events are not
   in these workbooks and no other source has been named.
6. **After cutover:** the Google Sheets are kept as a read-only archive.
7. **Super League withdrawals.** A player who withdraws has every match voided, including any already played, so
   the round robin stays fair, and voided matches do not count in the standings at all. In the Season 7 sheet this
   affects six players (three in Division 1, three in Division 3) and 48 placeholder matches, which the sheet's
   formulas count as 2–0 wins for the opponent. The rest of the division is then a round robin among the players
   who stayed.

   As built: the stage entry is marked `withdrawn`, and each of that player's matches is stored with
   `outcome = void`, no winner and no game rows; the typed placeholder scores are not kept. The importer finds a
   withdrawn player from the sheet alone: every scored match of theirs is a placeholder row (all `0` against all
   `0`, or all `0` against all `−1`) and they hold the zeros at least once. The three Division 1 rows between two
   withdrawn players, which the sheet credits to one of them, are void like the three Division 3 rows. The sheet
   has no other marker for a withdrawal, so a player who withdraws after playing real matches cannot be found by
   the importer: that entry and its matches are set by hand (the admin editor of a later phase).

   This is a deliberate difference from the sheet, and the parity check expects it exactly. Each of the 14 active
   players in Divisions 1 and 3 has 3 fewer match wins and 6 fewer game wins than the sheet's standings cell, and a
   difference 6 higher (for example 9–0, 18–3, −24 becomes 6–0, 12–3, −18); match losses are unchanged, Division 2
   is unchanged, and the order within a division cannot move because the change is the same for everyone. One
   active player also has 1 fewer game loss: their placeholder row carries a stray third `0` on the withdrawn
   side, which the Season 7 formula counts as a game lost against a blank. The six withdrawn players have no
   standings cells to compare. Any other Season 7 difference would be reported as a mismatch; there is none.

   Scope: Super League round robins only (season and promotions tabs). Bracket walkovers written `F` / `W`
   (Championship, Lightning Cup, World Cup 2024 bracket) stay forfeits with a winner, and World Cup group
   standings stay as typed.

8. **Even-par totals count** (owner, 4 December 2026). The Pro League formulas show every total of 0 as blank,
   `IF(SUM(...)=0,"",SUM(...))`, to keep unplayed rows empty. That also hides a real total of exactly 0, which is
   an oversight: scores in this league are rarely around even. The database counts a real 0 and ranks it, for the
   stage total and for a week total alike. In the snapshots this is one player, three times: a stage total in
   Season 6 Stage 1 (rounds +7, −1, −6, +7, best three 0, now ranked 66th, which moves the player below to 67th),
   and two week totals (Season 6 Stage 3 week 1, +4 and −4; Season 8 Stage 1 week 1, +2 and −2). No stage total,
   team total or weekly top list changes because of the week totals.

   A `0` can also be a placeholder. The same player's Season 6 Stage 2 week 3 is typed `0` and `0`, and the owner
   has ruled those are placeholders for a week that was not played. Nothing in the sheet tells the two apart, so
   the importer does not guess: `PLACEHOLDER_SCORES` in the Pro League adapter lists those two cells with the
   value they must still hold, they are left out of the import with a warning each time, and if either cell has
   changed nothing is left out and the import says so. Any other typed `0` is a round.
9. **Sheet faults are corrected, not copied** (owner, 4 December 2026). Where the parity check found a sheet
   value that breaks the sheet's own rule (section 9), the database value stands and the pages will show it. The
   Noptational player whose level totals were never typed is confirmed: those four rounds count.

## 8. Importer

`scripts/results-import.mjs`, with its parts in `scripts/results/`. No dependency beyond Node.

| Part | Role |
| --- | --- |
| `xlsx.mjs` | Reads an `.xlsx` snapshot: values, formulas (shared formulas expanded) and tab names |
| `adapters/<workbook>.mjs` | One per workbook. Turns the tabs into a document: raw-input rows by natural key, plus the list of formula cells and the question that reproduces each |
| `document.mjs` | The document: competitions, editions, stages, rounds, teams, entrants, entries, matches, games, stroke rounds, archived rows, expectations, explanations, warnings |
| `load.mjs` | Upserts a document on the natural keys in dependency order, then removes rows of the imported editions that the document no longer has. Editions the document does not mention are untouched |
| `database.mjs` | PostgREST client. Local commands use the loopback URL from `supabase status`. The manual workflow uses a separate client pinned to the production project |
| `parity.mjs` | Asks the database for every derived value and compares it with the sheet's value |
| `synthetic-workbooks.mjs` | Invented workbooks in each real layout, used by the tests and the synthetic parity run |

```bash
node scripts/results-import.mjs emit <workbook> <file.xlsx> [--json]
```

```bash
node scripts/results-import.mjs load <workbook> <file.xlsx>
```

```bash
node scripts/results-import.mjs parity <workbook> <file.xlsx> [--json] [--max-differences N]
```

```bash
npm run results:parity:synthetic
```

`<workbook>` is one of `masters`, `championship`, `noptational`, `worldopen`, `lightningcup`, `worldcup`,
`superleague`, `proleague`. `emit` only reads the file. `load` and `parity` write to the local stack. Workbook
snapshots are private data: they are never committed, and the tests use only the synthetic workbooks.

### Where each workbook lands

| Workbook | Competition key | Editions and stages |
| --- | --- | --- |
| Masters | `masters` | `2026`: `qualifiers` and `bracket` (both brackets, games per round, sudden death as its own game kind) |
| Championship | `championship` | `2026`: `bracket`, field seeded from `Field` |
| The Noptational | `noptational` | One edition per year in the tab name: `rounds` (stroke; rounds grouped by level) |
| World Open | `worldopen` | `2026`: `bracket`, seven rounds. Round-one pairings come from the helper tab's draw numbers and are stored as plain sides; later rounds are feeder links. The per-round "first to N" is in the stage rules |
| Lightning Cup | `lightningcup` | `2026`: `bracket`, sets as games; sign-up answers on entrants; `global_rating_scale` in edition settings; seeds and regions as stage entries |
| World Cup | `worldcup`, `ranked` | One edition per `World Cup YYYY` tab: `groups` (typed standings, matches between teams) and `finals`. `Ranked Seasons 1-6` becomes archived rows under `ranked`. 2026 has no workbook: see below |
| Super League | `superleague` | One edition per `Season N` tab: `regular` (round robin scored by games), `playoffs`; where the workbook has them, `promotions`, `qualifier-winners`, `qualifier-losers` and `divisions` (entries filled from qualifier results) |
| Pro League | `proleague` | One edition per season: `season` or `stage-N` (stroke), `championship`; All-Stars as its own edition `all-stars-<year>` |

World Cup 2026 was run on Challonge, not in the workbook. Migration `20261209012810_add_world_cup_2026.sql`
loads it in the same layout as the imported years: 24 two-player teams linked by Discord user ID, `groups` with
six groups of four and typed standings, and a 16-team `finals` bracket whose later rounds are feeder links. Four
Round of 16 sides are open slots labelled `Wildcard 1` to `Wildcard 4` (`details.a_label` / `b_label`); an
admin fills each with `results_admin_set_match_team` once the groups finish. Results after the migration are
entered in the Results Editor.

Each 2026 team keeps its flag code in `details.flag`. The Results Editor's World Cup **Rosters** tab lists a
year's teams from these rows and creates new ones (a country, which gives the flag and the name `Country N`, and
two Discord server members); **Add year** adds the next year as a draft so its rosters can be built ahead of
time. There is no player swap: a team is created whole, and undone from the action logs. Migration
`20261209014142_add_world_cup_rosters.sql` adds the functions.

Tabs not imported, each reported by the importer with its reason: `Help`, `Checklist`, templates, helper tabs,
Lightning Cup `Sheet6` / `Sheet7`, and empty tabs.

## 9. Parity check

For every formula cell on an imported tab the adapter either states the database question that must give the same
value, or states why the cell is not compared (a label, a presentation helper, a sheet-only generator). A formula
cell with neither is reported as unexplained, so nothing is skipped silently. The report lists, per tab, cells
compared, differences with the cell reference and both values, and unexplained cells.

Workbooks with no formulas (World Cup) are checked as a round trip: what the database returns for each raw row must
equal the cell it came from.

Where the sheet itself shows why one of its values is off, the adapter states the cause and the report lists the
difference with it instead of failing. For rankings the cause has to prove itself: the check recomputes the
ranking with the stated fault applied (a player with no total formula, rows a formula does not read) and accepts
the cause only if that gives exactly the sheet's value. For The Noptational, the level and final totals
must differ by exactly the strokes the sheet omitted. Any other difference fails the run.

A deliberate difference from the sheet is stated as an offset: the cell passes only if the sheet's value is higher
than the database's by exactly that amount, and fails otherwise, including when the two are equal. The Super
League adapter takes each offset from the sheet's own match cells on the void rows, so the expectation is what
the sheet's formulas count for that player, not a number written into the adapter.

The same check runs on the synthetic workbooks:

- `npm test` runs `test:results-import`: the workbook reader, the document, every adapter (each formula cell
  compared or explained, each tab imported or skipped), and the loader against an in-memory database, twice, to
  prove the load is idempotent.
- `npm run results:parity:synthetic` loads the synthetic workbooks into the local stack under a `synthetic-`
  prefix, runs the comparison through the real views and functions, and removes them again.
- `npm run dev:check` runs `supabase/tests/results_database.sql`: grants and row security, keys and constraints,
  and each calculation on hand-written rows with expected values worked out independently of the importer.

### Status on the real workbooks

Run on 4 December 2026 against the snapshots downloaded that day, on the local stack, after a full migration
replay. Every workbook passes: no unexplained difference and no formula cell without a stated reason. Loading each
workbook a second time changes nothing.

| Workbook | Cells compared | Differences | Result |
| --- | --- | --- | --- |
| Masters | 74 | 0 | Exact |
| Championship | 448 | 0 | Exact |
| The Noptational | 353 | 4, each with a cause | Sheet faults, below |
| World Open | 295 | 0 | Exact |
| Lightning Cup | 757 | 0 | Exact |
| World Cup and Ranked archive | 2,840 | 0 | Exact (round trip; the workbook has no formulas) |
| Super League | 6,402 | 43, each expected | Exact everywhere except the Season 7 standings, which differ by decision 7 |
| Pro League | 12,578 | 66, each with a cause | Sheet faults and even-par totals, below |

Differences. In each the database value follows the rule and the sheet value does not:

- **Super League Season 7, 43 cells: deliberate (decision 7).** The standings of the 14 active players in
  Divisions 1 and 3: match wins (sheet 3 higher), games won (sheet 6 higher) and difference (sheet 6 lower), plus
  one games-lost cell (sheet 1 higher). The check accepts each cell only if the sheet is higher by exactly what
  the sheet's own formulas credit that player from void rows; anything else is an unexplained mismatch. The 48
  void rows (384 match cells) and the six withdrawn players' standings rows (30 cells) are not compared, which is
  why fewer cells are compared than the 6,816 of the first run, where the placeholder scores were imported as
  typed and every cell matched.

The rest are sheet faults:

- **The Noptational, 1 cell.** One final total is 3 strokes too low in the sheet: that player's Level 3 total is
  typed as the text `(+)3`, which the sheet's `SUM` skips.
- **The Noptational, 3 cells.** One player's Level 1 and Level 2 totals were never typed, though the four round
  scores are on the rounds tab, so the sheet shows a final total of 0.
- **Pro League Season 6 Stage 1, 27 cells.** Three solo players have round scores but no total formula in column
  D, so the sheet gives them no total and no rank; a fourth has a real total of 0, which the formula shows as
  blank (decision 8). The database ranks all four, which moves five other ranks by one and reorders the tail of
  the full ranking list.
- **Pro League week totals of exactly 0, 2 cells** (Season 6 Stage 3, Season 8 Stage 1): blank in the sheet, 0 in
  the database (decision 8). The two placeholder zeros of Season 6 Stage 2 are not imported, so that week is
  blank on both sides.
- **Pro League Season 6 Stage 2 (20 cells) and Season 8 Stage 1 (17 cells).** The "Top 10 Overall Players" formula
  reads solo-player rows only down to row 76. Solo players listed below that row are missing from the sheet's top
  ten; the database includes them.

Formula cells not compared, with the reason the importer reports for each:

- Presentation only: team-colour lookups beside lists, repeated colour cells, labels written as formulas, rows of a
  list or table with no name in them, schedule generators.
- Pro League solo-only ranking list (910 cells): a filtered copy of the full player ranking, which is compared.
- Pro League Championship stage winners and wildcard standings (124 cells) and bracket display (8 cells): a
  qualification summary across the three stages of a season. Not reproduced in phase one.

Things the importer reports rather than hides:

- Pro League Season 2 lists one name twice among the solo players, with different rounds. The sheet ranks the two
  rows separately, so they are imported as two entrants that show the same name.
- Super League Season 7: one Discord ID in the `Discord IDs` tab is given to two different names. The second is
  left unlinked.

## 10. Where the build differs from the draft design

| Draft | Built | Why |
| --- | --- | --- |
| `outcome` of `played / forfeit / bye / void / pending` and a stored `winner_side` | `outcome` is `normal`, `forfeit` or `void`; byes are side flags; pending, played and the winner are derived by `results_bracket_state` | Winner and status are derived values (decision 3). A bye is a property of a side, and a bye can itself be the "loser" that feeds a losers bracket |
| Scores as integers plus an outcome | Also `score_a_text` / `score_b_text` on matches and games | So `F`, `W` and `-` print back exactly |
| Round order on `results_stroke_rounds` | Separate `results_stage_rounds` table | Round columns, their order and their week or level exist before any score does, and the calculations group by them |
| Stage entries with a `withdrawn` flag | Built, and entries also gained `entry_key`, `display_name`, a per-stage team, typed standings and feeder links | Needed by Pro League rosters, World Cup groups and Super League divisions. An entry filled from a match result cannot be withdrawn |
| Edition keys such as `season-8` | The season number or year as text (`8`, `2026`); All-Stars is `all-stars-<year>` | Matches the tab names. Whether All-Stars belongs inside a season is an open question |
| Competition `kind` values | `league` or `tournament` only; the Ranked archive is competition `ranked`, kind `league` | Nothing needed a third kind |
| Pro League Championship "bracket scores as matches" | A stroke stage with `group_scoring = min`; the qualified teams and champion typed on the tab are kept in edition `settings.championship` | The tab holds rounds per player, not matches. Its wildcard standings and stage-winner summary read across stages and are not reproduced yet |
| Brackets: "winner is the side with the higher match score" | A level score goes to player 2, and Masters decides on one score | That is what the formulas do (`tie_winner`, `score_required`) |
| World Open "seven rounds" | Round-one pairings are read from the helper tab's random draw | The Results tab only references the helper tab |
| Super League playoffs as feeder links | Playoff names are typed in the sheet, so they are stored as plain sides | Nothing in the sheet links them |
| Noptational "totals derived" | Only the final total is a formula in the sheet; level totals are typed and are derived here | Typed level cells that hold `DQ` or `Forfeit` are kept in the stage entry `details` |
| Decision 7: "withdrawn players get no rank" | The standings view has no rank column; withdrawn rows are returned with `withdrawn` set and an all-zero record | The sheet does not rank a division, so there is no rank to reproduce. The flag is what a page needs to leave them out of its order |
| Decision 7: the row with a stray third `0` "calculates the same" | It does not: the Season 7 formula gives the active player a game lost for it | A `0` beside a blank wins the game under the range formula. With the match void the game loss goes too, so that player has 1 fewer game loss than the sheet |
| Pro League totals reproduce the sheet's "0 is blank" formula | A blank means no round was played; a real total of 0 is counted and ranked (`blank_unplayed_total`, `blank_unplayed_team_group`) | Owner's ruling (decision 8): the formula hides an even-par total by oversight |
| "A blank round counts as 0" | True of the cell-by-cell formulas only; the Season 7 range formulas rank a blank above every number (`blank_score`) | Found on the real sheet: a `0` typed beside a blank wins that game |
| Standings count every match alike | A `tiebreak` match counts in the win–loss record only | Season 5's formulas do this for one match |
| A team is the sum of its players' totals | A player can give the team more rounds than count for their own score (`team_counting_rounds`) | Season 5's formula for a three-player team |
| One entrant per name in an edition | A name listed twice in one stage becomes two entrants with the same display name | Pro League Season 2 |

## 11. Open questions

1. **Sheet faults found by the parity check** (section 9): settled by decision 9. The database keeps the
   corrected values, so at cutover the pages change for the players concerned. The sheets themselves are not
   edited by this work; if they are to agree as an archive, the same corrections have to be typed there.
2. **Super League withdrawals (decision 7)** are applied. Two things follow for the cutover: the Season 7 page
   will show the active players of Divisions 1 and 3 with the lower records of section 7, and the typed
   placeholder scores are not in the database, so the withdrawn players' rows on the match list show no score.
3. **Pro League qualification summary.** The stage winners and wildcard standings on the Championship tabs are not
   reproduced. They need a rule for combining a season's three stages.
4. **All-Stars.** Imported as its own edition, `all-stars-<year>`. It could instead be a stage of a season.
5. **Super League Season 7 playoffs** hold a row typed `NO CONTEST` where a player's name would be. It is stored
   with its typed scores and no player on that side.
6. **The player listed twice in Pro League Season 2**, and the Discord ID shared by two Super League names: which
   entry is right is a question for the league.

## 12. Published read performance

`supabase/migrations/20261205182604_speed_up_published_tournament_results.sql` makes
`published_tournament_results` calculate only the requested edition. The function itself is unchanged; the
calculation views and `results_bracket_state` were rewritten to return the same rows faster:

- The stroke views also partition their rank and list-position windows by `edition_id`. A stage belongs to one
  edition, so the values are the same, and a filter on `edition_id` now reaches the base tables instead of being
  applied after every edition has been calculated.
- `results_stroke_player_group_totals` groups each player's rounds by week or level in one pass. The two team views
  sum one grouped pass over the player views instead of recalculating them once per team or per team and week.
- `results_bracket_state` finds match depths with a hash join over the feeder links and keeps its working state in
  arrays instead of rebuilding a jsonb value for every match.

The review used a local database with the eight original workbooks. All 20 published JSON responses were equal
before and after migration, including array order. The four stroke views, bracket state and stage placements
also returned identical rows. The archive check reproduced all 113 documented differences across 23,747 comparisons.

| Database execution time on the local archive | Before | After |
| --- | --- | --- |
| Median across all 20 editions, one request at a time | 362 ms | 16 ms |
| Slowest of the seven simultaneous Championship reads, across three runs | 517 ms | 49 ms |

The concurrent benchmark used separate connections with the anonymous role and a three-second statement timeout.
The database regression test in `supabase/tests/results_database.sql` compares the nine calculated arrays in
the public response against the complete views and functions on its own synthetic editions. It checks the public
fields and array order, including for editions with empty arrays.
