// The App Home tab has two pages: notes (everyone) and admin (admins only).
// Tabs are buttons at the top; a user who is not an admin is never shown a
// tab bar at all, so they only ever see the notes page.

import { actions, button, context, divider, header, section, sectionFields, type Block } from './blocks'
import { demoState, inDemo, nowFor, virtualNow } from './demo'
import { escapeNames } from './escape'
import { M, fmt } from './messages'
import { countSenderNotes, listSenderNotes, oldestPendingCard, statusCounts, type Note } from './notes'
import { countOptedOut, ensurePerson, type Person } from './people'
import { previewText } from './render'
import { recipientLabelForSender } from './reply-visibility'
import { canReview, isAdmin } from './roles'
import { approvedStatus, newYearOpensAt, overHomeText, overReason, seasonAt, seasonFor, sentStatus } from './season'
import { reviewerHomeBlocks } from './reviewers'
import { allSettings, isOn, parseAllowList } from './settings'
import { publishHome } from './slack'
import { permalink } from './digest'
import {
  DELIVERY_DAY,
  FIRST_MIDNIGHT_MS,
  LAST_MIDNIGHT_MS,
  fmtLocal,
  fmtUtc,
  localMidnightUTC,
  withdrawDeadline,
} from './time'
import { userDisplayMrkdwn, userTz, userTzOrNull } from './users'
import { bulkGroupStatusLabel, isBulkAllowed, listSenderBulkGroups } from './bulk'
import { imageUrlsForNotes } from './images'
import type { Env } from './config'

export type HomePage = 'notes' | 'admin' | 'bulk'

// Whether a note can still be withdrawn, and how its line reads. Pure: the
// timezone is looked up once per note by the caller, not twice.
export function withdrawable(note: Note): boolean {
  return note.status === 'pending' || note.status === 'approved'
}

// Whether this note is one its sender could rewrite: still waiting or
// approved, written by hand (bulk notes share one text across a group, demo
// notes skip review) and with a card posted, so no review pass or earlier
// edit is still in flight for it.
export function editable(note: Note): boolean {
  return (
    withdrawable(note) &&
    !note.bulk_group &&
    note.demo !== 1 &&
    !!note.review_ts &&
    !note.review_ts.startsWith('posting:')
  )
}

// Why this sender cannot edit any note right now, or null when they can. An
// edited note is new text for the reviewers, so edits follow the same gate as
// writing (pause, close time, allow-list) and the admin's own edit switch,
// and stop when reviews close: a note edited after that could never be
// approved again and would be held instead of delivered.
export async function editClosedReason(env: Env, person: Person): Promise<string | null> {
  if (person.banned) return M.errSenderBanned
  if (person.opted_out) return M.errSenderOptedOut
  const s = await allSettings(env.DB)
  if (!isOn(s.allow_edit)) return M.errEditDisabled
  if (!(await submissionsGate(env, person)).open) return M.errEditClosed
  // review_close belongs to Christmas: New Year notes are reviewed for as
  // long as New Year notes are open.
  if (seasonAt(Date.now(), s) === 'newyear') return null
  const reviewClose = Date.parse(s.review_close ?? '')
  if (!Number.isNaN(reviewClose) && Date.now() >= reviewClose) return M.errEditClosed
  return null
}

export function statusLineFor(note: Note, recipientName: string, late: boolean): string {
  const status = ((): string => {
    switch (note.status) {
      case 'pending':
        return M.statusPending
      case 'approved':
        return approvedStatus(note)
      case 'sent':
        return sentStatus(note)
      case 'held':
        return M.statusHeld
      case 'withdrawn':
        return M.statusWithdrawn
      case 'rejected':
        return fmt(M.statusRejected, { reason: note.reject_reason ?? '' })
      case 'cancelled':
        return fmt(M.statusCancelled, { reason: note.reject_reason ?? '' })
      default:
        return ''
    }
  })()
  // Once the withdraw deadline has passed, say it beside the status, not in
  // place of it: the sender still needs to see whether their note is queued.
  if (withdrawable(note) && late) {
    const deadline =
      note.reply_to && note.anonymous === 1
        ? M.withdrawTooLateReply
        : fmt(M.withdrawTooLate, { recipient: recipientName })
    return status ? `${status}. ${deadline}` : deadline
  }
  return status
}

