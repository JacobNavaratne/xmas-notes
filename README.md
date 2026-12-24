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
7. The public `#xmas-notes` channel sends a message announcing a note has been added and is edited once it arrives to the recipient.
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

### anon, replies, thank yous, wishbacks

- anon notes hide sender from recipient, reviewers + admins still can for above reasons
- anon notes have a 'reply anonomously', which is sent back as a new note. replies are hidden from public feed and anon is never broken. aren't held at review close
- say thanks, DMs each sender, naming the thanker, and one 'thanks' per note ever, excluding opt-ed out members
- images have their own modal for review and delivery (and sender's app home)

### Managing your own notes

- everything can be managed from the app home. 


## Bulk note sending (invite / application only)


## Reviewing notes


## Admins + Moderation 


## Christmas Day delivery


## The website


## The Christmas Card Maker TM


## Demo mode & phantom review walkthrough


## Stats, leaderboard and audit


## Security, privacy and safety (ew, boring)


## Slack app setup, launch and permissions (incl full bot setup)


## Deployment operations and CI


## Credits and license :yay: 

