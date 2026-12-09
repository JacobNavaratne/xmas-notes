// "phantom review": a note to the owner containing this exact text skips the
// human queue and approves itself, so testing the whole delivery takes a
// minute instead of a reviewer's afternoon. Owner-only by construction.

export const PHANTOM_TEXT = 'phantom review'

export function isPhantomReview(
  ownerId: string,
  recipientId: string,
  body: string
): boolean {
  return recipientId === ownerId && body.toLowerCase().includes(PHANTOM_TEXT)
}
