// ===========================================================================
//  xmas notes - ALL THE WORDING LIVES IN THIS FILE.
//  Edit the text between the quotes, save, and deploy. Nothing else to touch.
// ===========================================================================
//
//  HOW TO EDIT
//    * Change the words between the quotes. Keep the quotes and the commas.
//    * Leave a value as "" (empty) and the app falls back to the built-in
//      wording, so a half-finished edit never shows a blank message.
//    * {placeholders} in braces are swapped for real values by the bot
//      (names, counts, times). Keep them exactly as written or the
//      sentence will show a gap like {recipient}.
//    * :emoji_name: works anywhere and becomes a real emoji, e.g. :santa:
//      -> \u{1F385}. Unknown codes are passed through untouched.
//    * Do NOT rename or delete keys: the code looks each one up by name.
//      A mistyped key is reported in the worker logs as
//      "copy.js has an unknown key".
//    * The *ModalTitle keys must stay under 24 characters: Slack rejects a
//      modal whose title is longer, and the button would just fail.
//
//  Each group below has a comment saying what it is for and which
//  placeholders it needs.
// ===========================================================================

export default {
  // --- routes / health ---
  health: ":yipee: ho ho ho - xmas notes is up and running !",
  // --- intro, first contact ---
  intro: ":hii: I'm xmas notes. write a christmas note for anyone in hack club, a reviewer checks it, and they get it at their local midnight on christmas day. Need help? Ask in <#{help_channel}>.",
  dmNudge: "oops! don't send the note to me! do you want to send a note?",
  writeButton: "click to create a note for someone",
  // --- app home ---
  homeTitle: ":hii: welcome to christmas notes!",
  homeIntro: ":hii: welcome! you can write a christmas note for anyone in hack club! they will recieve it on the 25 december, christmas day, and a reviewer will check it is ok before sending! ",
  homeYourNotes: "your handwritten notes",
  homeNoNotes: "GO SEND A NOTE - YOU HAVEN'T SENT ANY YET!",
  homeSettings: "scary settings /silly",
  homeAdmin: "ADMIN (:wowzers:)",
  homeHelp: "Need help for anything? Ask in <#{help_channel}>.",
  // --- home tabs (admins only; everyone else only ever sees the notes page) ---
  homeTabNotes: 'Notes',
  homeTabAdmin: 'Admin',
  homeAdminIntro: 'Everything for running the event. This page is invisible to everyone else.',
  homeNotOpen: 'Submissions open {when}. Check back then.',
  homePaused: 'Submissions are paused for a moment. Check back soon.',
  homeDemoBanner: 'Demo mode is on: the clock is at {when} and notes are auto-approved.',
  // --- admin page status line ---
  statusOpen: 'Submissions: open until {when}',
  statusPaused: 'Submissions: paused',
  statusClosed: 'Submissions: closed',
  statusQueue: 'Queue: {pending} waiting, {approved} approved, {sent} sent',
  statusDemoOn: 'Demo: on, clock at {when}',
  statusDemoOff: 'Demo: off',
  adminGroupEvent: 'Event',
  adminGroupPeople: 'People',
  adminGroupHistory: 'History',
  adminGroupDemo: 'Demo',
  adminDemo: 'Demo mode',
  // --- write note modal ---
  writeModalTitle: "write a handcrafted note",
  recipientLabel: "To...",
  recipientPlaceholder: "their slack username or @mention them",
  bodyLabel: "your note",
  bodyPlaceholder: "up to 2000 characters. Formatting like *bold* and links works.",
  anonLabel: "send anon",
  anonHint: "quick fyi - if you anon, reviewers will still know who you are - but the recipient won't :)",
  writeSubmit: "send for review",
  cancel: "cancel your note",
  // --- validation, one copy per failure ---
  errClosed: "Submissions are closed for this year. Better luck next Christmas.",
  errSenderBanned: "we are sorry - you're banned from sending notes - send a message in the help channel for more info",
  errSenderOptedOut: "You're opted out, so you can't send notes. Opt back in first.",
  errSelf: ":noooovanish: ya can't write a note to yourself silly!",
  errRecipientNotFound: "uh oh - i couldn't find that person in this workspace.",
  errRecipientOptedOut: "{recipient} has opted out of xmas notes - send a message in the help channel or to them directly",
  errEmpty: "Your note is empty - ya have to say something!",
  errTooLong: "we know you have a lot to say but that really is a lot! max is 2000 characters ",
  errPairCap: "you've already sent {n} notes to {recipient} (limit is {cap})",
  errSenderCap: "you've hit your limit of {cap} notes this year - for more, contact the help channel",
  errRecipientCap: "sorry! {recipient}'s postbox is full ({cap} notes).",
  // --- sender confirmation (stored ts, threaded) ---
  onItsWay: "Your note to {recipient} is on its way to a reviewer.",
  senderApproved: ":yay: your note to {recipient} was approved so it will arrive at their local midnight on christmas day. you can withdraw it in settings :)",
  // --- review card ---
  reviewNoteLine: "Note {n} of {cap} to {recipient}",
  reviewFrom: "from <@{sender}>",
  reviewAnon: "(wants to be anonymous)",
  reviewPreview: "Preview:",
  btnApprove: "Approve",
  btnReject: "Reject",
  btnRead: "Read the whole thing",
  readModalTitle: "The whole note",
  close: "Close",
  errNotReviewer: "You can't do that. Reviewers only.",
  // --- verdicts on the card ---
  cardApproved: "Approved by <@{reviewer}>. Queued for their local midnight on 25 December.",
  btnRetract: "Retract",
  retractModalTitle: "Retract approval",
  retractReasonLabel: "Why is it going back?",
  retractReasonPlaceholder: "Short reason",
  retractSubmit: "Retract",
  cardRetracted: "Approval retracted by *{by}*: {reason}",
  cardRejected: "Rejected ({reason})",
  cardRejectedDetail: "{detail}",
  cardWithdrawn: "Withdrawn by the sender.",
  cardCancelled: "Cancelled ({reason}).",
  cardHeld: "Held: the review window closed before review.",
  // --- reject modal ---
  rejectModalTitle: "Reject this note",
  rejectReasonLabel: "Why reject it?",
  rejectOptUnkind: "Unkind",
  rejectOptSpam: "Spam",
  rejectOptOther: "Other",
  rejectOtherLabel: "Tell them more (only for \"other\")",
  rejectSubmit: "Reject",
  rejectReasonUnkind: "unkind",
  rejectReasonSpam: "spam",
  rejectReasonOther: "other",
  senderRejected: "Your note to {recipient} was rejected ({reason}).",
  senderRejectedOther: "Your note to {recipient} was rejected (other): {detail}",
  errRejectReason: "Pick a reason.",
  errRejectDetail: "Add a short explanation for \"other\".",
  errRetractReason: "Give a reason for putting it back.",
  // --- withdraw ---
  btnWithdraw: "withdraw ",
  withdrawModalTitle: "Withdraw note :siren1:?",
  withdrawBody: "Your note to {recipient} will be pulled out before it is sent. This cannot be undone. :siren1:",
  withdrawSubmit: "Yes, withdraw :siren1:",
  withdrawTooLate: "Too late to withdraw: it goes out at midnight, {recipient} time.",
  errWithdrawTooLate: "Too late to withdraw this note :siren1: message the help channel for more info!",
  errWithdrawState: "This note can no longer be withdrawn :siren1: message the help channel for more info.",
  errWithdrawDisabled: 'Withdrawing is turned off for this event.',
  // --- status lines in "your notes" ---
  statusPending: "waiting for review from a reviewer",
  statusApproved: "approved, queued for midnight on christmas day",
  statusSent: "delivered - merry christmas!",
  statusHeld: "held: the review window closed first",
  statusWithdrawn: "withdrawn by you",
  statusRejected: "rejected for {reason}",
  statusCancelled: "cancelled for {reason}",
  // --- opt out / opt in ---
  btnOptOut: "opt out of xmas notes :siren1:",
  btnOptIn: "opt back in? :yay:",
  optOutWarnTitle: "opt out? :siren1:",
  optOutWarnBody: "This stops Christmas notes coming to you, and it also stops you sending them. Any notes already waiting for you get cancelled. You can opt back in before your local midnight on 25 December.",
  optOutSubmit: "Yes, opt out :siren1:",
  optOutDone: "You're opted out. No notes were waiting for you.",
  optOutDoneN: "You're opted out. The {n} notes waiting for you were cancelled. Opt back in before your local midnight to get them back.",
  optOutCancelledSender: "Your note to {recipient} was cancelled: they opted out of xmas notes.",
  optInDone: "You're opted back in :yay:.",
  optInDoneN: "You're opted back in. {n} notes were restored.",
  optInTooLate: "You're opted back in, but your midnight has passed, so the cancelled notes stay cancelled.",
  // --- ban ---
  bannedNotice: "You're banned from sending notes: {reason}. You can still receive them.",
  banDone: "You've been banned from sending xmas notes: {reason}. You can still receive notes.",
  banDoneN: "You've been banned from sending xmas notes: {reason}. Your {n} unfinished notes were rejected. You can still receive notes.",
  errBanReason: "Give a reason for the ban.",
  // --- heads-up (23 December) ---
  headsUp: "heyo! just to let ya know - {n} Christmas notes are waiting for you :yay: ! they start arriving at your local midnight on 25 December, one at a time. You can opt out any time before then from my home tab.",
  // --- announcement at local midnight ---
  announcement: "heyo! {n} ya christmas notes are on their way! one every {cadence}, starting right now! merry christmas :)",
  cadenceHourly: "hour",
  cadence30: "30 minutes",
  cadence15: "15 minutes",
  // --- each delivered note ---
  noteFrom: "from <@{sender}>",
  noteFromAnon: "from an anon (nice) writer",
  noteMore: "only {n} more to go :noooovanish:",
  noteLast: "That was the last one. Merry Christmas! We hope to see you next year!",
  // --- held notes (review_close) ---
  heldN: "{n} of your notes were held: the review window closed before they were reviewed. They will not be sent.",
  heldOne: "One of your notes was held: the review window closed before it was reviewed. It will not be sent.",
  // --- pinned digest ---
  digestN: "{n} notes waiting for review",
  digestOne: "1 note waiting for review",
  digestZero: "Nothing waiting for review",
  digestButton: "Open the oldest one",
  // --- admin block ---
  adminSettings: "Settings",
  adminRoles: "Reviewers and admins",
  adminBans: "Bans",
  adminAudit: "Audit log",
  adminNumbers: "Numbers",
  errNotAdmin: "You're not an admin.",
  // --- admin settings modal ---
  settingsModalTitle: "Settings",
  setGroupSchedule: 'Schedule',
  setGroupPermissions: 'What people can do',
  setGroupLimits: 'Limits',
  setGroupDemo: 'Demo',
  setHintTimes: 'Times are UTC, written like 2026-12-23T12:00:00Z.',
  setSubmissionsOpen: 'Event starts (UTC)',
  setSubmissionsClose: "Submissions close (UTC)",
  setReviewClose: "Review closes (UTC)",
  setHeadsUp: "Heads-up time (UTC)",
  setPaused: 'Pause submissions',
  setAllowAnonymous: 'Allow anonymous notes',
  setAllowWithdraw: 'Allow withdrawing after approval',
  setSenderAllowlist: 'Who may send notes',
  setAllowlistHint: 'Leave empty to let everyone send.',
  setToggleOn: 'On',
  setToggleOff: 'Off',
  setCapPair: "Max notes per sender to one person",
  setCapSender: "Max notes per sender",
  setCapRecipient: "Max notes per recipient",
  setSubmit: "Save",
  errBadTime: "{label} needs to be a UTC time like 2026-12-23T12:00:00Z.",
  errBadCap: "{label} needs to be a whole number of 1 or more.",
  errAllowList: 'Sending is invite-only right now.',
  // --- demo mode (admin modal + the public demo channel log) ---
  demoModalTitle: 'Demo mode',
  demoIntro:
    'Demo mode auto-approves notes and runs the release clock from a time you pick, so you can watch a whole 25 December in an afternoon. Only admins can change any of this.',
  demoDateLabel: 'Demo clock (UTC)',
  demoDateHint: 'The clock starts here and runs forwards, e.g. 2026-12-25T00:00:00Z.',
  demoInviteLabel: 'Invite someone to demo',
  demoInviteSubmit: 'Invite',
  demoListTitle: 'In demo mode',
  demoNone: 'Nobody has been invited yet. Admins are always in.',
  demoRemoveNamed: 'Remove {name}',
  demoOn: 'Turn demo on',
  demoOff: 'Turn demo off',
  demoAdvance1: '+1 hour',
  demoAdvance6: '+6 hours',
  demoErrDate: 'Needs a UTC time like 2026-12-25T00:00:00Z.',
  errDemoOff: 'Turn demo on first.',
  demoLogOn: 'demo on',
  demoLogOff: 'demo off',
  demoLogSent: 'note sent from <@{sender}> to <@{recipient}>, containing message: {body}',
  demoLogRelease: 'starting release to <@{recipient}>: {n} notes',
  demoLogInvite: 'invited <@{user}> to demo mode',
  demoLogRemove: 'removed <@{user}> from demo mode',
  demoLogJump: 'demo clock moved to {when}',
  // --- heartbeat in the review channel after every deploy ---
  botUp:
    'xmas notes is up ({build}). Queue: {pending} waiting, {approved} approved, {sent} sent.',
  // --- admin roles modal ---
  rolesModalTitle: "Reviewers and admins",
  roleAddReviewer: "Add reviewer",
  roleRemoveReviewer: "Remove reviewer",
  roleAddAdmin: "Add admin",
  roleRemoveAdmin: "Remove admin",
  roleSubmit: "Apply",
  errRoleNone: "Pick at least one change to apply.",
  errOwnerProtected: "The owner cannot be demoted.",
  // --- admin bans modal ---
  bansModalTitle: "Bans",
  banUserLabel: "Ban this person",
  banReasonLabel: "Reason (they see it)",
  banSubmit: "Ban",
  errBanUser: "Pick someone to ban.",
  unbanButtonNamed: "Unban {name}",
  unbanButton: "Unban",
  bannedListTitle: "Banned right now",
  bannedNone: "Nobody is banned.",
  // --- admin audit modal ---
  auditModalTitle: "Audit log",
  auditEmpty: "Nothing logged yet.",
  auditRow: "{when} · <@{actor}> {action}",
  auditRowTarget: "{when} · <@{actor}> {action} {target}",
  auditRowDetail: "{when} · <@{actor}> {action} {target}: {detail}",
  auditSettings: "updated settings",
  auditReviewerAdd: "added a reviewer",
  auditReviewerRemove: "removed a reviewer",
  auditAdminAdd: "gave admin to",
  auditAdminRemove: "took admin from",
  auditBan: "banned",
  auditUnban: "unbanned",
  // --- admin numbers modal ---
  numbersModalTitle: "Numbers",
  numPending: "Pending",
  numApproved: "Approved",
  numSent: "Sent",
  numRejected: "Rejected",
  numHeld: "Held",
  numWithdrawn: "Withdrawn",
  numCancelled: "Cancelled",
  numSenders: "Distinct senders",
  numRecipients: "Distinct recipients",
  numOptedOut: "Opted out",
  numBanned: "Banned",
  numAdmins: "Admins",
}
