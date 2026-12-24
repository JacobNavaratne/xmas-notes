// Orchard job entrypoint: runs the same every-minute cron pipeline the
// Worker's scheduled handler runs. Orchard invokes this with the deployment's
// image and environment; create the job with scheduleCron "* * * * *".

import { runCron } from '../src/cron'
import { createOrchardRuntime } from './env'

async function main(): Promise<void> {
  // The server applies the schema on boot. Running it every minute would take
  // exclusive locks on notes while people are using it.
  const runtime = await createOrchardRuntime({ applySchema: false })
  try {
    await runCron(runtime.env)
    console.log('orchard cron ok', new Date().toISOString())
  } finally {
    await runtime.close().catch(() => {})
  }
}

main().catch((err) => {
  console.error('orchard cron failed', String(err))
  process.exit(1)
})
