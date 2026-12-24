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
  fetch(base + '/api/score', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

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
test('API keeps the selfie match, collage and AI-mark fields, and enforces them', async () => {
  const r = await post({
    items: [
      { id: 0, metrics: { ...metrics, identity: { distance: 0.9, faces: 1 } } },
      { id: 1, metrics: { ...metrics, panels: 2 } },
      { id: 2, metrics: { ...metrics, aiMark: 'trainedAlgorithmicMedia' } },
    ],
  })
  const { results } = await r.json()
  assert.deepEqual(
    results.map((x) => x.role),
    ['skip', 'skip', 'skip'],
  )
  const c = clean({
    id: 0,
    metrics: { ...metrics, identity: { distance: 'x', faces: 1.5, evil: 1 } },
  })
  assert.deepEqual(c.metrics.identity, {
    distance: null,
    faces: 0,
    unreadable: false,
  })
})

test('API rejects missing, out-of-range and non-integer metrics instead of scoring NaN', async () => {
  const { pitch, ...noPitch } = metrics
  for (const m of [
    noPitch,
    { ...metrics, width: -5, height: -5 },
    { ...metrics, size: 1e308 },
    { ...metrics, count: 1.5 },
  ])
    assert.equal((await post({ items: [{ id: 0, metrics: m }] })).status, 400)
  // a photo with no face legitimately has no pose or expression numbers
  const noFace = {
    width: 800,
    height: 1000,
    count: 0,
    size: 0,
    offset: 0,
    cx: 0.5,
    cy: 0.5,
    eyeY: 0.5,
    hasLm: false,
    range: 90,
    hi: 200,
    clipped: 0,
    balance: 0,
    detail: 0,
    busy: 0,
    confidence: 0.3,
  }
  const r = await post({ items: [{ id: 0, metrics: noFace }] })
  assert.equal(r.status, 200)
  assert.ok(Number.isFinite((await r.json()).results[0].score))
})
test('API ids: missing ids fall back to position, duplicates are refused', async () => {
  const two = await post({ items: [{ metrics }, { metrics }] })
  assert.deepEqual(
    (await two.json()).results.map((x) => x.id),
    [0, 1],
  )
  const dup = await post({
    items: [
      { id: 4, metrics },
      { id: 4, metrics },
    ],
  })
  assert.equal(dup.status, 400)
})
test('API only accepts JSON, sends Allow on 405 and nosniff everywhere', async () => {
  const plain = await fetch(base + '/api/score', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ items: [{ id: 0, metrics }] }),
  })
  assert.equal(plain.status, 415)
  const get = await fetch(base + '/api/score')
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  assert.equal(get.headers.get('x-content-type-options'), 'nosniff')
})
test('hostile request targets get a 400 and the server keeps answering', async () => {
  const { default: net } = await import('node:net')
  const port = server.address().port
  await new Promise((done) => {
    const s = net.connect(port, '127.0.0.1', () =>
      s.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'),
    )
    let head = ''
    s.on('data', (d) => (head += d))
    s.on('close', () => {
      assert.match(head, /^HTTP\/1\.1 400/)
      done()
    })
  })
  assert.equal((await fetch(base + '/api/health')).status, 200)
})
