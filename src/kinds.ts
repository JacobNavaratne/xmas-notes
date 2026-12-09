// Demo-only note kinds. Outside demo the picker is not shown and the column
// stays null, so nothing about the real event changes.

export const KINDS = ['merry', 'thanks', 'cheer'] as const
export type Kind = (typeof KINDS)[number]

export const KIND_EMOJI: Record<Kind, string> = {
  merry: '🎄',
  thanks: '💌',
  cheer: '⭐',
}

export function kindEmoji(kind: string | null | undefined): string {
  if (!kind) return ''
  return (KIND_EMOJI as Record<string, string>)[kind] ?? ''
}
