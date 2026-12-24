// "say thanks" on a delivered note: a thank-you to the sender, naming the
// person who tapped it - a sender with several recipients otherwise cannot
// tell which one replied. Only this DM names the thanker; the note itself
// never names its sender.

import type { Env } from './config'
import { M, fmt } from './messages'
import { claimThanks, getNote } from './notes'
import { getPerson } from './people'
import { openDm, postMessage } from './slack'
import { userDisplayMrkdwn } from './users'

export async function runThanks(env: Env, actorId: string, value: string): Promise<void> {
  const ids = value
    .split(',')
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n))
  if (ids.length === 0) return

  const senders = new Set<string>()
  for (const id of ids) {
    const note = await getNote(env.DB, id)
    // Only the person the notes were delivered to can thank anyone.
    if (!note || note.recipient_id !== actorId) continue
    // One thank-you per note, ever: a repeated tap changes nothing.
    if (!(await claimThanks(env.DB, id))) continue
    senders.add(note.sender_id)
  }

  for (const sender of senders) {
    try {
      // Opted out means no DMs from the bot, thank-yous included.
      const senderPerson = await getPerson(env.DB, sender)
      if (senderPerson?.opted_out) continue
      const dm = await openDm(env, sender)
      // The sender sent to several people, so "someone" is useless: name the
      // person who tapped the button. Only this DM changes - the note itself
      // never names its sender.
      await postMessage(env, {
        channel: dm,
        text: fmt(M.thanksReceived, { who: await userDisplayMrkdwn(env, actorId) }),
      })
    } catch (err) {
      console.error('thanks dm failed', String(err))
    }
  }
}
