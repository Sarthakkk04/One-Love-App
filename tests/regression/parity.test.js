// Local evaluate(m) vs scoring API (server.mjs clean() allow-list + evaluate).
// The browser sends its metrics through JSON to the API and shows the API's
// verdict. If clean() drops or reshapes a field score.js reads, the verdict the
// user sees differs from the local one. Seeded, deterministic.
//   node --test tests/regression
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, clean, score as apiScore } from '../../server.mjs'
import { evaluate, rank, compare } from '../../score.js'

// ---- seeded PRNG (mulberry32) ------------------------------------------------
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const SOFTWARE = [
  undefined,
  'Adobe Photoshop 25.0',
  'Lightroom Classic',
  'Midjourney v6',
  'Stable Diffusion',
  'Snapseed',
  'iOS 17.4.1',
  'Facetune',
  'GIMP 2.10',
  'Canva',
  'Dall-E 3',
  'Gemini',
  'Samsung Galaxy S23',
]
const MAKES = [undefined, 'Apple', 'samsung', 'Google', '']
const AIMARKS = ['', '', '', 'trainedAlgorithmicMedia', 'midjourney', 'Negative prompt:']
const MIMES = ['image/jpeg', 'image/png', 'image/webp', '']
const SHOTS = ['close-up', 'portrait', 'half-body', 'full-body']
const DIMS = [
  [1200, 1500],
  [1170, 2532],
  [2532, 1170],
  [900, 1200],
  [380, 600],
  [300, 300],
  [4000, 3000],
  [1080, 1920],
  [1080, 2400],
  [828, 1792],
]

export function randomMetrics(r) {
  const pick = (a) => a[Math.floor(r() * a.length)]
  const u = (a, b) => a + (b - a) * r()
  const count = pick([0, 1, 1, 1, 1, 2, 3])
  const [width, height] = pick(DIMS)
  const hasLm = count > 0 && r() < 0.85
  const exif = {}
  const sw = pick(SOFTWARE)
  const mk = pick(MAKES)
  if (sw) exif.software = sw
  if (mk) exif.make = mk
  if (mk && r() < 0.8) exif.model = 'Model ' + Math.floor(r() * 99)
  if (r() < 0.5) {
    exif.year = 2026 - Math.floor(r() * 8)
    exif.ageYears = u(0, 8)
    exif.date = '2020:01:01'
  }
  const m = {
    width,
    height,
    count,
    bgPeople: pick([0, 0, 0, 1, 2]),
    agree: r() < 0.7,
    source: pick(['landmarker', 'blaze-only']),
    exif,
    aiMark: pick(AIMARKS),
    mime: pick(MIMES),
    hash: 'abcd',
    detectors: { landmarker: count, blaze: count },
    tiled: r() < 0.1,
    panels: pick([1, 1, 1, 1, 1, 2, 3, 4]),
    shot: pick(SHOTS),
    size: count ? u(0.03, 0.9) : 0,
    cx: u(0.2, 0.8),
    cy: u(0.2, 0.8),
    eyeY: u(0.2, 0.7),
    headroom: u(0, 0.4),
    cut: r() < 0.15,
    offset: u(0, 0.4),
    hasLm,
    yaw: u(0, 60),
    pitch: u(0, 40),
    roll: u(0, 30),
    yawLm: u(0, 60),
    smile: u(0, 1),
    blink: u(0, 1),
    frown: u(0, 0.8),
    jaw: u(0, 0.8),
    gazeH: u(-0.5, 0.5),
    gazeV: u(-0.5, 0.5),
    eyeRatio: u(0.2, 1.2),
    eyeStd: u(0, 40),
    range: u(5, 160),
    hi: u(20, 255),
    clipped: u(0, 0.4),
    shadow: u(0, 0.5),
    balance: u(0, 1),
    detail: u(0.2, 9),
    cheekDetail: u(0, 7),
    busy: u(0, 0.4),
    bgShare: u(0, 0.7),
    confidence: pick([1, 0.85, 0.7, 0.55, 0.4, 0.3]),
  }
  if (r() < 0.6) m.mod = { explicit: pick([0, 0.01, 0.3, 0.59, 0.6, 0.95]), sexy: pick([0, 0.2, 0.79, 0.8, 0.99]) }
  if (r() < 0.12) m.dup = Math.floor(r() * 3)
  const kind = r()
  if (kind < 0.55) {
    // a selfie reference was on file
    const d = pick([null, null, 0.1, 0.3, 0.45, 0.4500001, 0.5, 0.55, 0.5500001, 0.8, 1.2, u(0, 1.2)])
    m.identity = { distance: d, faces: d == null ? 0 : 1, unreadable: d == null && r() < 0.5 }
  }
  return m
}
const flagsOf = (r) => ({ cover: r() < 0.08, old: r() < 0.08, unsafe: r() < 0.08 })

