// :shortcode: -> real emoji.
//
// Slack renders shortcodes in messages, but NOT in plain_text (modal titles,
// button labels, input labels), where :christmas_tree: would show up as
// literal text. So every copy string is run through this before it ships.
//
// Unknown codes are left exactly as they are: they still render natively
// inside messages, and in plain text a visible :code: beats a silent gap.

const EMOJI: Record<string, string> = {
  // christmas
  christmas_tree: '🎄',
  tree: '🎄',
  santa: '🎅',
  snowman: '⛄',
  snowflake: '❄️',
  wrapped_gift: '🎁',
  gift: '🎁',
  ribbon: '🎀',
  bell: '🔔',
  candle: '🕯️',
  cookie: '🍪',
  hot_beverage: '☕',
  coffee: '☕',
  deer: '🦌',
  sled: '🛷',
  ice_skate: '⛸️',
  star: '⭐',
  star2: '✨',
  sparkles: '✨',
  fireworks: '🎆',
  balloon: '🎈',
  confetti_ball: '🎊',
  party_popper: '🎉',
  tada: '🎉',

  // faces and reactions
  heart: '❤️',
  hearts: '💕',
  heart_eyes: '😍',
  smile: '🙂',
  smiley: '😄',
  grinning: '😀',
  grin: '😁',
  joy: '😂',
  sweat_smile: '😅',
  wink: '😉',
  kissing_heart: '😘',
  thinking: '🤔',
  thinking_face: '🤔',
  mindblown: '🤯',
  star_struck: '🤩',
  sunglasses: '😎',
  nerd: '🤓',
  shrug: '🤷',
  neutral_face: '😑',
  expressionless: '😑',
  unamused: '😒',
  pensive: '😔',
  confused: '😕',
  cry: '😢',
  sob: '😭',
  angry: '😠',
  rage: '😡',
  sleeping: '😴',
  sweat: '😰',
  cold_sweat: '🥶',

  // gestures and marks
  thumbsup: '👍',
  '+1': '👍',
  thumbsdown: '👎',
  '-1': '👎',
  wave: '👋',
  pray: '🙏',
  clap: '👏',
  ok_hand: '👌',
  muscle: '💪',
  eyes: '👀',
  white_check_mark: '✅',
  check: '✅',
  x: '❌',
  warning: '⚠️',
  information_source: 'ℹ️',
  question: '❓',
  exclamation: '❗',
  bangbang: '‼️',
  heart_hands: '🫶',
  fire: '🔥',
  boom: '💥',
  dizzy: '💫',
  zap: '⚡',
  '100': '💯',

  // time, mail, objects
  hourglass: '⌛',
  hourglass_flowing_sand: '⏳',
  alarm_clock: '⏰',
  clock12: '🕛',
  calendar: '📅',
  memo: '📝',
  pencil2: '✏️',
  envelope: '✉️',
  email: '📧',
  lock: '🔒',
  unlock: '🔓',
  key: '🔑',
  no_bell: '🔕',
  musical_note: '🎵',
  notes: '🎶',
  drum: '🥁',
  guitar: '🎸',
  trumpet: '🎺',
  jack_o_lantern: '🎃',
  four_leaf_clover: '🍀',
  rose: '🌹',
  evergreen_tree: '🌲',
  deciduous_tree: '🌳',
  seedling: '🌱',
  arrow_right: '➡️',
  arrow_down: '⬇️',
  recycle: '♻️',
  peace_symbol: '☮️',
}

// Suffix a tone (e.g. :santa_tone2:) falls back to the base emoji.
const TONE_SUFFIX = /_(?:tone[1-6]|medium_light_skin_tone|medium_skin_tone|medium_dark_skin_tone)$/

export function emojify(text: string): string {
  return text.replace(/:([a-z0-9_+-]+):/g, (whole, name: string) => {
    const hit = EMOJI[name] ?? EMOJI[name.replace(TONE_SUFFIX, '')]
    return hit ?? whole
  })
}
