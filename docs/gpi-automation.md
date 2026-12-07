# GPI weekly automation

The `Internal Ranked League` GitHub Actions workflow publishes a complete Golf Power Index snapshot every Monday at 00:00 UTC. It can also be run manually with the `weekly-gpi` workflow option.

## Weekly sequence

1. Read the current Ranked League season from `season_configuration` in Supabase.
2. Read the newest stored match for the configured current season and create its TeamUp timestamp cursor.
3. Fetch only newer matches from that current season and upsert them into `internal_ranked_matches`. Older seasons are static replay inputs and are never fetched by the scheduled run.
4. Replay the complete stored ranked history into a new immutable PL/GPI run.
5. Read every tournament in `bot/tournament-gpi.js` whose status is `active` or `historical` from the Supabase results tables and copy its decided 1v1 matches into `internal_tournament_matches` (see "Tournament source" below). Events or rounds containing `qualifier` or `qualifiers` are excluded.
6. Replay the complete eligible tournament history into a new immutable tournament PL run.
7. Replay the complete stored ranked Elo history last.
8. Combine the newest ranked and tournament runs, save every display-ready GPI row, and atomically publish that run with `model = 'combined'`.

The combined run is the public snapshot. It remains marked `combined_building` while its rating rows are inserted and changes to `combined` only after every row succeeds. If a workflow fails before that change, visitors continue to see the preceding complete snapshot rather than a mixture of old and new results.

The Elo replay keeps match-by-match transitions in memory only. Each completed weekly run stores one current and peak Elo snapshot per player in `internal_ranked_elo_ratings`; `internal_ranked_matches` remains the canonical history for exact replays after corrected matches or calculation changes.

The date shown by the site comes from `config.ranking_at`, falling back to the run's `created_at` for older records. This keeps the public ranking date independent from workflow runtime while preserving the immutable run chronology.

The previous combined run identifies the comparison snapshot. The homepage and all GPI tables calculate rank movement as `previous rank - current rank`; positive movement uses the green Lucide up arrow, negative movement uses the red Lucide down arrow, and unchanged or new players show a gray dash.

The GPI page queries only the selected combined run and requests one 100-row range at a time. It fetches previous ranks only for those 100 player IDs. Loaded snapshot/page combinations are cached in memory for immediate back-navigation; the cache disappears with the browser page session, so a new visit always checks Supabase. The homepage reads the latest two combined runs and at most 100 rows from each to render its top-25 preview and deltas.

## First run and manual recovery

Before the first automated refresh, run `snapshot-current` once. It replays Elo without fetching data and publishes a baseline combined snapshot around the GPI runs already in Supabase. Then run `weekly-gpi` to fetch and publish the new snapshot. Those two snapshots allow the site to show the first rank deltas.

For existing Elo markers that predate combined snapshot storage, run the `snapshot-combined` workflow option. It publishes display-ready combined snapshots for the two newest markers without fetching or replaying any matches.

If a weekly run fails, fix the source or credential issue and rerun `weekly-gpi`. Failed partial replays are harmless because the site does not adopt them until the final Elo marker exists.

## Tournament configuration

Tournament eligibility is configured in `eventOrder` in `bot/tournament-gpi.js`:

```js
{ key: "world_championship_2026", name: "World Championship", status: "active" }
```

Use `active` for an event that should continue to refresh, `historical` for a completed event that should remain in the replay, and any other status to omit it. Qualifier events should additionally use a name, key, or phase containing `qualifier`; qualifier rows already stored in Supabase are also filtered by event and round labels during replay.

## Tournament source

`tournament-gpi.js fetch` reads the results database (`docs/tournament-results-database.md`), not the Google Sheets. Each event maps to a results edition in `resultsEventSources`; a key of the form `super_league_s<N>` reads Super League edition `N` without further configuration.

| Event | Competition and edition | Stages read |
| --- | --- | --- |
| `super_league_s<N>` | `superleague` / `N` | `regular`, `playoffs` |
| `world_open_2026` | `worldopen` / `2026` | `bracket` |
| `lightning_cup_2026` | `lightningcup` / `2026` | `bracket` |
| `world_championship_2026` | `championship` / `2026` | `bracket` |

- Only `published` editions are read, the same ones `published_tournament_results` gives the public pages. A missing, draft or locked edition, or an eligible event with no mapping, stops the fetch before anything is written, so stored matches are never replaced by an empty read.
- A match counts when `results_bracket_state` reports it `played` with a winner and both sides are players. Pending, `void` (every match of a withdrawn Super League player, decision 7 of the results design), forfeit and bye matches are left out. Lightning Cup is the one exception: its forfeits count as a win for the player who advanced, as they did when the feed read the sheet's Winner column (`countForfeits` in `resultsEventSources`). Super League scores are the games won from `results_match_game_results`; bracket scores are the typed match scores.
- A World Open pairing of two named players with no result yet keeps its place in the round's numbering and is reported as a "missing winner" warning, as before.
- Super League regular-season matches need a week and a division, so the Season 5 tiebreak match is not fed, as before. Promotions and qualifier stages are not read.
- `source_match_id` and `round_label` keep the values the sheet feed used: `week-<week>-<division>-<n>` and `Week <week> <division>` for Super League, `playoff-<n>` with the playoff name for its playoffs (from the row the match sits on, as on the public page, because the database stores no playoff round names), `r1-<n>` to `r7-<n>` with the round name for World Open, and the bracket match number with its round for Lightning Cup and the Championship.
- Discord IDs come from `results_entrants.discord_user_id`. An entrant without one is resolved by name from another edition of the same competition, then from active `player_league_aliases`. Unresolved players are reported as warnings; `--fail-on-unresolved` turns them into a failure.
- Each fetch deletes the stored rows of every eligible event and upserts the new ones on `match_hash`, so a second run leaves the same rows and no duplicates.
- `--dry-run` (with `fetch`, `replay` or `sync`) reads and calculates without writing; `sync --dry-run` replays the matches it has just read.

These jobs follow the database, so new results reach the GPI only once they are entered through the results admin editor.

## Secrets and verification

The `github-pages` Actions environment must provide:

- `NSSGOLF_SUPABASE_URL`
- `NSSGOLF_SUPABASE_SERVICE_ROLE_KEY`

The service-role key is used only by the server-side workflow. The static site continues to use the public Supabase client and read-only policies.

For local verification, run:

```sh
npm run test:internal-ranked
npm run test:tournament-gpi
```

Against the local Supabase stack only, with `NSSGOLF_SUPABASE_URL` and `NSSGOLF_SUPABASE_SERVICE_ROLE_KEY` set to its values, `node bot/tournament-gpi.js sync --dry-run` shows what the fetch would store and the resulting ratings without writing. The default URL is the production project, so always set the local URL first.

To inspect a production run, open the `Internal Ranked League` workflow and confirm that the final `Replay Elo history and publish the complete GPI snapshot` step succeeded.
