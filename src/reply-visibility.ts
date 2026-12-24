// What the sender of an anonymous reply is allowed to know about its
// recipient. A reply goes back to the author of the anonymous note, and that
// author is anonymous to the replier. Naming them in a sender-facing DM, home
// row, modal, feed line or validation error would undo the original note's
// anonymity, so every sender-facing place asks this helper instead.

import { M } from './messages'
import type { Note } from './notes'

export function recipientLabelForSender(
  note: Pick<Note, 'reply_to'> | null | undefined,
  recipientName: string
): string {
  return note?.reply_to ? M.replyRecipientLabel : recipientName
}
