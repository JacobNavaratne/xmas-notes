// Hand-built Block Kit JSON. Limits live here as named constants so the
// tests can assert against them.

export type Block = Record<string, any>

export const SECTION_MAX = 3000
export const MESSAGE_BLOCKS_MAX = 50
export const MODAL_BLOCKS_MAX = 100
export const MODAL_TITLE_MAX = 24

export function section(text: string): Block {
  return { type: 'section', text: { type: 'mrkdwn', text } }
}

export function plainSection(text: string): Block {
  return { type: 'section', text: { type: 'plain_text', text } }
}

export function context(...texts: string[]): Block {
  return {
    type: 'context',
    elements: texts.map((t) => ({ type: 'mrkdwn', text: t })),
  }
}

export function divider(): Block {
  return { type: 'divider' }
}

export function header(text: string): Block {
  return { type: 'header', text: { type: 'plain_text', text, emoji: true } }
}

export function button(opts: {
  action_id: string
  text: string
  style?: 'primary' | 'danger'
  value?: string
  url?: string
}): Block {
  const el: Block = {
    type: 'button',
    text: { type: 'plain_text', text: opts.text, emoji: true },
    action_id: opts.action_id,
  }
  if (opts.style) el.style = opts.style
  if (opts.value !== undefined) el.value = opts.value
  if (opts.url) el.url = opts.url
  return el
}

export function actions(...elements: Block[]): Block {
  return { type: 'actions', elements }
}

export function input(opts: {
  block_id: string
  label: string
  element: Block
  hint?: string
  optional?: boolean
}): Block {
  const el: Block = {
    type: 'input',
    block_id: opts.block_id,
    label: { type: 'plain_text', text: opts.label, emoji: true },
    element: opts.element,
  }
  if (opts.hint) el.hint = { type: 'plain_text', text: opts.hint, emoji: true }
  if (opts.optional) el.optional = true
  return el
}

export function plainTextInput(opts: {
  action_id: string
  placeholder?: string
  initial_value?: string
  multiline?: boolean
  max_length?: number
}): Block {
  const el: Block = {
    type: 'plain_text_input',
    action_id: opts.action_id,
  }
  if (opts.placeholder) el.placeholder = { type: 'plain_text', text: opts.placeholder, emoji: true }
  if (opts.initial_value !== undefined) el.initial_value = opts.initial_value
  if (opts.multiline) el.multiline = true
  if (opts.max_length) el.max_length = opts.max_length
  return el
}

// The WYSIWYG composer: bold/italic/link toolbar, exactly Slack's own writing
// experience. Its submitted value is a rich text object, not a string, so the
// caller runs it through richTextToMarkdown.
export function richTextInput(opts: {
  action_id: string
  placeholder?: string
  min_lines?: number
  max_lines?: number
}): Block {
  const el: Block = {
    type: 'rich_text_input',
    action_id: opts.action_id,
  }
  if (opts.placeholder) el.placeholder = { type: 'plain_text', text: opts.placeholder, emoji: true }
  if (opts.min_lines) el.min_lines = opts.min_lines
  if (opts.max_lines) el.max_lines = opts.max_lines
  return el
}

export function usersSelect(opts: {
  action_id: string
  placeholder?: string
  initial_user?: string
}): Block {
  const el: Block = { type: 'users_select', action_id: opts.action_id }
  if (opts.placeholder) el.placeholder = { type: 'plain_text', text: opts.placeholder, emoji: true }
  if (opts.initial_user) el.initial_user = opts.initial_user
  return el
}

// Pick several people at once (the sender allow-list).
export function usersMultiSelect(opts: {
  action_id: string
  placeholder?: string
  initial_users?: string[]
}): Block {
  const el: Block = { type: 'multi_users_select', action_id: opts.action_id }
  if (opts.placeholder) el.placeholder = { type: 'plain_text', text: opts.placeholder, emoji: true }
  if (opts.initial_users && opts.initial_users.length > 0) el.initial_users = opts.initial_users
  return el
}

export function radio(opts: {
  action_id: string
  options: { text: string; value: string }[]
  initial?: string
}): Block {
  return {
    type: 'radio_buttons',
    action_id: opts.action_id,
    options: opts.options.map((o) => ({
      text: { type: 'plain_text', text: o.text, emoji: true },
      value: o.value,
    })),
    ...(opts.initial ? { initial_option: { value: opts.initial } } : {}),
  }
}

export function modal(opts: {
  callback_id: string
  title: string
  blocks: Block[]
  submit?: string
  close?: string
  private_metadata?: string
}): Block {
  const view: Block = {
    type: 'modal',
    callback_id: opts.callback_id,
    title: { type: 'plain_text', text: opts.title, emoji: true },
    blocks: opts.blocks,
  }
  if (opts.submit) view.submit = { type: 'plain_text', text: opts.submit, emoji: true }
  if (opts.close) view.close = { type: 'plain_text', text: opts.close, emoji: true }
  if (opts.private_metadata !== undefined) view.private_metadata = opts.private_metadata
  return view
}
