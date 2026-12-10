# Repository operating rules

These rules apply to the entire repository. `main` is the production source. Development happens on short-lived feature branches in the isolated local environment; releases use a reviewed pull request and an agent-managed, backend-first production sequence after explicit approval.

## Non-negotiable safety

- Never commit or push directly to `main`. Fetch `origin`, branch from the current `origin/main`, and merge only through a reviewed pull request.
- Never merge, deploy, dispatch a production workflow, or perform another remote write unless the user explicitly approves the complete production release in the current task. Implementation or local-testing permission is not release permission.
- Before editing, inspect the current branch and `git status`. Preserve unrelated user changes. All in-progress work goes on the single working branch described below.
- The Supabase Dashboard, Supabase MCP, browser automation, and remote SQL editors are read-only inspection tools. Production SQL changes are deployed only from committed migrations with the local Supabase CLI.
- Never expose or copy credentials. Before reporting missing GitHub or Supabase authentication, run `gh auth status`, or `supabase --help` followed by `supabase projects list`, so the native CLI can use macOS Keychain. If the sandbox blocks the check, request permission and retry before asking the user to authenticate.
- Never run a bot, scanner, replay, import, or synchronization command against production merely to validate code. Use unit tests and the synthetic local environment unless the release scope explicitly requires the production operation.

## One working branch, two preview ports

These rules exist so the previews always show exactly what will ship and no effort goes into sorting out branches and ports.

- **One working branch at a time.** Everything the user is building and reviewing lives on one working branch in one checkout. A new request made while that branch is open is added to it; do not start another branch or worktree for it unless the user explicitly asks for a separate branch. Never make changes on several branches and then preview only one of them.
- **Finding the working branch.** It is the checkout the preview servers serve: `curl -s http://127.0.0.1:8082/__local/server` (or port `8080`) reports `{"mode","root"}`. If nothing serves the ports, or they serve a checkout whose branch is already merged, start a new working branch from current `origin/main` (step 1 of the promotion workflow) and make it the working branch.
- **Port roles.** Each port has one job and always serves the working branch:

  | Port | Command | Data and sign-in | Use it to |
  | --- | --- | --- | --- |
  | `8080` | `npm run dev` | Local Supabase stack with synthetic data and the synthetic admin/player (`/__local/login`) | Test migrations, RLS, admin and editing flows, and cosmetic changes against simulated data |
  | `8082` | `npm run dev:owner` | Production's current data, read-only, plus one real login: the owner's Discord account | See exactly how the site will look in production with the working branch's cosmetic changes |

  `8081` (`npm run dev:live`, anonymous production data) is not part of this workflow; start it only when the user asks for it.
