// One-shot backfill: rewrite pre-naming "someone said thank you" DMs in place
// so every sender sees who thanked them. Dry run unless --apply is passed.

import { backfillThanksDms } from '../src/backfill'
import { createOrchardRuntime } from './env'

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const senderArg = process.argv.find((a) => a.startsWith('--sender='))
  const senderId = senderArg ? senderArg.slice('--sender='.length) : undefined
  const runtime = await createOrchardRuntime({ applySchema: false })
  try {
    const stats = await backfillThanksDms(runtime.env, { apply, senderId })
    console.log('backfill thanks', JSON.stringify({ apply, senderId: senderId ?? null, ...stats }))
    if (stats.skipped.length > 0) {
      console.log('skipped', JSON.stringify(stats.skipped))
    }
  } finally {
    await runtime.close().catch(() => {})
  }
}

main().catch((err) => {
  console.error('backfill thanks failed', String(err))
  process.exit(1)
})
