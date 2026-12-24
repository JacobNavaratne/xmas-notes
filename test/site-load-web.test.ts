import { afterEach, describe, expect, test } from 'bun:test'
import { inflateSync } from 'node:zlib'
import { PDFDocument, PDFName, PDFArray, PDFRawStream } from 'pdf-lib'
import { CARD_OPTION_DEFAULTS, RenderBusyError, clearCardPdfCache, renderCardPdf } from '../orchard/card-pdf'
import { clearNameCache, lookupNames } from '../orchard/names'
import { clearCardHitThrottle, clearStatsCache, handleSiteRequest, orchardStats } from '../orchard/site'
import { clearUserCache } from '../src/users'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  clearCardPdfCache()
  clearCardHitThrottle()
  clearNameCache()
  clearStatsCache()
  clearUserCache()
})

const emptyStmt = (row: unknown = null) => {
  const stmt: any = {
    bind: () => stmt,
    first: async () => row,
    all: async () => ({ results: [] }),
    run: async () => ({ meta: { changes: 1 } }),
  }
  return stmt
}

function contentLength(doc: PDFDocument, page: number): number {
  const contents = doc.getPage(page).node.lookup(PDFName.of('Contents'))
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents]
  let n = 0
  for (const ref of refs) {
    const stream = doc.context.lookup(ref as any) as PDFRawStream
    n += inflateSync(Buffer.from(stream.contents)).toString('latin1').match(/ Tj/g)?.length ?? 0
  }
  return n
}

const options = { ...CARD_OPTION_DEFAULTS, resolution: 150 as const }
const card = (toName: string) => ({
  toName,
  notes: [{ sender: 'Alex', body: 'Merry Christmas!', anonymous: false }],
  options,
})

describe('card rendering under load', () => {
  test('text that cannot fit is truncated, not left blank', async () => {
    const body = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n')
    const bytes = await renderCardPdf({
      toName: 'Sam',
      notes: [{ sender: 'Alex', body, anonymous: false }],
      options,
    })
    // Far more text operations than the lone credit line.
    expect(contentLength(await PDFDocument.load(bytes), 1)).toBeGreaterThan(20)
  })

  test('shares in-flight renders, caches results and re-renders changed content', async () => {
    const [a, b] = await Promise.all([renderCardPdf(card('Sam')), renderCardPdf(card('Sam'))])
    expect(a).toBe(b)
    expect(await renderCardPdf(card('Sam'))).toBe(a)
    expect(await renderCardPdf(card('Kit'))).not.toBe(a)
  })

  test('refuses new work once the queue is full', async () => {
    const jobs = Array.from({ length: 16 }, (_, i) => renderCardPdf(card(`p${i}`)))
    await expect(renderCardPdf(card('one too many'))).rejects.toBeInstanceOf(RenderBusyError)
    // Joining a queued render is still fine.
    jobs.push(renderCardPdf(card('p3')))
    await Promise.all(jobs)
  }, 30_000)

  test('reloading a card posts one review-channel notice', async () => {
    let posts = 0
    globalThis.fetch = (async (input: any) => {
      if (String(input).includes('chat.postMessage')) posts++
      return new Response(JSON.stringify({ ok: true, ts: '1.1' }))
    }) as any
    const env: any = {
      SLACK_BOT_TOKEN: 'x',
      REVIEW_CHANNEL_ID: 'C_REV',
      DB: {
        prepare: () =>
          emptyStmt({ user_id: 'U0AEYDUCLKF', generation: '1', to_name: 'Sam', options_json: '{}', notes_json: '[]' }),
      },
    }
    const url = `https://xmas.dino.icu/card/${'b'.repeat(32)}`
    for (let i = 0; i < 4; i++) {
      const res = await handleSiteRequest(new Request(url), { env } as any)
      expect(res?.status).toBe(200)
    }
    await new Promise((r) => setTimeout(r, 100))
    expect(posts).toBe(1)
  })
})

describe('names, stats and cookies', () => {
  test('unknown ids are looked up once, a few at a time, and stored', async () => {
    let running = 0
    let peak = 0
    let calls = 0
    globalThis.fetch = (async (input: any) => {
      calls++
      peak = Math.max(peak, ++running)
      await new Promise((r) => setTimeout(r, 5))
      running--
      const id = new URL(String(input)).searchParams.get('user')
      return new Response(JSON.stringify({ ok: true, user: { id, profile: { display_name: `n-${id}` } } }))
    }) as any
    const stored: unknown[] = []
    const env: any = {
      SLACK_BOT_TOKEN: 'x',
      DB: {
        prepare: (sql: string) => {
          const stmt = emptyStmt()
          stmt.bind = (...args: unknown[]) => {
            if (sql.startsWith('INSERT INTO user_names')) stored.push(args[0])
            return stmt
          }
          return stmt
        },
      },
    }
    const ids = Array.from({ length: 12 }, (_, i) => `U0000000${10 + i}`)
    const names = await lookupNames(env, [...ids, ...ids, 'not-an-id', 'WILLIAMSON'])
    expect(names.size).toBe(12)
    expect(names.get(ids[0]!)?.display).toBe(`n-${ids[0]}`)
    await lookupNames(env, ids)
    expect(calls).toBe(12)
    expect(peak).toBeLessThanOrEqual(4)
    expect(stored.length).toBe(12)
  })

  test('a burst of lookups stops at the per-minute allowance', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls++
      return new Response(JSON.stringify({ ok: true, user: { id: 'x', name: 'x' } }))
    }) as any
    const env: any = { SLACK_BOT_TOKEN: 'x', DB: { prepare: () => emptyStmt() } }
    const ids = Array.from({ length: 200 }, (_, i) => `U0000${1000 + i}`)
    await lookupNames(env, ids, { budgetMs: 200 })
    expect(calls).toBeLessThanOrEqual(31)
  })

  test('a malformed cookie does not fail the request', async () => {
    const env: any = { DB: { prepare: () => emptyStmt() } }
    const res = await handleSiteRequest(
      new Request('https://xmas.dino.icu/login', { headers: { cookie: 'junk=%E0%A4%A' } }),
      { env } as any
    )
    expect(res?.status).toBe(200)
  })

  test('orchard stats are shared for a few seconds', () => {
    const env: any = { DB: { prepare: () => emptyStmt() } }
    expect(orchardStats(env)).toBe(orchardStats(env))
  })
})
