// The two escaping rules, kept in one place so nothing invents its own.
//
// Names (and anything else quoted from a user) escape &, < and > wholesale.
// Note bodies keep formatting, so they escape & always, and escape < only when
// it is followed by !, @ or #. That kills <@U...> and <!channel> injections
// while leaving links, bold and code alone.

export function escapeNames(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escapeBody(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/<(?=[!@#])/g, '&lt;')
}

// The recipient-facing rule, used where a note should look like a normal
// Slack message: entities the sender actually typed stay live (<@user>,
// <#channel>, <!subteam^ID|label>, broadcasts, links), while a < that starts
// [!@#] but never closes — not an entity, just stray markup — is escaped so
// nothing half-formed can render. A live mention inside a DM can only notify
// the DM's participants, which is exactly what a normal DM does.
export function escapeBodyLive(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/<(?=[!@#])(?![!@#][^<>]*>)/g, '&lt;')
}

// Truncate a raw body before escaping so we never cut an entity in half.
export function snippet(text: string, max: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= max) return trimmed
  return `${trimmed.slice(0, max - 1).trimEnd()}…`
}
