<p align="center"><img width="125" height="125" alt="cat-gun-santa-512" src="https://github.com/user-attachments/assets/2e56e747-33ae-4e11-8d7f-f93c8f3f5e53" /></p>

<a href="https://xmas.dino.icu/intro/"><h1 align="center">Christmas Notes</h1></a>

> [!IMPORTANT]
> Almost all of the code in this project has been created with OpenCode. Use and clone at your own risk as not the entire codebase has been read and checked.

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
5. Approved notes get queued for the recipient's local midnight on the 25th December.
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

## Reviewing notes

- reviewers = live review channel members, admins and hard coded owner can always review. channel membership grants / revokes reviewer access (easy to use, yipee!), bots are filtered out 
- review app home shows queu size, own review count, rank, oldest card button and a leaderboard button (becuase, competition ofc!) 
- the review card shows the sender, recipient, anon marker, quoted body, image button, cap line, approve / reject button in their respected colours, requested reviewer, reploy context, retraction / withdraw context, ai verdict block if opted-in, in-place updates. example below:

![review card](demo-images/review-card.png)

## Admins + Moderation

## Christmas Day delivery

## After Christmas: the season ends, then New Year notes

Everything here hangs off one small file, `src/season.ts`, which says which of three seasons it is:

| season | when | what people can do |
| --- | --- | --- |
| `christmas` | until 25 December is over everywhere (26 Dec 12:00 UTC) | everything above |
| `over` | after that | nothing new: no notes, no bulk notes, no written replies, no "wish em back", for admins too. The quick **thanks** under a delivered note still works, and reviewers can finish what is already in the queue |
| `newyear` | from the **New Year notes open** time an admin set, until midnight on 1 January on the sender's own clock | notes are open again for everyone, with the same review, feed, anonymous option, bulk access list and limits |

- **Opening it:** set **New Year notes open** to a date and time, in the Slack admin schedule window or on the web dashboard. Empty means New Year notes never open. A time before Christmas is over cannot cut Christmas short.
- **Closing:** nothing to do. Each person can send until it is midnight on 1 January where they are, then nobody can, admins included. Reviewers get one more day (until 2 Jan 12:00 UTC) for what is still in the queue; anything left is held.
- **Instant or midnight:** the composer gets one extra question, *when should it arrive?* A note goes out about a minute after it is approved, or waits for the recipient's own midnight on 1 January. The answer is stored in the note's `new_year` column (`now` or `midnight`; empty for a Christmas note).
- **Limits start again:** New Year notes are counted apart from Christmas notes, so nobody starts with a full postbox.
- **Quieter channels:** after Christmas the "N notes written" milestones stop, and the review channel no longer gets an @channel each time a note is delivered.
- **Dates:** `DELIVERY_DAY` and `NEW_YEAR_DAY` in `src/time.ts`.

## The website

## The Christmas Card Maker TM

## Demo mode & phantom review walkthrough

## Stats, leaderboard and audit

### Wrapped: the goodbye slideshow

`/wrapped` is the end-of-season slideshow: nine bento-grid slides in the look of [Trulle123](https://www.trulle123.se)'s card (CC BY-SA 4.0), built from the stats in `orchard/wrapped.ts` and drawn by `orchard/wrapped-deck.ts`.

- **Slides:** that's a wrap, the numbers, leaderboards, the season, words and emoji, what came back, the top ten, your wrapped, and credits. "Your wrapped" shows the signed-in person their own numbers and nobody else's.
- **Release switch:** it is hidden until an admin presses **Release** under **Wrapped** on the admin dashboard. Until then `/wrapped`, `/api/wrapped` and the links to them return the same 404 as any missing page; signed-in admins see a preview.
- **Editable words and credits:** the titles, small lines of text, makers and host are edited in the same admin section. Open slideshows pick up changes within about 20 seconds, without a reload.
- **Saving slides:** every slide has a "save as png" button. The admin section also downloads the four thank-you slides (wrap, numbers, leaderboards, credits) one by one or together on one sheet, for the goodbye message.

## Security, privacy and safety (ew, boring)

## Slack app setup, launch and permissions (incl full bot setup)

## Deployment operations and CI

## Credits and license :yay:
