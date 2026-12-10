# xmas notes

[![Hackatime](https://hackatime.hackclub.com/api/v1/badge/U0AEYDUCLKF/xmas-notes)](https://hackatime.hackclub.com/api/v1/badge/U0AEYDUCLKF/xmas-notes)

A Slack bot for one Hack Club workspace. Anyone DMs it a Christmas note for
another member, a human approves or denies it, and on Christmas Day every
approved note for a person arrives in one go at midnight in their own
timezone, as a single message. No website, no email, no mobile app. Everything
happens in Slack.

## What it does

- Anyone in the workspace DMs the bot; no allowlist, no signup.
- Notes go to one private review channel as cards: who wants to send what to
  whom, the note in a quote box, and two buttons (approve / deny).
- Approved notes stay queued until the recipient's local midnight on
  25 December, then arrive together in one message. No drip, no heads-up.
- Senders get threaded DMs for every decision on their notes.
- Recipients can opt out any time before delivery with one switch.
- Admins get settings, roles, bans, audit log and numbers as modals in the
  App Home tab.
- The review channel keeps one pinned digest message with the live queue count.

## Working on this (read me first)

- **Push to `main` and it deploys.** `.github/workflows/deploy.yml` runs
  `npm ci`, `npm run typecheck`, `bun test`, then `wrangler deploy` with
  `BUILD_TAG=sha-<commit>`. A red run deploys nothing.
- **Secrets** live in Cloudflare, not the repo: `SLACK_BOT_TOKEN`,
  `SLACK_SIGNING_SECRET` (set once with `wrangler secret put NAME`). The
  GitHub repo needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- **All other config** is in `wrangler.toml`: vars, the D1 binding and the
  single cron (`* * * * *`). Add a var there, not in the dashboard.
- **Wording** is in `copy.js`. Change the text between the quotes; a blank or
  missing key falls back to the built-in line. Do not rename keys.
- **Data** is one D1 database (`notes`, `people`, `settings`, `audit`,
  `debug_log`, `events_seen`, `schema_migrations`). Migrations apply
  themselves: the deploy workflow runs `scripts/migrate.mjs`, which records
  each file in `schema_migrations` and only runs what is new.
- **Monitoring:** `.github/workflows/uptime.yml` pings `/` every ten minutes
  and opens an `uptime` issue (mentioning the owner) if it stops answering
  200. `/` touches D1, so a dead database is a 503, not a false green.
- **Debugging without logs:** the worker writes diagnostics to `debug_log`
  (`debug_log` keeps the newest 300 rows), e.g. every click, every
  `views.open` failure, every delivery failure.
- **Delivery** is one pass: at each recipient's local midnight on 25 December
  every approved note for them goes out in a single message, with a "say
  thanks" button that sends the sender an anonymous thank-you. Demo mode makes
  that instant so the whole thing can be watched, and adds note kinds.
- **Stats canvas** (Admin) needs the `canvases:write` scope, which is in
  `slack-manifest.json`; if the scope is missing the bot DMs the numbers
  instead. When `stats_canvas_url` is set it rewrites that one canvas instead
  of creating a new one each click.
- **Phantom review**: a note whose body contains `phantom review` is a
  rehearsal. Nothing is stored or delivered; the sender gets a DM walking
  through the review card, the feed line and the christmas delivery. Works
  even when the event is closed.
- **Retention:** delivered note bodies are blanked two weeks after sending.
- Local: `npm run typecheck`, `bun test`, `npm run dev` (wrangler dev).

## Stack

- Cloudflare Worker (TypeScript) + one D1 database.
- One cron trigger, every minute. No queue service, no per-note timers.
- Plain `fetch` to `https://slack.com/api/<method>`, hand-built Block Kit JSON.
  No Slack SDK.

## Slack app setup

- Scopes: `chat:write`, `im:write`, `im:history`, `users:read`, `channels:read`,
  `groups:read`, `groups:write`, `pins:write`.
- Events: `app_home_opened`, `message.im`.
- Interactivity: on. Request URL: `https://<your-worker>/slack/events`
  (events + interactivity both point at their own routes, see below).
- Routes: `GET /` health text, `POST /slack/events`, `POST /slack/interactivity`.
- Create a private review channel, invite the bot, and pin nothing manually:
  the bot manages its own digest pin.

## Configuration

| Name | Kind | What it is |
| --- | --- | --- |
| `SLACK_BOT_TOKEN` | secret | Bot token (`xoxb-...`) |
| `SLACK_SIGNING_SECRET` | secret | Signing secret for request verification |
| `OWNER_ID` | var | Workspace owner, always admin, cannot be demoted |
| `REVIEW_CHANNEL_ID` | var | Private review channel; its membership = reviewers |
| `HELP_CHANNEL_ID` | var | Help channel linked from the intro copy |
| `DEMO_CHANNEL_ID` | var | Public channel every demo action is logged to |
| `BUILD_TAG` | var | Deployment tag; the first cron run after a deploy posts an "up" line |
| `DB` | binding | D1 database |

## Install / run

- `npm install`
- `npx wrangler d1 create xmas-notes` (copy the id into `wrangler.toml`)
- `npx wrangler d1 execute xmas-notes --file migrations/0001_init.sql`
- `npm run typecheck` and `npm test`
- `npm run dev` for local dev (put dev values in `.dev.vars`)
- `npm run deploy` when you are ready (not yet)

## Where things live

- `copy.js` — every user-facing string, one key per slot. This is the file to
  edit: change the words between the quotes and deploy. A blank or missing key
  falls back to the built-in wording, so a half edit never shows a hole.
- `src/messages.ts` — the fallback wording plus the loader that merges
  `copy.js` over it and resolves `:emoji:` shortcodes.
- `src/escape.ts` — the two escaping rules (names vs note bodies).
- `migrations/0001_init.sql` — the whole schema (`0002_*.sql` adds the home
  tabs and demo mode).
