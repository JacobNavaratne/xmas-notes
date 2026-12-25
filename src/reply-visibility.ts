// What the sender of an anonymous reply is allowed to know about its
// recipient. A reply goes back to the author of the anonymous note, and that
// author is anonymous to the replier. Naming them in a sender-facing DM, home
// row, modal, feed line or validation error would undo the original note's
// anonymity, so every sender-facing place asks this helper instead.
// An OPEN reply — one the replier chose to sign with their name — is only
// possible on a note whose sender the replier already saw, so its recipient
// can be named there like on any ordinary note.

import { M } from './messages'
import type { Note } from './notes'

export function recipientLabelForSender(
  note: (Pick<Note, 'reply_to'> & Partial<Pick<Note, 'anonymous'>>) | null | undefined,
  recipientName: string
): string {
  if (!note?.reply_to || note.anonymous !== 1) return recipientName
  return M.replyRecipientLabel
}
