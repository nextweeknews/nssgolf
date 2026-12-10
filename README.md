# NSS Golf

## Golf Power Index

The ranked and tournament GPI refresh is automated every Monday at 00:00 UTC. See [the GPI automation runbook](docs/gpi-automation.md) for the replay order, snapshot behavior, tournament eligibility, secrets, and manual recovery steps.

## Supabase Auth

- Primary sign-in method: Discord OAuth via Supabase Auth (`signInWithOAuth` with provider `discord`)
- Canonical callback route: `/auth/callback`
- Current visible login UI: `/lightningcup/index.html`
- The owner preview (`npm run dev:owner`, port `8082`) signs in with production Auth, which must allow `http://127.0.0.1:8082/auth/callback` (or `http://127.0.0.1:8082/**`) in its redirect URLs. The local stack (`npm run dev`, port `8080`) uses synthetic accounts and needs no production setting.
- Optional runtime override for static deployments:

```html
<script>
  window.NSSGOLF_SUPABASE_CONFIG = {
    url: "https://YOUR-PROJECT.supabase.co",
    publishableKey: "sb_publishable_REPLACE_ME"
  };
</script>
```

## Local Supabase development

This repository is linked to Supabase project `kwaprkwemtxizorpnrzq`. The local stack uses the dedicated `5452x` port block so it can run alongside other Supabase projects on this machine.

```sh
npm run dev:reset
npm run dev
```

The site runs at `http://127.0.0.1:8080`. Use `http://127.0.0.1:8080/__local/login` to sign in as a synthetic admin or player; those accounts, their canonical Discord identities, and all seeded records exist only in the local stack. A reset also publishes invented results for the eight tournament pages. Authentication, membership checks, and edits use the local Supabase endpoint. The homepage's public leaderboards, archived standings, record summaries, and player names use production public data through a separate anonymous client that permits only GET/HEAD table reads. Season configuration also reads production so public previews use the active seasons. Team Up and public Google Sheets reads continue to use their live sources. Pages that read public sheets through the `small-mud-2771` Worker (Pro League, Super League, the tournament pages) reach it through the local server's GET-only `/__local/sheet` relay, because the deployed Worker rejects browser requests from the local origin; the relay forwards only anonymous sheet reads and never writes.

For fixture-only public data and local season configuration, start with `NSSGOLF_DEV_PUBLIC_DATA=local npm run dev`. That mode also turns the sheet relay off. This switch does not change authentication or editing targets, and production records are never copied into the local database.

To preview an unreleased Resort Team Up Worker, start `npm run proxy:dev:keychain` in the `nssobssources` repository on macOS, then run `NSSGOLF_DEV_RESORT_ORIGIN=http://127.0.0.1:8791 npm run dev` here. The browser receives the local origin only. Without the override, Resort requests use the deployed authenticated Worker.

Each server mode has one fixed port and one job, and the two review ports always serve the single working branch (see "One working branch, two preview ports" in `AGENTS.md`):

| Command | Port | Serves | Use it to |
| --- | --- | --- | --- |
| `npm run dev` | `8080` | Local stack: synthetic data, synthetic admin/player sign-in, edits | Test migrations and admin behavior, and cosmetic changes with simulated data |
| `npm run dev:owner` | `8082` | Production's current data, read-only, with the owner's real Discord sign-in | See exactly how the working branch will look in production |
| `npm run dev:live` | `8081` | Production public data, no sign-in | Only when asked; not part of the review workflow |

Open the previews at `http://127.0.0.1:<port>`; the owner server redirects `localhost` there. To serve the working branch from another checkout, stop that mode's server and start it again with `-- --root /path/to/checkout`; never move a mode to another port. If a mode's port is taken, the command stops and names the checkout or program holding it (`lsof -nP -iTCP:<port> -sTCP:LISTEN` shows the process). Starting a mode that is already serving the same checkout just reports its address.

To see the current branch with production's public data, run `npm run dev:live` and open `http://127.0.0.1:8081`. It needs no local stack and can run beside `npm run dev`. Pages there reach Supabase only through the local server's relay, which sends anonymous reads as GET or HEAD and refuses everything else, so the view cannot sign in or change anything. Public sheet reads use the existing local sheet relay. To view a checkout that does not have this command yet, add its path: `npm run dev:live -- --root /path/to/checkout`. Set `NSSGOLF_DEV_RESORT_ORIGIN=http://127.0.0.1:8791` to read Resort Team Up data from a locally running copy of that Worker instead of the deployed one.

