// The App Home tab has two pages: notes (everyone) and admin (admins only).
// Tabs are buttons at the top; a user who is not an admin is never shown a
// tab bar at all, so they only ever see the notes page.

import { actions, button, context, divider, header, section, type Block } from './blocks'
import { demoState, inDemo, virtualNow } from './demo'
import { escapeNames, snippet } from './escape'
import { M, fmt } from './messages'
import { listSenderNotes, statusCounts, type Note } from './notes'
import { ensurePerson } from './people'
import { renderBody } from './render'
import { isAdmin } from './roles'
import { allSettings, isOn, parseAllowList } from './settings'
import { publishHome } from './slack'
import { fmtUtc, withdrawDeadline } from './time'
import { userDisplayName, userTz } from './users'
import type { Env } from './config'

export type HomePage = 'notes' | 'admin'

async function withdrawState(
  env: Env,
  note: Note,
  now: number
): Promise<{ allowed: boolean; late: boolean }> {
  if (note.status !== 'pending' && note.status !== 'approved') {
    return { allowed: false, late: false }
  }
  const tz = await userTz(env, note.recipient_id)
  const late = now >= withdrawDeadline(tz).getTime()
  return { allowed: !late, late }
}

async function statusLine(env: Env, note: Note, recipientName: string, now: number): Promise<string> {
  const { late } = await withdrawState(env, note, now)
  if ((note.status === 'pending' || note.status === 'approved') && late) {
    return fmt(M.withdrawTooLate, { recipient: recipientName })
  }
  switch (note.status) {
    case 'pending':
      return M.statusPending
    case 'approved':
      return M.statusApproved
    case 'sent':
      return M.statusSent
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
}

// Whether the Write button is available, and if not, the one line explaining
// why. Start time, pause, close time and the sender allow-list all live here.
export async function submissionsGate(
  env: Env,
  userId: string
): Promise<{ open: boolean; reason: string }> {
  const s = await allSettings(env.DB)
  const now = await virtualNow(env)

  if (isOn(s.submissions_paused)) return { open: false, reason: M.homePaused }

  const openAt = Date.parse(s.submissions_open ?? '')
  if (!Number.isNaN(openAt) && now < openAt) {
    return { open: false, reason: fmt(M.homeNotOpen, { when: fmtUtc(openAt) }) }
  }

  const closeAt = Date.parse(s.submissions_close ?? '')
  if (!Number.isNaN(closeAt) && now >= closeAt) {
    return { open: false, reason: M.statusClosed }
  }

  const allow = parseAllowList(s.sender_allowlist)
  if (allow.length > 0 && !allow.includes(userId)) {
    return { open: false, reason: M.errAllowList }
  }
  return { open: true, reason: '' }
}

function tabBar(current: HomePage): Block {
  return actions(
    button({
      action_id: 'home_tab_notes',
      text: M.homeTabNotes,
      style: current === 'notes' ? 'primary' : undefined,
    }),
    button({
      action_id: 'home_tab_admin',
      text: M.homeTabAdmin,
      style: current === 'admin' ? 'primary' : undefined,
    })
  )
}

// One glance: is the event open, what is in the queue, is demo running.
async function adminStatus(env: Env): Promise<string> {
  const s = await allSettings(env.DB)
  const now = await virtualNow(env)
  const counts = await statusCounts(env.DB)
  const lines: string[] = []

  const openAt = Date.parse(s.submissions_open ?? '')
  const closeAt = Date.parse(s.submissions_close ?? '')
  if (isOn(s.submissions_paused)) lines.push(M.statusPaused)
  else if (!Number.isNaN(openAt) && now < openAt) {
    lines.push(fmt(M.homeNotOpen, { when: fmtUtc(openAt) }))
  } else if (!Number.isNaN(closeAt) && now >= closeAt) lines.push(M.statusClosed)
  else lines.push(fmt(M.statusOpen, { when: fmtUtc(Number.isNaN(closeAt) ? now : closeAt) }))

  lines.push(
    fmt(M.statusQueue, {
      pending: counts.pending ?? 0,
      approved: counts.approved ?? 0,
      sent: counts.sent ?? 0,
    })
  )

  const demo = await demoState(env)
  lines.push(
    demo.on && demo.clock !== null
      ? fmt(M.statusDemoOn, { when: fmtUtc(demo.clock) })
      : M.statusDemoOff
  )
  return lines.join('\n')
}

// The admin page: status first, then the five tools grouped by what they do.
async function adminPage(env: Env): Promise<Block[]> {
  const demo = await demoState(env)
  const demoLine = demo.on
    ? fmt(M.statusDemoOn, { when: fmtUtc(demo.clock ?? Date.now()) })
    : M.statusDemoOff

  return [
    section(M.homeAdminIntro),
    section(await adminStatus(env)),
    divider(),
    header(M.adminGroupEvent),
    actions(
      button({ action_id: 'admin_settings', text: M.adminSettings, style: 'primary' }),
      button({ action_id: 'admin_numbers', text: M.adminNumbers })
    ),
    divider(),
    header(M.adminGroupPeople),
    actions(
      button({ action_id: 'admin_roles', text: M.adminRoles }),
      button({ action_id: 'admin_bans', text: M.adminBans })
    ),
    divider(),
    header(M.adminGroupHistory),
    actions(button({ action_id: 'admin_audit', text: M.adminAudit })),
    divider(),
    header(M.adminGroupDemo),
    section(demoLine),
    actions(button({ action_id: 'admin_demo', text: M.adminDemo, style: 'primary' })),
  ]
}

export async function homeBlocks(
  env: Env,
  userId: string,
  page?: HomePage
): Promise<Block[]> {
  const { person } = await ensurePerson(env.DB, userId)
  const admin = isAdmin(env, person)
  const wanted: HomePage = page ?? ((person.home_tab as HomePage) || 'notes')
  const current: HomePage = admin && wanted === 'admin' ? 'admin' : 'notes'
  const now = await virtualNow(env)

  const blocks: Block[] = [header(M.homeTitle)]
  if (admin) blocks.push(tabBar(current))

  if (current === 'admin') {
    blocks.push(...(await adminPage(env)))
    return blocks
  }

  // Notes page: intro, the write button (or why it is not there), then the
  // list. Opt out and the help line deliberately live in the DMs now.
  blocks.push(section(M.homeIntro))

  const demo = await demoState(env)
  if (demo.on && (await inDemo(env, person))) {
    blocks.push(context(fmt(M.homeDemoBanner, { when: fmtUtc(demo.clock ?? now) })))
  }

  if (person.banned) {
    blocks.push(section(fmt(M.bannedNotice, { reason: escapeNames(person.banned_reason ?? '') })))
  } else {
    const gate = await submissionsGate(env, userId)
    if (gate.open) {
      blocks.push(actions(button({ action_id: 'write_note', text: M.writeButton, style: 'primary' })))
    } else {
      blocks.push(context(gate.reason))
    }
  }

  blocks.push(divider(), header(M.homeYourNotes))

  const allowWithdraw = isOn((await allSettings(env.DB)).allow_withdraw)
  const notes = await listSenderNotes(env.DB, userId, 10)
  if (notes.length === 0) {
    blocks.push(section(M.homeNoNotes))
  } else {
    for (const note of notes) {
      const recipientName = escapeNames(await userDisplayName(env, note.recipient_id))
      const body = snippet(renderBody(note.body), 80)
      const status = await statusLine(env, note, recipientName, now)
      blocks.push(section(`*${recipientName}*\n${body}\n_${status}_`))
      const { allowed } = await withdrawState(env, note, now)
      if (allowed && allowWithdraw) {
        blocks.push(
          actions(
            button({
              action_id: 'withdraw',
              text: M.btnWithdraw,
              style: 'danger',
              value: String(note.id),
            })
          )
        )
      }
    }
  }

  return blocks
}

export async function republishHome(env: Env, userId: string, page?: HomePage): Promise<void> {
  await publishHome(env, userId, await homeBlocks(env, userId, page))
}