- **Serve the working branch.** Start each mode from the working branch's checkout, or with `-- --root <working checkout>`. Never start a mode on another port, run a copy of the dev script, or use a launch configuration that pins another checkout. After changing files, reload the page; restart a mode only when its server script changed. If `8080` or `8082` is held by a server you did not start, ask the user before stopping it.
- **Use `127.0.0.1`, not `localhost`.** The owner server redirects any other host to `http://127.0.0.1:8082`, because the browser's session and production Auth's return address both live there.
- **Owner login on `8082`.** The server needs `NSSGOLF_DEV_OWNER_DISCORD_ID` (the owner's numeric Discord ID) in its environment: keep it in the shell profile, or take it from the `nssgolf-owner` entry of the main checkout's untracked `.claude/launch.json`. Never commit it. Production Auth (Dashboard → Authentication → URL Configuration, a setting the user manages) must allow `http://127.0.0.1:8082/auth/callback` or `http://127.0.0.1:8082/**`. Production matches allowed URLs against the whole address, query included, so the relay always sends production the bare callback and keeps the page's `next` path in a short-lived cookie that the owner server puts back. If owner login fails, check in this order: the server's `root` is the working branch, the page was opened on `127.0.0.1:8082`, the owner ID is set, then ask the user to confirm the production redirect entry.
- **Finishing a change.** Leave `8082` (and `8080` when the database or admin behavior changed) running on the working branch, and give the user the exact URLs to check.

## Sources of truth

- Repository application, bot, Worker, workflow, and configuration files are authoritative; production is a deployment target, not an authoring environment.
- Ordered files in `supabase/migrations/` are the source of truth for linked database schema, RLS, grants, functions, triggers, and controlled deployment data. Create changes with `supabase migration new <descriptive_name>` and never edit, rename, delete, squash, or reorder an applied migration. Correct it with a new forward migration.
- `supabase/config.toml` and `supabase/seed.sql` configure the isolated local stack. Local Auth users, synthetic Discord records, seed rows, containers, networks, and volumes are never promoted to production.
- `worker/` is the source for the `small-mud-2771` Cloudflare Worker. Keep secrets in Cloudflare; never place secret values in `wrangler.jsonc`, browser code, logs, or commits.
- The linked Supabase project is `kwaprkwemtxizorpnrzq`. Stop if `supabase projects list` or linked metadata identifies a different target.

## Site interface conventions

- Use [Lucide](https://lucide.dev) icons for every interface icon on the site. Inline the icon's SVG as existing pages do: `class="lucide lucide-<icon-name>"`, `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="2"`, `stroke-linecap="round"`, `stroke-linejoin="round"`, `aria-hidden="true"` and `focusable="false"`, with the button or link carrying the accessible name. Do not draw custom icons, use text characters (such as `⋯` or `×`) as icons, or add another icon set or icon package. Brand, league, and team logos are images, not icons.
- Do not add descriptive or explanatory interface text unless the user specifically asks for it. Examples are hints, notes or captions saying what a control does, how changes are saved, or what a list shows, such as "Each change is saved and logged at once" or "Top to bottom". Let labels, values and controls speak for themselves.
- Do not add single-side borders or accents unless the user specifically asks for them. Examples are a coloured bar down one edge, an inset `box-shadow` on one side, or a border on one side of a rounded element. To associate an item with a league or tournament, use that event's colour token from `site-theme.css` (for example `--c-super` or `--c-worldcup`) in its text or in a full outline.

## Local testing environment

- The project uses Supabase project ID `nssgolf`, Docker network `nssgolf-local`, ports `54520`-`54529`, and fixed site ports: `8080` for `npm run dev`, `8081` for `npm run dev:live`, and `8082` for `npm run dev:owner`. Do not reuse another repository's project ID, network, ports, or containers. Never start a mode on another port or copy the dev script to change its port. Which checkout `8080` and `8082` serve is set by "One working branch, two preview ports" above; to serve the working branch from another checkout, restart that mode with `-- --root <checkout>`. If the port is held by a server you did not start, ask the user before stopping it.
- `npm run dev:reset` starts the project-scoped stack, replays every migration, loads synthetic fixtures, creates synthetic admin/player Auth users, attaches canonical Discord identities, and verifies fixture coverage.
- `npm run dev` serves the current branch with local Supabase authentication and edits. Public homepage data and season configuration may read production through the anonymous, GET/HEAD-only public-data client. Public sheet reads go through the local server's GET-only `/__local/sheet` relay to the `small-mud-2771` Worker's anonymous read route. Use `NSSGOLF_DEV_PUBLIC_DATA=local npm run dev` for fixture-only public data. Never route Auth, membership checks, RPCs, or writes through the public-data client. Open `http://127.0.0.1:8080/__local/login` to enter as the synthetic admin or player. The login helper is generated by the local server and is not a deployable website asset.
- `npm run dev:live` serves the current branch at `http://127.0.0.1:8081` with production's public data, read through the local server's anonymous, GET/HEAD-only relay. It has no sign-in and writes nothing. Its only Storage read is an uploaded Pro League team logo (`/storage/v1/object/public/team-logos/<team id>/<uuid>.png`), fetched anonymously; pages see `readOnly: true` in their config and open team dialogs view-only. Never route Auth, session tokens, or write methods through that relay.
- `NSSGOLF_DEV_OWNER_DISCORD_ID=<id> npm run dev:owner` serves the current branch at `http://127.0.0.1:8082` with production's Discord sign-in for that one Discord account. The relay hands a session to the page only after production reports a linked Discord identity with that ID, revokes any other account's session, and forwards only the verified owner's token on GET/HEAD Data API reads. It refuses writes, storage other than those anonymous team-logo reads, realtime and other Auth routes, and its pages are flagged read-only as in the live view. Keep the owner ID out of commits, and never widen the owner view to other accounts or to write methods without an explicit, reviewed request.
- `npm run dev:verify` checks fixture integrity. `npm run dev:check` runs database tests, lint, and advisors. `npm run dev:smoke` proves Auth/editing remain local, the public-data mode is selected explicitly, repository-private files are not served, public fixtures load, and admin/non-admin authorization remains separated.
- `npm run dev:stop` stops only project ID `nssgolf` and preserves its data volume. Never use `supabase stop --all`, broad Docker deletion, or `--no-backup` for normal shutdown. Inspect active containers before lifecycle changes if another repository may be running.
- Keep deployable work in source files. A change made only in local Studio or the local database is not a production change.

## Local development to production promotion

1. **Start from production and branch before editing.** Inspect the worktree, fetch `origin`, and create a short-lived `codex/<scope>` branch from current `origin/main`. There is no long-lived development branch.
2. **Develop locally on the working branch.** Use `npm run dev:reset` when data, Auth, RLS, migrations, or admin behavior matters, and check those on `8080`. Check how the site looks with production data on `8082`. Leave both running on the working branch unless the user asks to stop them or they fail.
3. **Classify the diff.** Application/assets/content only release through Pages. Database changes require a new forward migration. Discord data-shape or role-authorization changes may require the member scan. `worker/` changes require a Worker deployment. The Fly app is the long-running Discord global-ranks bot, so deploy it only when its bot, package, or container source changed. Ranking-data jobs may require the Internal Ranked workflow only when explicitly included.
4. **Validate locally.** Run `npm test`, `npm run build`, and affected browser checks. For Supabase-related changes also run `npm run dev:reset`, `npm run dev:check`, and `npm run dev:smoke`. Review `git diff --check` and the complete diff against `origin/main`.
5. **Promote through a PR.** Commit only the scoped files, push the feature branch, and open a PR to `main`. Require green `Application checks` and `Supabase migration checks`, a conflict-free exact head, primary review, and the native `/review` below.
6. **Obtain explicit approval.** Summarize the exact PR head, validation, review findings and dispositions, database/Discord/Worker/web scope, and release order. Ask the user to approve both merge and the complete production release. A changed PR head requires renewed review and approval.
7. **Release backend first from reviewed source.** Merge the approved PR, fast-forward a clean local `main` to the exact merge commit, verify the linked Supabase target/history/dry-run, then deploy only changed backend components in this order: migrations; required Discord member scan; `small-mud-2771` Worker; Fly-hosted global-ranks bot. Application-only changes perform no Supabase, Discord, Worker, or Fly write.
8. **Release web surfaces.** Only after backend verification, dispatch the manually gated GitHub Pages workflow from `main` with `backend_verified=true`. Dispatch Internal Ranked only when it is part of the approved scope. Monitor every run to completion.
9. **Verify and clean up.** Smoke-test `https://www.nssgolf.com/`, affected routes, Worker endpoints, and production data boundaries as applicable. Report the exact commit and component versions, delete merged branches, and finish on clean local `main` matching `origin/main`.

## Pull request and Codex-native review

- Before committing, run Codex's native `/review` command on the uncommitted changes and resolve actionable findings. Before the first push, inspect all intended files and confirm that local fixtures, credentials, generated outputs, and unrelated work are absent from the commit.
- Once a Codex-authored PR is complete and green, run Codex's native `/review` command on the complete PR diff against `origin/main` at the exact PR head, including relevant callers, tests, migrations, policies, Worker routes, and workflows. Look for functionality gaps, security concerns, scope overreach, and regressions. Keep the review read-only; do not edit files or perform remote writes during review.
- The primary agent evaluates every `/review` finding. Fix actionable findings on the feature branch, rerun the affected local gates, update the PR, and run `/review` again at the revised exact PR head. Never ask for merge approval while actionable findings remain or review findings are unresolved.
- If a second review after fixes proposes more edits, stop and ask the user whether to release as-is, make one selected targeted edit and release without a third review, or continue the review loop.
- The approval request must report the `/review` scope and exact reviewed commit, findings, the primary agent's dispositions and resulting changes, any non-actionable considerations, and final readiness. If the native `/review` command is unavailable, disclose that and obtain explicit permission before proceeding without native review.

## Database and authorization changes

- Rebuild from the complete migration history with `npm run dev:reset`; do not prototype writes against the linked database.
- Before production, run `supabase migration list --linked` and review `supabase db push --linked --dry-run`. Stop on unexplained history differences or unexpected migrations. Never run `supabase db reset --linked`, `supabase migration repair`, `supabase db push --include-all`, or deploy seeds without separate incident-level approval.
- After an approved migration push, require aligned migration history and an empty second dry-run. Run relevant read-only production checks and security advisors.
- Treat grants, RLS policies, column privileges, and RPC `EXECUTE` as separate authorization layers. Public visibility never implies public editability. Authorization uses canonical `auth.identities`, live sessions, synchronized Discord membership/role generations, and server-enforced predicates—not mutable profile or user metadata.
- Keep schema changes compatible with both old and new clients during rollout. Use expand/migrate/contract releases for breaking changes.

## Ordered production components

- **Supabase migrations:** deploy only reviewed pending files with `supabase db push --linked`, then verify history and an empty dry-run.
- **Discord member scan:** when the approved database/authorization change requires a fresh role-assignment generation, confirm the `github-pages` environment permits the exact release ref, dispatch `.github/workflows/discord-member-scan.yml`, and monitor it. Never bypass environment protection. If it cannot run safely before dependent components, stop and report the ordering conflict.
- **Cloudflare Worker:** when `worker/` changed, run its tests first, then deploy the exact reviewed source with `npx wrangler deploy --config worker/wrangler.jsonc`. Smoke CORS, unauthenticated rejection, validation, intended public reads, and affected authenticated writes. Do not create preview deployments or expose Worker secrets.
- **Fly global-ranks bot:** when the approved diff changes its `bot/`, package, Docker, or Fly source, dispatch `.github/workflows/fly-deploy.yml` on `main` with `backend_verified=true` after its database prerequisites pass. Smoke the bot's startup/health behavior and monitor with `gh run watch <run-id> --exit-status`. Do not redeploy Fly for an unrelated website change.
- **GitHub Pages:** dispatch `.github/workflows/pages.yml` on `main` with `backend_verified=true` only after all required backend components pass verification. Monitor with `gh run watch <run-id> --exit-status`.
- **Internal Ranked:** scheduled production data jobs are not a routine web-release step. Dispatch only the named, approved operation with reviewed inputs and monitor it to completion.

## Prohibited shortcuts

- No direct commits to `main`, force pushes, branch-protection bypasses, auto-merge before approval, or deployments from a dirty/unreviewed worktree.
- No remote SQL, Dashboard edits, MCP writes, browser writes, seed promotion, or production data copies as substitutes for migrations and synthetic fixtures.
- No Pages dispatch before required Supabase, Discord, Worker, and Fly deployment and verification; no Fly dispatch before its own database prerequisites.
- No ad hoc production bot runs, broad container shutdowns, secret retrieval into output, or replacement of existing credential stores with plaintext token files.