// Whether the Write button is available, and if not, the one line explaining
// why. Start time, pause, close time and the sender allow-list all live here,
// and so does the season: once Christmas is over nobody can write (admins
// included) unless New Year notes are on, which ignore the Christmas times.
//
// `late` marks a caller that can take a late note (admin switch allow_late):
// past the close it stays open until 25 December starts for the recipient,
// or, before one is picked, until it has started everywhere. Callers that
// leave it out (bulk, edits) stop at the close as usual.
export async function submissionsGate(
  env: Env,
  person: Person,
  late?: { recipientId?: string }
): Promise<{ open: boolean; reason: string }> {
  const s = await allSettings(env.DB)
  // Demo is a sandbox: it must be testable at any hour, on any date, whatever
  // the live event schedule says. Only for the people in it: everyone else
  // still writes real notes and keeps the real schedule.
  if (await inDemo(env, person)) return { open: true, reason: '' }
  const now = Date.now()

  if (isOn(s.submissions_paused)) return { open: false, reason: M.homePaused }

  // Nobody is exempt from the season, admins included.
  const season = await seasonFor(env, person.user_id)
  if (season === 'over') return { open: false, reason: overReason(now, s) }

  const openAt = Date.parse(s.submissions_open ?? '')
  if (season === 'christmas' && !Number.isNaN(openAt) && now < openAt) {
    // A regular person reads their own clock, not the cron's.
    const tz = await userTzOrNull(env, person.user_id)
    return { open: false, reason: fmt(M.homeNotOpen, { when: tz ? fmtLocal(openAt, tz) : fmtUtc(openAt) }) }
  }

  // Admins have no close time. A pause still stops them: it is the emergency
  // switch for the whole event.
  const closeAt = Date.parse(s.submissions_close ?? '')
  if (season === 'christmas' && !isAdmin(env, person) && !Number.isNaN(closeAt) && now >= closeAt) {
    if (!late || !isOn(s.allow_late) || now >= LAST_MIDNIGHT_MS) {
      // Regular people get the sentence that explains it. Admins never reach
      // this branch (they have no close time), so the short status label
      // stays in the admin home tab where it belongs.
      return { open: false, reason: M.errClosed }
    }
    // Before the first midnight on Earth nobody needs a timezone lookup.
    if (late.recipientId && now >= FIRST_MIDNIGHT_MS) {
      // A failed lookup is refused: we cannot promise it is not Christmas.
      const tz = await userTzOrNull(env, late.recipientId)
      if (tz === null || now >= localMidnightUTC(DELIVERY_DAY, tz).getTime()) {
        const recipient = await userDisplayMrkdwn(env, late.recipientId)
        return { open: false, reason: fmt(M.errLateChristmas, { recipient }) }
      }
    }
  }

  const allow = parseAllowList(s.sender_allowlist)
  if (allow.length > 0 && !allow.includes(person.user_id)) {
    return { open: false, reason: M.errAllowList }
  }
  return { open: true, reason: '' }
}

function tabBar(current: HomePage, showAdmin: boolean): Block {
  const tabs: Block[] = [
    button({
      action_id: 'home_tab_notes',
      text: M.homeTabNotes,
      style: current === 'notes' ? 'primary' : undefined,
    }),
  ]
  if (showAdmin) {
    tabs.push(
      button({
        action_id: 'home_tab_admin',
        text: M.homeTabAdmin,
        style: current === 'admin' ? 'primary' : undefined,
      })
    )
  }
  // The bulk tab is for everyone now: people without access see the apply
  // view there instead of the composer.
  tabs.push(
    button({
      action_id: 'home_tab_bulk',
      text: M.homeTabBulk,
      style: current === 'bulk' ? 'primary' : undefined,
    })
  )
  return actions(...tabs)
}

function aiPrefBlocks(person: Person): Block[] {
  const on = person.ai_opt_in === 1
  return [
    divider(),
    context(on ? M.aiPrefOn : M.aiPrefOff),
    actions(
      on
        ? button({ action_id: 'ai_opt_out', text: M.btnAiOptOut })
        : button({ action_id: 'ai_opt_in', text: M.btnAiOptIn })
    ),
  ]
}