To check the current branch's admin pages against production as one named owner, run `NSSGOLF_DEV_OWNER_DISCORD_ID=<numeric Discord user ID> npm run dev:owner` and open `http://127.0.0.1:8082`. It works like `dev:live`, and its relay also offers production's Discord sign-in. A session reaches the page only when production reports a linked Discord identity with that ID: any other account's session is signed out and never handed to the page. The owner's reads carry that session, so admin pages show what production shows the owner. Every write, storage and realtime request, and every other Auth route, is refused before it reaches production. Function calls are sent as GET, so PostgREST runs them in a read-only transaction. Production Auth must list `http://127.0.0.1:8082/auth/callback` (or `http://127.0.0.1:8082/**`) among its redirect URLs; that is a production Auth setting, not `supabase/config.toml`. Production matches those entries against the whole return address, query included, so the relay always sends it the bare callback and keeps the page to return to in a short-lived `nssgolf_owner_next` cookie, which the owner server adds back to the callback address. Keep `NSSGOLF_DEV_OWNER_DISCORD_ID` in your shell profile so the owner view starts with one command. `--root /path/to/checkout` works as it does for `dev:live`. The session is a real production session held by that browser profile, so sign out from the page when you are done.

Use `npm run dev:verify`, `npm run dev:check`, and `npm run dev:smoke` for the database and authorization gates, and `npm run dev:stop` to stop only the `nssgolf` stack while preserving its data volume. Create schema changes with `supabase migration new descriptive_name`, then verify them locally. Before any approved hosted change, inspect `supabase db push --linked --dry-run`; do not run a non-dry-run push until the PR has passed the workflow in `AGENTS.md`, independent review, and explicit release approval. Supabase CLI authentication remains in the native credential store, and secrets must not be committed to this repository.

## Team Up H2H Proxy

- Lightning Cup match popovers now load ranked head-to-head data from the external Cloudflare Worker at `https://empty-poetry-4be0.nextweekmedia.workers.dev/`.
- This repo remains GitHub Pages compatible because the Team Up proxy is no longer hosted from repo-local functions.
- Store the Team Up secret only in the Cloudflare Worker secret named `NSSGOLF_TEAMUP_API_KEY`. Do not expose it via browser JavaScript or a public runtime config block.

### Tournament admin edit Worker

The Sheets Worker exposes a public read-only `GET /admin/tournament-results?eventKey=...` route and an authenticated `POST /admin/tournament-results` route. Before deploying them:

