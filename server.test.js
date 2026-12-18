import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, clean } from './server.mjs'
import { evaluate } from './score.js'

const metrics = {
  count: 1,
  bgPeople: 0,
  hasLm: true,
  width: 1200,
  height: 1500,
  size: 0.4,
  shot: 'portrait',
  cx: 0.5,
  cy: 0.42,
  eyeY: 0.4,
  offset: 0.02,
  cut: false,
  yaw: 3,
  pitch: 4,
  roll: 3,
  smile: 0.6,
  blink: 0.1,
  frown: 0,
  jaw: 0,
  gazeH: 0.05,
  gazeV: 0,
  eyeRatio: 0.6,
  hi: 175,
  range: 110,
  clipped: 0,
  balance: 0.08,
  detail: 7,
  cheekDetail: 5,
  busy: 0.03,
  bgShare: 0.3,
  confidence: 1,
  exif: { make: 'Apple', model: 'iPhone', year: 2026, ageYears: 0.2 },
}
const server = createServer()
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = 'http://127.0.0.1:' + server.address().port
after(() => server.close())
const post = (body) =>
  fetch(base + '/api/score', { method: 'POST', body: JSON.stringify(body) })

test('API returns the same verdict as local scoring (one policy, one file)', async () => {
  const r = await post({ items: [{ id: 0, metrics, flags: {} }] })
  assert.equal(r.status, 200)
  const { results } = await r.json()
  assert.equal(results[0].score, evaluate(metrics, {}).score)
  assert.equal(results[0].role, 'main')
})
test('API enforces manual flags and ignores unknown or forged fields', async () => {
  const r = await post({
    items: [
      {
        id: 0,
        flags: { unsafe: true },
        metrics: { ...metrics, score: 10, role: 'main' },
      },
    ],
  })
  const { results } = await r.json()
  assert.equal(results[0].role, 'skip')
})
test('API rejects bad input and photo-sized bodies', async () => {
  assert.equal((await post({ items: [] })).status, 400)
  assert.equal(
    (await post({ items: [{ id: 0, metrics: { ...metrics, size: 'big' } }] }))
      .status,
    400,
  )
  const big = await post({
    items: [{ id: 0, metrics, pad: 'x'.repeat(300000) }],
  })
  assert.equal(big.status, 413)
})
test('clean() keeps only allow-listed numeric fields', () => {
  const c = clean({
    id: 1,
    metrics: { ...metrics, evil: 1, __proto__: { x: 1 } },
  })
  assert.equal(c.metrics.evil, undefined)
})