// Bulk notes: the tab is visible to everyone. People on the bulk access
// list get the composer; everyone else gets an apply view, and applying
// DMs the admins.
async function bulkPage(env: Env, userId: string, person: Person, allowed: boolean): Promise<Block[]> {
  if (!allowed) {
    return [
      section(M.bulkIntro),
      context(M.bulkApplyNote),
      actions(
        button({ action_id: 'bulk_apply', text: M.bulkApplyButton, style: 'primary' })
      ),
    ]
  }
  const groups = await listSenderBulkGroups(env.DB, userId, 5)
  const blocks: Block[] = [
    section(M.bulkIntro),
    context(M.bulkPrivateNote),
    actions(
      button({ action_id: 'bulk_new', text: M.bulkWriteButton, style: 'primary' })
    ),
    divider(),
    header(M.bulkRecentTitle),
  ]
  if (groups.length === 0) {
    blocks.push(section(M.bulkRecentNone))
  } else {
    const tz = await userTzOrNull(env, userId).catch(() => null)
    const whenFor = (createdAt: string) =>
      tz ? fmtLocal(Date.parse(createdAt), tz) : fmtUtc(Date.parse(createdAt))
    for (const g of groups) {
      const when = whenFor(g.created_at)
      blocks.push(
        section(
          fmt(M.bulkRecentRow, {
            status: bulkGroupStatusLabel(g),
            n: g.note_count,
            when,
            body: previewText(g.body, 120, true),
          })
        )
      )
    }
  }
  blocks.push(...aiPrefBlocks(person))
  return blocks
}

// The admin page: one glance grid (event, queue, people, demo), the actions
// that matter most in reach, then the rest of the tools. Every read runs in
// parallel, so the page costs one round trip, not six.
async function adminPage(env: Env, person: Person): Promise<Block[]> {
  const [s, counts, demo, oldest, optedOut, banned] = await Promise.all([
    allSettings(env.DB),
    statusCounts(env.DB),
    demoState(env),
    oldestPendingCard(env.DB),
    countOptedOut(env.DB),
    env.DB.prepare('SELECT COUNT(*) AS n FROM people WHERE banned = 1').first<{ n: number }>(),
  ])
  const now = await virtualNow(env)

  const openAt = Date.parse(s.submissions_open ?? '')
  const closeAt = Date.parse(s.submissions_close ?? '')
  let event: string
  if (isOn(s.submissions_paused)) event = M.adminEventPaused
  else if (!Number.isNaN(openAt) && now < openAt) {
    event = fmt(M.adminEventNotYet, { when: fmtUtc(openAt) })
  } else if (!Number.isNaN(closeAt) && now >= closeAt) {
    event = isOn(s.allow_late) && now < LAST_MIDNIGHT_MS ? M.adminEventLate : M.adminEventClosed
  }
  else event = fmt(M.adminEventOpen, { when: fmtUtc(Number.isNaN(closeAt) ? now : closeAt) })
  // This tab is only shown to admins, and they have no close time.
  if (!isOn(s.submissions_paused) && !Number.isNaN(closeAt) && now >= closeAt) {
    event = M.adminEventAdminOpen
  }
  // After Christmas the season decides, for admins too.
  const season = seasonAt(Date.now(), s)
  const newYearOpens = newYearOpensAt(s)
  if (season === 'newyear' && !isOn(s.submissions_paused)) event = M.adminEventNewYear
  else if (season === 'over' && Date.now() < newYearOpens) {
    event = fmt(M.adminEventNewYearSoon, { when: fmtUtc(newYearOpens) })
  } else if (season === 'over') event = M.adminEventSeasonOver

  const demoLine =
    demo.on && demo.clock !== null
      ? fmt(M.statusDemoOn, { when: fmtUtc(demo.clock) })
      : M.adminDemoLine

  const reviewButton = oldest?.review_ts
    ? [button({ action_id: 'digest_open', text: M.adminGlanceReview, url: permalink(env.REVIEW_CHANNEL_ID, oldest.review_ts) })]
    : []

  return [
    sectionFields(
      `*${M.adminGlanceEvent}*\n${event}`,
      `*${M.adminGlanceQueue}*\n${counts.pending ?? 0}`,
      `*${M.adminGlanceApproved}*\n${counts.approved ?? 0}`,
      `*${M.adminGlanceSent}*\n${counts.sent ?? 0}`,
      `*${M.adminGlancePeople}*\n${fmt(M.adminPeopleLine, {
        out: optedOut,
        banned: banned?.n ?? 0,
      })}`,
      `*${M.adminGlanceDemo}*\n${demoLine}`
    ),
    actions(
      ...reviewButton,
      button({ action_id: 'admin_numbers', text: M.adminNumbers }),
      button({ action_id: 'reviewer_leaderboard', text: M.leaderboardButton }),
      button({ action_id: 'admin_sender_leaderboard', text: M.senderLeaderboardButton }),
      button({ action_id: 'admin_bulk', text: M.bulkAdminButton }),
      button({ action_id: 'admin_stats_canvas', text: M.statsCanvasButton })
    ),
    actions(
      button({
        action_id: 'admin_settings_schedule',
        text: M.setGroupSchedule,
        style: 'primary',
      }),
      button({ action_id: 'admin_settings_permissions', text: M.setGroupPermissions }),
      button({ action_id: 'admin_settings_limits', text: M.setGroupLimits })
    ),
    divider(),
    actions(
      button({ action_id: 'admin_roles', text: M.adminRoles }),
      button({ action_id: 'admin_bans', text: M.adminBans }),
      button({ action_id: 'admin_opted_out', text: M.adminOptedOut }),
      button({ action_id: 'admin_send_dm', text: M.adminSendDm }),
      button({ action_id: 'admin_ping', text: M.adminPingButton }),
      button({ action_id: 'admin_audit', text: M.adminAudit }),
      button({ action_id: 'admin_mailbox', text: M.adminMailboxes })
    ),
    actions(
      button({
        action_id: demo.on ? 'admin_demo_off' : 'admin_demo_on',
        text: demo.on ? M.demoOff : M.demoOn,
        style: demo.on ? 'danger' : undefined,
      }),
      button({ action_id: 'admin_demo', text: M.adminDemo })
    ),
    divider(),
    context(M.eraseWarn),
    actions(
      button({
        action_id: 'admin_erase_all',
        text: M.adminEraseAll,
        style: 'danger',
      })
    ),
  ]
}

