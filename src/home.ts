// The App Home tab: title, intro, write button, your notes, settings, then
// the admin block for admins. Section order is fixed by the spec.

import { actions, button, context, divider, header, section, type Block } from './blocks'
import { escapeNames, snippet } from './escape'
import { M, fmt } from './messages'
import { listSenderNotes, type Note } from './notes'
import { ensurePerson } from './people'
import { renderBody } from './render'
import { isAdmin } from './roles'
import { publishHome } from './slack'
import { withdrawDeadline } from './time'
import { userDisplayName, userTz } from './users'
import type { Env } from './config'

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

export async function homeBlocks(env: Env, userId: string): Promise<Block[]> {
  const { person } = await ensurePerson(env.DB, userId)
  const admin = isAdmin(env, person)
  const notes = await listSenderNotes(env.DB, userId, 10)
  const now = Date.now()

  const blocks: Block[] = [
    header(M.homeTitle),
    section(M.homeIntro),
    actions(button({ action_id: 'write_note', text: M.writeButton, style: 'primary' })),
    divider(),
    header(M.homeYourNotes),
  ]

  if (notes.length === 0) {
    blocks.push(section(M.homeNoNotes))
  } else {
    for (const note of notes) {
      const recipientName = escapeNames(await userDisplayName(env, note.recipient_id))
      const body = snippet(renderBody(note.body), 80)
      const status = await statusLine(env, note, recipientName, now)
      blocks.push(section(`*${recipientName}*\n${body}\n_${status}_`))
      const { allowed } = await withdrawState(env, note, now)
      if (allowed) {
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

  blocks.push(divider(), header(M.homeSettings))
  blocks.push(
    actions(
      person.opted_out
        ? button({ action_id: 'opt_in', text: M.btnOptIn, style: 'primary' })
        : button({ action_id: 'opt_out', text: M.btnOptOut, style: 'danger' })
    )
  )
  if (person.banned) {
    blocks.push(
      section(fmt(M.bannedNotice, { reason: escapeNames(person.banned_reason ?? '') }))
    )
  }

  if (admin) {
    blocks.push(
      divider(),
      header(M.homeAdmin),
      actions(
        button({ action_id: 'admin_settings', text: M.adminSettings }),
        button({ action_id: 'admin_roles', text: M.adminRoles }),
        button({ action_id: 'admin_bans', text: M.adminBans }),
        button({ action_id: 'admin_audit', text: M.adminAudit }),
        button({ action_id: 'admin_numbers', text: M.adminNumbers })
      )
    )
  }

  blocks.push(
    divider(),
    section(fmt(M.homeHelp, { help_channel: env.HELP_CHANNEL_ID }))
  )
  return blocks
}

export async function republishHome(env: Env, userId: string): Promise<void> {
  await publishHome(env, userId, await homeBlocks(env, userId))
}
