// Slack posts two different body shapes at the same two routes. The Events API
// sends JSON; interactivity sends application/x-www-form-urlencoded with the
// whole payload in a single `payload` field. Parsing the raw body as JSON
// makes every button fail with a 400 while DMs keep working, so the shape is
// chosen from the content type, never guessed.

export function parseSlackBody(raw: string, contentType: string | null): unknown {
  if ((contentType ?? '').includes('application/x-www-form-urlencoded')) {
    const payload = new URLSearchParams(raw).get('payload')
    if (payload === null) throw new Error('missing payload field')
    return JSON.parse(payload)
  }
  return JSON.parse(raw)
}
