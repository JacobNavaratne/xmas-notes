// Admin modals: settings, roles, bans, audit, numbers. Admins only, owner
// cannot be demoted, one audit row per action.

import { actions, button, input, modal, plainTextInput, section, usersSelect, type Block } from './blocks'
import { rejectedCard } from './cards'
import type { Env } from './config'
import { escapeNames } from './escape'
import { refreshDigest } from './digest'
import { cardInfoFor } from './flow-send'
import { republishHome } from './home'
import { M, fmt } from './messages'
import { getNote, listSenderActiveNotes, rejectNote } from './notes'
import { clearBan, countOptedOut, ensurePerson, listBanned, setBanned, setIsAdmin } from './people'
import { isOwner, isAdmin } from './roles'
import { recentAudit, writeAudit } from './audit'
import { allSettings, setSettings } from './settings'
import {
  inviteToChannel,
  kickFromChannel,
  openDm,
  postMessage,
  updateMessage,
  updateView,
} from './slack'
import { userDisplayName } from './users'

async function guardAdmin(env: Env, actorId: string): Promise<boolean> {
  const { person } = await ensurePerson(env.DB, actorId)
  return isAdmin(env, person)
}

// --- settings ---

interface SettingsField {
  block: string
  action: string
  key: string
  label: keyof typeof M
  kind: 'time' | 'cap'
}

const SETTINGS_FIELDS: SettingsField[] = [
  { block: 'block_set_submissions', action: 'submissions', key: 'submissions_close', label: 'setSubmissionsClose', kind: 'time' },
  { block: 'block_set_review', action: 'review', key: 'review_close', label: 'setReviewClose', kind: 'time' },
  { block: 'block_set_heads', action: 'heads', key: 'heads_up_at', label: 'setHeadsUp', kind: 'time' },
  { block: 'block_cap_pair', action: 'cap_pair', key: 'cap_pair', label: 'setCapPair', kind: 'cap' },
  { block: 'block_cap_sender', action: 'cap_sender', key: 'cap_sender', label: 'setCapSender', kind: 'cap' },
  { block: 'block_cap_recipient', action: 'cap_recipient', key: 'cap_recipient', label: 'setCapRecipient', kind: 'cap' },
]

export async function adminSettingsModal(env: Env): Promise<Record<string, unknown>> {
  const s = await allSettings(env.DB)
  const blocks = SETTINGS_FIELDS.map((f) =>
    input({
      block_id: f.block,
      label: M[f.label],
      element: plainTextInput({
        action_id: f.action,
        initial_value: s[f.key] ?? '',
      }),
    })
  )
  return modal({
    callback_id: 'admin_settings',
    title: M.settingsModalTitle,
    submit: M.setSubmit,
    close: M.cancel,
    blocks,
  })
}

