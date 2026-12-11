// Demo mode: a rehearsal for the real day.
//
// When it is on, the clock runs from a chosen instant (demo_now, plus the
// real time that has passed since it was set), notes written by anyone in
// demo are approved straight away instead of queued for review, and every
// notable action is posted to the public demo channel. Admins are always in
// demo; everyone else has to be invited. Switching demo off clears every
// invite at once, so it stops for everyone in one move.

import type { Env } from './config'
import { writeAudit } from './audit'
import { M, fmt } from './messages'
import { clearAllDemo, ensurePerson, setDemoMember, type Person } from './people'
import { allSettings, isOn, setSettings } from './settings'
import { postMessage } from './slack'
import { fmtUtc } from './time'

export interface DemoState {
  on: boolean
  // Virtual "now" in ms while demo is on, null when it is off.
  clock: number | null
}

export async function demoState(env: Env): Promise<DemoState> {
  const s = await allSettings(env.DB)
  if (!isOn(s.demo_on)) return { on: false, clock: null }
  const base = Date.parse(s.demo_now ?? '')
  if (Number.isNaN(base)) return { on: false, clock: null }
  const setAt = Date.parse(s.demo_set_at ?? '')
  return { on: true, clock: base + (Date.now() - (Number.isNaN(setAt) ? Date.now() : setAt)) }
}

// The instant everything should believe it is: the demo clock when demo is
// on, real time otherwise. One function so no call site has to care.
export async function virtualNow(env: Env): Promise<number> {
  const demo = await demoState(env)
  return demo.clock ?? Date.now()
}

export async function inDemo(env: Env, person: Person): Promise<boolean> {
  const demo = await demoState(env)
  if (!demo.on) return false
  return person.demo === 1 || person.is_admin === 1 || person.user_id === env.OWNER_ID
}

// The clock one person lives on. Only people in the demo follow the demo
// clock: a rehearsal set to boxing day must not close withdrawals, or cost
// someone their notes on opt-in, for everybody else.
export async function nowFor(env: Env, person: Person | null): Promise<number> {
  if (person && (await inDemo(env, person))) return virtualNow(env)
  return Date.now()
}

// Everything demo does is visible in the public demo channel.
export async function demoLog(env: Env, text: string): Promise<void> {
  if (!env.DEMO_CHANNEL_ID) return
  await postMessage(env, { channel: env.DEMO_CHANNEL_ID, text }).catch((err) =>
    console.error('demo log failed', String(err))
  )
}

// The master switch. On: the clock is (re)anchored and ready. Off: every
// invite is cleared, so demo stops for everyone at once.
export async function setDemoMode(env: Env, actor: string, on: boolean): Promise<void> {
  if (on) {
    const s = await allSettings(env.DB)
    const parsed = Date.parse(s.demo_now ?? '')
    const base = Number.isNaN(parsed) ? new Date().toISOString() : new Date(parsed).toISOString()
    await setSettings(env.DB, {
      demo_on: '1',
      demo_now: base,
      demo_set_at: new Date().toISOString(),
    })
    await writeAudit(env.DB, actor, 'demo.on')
    await demoLog(env, M.demoLogOn)
  } else {
    const cleared = await clearAllDemo(env.DB)
    await setSettings(env.DB, { demo_on: '0', demo_set_at: '' })
    await writeAudit(env.DB, actor, 'demo.off', undefined, `${cleared} invite(s) cleared`)
    await demoLog(env, M.demoLogOff)
  }
}

export async function inviteToDemo(env: Env, actor: string, userId: string): Promise<void> {
  // Someone who has never opened the app has no row for the invite to land on.
  await ensurePerson(env.DB, userId)
  await setDemoMember(env.DB, userId, true, actor)
  await writeAudit(env.DB, actor, 'demo.invite', userId)
  await demoLog(env, fmt(M.demoLogInvite, { user: userId }))
}

export async function removeFromDemo(env: Env, actor: string, userId: string): Promise<void> {
  await setDemoMember(env.DB, userId, false)
  await writeAudit(env.DB, actor, 'demo.remove', userId)
  await demoLog(env, fmt(M.demoLogRemove, { user: userId }))
}

// Jump the demo clock forward (or set it) without touching real time.
export async function moveDemoClock(env: Env, actor: string, iso: string): Promise<void> {
  const at = Date.parse(iso)
  if (Number.isNaN(at)) throw new Error('bad demo clock value')
  await setSettings(env.DB, {
    demo_now: new Date(at).toISOString(),
    demo_set_at: new Date().toISOString(),
  })
  await writeAudit(env.DB, actor, 'demo.clock', undefined, fmtUtc(at))
  await demoLog(env, fmt(M.demoLogJump, { when: fmtUtc(at) }))
}