1. Enable the Google Sheets API, create a Google service account, and share each configured tournament spreadsheet with that service-account email as an Editor.
2. Before changing the database, store `GOOGLE_API_KEY`, `YOUTUBE_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, and `SUPABASE_SECRET_KEY` with `npx wrangler secret put NAME --config worker/wrangler.jsonc`. `SUPABASE_SECRET_KEY` must be a server-side Supabase secret key used by the Worker-only audit and match-state RPCs. Do not place any of these values in the repository.
3. In one coordinated release window, apply the reviewed Supabase migration, run the updated Discord member scan so it records a completed role-assignment generation, and immediately deploy the Worker. The hardened database revokes the old browser lifecycle/match-state paths, while the new Worker requires the new RPCs, so either half deployed alone temporarily blocks those writes.
4. Confirm the Discord scan completed successfully, then deploy the static website last so browsers begin using the Worker-only paths after both server components are ready.

Migrate the existing Google and YouTube plaintext bindings before the first repo-based deployment. The admin route uses the service account for both Sheets reads and writes; the legacy public read proxy continues to use `GOOGLE_API_KEY`. Admin authorization uses the caller's Supabase access token and the publishable project key.

The source, editable-score, and formula ranges for the first rollout events are recorded in [the tournament admin edit range inventory](docs/tournament-admin-edit-ranges.md). The Worker accepts writes only within the configured editable-score ranges.

Authenticated Discord admins can open an event's results editor from its public-page top-bar **Edit** control or from the `/admin/` dashboard sidebar. The editor reads and writes the Supabase results database through the admin-only `results_admin_*` functions ([Admin editing](docs/tournament-results-database.md#4-admin-editing)), so a save shows on the public page at once; it no longer writes to the Google Sheets, and `/admin/tournament-results.html` forwards to it. Older clients can still reach the Worker's spreadsheet routes during the rollout. Public and non-admin users do not see the top-bar control, and every save is independently authenticated and authorized in the database.

## Discord Member Scan Bot

This repo includes a small `discord.js` script for scanning all members in the NSS Golf Discord server and storing them in Supabase.

### Data model

Discord roles are stored as a many-to-many relationship:

- `discord_guild_members`: one row per Discord user in the server
- `discord_roles`: one row per Discord role in the server
- `discord_member_roles`: one row per member-role assignment

This supports an indeterminate number of roles per player.

### Supabase setup

The linked project schema is managed by the versioned Supabase migrations. For a new environment, apply those migrations before running the bot. `bot/discord-member-schema.sql` remains an idempotent bootstrap reference, but it is not part of the linked production release path.

Do not expose the service-role key in browser JavaScript.

Use a Supabase secret key (`sb_secret_...`) or legacy `service_role` JWT key for `NSSGOLF_SUPABASE_SERVICE_ROLE_KEY`. Do not use the publishable key or legacy anon key; those run as low-privilege roles and will fail RLS when the bot writes scan rows.

### Discord setup

1. Open the bot application in the Discord Developer Portal.
2. Go to **Bot**.
3. Enable **Server Members Intent** under **Privileged Gateway Intents**.
4. Invite the bot to the server with the `bot` and `applications.commands` OAuth scopes.

The scheduled scanner reads Discord members and roles. It can run with or without `Manage Roles`. It refuses to run if the bot has `Administrator`.

The bot does not need the Message Content intent for this scan.

### NSSR server

The same bot serves NSSR (`1550493522451234847`). Keep `DISCORD_GUILD_ID` set to NSS Golf. The **NSSR Discord member scan** workflow targets NSSR explicitly, runs at 00:15 UTC daily, and can be dispatched independently. A successful scan publishes its roster, roles, assignments, and completion time together. Its local audit export is `bot/output/nssr-members.json`.

NSSR player commands, rank displays, and signup events use the originating server. Existing ranks belong to NSS Golf. NSSR starts with its own roster and ranks. The Records page has a server selector, and current NSSR members have a separate save button in Player Settings. NSSR has no Super League command or standings refresh.

Discord administrators can manage NSSR ranks and signups. To delegate to an additional role, set the NSSR role ID in `NSSR_DISCORD_ADMIN_ROLE_ID` on Fly and as a GitHub Actions variable for the NSSR scan, and allow the role to use the bot's admin commands under Discord's **Server Settings → Integrations**. The scan publishes the NSSR rank moderators used by the website. NSS Golf site administration continues to use its own role scan.

## Discord Global Rank Bot

The global rank bot adds admin slash commands and player chat commands for the unofficial global rank fields stored in `public.player_settings`.

### Commands

Admin slash commands:

- `/display_global_ranks`
- `/display_global_max_nocs`
- `/display_global_max_cs`
- `/display_super_league`
- `/set_rank_nocs player rank`
- `/set_rank_cs player rank`
- `/set_max_nocs player rank`
- `/set_max_cs player rank`

Player message commands:

- `!ranknocs [rank]`
- `!rankcs [rank]`
- `!maxnocs`
- `!maxcs`

Rank text accepts the stored infinity symbol, like `∞3`, and easier Discord input like `inf3`. Use `remove` with any rank-setting command to clear that field. `!maxnocs` and `!maxcs` use the player's current rank when no rank argument is supplied; they also accept an explicit rank as a convenience.

`!ranknocs`, `!rankcs`, `/set_rank_nocs`, and `/set_rank_cs` update the player's current rank and bump the corresponding max rank when the new current rank is higher. Current rank updates are rejected if the resulting current rank would be above both max rank values.

`/display_super_league` reads the configured current season and the same canonical standings ranges and tiebreak rules as the website, then posts a logo/header image, one leaderboard image for each division, and a standings legend image.

### Supabase setup

Apply the versioned Supabase migrations before running the bot. Do not run the legacy standalone player, signup, ranking, Championship, alias, or Lightning Cup schema files against a migrated project: their retired pre-migration grants are guarded and will abort instead of replacing the canonical RLS model. `bot/global-rank-displays-schema.sql` is service-only, but the migration remains the production source of truth.

The display-message table stores Discord webhook tokens and is intentionally service-role only. Do not grant browser clients access to it.

The bot can create a missing `player_settings` row for a Discord-only player. If that player later logs into nssgolf.com with Discord, the settings page updates the same row by `discord_user_id` and attaches the Supabase `user_id`.

Run `bot/enable-global-rank-moderation-realtime.sql` if the bot should live-refresh Discord leaderboard displays when a website admin hides or restores a rank.

### Discord setup

For the rank bot, the Discord application needs:

- OAuth scopes: `bot` and `applications.commands`
- Bot/channel permissions: `View Channel`, `Send Messages`, `Read Message History`, `Use Application Commands`, `Embed Links`, and `Manage Webhooks`
- Privileged Gateway Intents: **Server Members Intent** and **Message Content Intent**

Slash commands are registered as Administrator-only by default. At runtime, the bot also accepts the role in `DISCORD_ADMIN_ROLE_ID` as an admin role. If that role does not have Discord's Administrator permission, enable access to the slash commands for that role in the server's **Integrations** settings.

### Running

Set the same Discord and Supabase secrets used by the member scan:

```sh
DISCORD_BOT_TOKEN=your_real_bot_token
DISCORD_GUILD_ID=your_server_id
DISCORD_ADMIN_ROLE_ID=your_admin_role_id
NSSGOLF_GLOBAL_RANKS_AVATAR_URL=https://www.nssgolf.com/logos/golf.png
NSSGOLF_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
NSSGOLF_SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
```

Then start the long-running bot:

```sh
npm run discord:global-ranks
```

### Local setup

If you want to run the scanner locally, create a local `.env` file using `.env.example` as the template:

```sh
DISCORD_BOT_TOKEN=your_real_bot_token
DISCORD_GUILD_ID=your_server_id
NSSGOLF_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
NSSGOLF_SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
```

Then run:

```sh
npm install
npm run discord:scan-members
```

The scan stores member data in Supabase and also writes a local audit export to `bot/output/members.json`, which is ignored by git.

If the values are stored only as GitHub Secrets, run the existing **Discord member scan** workflow from GitHub Actions instead. The workflow is also scheduled nightly and injects `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, `NSSGOLF_SUPABASE_URL`, and `NSSGOLF_SUPABASE_SERVICE_ROLE_KEY` from repository/environment secrets.