export async function submitAdminSettings(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<{ response_action: 'errors'; errors: Record<string, string> } | Record<string, never>> {
  if (!(await guardAdmin(env, payload.user.id))) return {}
  const values = payload.view.state.values ?? {}
  const errors: Record<string, string> = {}
  const updates: Record<string, string> = {}

  for (const f of SETTINGS_FIELDS) {
    const raw: string = (values[f.block]?.[f.action]?.value ?? '').trim()
    const label = M[f.label]
    if (f.kind === 'time') {
      const t = Date.parse(raw)
      if (Number.isNaN(t)) errors[f.block] = fmt(M.errBadTime, { label })
      else updates[f.key] = new Date(t).toISOString()
    } else {
      const n = Number.parseInt(raw, 10)
      if (!/^\d+$/.test(raw) || !Number.isFinite(n) || n < 1) {
        errors[f.block] = fmt(M.errBadCap, { label })
      } else updates[f.key] = String(n)
    }
  }
  if (Object.keys(errors).length > 0) return { response_action: 'errors', errors }

  const actorId: string = payload.user.id
  ctx.waitUntil(
    applySettings(env, actorId, updates).catch((err) =>
      console.error('settings update failed', String(err))
    )
  )
  return {}
}

async function applySettings(
  env: Env,
  actorId: string,
  updates: Record<string, string>
): Promise<void> {
  const current = await allSettings(env.DB)
  const changed = Object.keys(updates).filter((k) => current[k] !== updates[k])
  if (changed.length === 0) return
  await setSettings(env.DB, updates)
  await writeAudit(env.DB, actorId, 'settings', changed.join(', '))
}

// --- roles ---

export function adminRolesModal(): Record<string, unknown> {
  const field = (block: string, action: string, label: string) =>
    input({
      block_id: block,
      label,
      optional: true,
      element: usersSelect({ action_id: action }),
    })
  return modal({
    callback_id: 'admin_roles',
    title: M.rolesModalTitle,
    submit: M.roleSubmit,
    close: M.cancel,
    blocks: [
      field('block_add_reviewer', 'add_reviewer', M.roleAddReviewer),
      field('block_remove_reviewer', 'remove_reviewer', M.roleRemoveReviewer),
      field('block_add_admin', 'add_admin', M.roleAddAdmin),
      field('block_remove_admin', 'remove_admin', M.roleRemoveAdmin),
    ],
  })
}

export async function submitAdminRoles(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<{ response_action: 'errors'; errors: Record<string, string> } | Record<string, never>> {
  if (!(await guardAdmin(env, payload.user.id))) return {}
  const values = payload.view.state.values ?? {}
  const addReviewer: string | undefined = values.block_add_reviewer?.add_reviewer?.selected_user
  const removeReviewer: string | undefined =
    values.block_remove_reviewer?.remove_reviewer?.selected_user
  const addAdmin: string | undefined = values.block_add_admin?.add_admin?.selected_user
  const removeAdmin: string | undefined = values.block_remove_admin?.remove_admin?.selected_user

  if (!addReviewer && !removeReviewer && !addAdmin && !removeAdmin) {
    return { response_action: 'errors', errors: { block_add_reviewer: M.errRoleNone } }
  }
  if (removeAdmin && isOwner(env, removeAdmin)) {
    return { response_action: 'errors', errors: { block_remove_admin: M.errOwnerProtected } }
  }

  const actorId: string = payload.user.id
  ctx.waitUntil(
    applyRoles(env, actorId, { addReviewer, removeReviewer, addAdmin, removeAdmin }).catch((err) =>
      console.error('roles update failed', String(err))
    )
  )
  return {}
}

async function applyRoles(
  env: Env,
  actorId: string,
  changes: {
    addReviewer?: string
    removeReviewer?: string
    addAdmin?: string
    removeAdmin?: string
  }
): Promise<void> {
  if (changes.addReviewer) {
    await inviteToChannel(env, env.REVIEW_CHANNEL_ID, changes.addReviewer).catch((err) => {
      if (err?.slackError !== 'already_in_channel') throw err
    })
    await writeAudit(env.DB, actorId, 'reviewer.add', changes.addReviewer)
  }
  if (changes.removeReviewer) {
    await kickFromChannel(env, env.REVIEW_CHANNEL_ID, changes.removeReviewer).catch((err) => {
      if (err?.slackError !== 'not_in_channel') throw err
    })
    await writeAudit(env.DB, actorId, 'reviewer.remove', changes.removeReviewer)
  }
  if (changes.addAdmin) {
    await setIsAdmin(env.DB, changes.addAdmin, true)
    await writeAudit(env.DB, actorId, 'admin.add', changes.addAdmin)
    await republishHome(env, changes.addAdmin)
  }
  if (changes.removeAdmin) {
    await setIsAdmin(env.DB, changes.removeAdmin, false)
    await writeAudit(env.DB, actorId, 'admin.remove', changes.removeAdmin)
    await republishHome(env, changes.removeAdmin)
  }
}

// --- bans ---

export async function adminBansModal(env: Env): Promise<Record<string, unknown>> {
  const banned = await listBanned(env.DB)
  const blocks: Block[] = [
    input({
      block_id: 'block_ban_user',
      label: M.banUserLabel,
      element: usersSelect({ action_id: 'user' }),
    }),
    input({
      block_id: 'block_ban_reason',
      label: M.banReasonLabel,
      element: plainTextInput({ action_id: 'reason' }),
    }),
  ]
  if (banned.length === 0) {
    blocks.push(section(M.bannedNone))
  } else {
    blocks.push(section(M.bannedListTitle))
    const names = await Promise.all(banned.map((p) => userDisplayName(env, p.user_id)))
    blocks.push(
      actions(
        ...banned.map((p, i) =>
          button({
            action_id: 'admin_unban',
            text: fmt(M.unbanButtonNamed, { name: escapeNames(names[i] ?? p.user_id) }),
            style: 'danger',
            value: p.user_id,
          })
        )
      )
    )
  }
  return modal({
    callback_id: 'admin_bans',
    title: M.bansModalTitle,
    submit: M.banSubmit,
    close: M.cancel,
    blocks,
  })
}

export async function submitAdminBans(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<{ response_action: 'errors'; errors: Record<string, string> } | Record<string, never>> {
  if (!(await guardAdmin(env, payload.user.id))) return {}
  const values = payload.view.state.values ?? {}
  const target: string | undefined = values.block_ban_user?.user?.selected_user
  const reason: string = (values.block_ban_reason?.reason?.value ?? '').trim()
  const errors: Record<string, string> = {}
  if (!target) errors.block_ban_user = M.errBanUser
  if (!reason) errors.block_ban_reason = M.errBanReason
  if (Object.keys(errors).length > 0) return { response_action: 'errors', errors }

  const actorId: string = payload.user.id
  ctx.waitUntil(
    runBan(env, actorId, target as string, reason).catch((err) =>
      console.error('ban failed', String(err))
    )
  )
  return {}
}

async function runBan(env: Env, actorId: string, target: string, reason: string): Promise<void> {
  const { person } = await ensurePerson(env.DB, target)
  if (person.banned) return

  // Their pending and approved notes become rejected / banned; the sender is
  // the banned person, so the one ban DM below is how the sender is told.
  const active = await listSenderActiveNotes(env.DB, target)
  for (const note of active) {
    await rejectNote(env.DB, note.id, { by: actorId, reason: 'banned' })
  }
  await setBanned(env.DB, target, actorId, reason)

  for (const note of active) {
    const fresh = await getNote(env.DB, note.id)
    if (fresh?.review_ts) {
      const info = await cardInfoFor(env, fresh.recipient_id)
      await updateMessage(env, fresh.review_channel ?? env.REVIEW_CHANNEL_ID, fresh.review_ts, {
        text: fmt(M.reviewNoteLine, { n: info.n, cap: info.cap, recipient: info.recipientName }),
        blocks: rejectedCard(fresh, info),
      })
    }
  }

  const dmChannel = await openDm(env, target)
  const text =
    active.length > 0
      ? fmt(M.banDoneN, { reason: escapeNames(reason), n: active.length })
      : fmt(M.banDone, { reason: escapeNames(reason) })
  await postMessage(env, { channel: dmChannel, text })

  if (active.some((n) => n.status === 'pending')) await refreshDigest(env)
  await writeAudit(env.DB, actorId, 'ban', target, reason)
  await republishHome(env, target)
}

export async function runUnban(
  env: Env,
  actorId: string,
  target: string,
  viewId?: string
): Promise<void> {
  if (!(await guardAdmin(env, actorId))) return
  await clearBan(env.DB, target)
  await writeAudit(env.DB, actorId, 'unban', target)
  await republishHome(env, target)
  if (viewId) await updateView(env, viewId, await adminBansModal(env))
}

// --- audit ---

const AUDIT_ACTIONS: Record<string, string> = {
  settings: M.auditSettings,
  'reviewer.add': M.auditReviewerAdd,
  'reviewer.remove': M.auditReviewerRemove,
  'admin.add': M.auditAdminAdd,
  'admin.remove': M.auditAdminRemove,
  ban: M.auditBan,
  unban: M.auditUnban,
}

export async function adminAuditModal(env: Env): Promise<Record<string, unknown>> {
  const rows = await recentAudit(env.DB, 50)
  const blocks: Block[] = []
  if (rows.length === 0) {
    blocks.push(section(M.auditEmpty))
  } else {
    for (const r of rows) {
      const when = r.created_at.slice(0, 16).replace('T', ' ')
      const action = AUDIT_ACTIONS[r.action] ?? r.action
      const target =
        r.target && /^[UW][A-Z0-9]+$/.test(r.target) ? `<@${r.target}>` : (r.target ?? '')
      const vars = { when, actor: r.actor_id, action, target }
      const text = target
        ? r.detail
          ? fmt(M.auditRowDetail, { ...vars, detail: escapeNames(r.detail) })
          : fmt(M.auditRowTarget, vars)
        : fmt(M.auditRow, vars)
      blocks.push(section(text))
    }
  }
  return modal({
    callback_id: 'admin_audit',
    title: M.auditModalTitle,
    close: M.close,
    blocks,
  })
}

// --- numbers ---

export async function adminNumbersModal(env: Env): Promise<Record<string, unknown>> {
  const counts = await env.DB
    .prepare('SELECT status, COUNT(*) AS n FROM notes GROUP BY status')
    .all<{ status: string; n: number }>()
  const by: Record<string, number> = {}
  for (const row of counts.results ?? []) by[row.status] = row.n
  const senders = await env.DB
    .prepare('SELECT COUNT(DISTINCT sender_id) AS n FROM notes')
    .first<{ n: number }>()
  const recipients = await env.DB
    .prepare('SELECT COUNT(DISTINCT recipient_id) AS n FROM notes')
    .first<{ n: number }>()
  const optedOut = await countOptedOut(env.DB)
  const banned = await env.DB
    .prepare('SELECT COUNT(*) AS n FROM people WHERE banned = 1')
    .first<{ n: number }>()
  const admins = await env.DB
    .prepare('SELECT COUNT(*) AS n FROM people WHERE is_admin = 1 OR user_id = ?1')
    .bind(env.OWNER_ID)
    .first<{ n: number }>()

  const lines = [
    `${M.numPending}: ${by.pending ?? 0}`,
    `${M.numApproved}: ${by.approved ?? 0}`,
    `${M.numSent}: ${by.sent ?? 0}`,
    `${M.numRejected}: ${by.rejected ?? 0}`,
    `${M.numHeld}: ${by.held ?? 0}`,
    `${M.numWithdrawn}: ${by.withdrawn ?? 0}`,
    `${M.numCancelled}: ${by.cancelled ?? 0}`,
    `${M.numSenders}: ${senders?.n ?? 0}`,
    `${M.numRecipients}: ${recipients?.n ?? 0}`,
    `${M.numOptedOut}: ${optedOut}`,
    `${M.numBanned}: ${banned?.n ?? 0}`,
    `${M.numAdmins}: ${admins?.n ?? 0}`,
  ]
  return modal({
    callback_id: 'admin_numbers',
    title: M.numbersModalTitle,
    close: M.close,
    blocks: [section(lines.join('\n'))],
  })
}
