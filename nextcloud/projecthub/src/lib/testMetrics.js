// Test-only helper for scripts/perf/nc-metrics.mjs. A `*.metrics.test.js` scenario calls
// recordMetric('home.mount', n) after counting what it measures (requests, mounts, ...).
// Outside a metrics run (NC_METRICS_FILE unset) it does nothing, so the same test file still
// asserts its own budget in the normal `npm test` run. Never import this from app code.
import fs from 'node:fs'

export function recordMetric(name, value) {
  if (!/^[\w.-]+$/.test(name) || !Number.isInteger(value) || value < 0) {
    throw new Error(`recordMetric: bad metric ${name}=${value}`)
  }
  const file = process.env.NC_METRICS_FILE
  if (!file) return
  fs.appendFileSync(file, `${JSON.stringify({ name, value })}\n`)
}
