// Slack's rich text (what the WYSIWYG composer emits) back to the markdown
// the rest of the app stores and delivers. One direction only: notes are
// written in the rich composer, then live as markdown from there on.

interface Node {
  type?: string
  text?: string
  url?: string
  name?: string
  user_id?: string
  usergroup_id?: string
  channel_id?: string
  range?: string
  // Text nodes carry an object of booleans; list nodes carry 'bullet'/'ordered'.
  style?: Record<string, boolean> | string
  elements?: Node[]
}

function leaf(node: Node): string {
  const inner = (node.elements ?? []).map(render).join('')
  const text = node.text ?? inner
  switch (node.type) {
    case 'text': {
      const s = (node.style ?? {}) as Record<string, boolean>
      let out = text
      if (s.bold) out = `*${out}*`
      if (s.italic) out = `_${out}_`
      if (s.strike) out = `~${out}~`
      if (s.code) out = `\`${out}\``
      return out
    }
    case 'link': {
      const label = text || node.url || ''
      return node.url ? `<${node.url}|${label}>` : label
    }
    case 'emoji':
      return node.name ? `:${node.name}:` : text
    case 'user':
      return node.user_id ? `<@${node.user_id}>` : text
    case 'channel':
      return node.channel_id ? `<#${node.channel_id}>` : text
    case 'broadcast':
      return node.range ? `<!${node.range}>` : text
    case 'usergroup':
      return node.usergroup_id ? `<!subteam^${node.usergroup_id}>` : text
    default:
      // Unknown leaf (citation, tag, colour...): keep its readable text.
      return text
  }
}

function render(node: Node): string {
  switch (node.type) {
    case 'rich_text_section':
      return (node.elements ?? []).map(render).join('')
    case 'rich_text_preformatted':
      return `\`\`\`${(node.elements ?? []).map(render).join('')}\`\`\``
    case 'rich_text_quote':
      return (node.elements ?? [])
        .map(render)
        .join('')
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
    case 'rich_text_list': {
      const items = (node.elements ?? []).map(render)
      const ordered = node.style === 'ordered'
      return items
        .map((item, i) => (ordered ? `${i + 1}. ${item}` : `• ${item}`))
        .join('\n')
    }
    default:
      return leaf(node)
  }
}

// The value Slack hands back for a rich_text_input, or a plain string if the
// field ever falls back to a plain input. Always returns text.
export function richTextToMarkdown(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  const root = value as Node
  if (root.type === 'rich_text' || root.elements) {
    return (root.elements ?? []).map(render).join('\n')
  }
  return render(root)
}
