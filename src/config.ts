export interface Env {
  DB: D1Database
  SLACK_BOT_TOKEN: string
  SLACK_SIGNING_SECRET: string
  OWNER_ID: string
  REVIEW_CHANNEL_ID: string
  HELP_CHANNEL_ID: string
}

export function nowIso(): string {
  return new Date().toISOString()
}
