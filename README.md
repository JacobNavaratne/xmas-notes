# xmas notes

[![Hackatime](https://hackatime.hackclub.com/api/v1/badge/U0AEYDUCLKF/xmas-notes)](https://hackatime.hackclub.com/api/v1/badge/U0AEYDUCLKF/xmas-notes)

A Slack bot for one Hack Club workspace. Anyone DMs it a Christmas note for
another member, a human reviews it, and the recipient gets it at midnight on
25 December in their own timezone, one at a time through the morning. No
website, no email, no mobile app. Everything happens in Slack.

## What it does

- Anyone in the workspace DMs the bot; no allowlist, no signup.
- Notes go to one private review channel as cards; a human approves or rejects.
- Approved notes drip to the recipient starting at their local midnight on
  25 December, spaced by note count (hourly / 30 min / 15 min).
- Senders get threaded DMs for every decision on their notes.
- Recipients get a heads-up on 23 December and can opt out with one switch.
- Admins get settings, roles, bans, audit log and numbers as modals in the
  App Home tab.
- The review channel keeps one pinned digest message with the live queue count.

## Stack

- Cloudflare Worker (TypeScript) + one D1 database.
- One cron trigger, every 10 minutes. No queue service, no per-note timers.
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