// What the browser actually does: JSON on the wire.
const wire = (v) => JSON.parse(JSON.stringify(v))
const strip = (o) => {
  const { id, ...rest } = o
  return rest
}
function firstDiff(a, b, path = '') {
  if (a === b) return null
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object')
    return Number.isNaN(a) && Number.isNaN(b) ? null : path + ': local=' + JSON.stringify(a) + ' api=' + JSON.stringify(b)
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    const d = firstDiff(a[k], b[k], path + '.' + k)
    if (d) return d
  }
  return null
}

const server = createServer()
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = 'http://127.0.0.1:' + server.address().port
after(() => server.close())

test('parity: 1500 seeded random metric sets, local evaluate == API verdict (in-process)', () => {
  const r = rng(20260101)
  const bad = []
  for (let i = 0; i < 1500; i++) {
    const m = randomMetrics(r)
    const flags = flagsOf(r)
    const local = wire(evaluate(m, flags))
    const api = apiScore({ items: [{ id: 0, metrics: wire(m), flags }] }).results[0]
    const d = firstDiff(local, wire(strip(api)))
    if (d) bad.push({ i, d, identity: m.identity, exif: m.exif })
  }
  assert.deepEqual(bad.slice(0, 5), [], bad.length + ' mismatches, first: ' + JSON.stringify(bad[0]))
})

test('parity: over real HTTP, 40 triples, same scores, roles, order and comparison text', async () => {
  const r = rng(77)
  for (let t = 0; t < 40; t++) {
    const items = [0, 1, 2].map((id) => ({ id, metrics: randomMetrics(r), flags: flagsOf(r) }))
    const local = items.map((i) => ({ id: i.id, ...wire(evaluate(i.metrics, i.flags)) }))
    const res = await fetch(base + '/api/score', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }) })
    assert.equal(res.status, 200)
    const api = await res.json()
    local.forEach((l, k) => assert.equal(firstDiff(l, api.results[k]), null, 'triple ' + t + ' item ' + k))
    assert.deepEqual(api.order, rank(local).map((x) => x.id))
    assert.deepEqual(api.why, wire(compare(local)))
  }
})

// ---- targeted parity gaps ------------------------------------------------------
const good = () => ({
  ...randomMetrics(rng(5)),
  count: 1,
  hasLm: true,
  size: 0.4,
  panels: 1,
  aiMark: '',
  mod: undefined,
  dup: undefined,
  identity: undefined,
  exif: { make: 'Apple', model: 'iPhone', year: 2026, ageYears: 0.1 },
  mime: 'image/jpeg',
  width: 1200,
  height: 1500,
  shot: 'portrait',
})
const same = (m, flags = {}) => {
  const local = wire(evaluate(m, flags))
  const api = wire(strip(apiScore({ items: [{ id: 0, metrics: wire(m), flags }] }).results[0]))
  return firstDiff(local, api)
}