### Shotgun Pro League player aliases

Shotgun Pro League results use stable player aliases that do not always match current Discord display names. Use a Supabase alias table to map those names to Discord user IDs without rewriting historical results. The names are read from the published Pro League editions in the Supabase results database, so step 3 needs `NSSGOLF_SUPABASE_URL` and `NSSGOLF_SUPABASE_SERVICE_ROLE_KEY`.

1. Apply the versioned Supabase migrations, which include the alias table and its hardened grants.
2. Refresh Discord member data. Locally, run `npm run discord:scan-members` with a local `.env`; if your credentials only live in GitHub Secrets, run the **Discord member scan** workflow in GitHub Actions.
3. Generate a review CSV:

```sh
npm run proleague:aliases:suggest
```

This writes `bot/output/proleague-alias-review.csv`. High-confidence matches are prefilled with `approval=approve`; ambiguous rows are left blank and include alternatives in `candidates_json`.

4. Review the CSV. For every accepted row, set `approval` to `approve`. If the suggested user is wrong, put the correct Discord user ID in `approved_discord_user_id`.
5. If you do not have a local Supabase service-role key, export approved rows to SQL and run the generated file in the Supabase SQL editor:

```sh
npm run proleague:aliases:export-sql
```

This writes `bot/output/proleague-alias-import.sql`. Approved rows are upserted as active mappings; rows with blank approval are deactivated so older all-approved imports stop linking those aliases to player pages.

6. Or, if you do have a local Supabase service-role key, import approved rows directly:

```sh
npm run proleague:aliases:import
```

Both import paths upsert approved mappings into `public.player_league_aliases`.

### Secrets

Use GitHub Secrets only if a GitHub Actions workflow will run the bot. For local development, use an untracked `.env` file. For production hosting, store `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, and `NSSGOLF_SUPABASE_SERVICE_ROLE_KEY` in the host's secret manager or environment variable settings.
