// "phantom review": a note whose body contains this exact text is a rehearsal.
// Nothing is queued and nothing is delivered. Instead the sender gets a DM
// walking through the whole flow with their own note as the example: the
// review card, the feed line, and the christmas-morning delivery.

import type { Env } from './config'
import { context, divider, section, type Block } from './blocks'
import { M, fmt } from './messages'
import { quotedSections } from './render'
import { userDisplayMrkdwn } from './users'

export const PHANTOM_TEXT = 'phantom review'

export function isPhantomReview(body: string): boolean {
  return body.toLowerCase().includes(PHANTOM_TEXT)
}

// The DM. Pure: the caller does the sending.
export function phantomExplainer(opts: {
  senderId: string
  recipientName: string
  body: string
  anonymous: boolean
  helpChannel: string
}): { text: string; blocks: Block[] } {
  const who = opts.anonymous ? M.deliveryFromAnon : fmt(M.deliveryFrom, { sender: opts.senderId })

  const blocks: Block[] = [
    section(M.phantomIntro),
    divider(),
    section(M.phantomStepReview),
    section(
      opts.anonymous
        ? fmt(M.reviewRequestAnon, {
            sender: opts.senderId,
            recipient: opts.recipientName,
          })
        : fmt(M.reviewRequest, { sender: opts.senderId, recipient: opts.recipientName })
    ),
    ...quotedSections(opts.body),
    context(M.phantomButtons),
    divider(),
    section(fmt(M.phantomStepFeed, { help_channel: opts.helpChannel })),
    section(fmt(M.feedSent, { sender: opts.senderId })),
    divider(),
    section(M.phantomStepDelivery),
    section(opts.body.length > 0 ? M.deliveryOne : M.deliveryFallbackOne),
    ...quotedSections(opts.body),
    context(who),
    context(M.phantomThanks),
    context(M.deliveryClosing),
    context(M.creditLine),
    divider(),
    section(M.phantomOutro),
  ]

  return { text: M.phantomIntro, blocks }
}

export async function sendPhantomExplainer(
  env: Env,
  senderId: string,
  recipientId: string,
  body: string,
  anonymous: boolean
): Promise<void> {
  const { openDm, postMessage } = await import('./slack')
  const dm = await openDm(env, senderId)
  const recipientName = await userDisplayMrkdwn(env, recipientId)
  const message = phantomExplainer({
    senderId,
    recipientName,
    body,
    anonymous,
    helpChannel: env.HELP_CHANNEL_ID,
  })
  await postMessage(env, { channel: dm, text: message.text, blocks: message.blocks })
}