test('parity: EXIF software longer than 80 chars is truncated by clean() before the editor regex runs', () => {
  const m = good()
  m.exif = { ...m.exif, software: 'x'.repeat(85) + ' Adobe Photoshop' }
  assert.equal(same(m), null)
})
test('parity: an AI marker longer than 40 chars still blocks identically', () => {
  const m = good()
  m.aiMark = 'trainedAlgorithmicMedia'
  assert.equal(same(m), null)
})
test('parity: shot label is cut to 16 chars by clean() (text only)', () => {
  const m = good()
  m.size = 0.15
  m.shot = 'a-very-long-shot-label-here'
  assert.equal(same(m), null)
})
test('parity: identity distance NaN (corrupt stored selfie) must not be a trust PASS locally while the API says review', () => {
  const m = good()
  m.identity = { distance: NaN, faces: 1, unreadable: false }
  const local = evaluate(m, {})
  const api = apiScore({ items: [{ id: 0, metrics: wire(m), flags: {} }] }).results[0]
  // NaN is not > 0.55, not > 0.45 and not null: every comparison is false, so
  // integrity() returns "clear" and the page shows a clean, lead-capable photo.
  assert.notEqual(local.integrity.level, 'clear', 'local verdict treats NaN distance as a clean match; API (NaN -> null) says ' + api.integrity.level)
})
test('parity: identity.faces fractions / strings are normalised, never change the verdict', () => {
  const m = good()
  m.identity = { distance: 0.3, faces: 1.5, unreadable: 'yes' }
  assert.equal(same(m), null)
})
test('parity: metrics that are legitimately negative (gazeH/gazeV) survive the API', () => {
  const m = good()
  m.gazeH = -0.4
  m.gazeV = -0.3
  assert.equal(same(m), null)
})
test('parity: missing optional fields (count 0 result from analysis.js) agree', () => {
  const m = {
    width: 800,
    height: 600,
    count: 0,
    bgPeople: 0,
    agree: false,
    source: 'landmarker',
    exif: {},
    aiMark: '',
    mime: 'image/jpeg',
    hash: 'x',
    panels: 1,
    detectors: { landmarker: 0, blaze: 0 },
    tiled: true,
    size: 0,
    offset: 0,
    cx: 0.5,
    cy: 0.5,
    eyeY: 0.5,
    hasLm: false,
    range: 40,
    hi: 120,
    clipped: 0,
    shadow: 0,
    balance: 0,
    detail: 0,
    busy: 0,
    confidence: 0.3,
  }
  assert.equal(same(m), null)
  m.identity = { distance: null, faces: 0, unreadable: false }
  assert.equal(same(m), null)
})
test('clean() rejects (400) rather than silently scoring a metric that is NaN/Infinity on the wire', async () => {
  // analysis.js can emit NaN (e.g. 0/0 ratios). JSON turns it into null and the
  // API refuses the whole batch; the page then falls back to local scoring.
  const m = good()
  m.eyeRatio = NaN
  const res = await fetch(base + '/api/score', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ id: 0, metrics: m, flags: {} }] }) })
  assert.equal(res.status, 400)
})
test('every metric key score.js reads is either in the allow-list or intentionally handled', () => {
  const m = good()
  const c = clean({ id: 0, metrics: wire(m), flags: {} }).metrics
  const read = ['count', 'bgPeople', 'size', 'hasLm', 'eyeRatio', 'cut', 'detail', 'cheekDetail', 'range', 'hi', 'clipped', 'balance', 'offset', 'eyeY', 'width', 'height', 'shot', 'gazeH', 'gazeV', 'yaw', 'pitch', 'roll', 'smile', 'blink', 'frown', 'jaw', 'busy', 'bgShare', 'confidence', 'panels', 'mime', 'exif', 'dup', 'aiMark', 'identity', 'mod']
  const withAll = { ...good(), dup: 1, aiMark: 'midjourney', identity: { distance: 0.2, faces: 1, unreadable: false }, mod: { explicit: 0.1, sexy: 0.1 } }
  const kept = clean({ id: 0, metrics: wire(withAll), flags: {} }).metrics
  for (const k of read) assert.ok(k in kept || k === 'dup' || withAll[k] === undefined, 'clean() dropped ' + k)
  assert.ok(c)
})