const NOTES_PAGE_SIZE = 20

export async function homeBlocks(
  env: Env,
  userId: string,
  page?: HomePage,
  notesPage = 1
): Promise<Block[]> {
  const { person } = await ensurePerson(env.DB, userId)
  const admin = isAdmin(env, person)
  const bulk = isBulkAllowed(await allSettings(env.DB), userId)
  const wanted: HomePage = page ?? ((person.home_tab as HomePage) || 'notes')
  const current: HomePage = wanted === 'admin' && admin ? 'admin' : wanted === 'bulk' ? 'bulk' : 'notes'
  const now = await nowFor(env, person)

  const blocks: Block[] = [header(M.homeTitle)]
  blocks.push(tabBar(current, admin))

  if (current === 'admin') {
    blocks.push(...(await adminPage(env, person)))
    return blocks
  }
  if (current === 'bulk') {
    blocks.push(...(await bulkPage(env, userId, person, bulk)))
    return blocks
  }

  // Notes page: intro, the arrival promise, the write button (or why it is
  // not there), then the list, then the opt-out switch.
  const season = await seasonFor(env, userId)
  if (season === 'over') {
    blocks.push(section(overHomeText(Date.now(), await allSettings(env.DB))))
  } else {
    blocks.push(section(season === 'newyear' ? M.newYearHomeIntro : M.homeIntro))
    blocks.push(context(season === 'newyear' ? M.newYearHomeArrival : M.homeArrival))
  }

  const demo = await demoState(env)
  if (demo.on && (await inDemo(env, person))) {
    blocks.push(context(fmt(M.homeDemoBanner, { when: fmtUtc(demo.clock ?? now) })))
  }

  if (person.banned) {
    blocks.push(section(fmt(M.bannedNotice, { reason: escapeNames(person.banned_reason ?? '') })))
  } else {
    const gate = await submissionsGate(env, person, {})
    if (gate.open) {
      blocks.push(actions(button({ action_id: 'write_note', text: M.writeButton, style: 'primary' })))
    } else if (season !== 'over') {
      // When the season is over, that is already the page's intro.
      blocks.push(context(gate.reason))
    }
  }

  // Reviewers (and admins) get their queue and standing above their own
  // notes. A failed member lookup only hides this corner, never the page.
  if (await canReview(env, person).catch(() => false)) {
    blocks.push(...(await reviewerHomeBlocks(env, userId, Date.now()).catch(() => [])))
  }

  blocks.push(divider(), header(M.homeYourNotes))

  const allowWithdraw = isOn((await allSettings(env.DB)).allow_withdraw)
  const allowEdit = (await editClosedReason(env, person)) === null
  const totalNotes = await countSenderNotes(env.DB, userId)
  const totalPages = Math.max(1, Math.ceil(totalNotes / NOTES_PAGE_SIZE))
  const currentPage = Math.min(Math.max(1, Math.floor(notesPage) || 1), totalPages)
  const notes = await listSenderNotes(
    env.DB,
    userId,
    NOTES_PAGE_SIZE,
    (currentPage - 1) * NOTES_PAGE_SIZE
  )
  if (notes.length === 0) {
    blocks.push(section(M.homeNoNotes))
  } else {
    blocks.push(
      context(
        fmt(M.homeNotesPageInfo, {
          from: (currentPage - 1) * NOTES_PAGE_SIZE + 1,
          to: (currentPage - 1) * NOTES_PAGE_SIZE + notes.length,
          total: totalNotes,
          page: currentPage,
          pages: totalPages,
        })
      )
    )
    const imagesByNote = await imageUrlsForNotes(
      env,
      notes.map((n) => n.id)
    ).catch(() => new Map<number, string[]>())
    // Names, timezones and statuses are resolved together: a sequential loop
    // here cost one Slack round trip per note, which is what made the tab
    // feel like it was thinking.
    const rows = await Promise.all(
      notes.map(async (note) => {
        const [rawRecipientName, tz] = await Promise.all([
          userDisplayMrkdwn(env, note.recipient_id),
          userTz(env, note.recipient_id),
        ])
        const recipientName = recipientLabelForSender(note, rawRecipientName)
        const canWithdraw = withdrawable(note)
        const late = canWithdraw && now >= withdrawDeadline(tz, note).getTime()
        return {
          note,
          name: recipientName,
          // Cut the raw body, then escape: the other order can slice an
          // entity in half and print "&am…".
          body: previewText(note.body, 80, true),
          status: statusLineFor(note, recipientName, late),
          canWithdraw: canWithdraw && !late,
          canEdit: allowEdit && editable(note) && !late,
          hasImages: (imagesByNote.get(note.id) ?? []).length > 0,
        }
      })
    )
    for (const row of rows) {
      blocks.push(section(`*${row.name}*\n${row.body}\n_${row.status}_`))
      const buttons: Block[] = []
      if (row.canEdit) {
        buttons.push(
          button({ action_id: 'edit_note', text: M.btnEdit, value: String(row.note.id) })
        )
      }
      if (row.canWithdraw && allowWithdraw) {
        buttons.push(
          button({
            action_id: 'withdraw',
            text: M.btnWithdraw,
            style: 'danger',
            value: String(row.note.id),
          })
        )
      }
      if (row.hasImages) {
        buttons.push(
          button({
            action_id: 'note_images',
            text: M.viewImagesButton,
            value: String(row.note.id),
          })
        )
      }
      if (buttons.length > 0) blocks.push(actions(...buttons))
    }
    if (totalPages > 1) {
      const pager: Block[] = []
      if (currentPage > 1) {
        pager.push(
          button({
            action_id: 'home_notes_prev',
            text: M.homeNotesPrev,
            value: String(currentPage - 1),
          })
        )
      }
      if (currentPage < totalPages) {
        pager.push(
          button({
            action_id: 'home_notes_next',
            text: M.homeNotesNext,
            value: String(currentPage + 1),
          })
        )
      }
      if (pager.length > 0) blocks.push(actions(...pager))
    }
  }

  blocks.push(...aiPrefBlocks(person))
  blocks.push(divider())
  blocks.push(context(M.creditLine))
  blocks.push(divider())
  blocks.push(
    actions(
      person.opted_out
        ? button({ action_id: 'opt_in', text: M.btnOptIn, style: 'primary' })
        : button({ action_id: 'opt_out', text: M.btnOptOut, style: 'danger' })
    )
  )

  return blocks
}

export async function republishHome(
  env: Env,
  userId: string,
  page?: HomePage,
  notesPage = 1
): Promise<void> {
  await publishHome(env, userId, await homeBlocks(env, userId, page, notesPage))
}

// When an admin changes a user-list setting (bulk access or sender allow-list),
// refresh every person added or removed so their open App Home updates at once.
export async function republishListChangeHomes(
  env: Env,
  before: string,
  after: string
): Promise<void> {
  const beforeIds = new Set(parseAllowList(before))
  const afterIds = new Set(parseAllowList(after))
  const affected = new Set<string>()
  for (const id of afterIds) if (!beforeIds.has(id)) affected.add(id)
  for (const id of beforeIds) if (!afterIds.has(id)) affected.add(id)
  await Promise.all([...affected].map((id) => republishHome(env, id).catch(() => {})))
}
