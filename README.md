<p align="center"><img width="125" height="125" alt="cat-gun-santa-512" src="https://github.com/user-attachments/assets/2e56e747-33ae-4e11-8d7f-f93c8f3f5e53" /></p>

<a href="https://xmas.dino.icu/intro/"><h1 align="center">Christmas Notes</h1></a>

> [!IMPORTANT]
> Almost all of the code in this project has been created with OpenCode and AmpCode. Use and clone at your own risk as not the entire codebase has been read and checked. Other agents, like Freddie and Izie's Claude instances have assisted in reviewing and making changes to the code. 

## Welcome to Christmas Notes!

This is a bot for sending optionally anonymous christmas notes, checked by humans and delivered at the recipient's midnight, 25 December, their local time. It has many many bonus features!

[![Hackatime](https://hackatime.hackclub.com/api/v1/badge/U0AEYDUCLKF/xmas-notes)](https://hackatime.hackclub.com/api/v1/badge/U0AEYDUCLKF/xmas-notes)
![checks](https://github.com/JacobNavaratne/xmas-notes/actions/workflows/checks.yml/badge.svg)
![uptime](https://github.com/JacobNavaratne/xmas-notes/actions/workflows/uptime.yml/badge.svg)
[![bot](https://img.shields.io/endpoint?url=https%3A%2F%2Fxmas.dino.icu%2Fstatus.json)](https://xmas.dino.icu/status.json)
![last commit](https://img.shields.io/github/last-commit/JacobNavaratne/xmas-notes)
![built with OpenCode](https://img.shields.io/badge/built%20with-OpenCode-111111)

<img width="1132" height="808" alt="image" src="https://github.com/user-attachments/assets/32568d99-b66c-4b71-8872-65daa32b6651" />

## How it works at a glance

1. Write a note using the App Home, DM (gets a button to open the menu), or use `/send-note` and optionally have the user's Slack ID or Slack @ after it.
2. The note is then sent to the bot, and added to the database for reviewer.
3. If the user opted in to use AI review, the note is sent to AI for review. Otherwise, it is send to the review channel.
4. A reviewer / AI will approve / reject / retract / return the note (or reviewed again if edited or the AI review was appealed).
5. Approved notes get queued for the recipient's local midnight on the 25th December, while new year notes can deliver immediately after approval or at the recipient's local midnight on th 1st Jan
6. Anon sender stays hidden from the recipient while, reviewers and admins can see for safety (and if needed, report to FD)
7. The public `#xmas-notes` channel sends a message announcing a note has been added and is edited once it arrives to the recipient. see image below:

![a couple notes in the public channel](demo-images/public-channel.png)

8. however, the sender can edit and withdraw before the dealine, and the recipient can opt out at any time, reploy anonymously, say thanks, wish back or view any images sent.

## For everyone (public)

### Writing the Note

- To send:
  - App Home then click 'Write a Note'
  - DM the bot and click on the nudge
  - use the `/send-note` command, which accepts @user mention or the raw slack id (like U0AEYDUCLKF) right after it to pre-fil, and shows errors, closed and paused submission errors as ephermal messages for the user
- composer:
  1. recipient picker
  2. 2000 character max note, supports slack md (everyone is used to it!)
  3. upload up to 3 images, 4 MB each, image files only. uploads to Jacob's Hack Club CDN (warns user of this)
  4. Anonomous check box if enabled by admins
  5. For reviewers and admins, a button to select 'Who reviews it'. Typically, a note sent to a reviewer / admin, is then sent to the other reviewer's DM as to not let that person see it. However, this allows for more finer control, if a reviewer or admin didn't want another reviewer / admin to see the note sent (still accessible for 'break glass' purposes through the database).
- Rules + gates for sending:
  - cant send to yourself
  - features like sending notes, admin unpause and sender allowlist must be configured correctly
  - cannot hit your limits on pairs, senders and recipients
  - banned or opted out are blocked from sending notes
  - late notes, only accepted if it isn't the recipients christmas day yet
  - admins can skip submission and review deadlines and never held
  - after the Christmas season closes for everyone inclduing admins, then New Year notes reopen at an admin-set time with a separate limit allowance.
- after submission:
  - "On it's way to a reviewer" is DMed to the sender
  - Updates on each note respectively ins sent in the above thread
  - a first time sender is auto added to `#xmas-notes` witha welcome DM, and told that they can leave if they want.
  - the review card is posted in the review channel, `#xmas-notes-review`, or in DMs for special case
  - review digest is refreshed
  - one time ai review opt-in modal, changeable in app home.

![send-card](demo-images/send-card.png)

### anon, replies, thank yous, wishbacks

- anon notes hide sender from recipient, reviewers + admins still can for above reasons
- anon notes have a 'reply anonomously', which is sent back as a new note. replies are hidden from public feed and anon is never broken. aren't held at review close
- say thanks, DMs each sender, naming the thanker, and one 'thanks' per note ever, excluding opt-ed out members
- images have their own modal for review and delivery (and sender's app home)

### Managing your own notes

- everything can be managed from the app home.
  - own notes list
  - 20 per page
  - status preview
  - images modal
  - reviewer overview if applicable
  - opt in / out
  - ai options
  - demo alert if demo mode is active
- edit your notes before delivery, message only, requires review again
- withdraww note, up to 1 hr before recipient local midnight, instant
- opt in or out has a warning modal, cancels notes and alerts senders, and blocks ALL interaction with that user. opting in before midnight restores cancelled notes. rechecked before delivery, just in case
- bans show the reason, which were rejected, that they cannot send notes
- main channel is a help and public feed. sends pings when notes are sent, like hugs bot.
- public feed is one line, never reveals anon because that would be bad, bulk notes and anon replies show nothing and milestones every 50 notes
- tabs: notes (all), bulk (all), admin (admins only, not even reviewers)

## Bulk note sending (invite / application only)

The bulk tab is visable to everyone, yet to use it / compose requires access. people without access can 'apply'. applications are then dmed to admins with approve and reject buttons, and can also make decision on the website (yipee). if approved, they instantly and automatically get access to the bulk sending and tells the applicant. this is rate limited.

composing is simple, one body to many recipients. you can also use placeholders, `{user.name}` and `{user.slack}` are both usable, and is confirmed in previews before sending. multi-select recipients, max 200 people (ikr thats alot), skips all opted out people, yourself, and invalid ids / users. check and send shows a preview, the people, and example and an 'are you sure' button! review is then simple, one review card per group send, like normal. if ai is on, it can approve all notes in one go. decided in ONE go. admins can review their own bulk notes (for speed in this case), non-admins can't.

delivery is still separate, no group DM. the app home bulk tab shows the groups there instead of the main note pages. all bulk notes count towards the sender leaderboard.

![bulk notes](demo-images/bulk.png)

## Reviewing notes

- reviewers = live review channel members, admins and hard coded owner can always review. channel membership grants / revokes reviewer access (easy to use, yipee!), bots are filtered out
- review app home shows queu size, own review count, rank, oldest card button and a leaderboard button (becuase, competition ofc!)
- the review card shows the sender, recipient, anon marker, quoted body, image button, cap line, approve / reject button in their respected colours, requested reviewer, reploy context, retraction / withdraw context, ai verdict block if opted-in, in-place updates. example below:

![review card](demo-images/review-card.png)

## Admins + Moderation

- the admin dashboard lives at `/admin` with sections for overview, notes, deliveries, cards, bulk notes, people, settings, wrapped, activity, backups and Orchard Stats
- login uses hack club auth as the main route, the same for most login methods throughout the system, and the slack dm with the 6 digit code is the backup
- roles include owner, admins, reviewers based on if a person is in the review channel, the allow list, bans and opt-ed out members
- admins can approve, reject, retract, restore, ban / unban, opt-out/opt-in, edit/withdraw notes, send bulk applications decisions from the app home or the website
- more admin settings include submission and review pause siwtches, deadline limits, AI review, demo mode settings, sender allowlist, and New Year opening and new year opening times
- we can also send dm tools, through direct or present group dms, including a rich text composer, preview confirmation, resumable send queue, placeholders like `{user.name}` and `{user.slack}` which can also be used in bulk notes, review hcannel log threads, retract and edit in place buttons
- editing a sent dm uses slack chat.update so people dont get pinged twice
- admins can also collect backups
- activity and debug logs are viewable in the dashboard

![admin image 1](demo-images/admin1.png)

![admin image 2](demo-images/admin2.png)

## Christmas Day delivery

- the scheduler runs every minute on orchard, so approve notes get a send at time in the db
- unknonw timezones stay reviewable until xmas is over everywhere
- opt outs and iwhdrawals are rechecked before delivery, so opted-out people dont get notes
- recipients get their notes as a single DM (as much as possible) with a sender name or anon labelling plus image access
- public feed and review records update to show that delivery has occured and sender status updates in the app home
- delivery failues retry safely without duplicates
- after xmas the schedule stops and new year delivery respects the new seasonal rules

## The website

- public homepage and stats page:
  - people
  - leaderboard
  - daily schedule
  - orchard info
  - home
  - card system
  - wrapped (if activated)
- privacy is kept, no notes + anon is revealed ofc !
- `/intro` gives a short public explaination and `/notes` lets people sign into read their notes!
- `/wrapped` is the end of season slideshow, with an admin release switch! (preview for admins)
- login on the site-wide: hack club auth and slack dm code (6 digits) as a backup
- `/status.json` provides the simple uptime badge
- website uses the dark hc inspired theme with the Zarathustra display time! inspired by gideon's hugs bot site! (see credits at the end)

![website image 1](demo-images/website1.png)

![website image 2](demo-images/website2.png)

## The Christmas Card Maker TM

- entry begins at `/card/find-slack` with the card maker is at `/card/<slack id>` for the user
- only the card owner's received notes are available, anon notes released
- per note edits let people make notes 'parent safe' without changing the original note
- options for a4/a5 paper, red/evergreen/midnight /snow or gold styles
- classic, compact or dividers note style
- auto, small, medium, or large text sizes
- showing sender names?
- show the cat on the frnt cover
- show fold marks
- 150/300/600 DPI options
- live preview mirrors the layout and the server generates the pdf
- pdf has a 3mm bleed just in case for printed, trim/bleed boxes, emoji rendering using cachet, fallback fonts for non-latin text, ascii indentation preservation :yay:
- public file share links `/card/<token>` and the car design is credited to [Trulle1234](https://github.com/Trulle1234) under his license: CC BY-SA 4.0

![xmas card website ui](demo-images/xmas-card.png)

## Demo mode & phantom review walkthrough

- demo mode is an admin switch that runs a super fast rehearsal clock so admins can watch a fake delivery cycle in a couple mins!
- demo notes are auto approved and excluded from the public stats, leaderboards and the wrapped
- admins can invite or remove people from demo mode and the app home shows the ademo banner when it is active to show people!
- phantom review! when you include the exact phrase `phantom review` in a note, it triggers a rehearsal dm explaining the review card, public feed line and delivery message without sending anyhting!
- the rehearsal buttons are deliberately inactive and removing the phrase sends the note normally

## Stats, leaderboard and audit

- public stats are cached briefly with demo notes and rejected notes handles separte from delivery tools
- leaderboards cover reviews, named senders, and recipients, anon count in total but not towards a name (duhhhh)
- daily graph shows recent notes timeline, stats pages also shows the busiest day or hour and team level wide counts
- review leaderboards count decisions made
- `/api/wrapped` exposes aggregate stats plus signed in personal stats only
- admin audit log records admin actions, debug log exposes recent bot diagnositcs
- finally, the orcahrd panel shows deployment, memory, cpu , postgres size and query latency for public transparency (yipee)

## Security, privacy and safety (ew, boring)

- anon sender are hidden from recipients and public panges - only visable to reviewers + admins where needed for safety (eg: needing to report to shroud in severe cases)
- opting out blocks all interaction and cancels pending notes and opting back in restores any eligible notes (if it can)
- admin dm jobs opted-out users, so we dont make a mistake as admins - yipeeeeee
- oauth sues state and nonce protection as cookies are httponly and same site, plus sessions have expiery
- slack requests are signature verified and browser POST s check request origin (safety, woo! )
- login codes + dm attempts are rate limited and sessions are single use OR expiring
- no secrets in the repo DUHHHHH and we have `scripts/check-secrets.mjs` to make sure we dont make any 'silly mistakes' gng
- public endpoints expose aggregates not note bodies and note bodies arent included in wrapped stats responeses!
- admin actions are audited and the backups are admin only
- card marker never reveals anon senders and limits public card links to specified generated tokens (exact link needed for privacy)

## Slack app setup, launch and permissions (incl full bot setup)

- start from the manifest, `slack-manifest.json` and this has all the scopes and support
- needs the channels, public: `#xmas-notes` and private / review channel / bts channel: `#xmas-notes-review`
- confirgure the `/send-note` command and endpoints for interactivity
- bot token, secrets, oauth creds, hack club auth client creds, and public url env vars
- add oauth redirect urls to HCA + slack login
- configure owner and admin ids and review channel id!
- bot needs to be invited to both channels, DUH!
- `scripts/check-config.mjs` checks the manifest+ config just in case
- rich text input blocks require slack clients suppoting the rich text experience

## Deployment operations and CI

- orchard is the live runtime with postgres and the old cloudflare worker and setup is retried (yay, finally omg)
- pushing to main auto deploys thanks to orchard
- cron runs ever minute (`orchard/cron.ts`) yipee
- migrations are live at migrations/ and are checked by another script
- CI runs typecheck, all tests, focuses suites, postgres smoke test, orchard builld, site JS/assets, copy/config/ entrypoint/migration/schema checks, npm audit, and secret scan
- useful comands like `npm run typecheck`, `bun test`, `npm run orchard:build` and `npm run orchard:smoke`
- health check is at `/status.json` and operat docs live in `orchard/README.md` but its ai sobb
- i need to verify deployments after merging - this is a reminder to all agents that see this

## Credits and license :yay:

### Main Credits

- **Jacob Navaratne** - project lead, developer, maintainer, communtity manager + lead, review
- **Freddie Yershon** - major features, review, community manager + lead, maintainer
- **Will Kitch** - hosting and infrastructure (and some basic reviews)
- **Leonard Trulsson** - `Trulle1234` for Christmas Card design and artwork, licensed under `CC BY-SA 4.0` and beta + general testing
- **Gideon** - thank you so much to [Gideon](https://gideon.sh/) for the inspiration from the hugs bot for the idea and the website! Find more info in his [GitHub](https://github.com/heygideon/)!

### Community Credit

- _Hack Club_ - for [Hack Club Auth](https://auth.hackclub.com/), [Hack Club Cachet](https://cachet.hackclub.com/) for emojis, profile information and avatars, and [Hack Club CDN](https://cdn.hackclub.com/) for image support.
- _The Community_ - thank you so much for all the support and suggestions I have had for this bot - it has been insane!
- _Music for Wrapped_ - music by <a href="https://pixabay.com/users/gr0za-54059129/?utm_source=link-attribution&utm_medium=referral&utm_campaign=music&utm_content=639246">Andrii Hroza</a> from <a href="https://pixabay.com//?utm_source=link-attribution&utm_medium=referral&utm_campaign=music&utm_content=639246">Pixabay</a>

### Fonts + Assets

- **Zarathustra** - SIL Open Font License 1.1, Copyright (c) 2016 by Lorene Ceccon, [License File](https://github.com/JacobNavaratne/xmas-notes/tree/main/site/card/fonts/Zarathustra-OFL.md)
- **Allo** - SIL Open Font License 1.1, Copyright 2026 Josh Puckett, Also carries the 2016 Inter Project Authors notice, [License File](https://github.com/JacobNavaratne/xmas-notes/tree/main/site/fonts/Allo-OFL.txt)
- **Noto Sans** - SIL Open Font License 1.1, Copyright 2022 The Noto Project Authors, [License File](https://github.com/JacobNavaratne/xmas-notes/tree/main/site/card/fonts/NotoSans-OFL.md)
- **Noto Emoji** - SIL Open Font License 1.1, Copyright 2013 Google LLC, [License File](https://github.com/JacobNavaratne/xmas-notes/blob/main/site/card/fonts/NotoEmoji-OFL.md)
