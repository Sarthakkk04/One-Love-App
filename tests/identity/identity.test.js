// Node-only checks of the identity policy: distance(), closest(), the stored
// reference (loadReference / saveReference) and how score.js turns a distance
// into a verdict. Run: node --test tests/identity
import { test } from 'node:test'
import assert from 'node:assert/strict'

// identity.js reads localStorage only inside functions, and import.meta.env only
// when the model loads, so it can be imported in plain Node with a stub store.
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
}
const { distance, closest, loadReference, saveReference, clearReference } = await import('../../identity.js')
const { evaluate, IDENTITY } = await import('../../score.js')

const KEY = 'datepe.identity.v2'
const vec = (seed, n = 128) => {
  let s = seed >>> 0 || 1
  return Array.from({ length: n }, () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return (s / 4294967296 - 0.5) * 0.3
  })
}
const shift = (v, d) => v.map((x, i) => (i === 0 ? x + d : x)) // exactly d away from v

// ---- distance ---------------------------------------------------------------
test('distance: identity, symmetry, known value, triangle inequality', () => {
  const a = vec(1), b = vec(2), c = vec(3)
  assert.equal(distance(a, a), 0)
  assert.equal(distance(a, b), distance(b, a))
  assert.ok(Math.abs(distance(shift(a, 0.3), a) - 0.3) < 1e-12)
  assert.ok(distance(a, c) <= distance(a, b) + distance(b, c) + 1e-12)
})

// ---- closest ----------------------------------------------------------------
test('closest: no faces or no references gives null, never a number', () => {
  assert.equal(closest([], [vec(1)]), null)
  assert.equal(closest([vec(1)], []), null)
  assert.equal(closest([], []), null)
})
test('closest: one, two and many references take the minimum', () => {
  const f = vec(10)
  const near = shift(f, 0.2), mid = shift(f, 0.5), far = shift(f, 0.9)
  assert.ok(Math.abs(closest([f], [near]) - 0.2) < 1e-12)
  assert.ok(Math.abs(closest([f], [far, near]) - 0.2) < 1e-12)
  assert.ok(Math.abs(closest([f], [far, mid, near]) - 0.2) < 1e-12)
  const many = Array.from({ length: 200 }, (_, i) => vec(1000 + i))
  const want = Math.min(...many.map((r) => distance(f, r)))
  assert.equal(closest([f], many), want)
})
test('closest: reference order does not matter', () => {
  const f = vec(11), refs = [vec(21), vec(22), shift(f, 0.3), vec(23)]
  const a = closest([f], refs), b = closest([f], [...refs].reverse())
  assert.equal(a, b)
})
test('closest: duplicate (identical) references and faces change nothing', () => {
  const f = vec(12), r = shift(f, 0.4)
  assert.equal(closest([f], [r]), closest([f], [r, r, r]))
  assert.equal(closest([f, f], [r]), closest([f], [r]))
  assert.equal(closest([f], [f]), 0) // identical face -> distance 0
})
test('closest: a group photo matches if ANY face is the user (documented min-over-faces)', () => {
  const me = vec(31), others = [vec(32), vec(33), vec(34)]
  assert.ok(closest([...others, shift(me, 0.1)], [me]) <= IDENTITY.MATCH)
  assert.ok(closest(others, [me]) > IDENTITY.MATCH)
})
test('closest: result is symmetric in which side holds the faces', () => {
  const a = [vec(41), vec(42)], b = [vec(43), vec(44), vec(45)]
  assert.equal(closest(a, b), closest(b, a))
})

// ---- malformed descriptors must never look like "no problem" ---------------
// distance() over arrays of different length yields NaN, and NaN compares false
// with everything. closest() then returns NaN and score.js raises NO identity
// signal at all, i.e. the photo is silently accepted.
test('closest: a malformed (short) reference must not return NaN', () => {
  const r = closest([vec(51)], [[]])
  assert.ok(r === null || r === Infinity || (typeof r === 'number' && !Number.isNaN(r)), 'closest returned ' + r)
})
test('closest: a NaN entry in a reference must not hide the good references', () => {
  const f = vec(52)
  const r = closest([f], [vec(53).map((x, i) => (i === 3 ? NaN : x)), shift(f, 0.1)])
  assert.ok(Number.isFinite(r), 'closest returned ' + r)
})
const clear = {
  count: 1, bgPeople: 0, hasLm: true, width: 1200, height: 1500, size: 0.4, shot: 'portrait',
  cx: 0.5, cy: 0.42, eyeY: 0.4, offset: 0.02, cut: false, yaw: 3, pitch: 4, roll: 3, smile: 0.6,
  blink: 0.1, frown: 0, jaw: 0, gazeH: 0.05, gazeV: 0, eyeRatio: 0.6, hi: 175, range: 110,
  clipped: 0, balance: 0.08, detail: 7, cheekDetail: 5, busy: 0.03, bgShare: 0.3, confidence: 1,
  exif: { make: 'Apple', model: 'iPhone 15', year: 2026, ageYears: 0.2 },
}
test('score: a NaN face distance must fail closed (not be treated as "no identity problem")', () => {
  const r = evaluate({ ...clear, identity: { distance: NaN, faces: 1, unreadable: false } })
  const ids = r.integrity.signals.map((s) => s.id)
  assert.ok(ids.some((i) => i.startsWith('identity')), 'signals: [' + ids + '] role ' + r.role + ' score ' + r.score)
})
test('score: NaN distance must not read as a match either', () => {
  const r = evaluate({ ...clear, identity: { distance: NaN, faces: 1, unreadable: false } })
  assert.notEqual(r.role, 'main')
})

// ---- stored reference -------------------------------------------------------
test('storage: round trip, and only numbers are stored (no image data)', () => {
  const d = [vec(61), vec(62)]
  saveReference(d)
  const raw = JSON.parse(store.get(KEY))
  assert.deepEqual(Object.keys(raw).sort(), ['at', 'descriptors'])
  assert.deepEqual(loadReference(), d)
  clearReference()
  assert.equal(loadReference(), null)
})
for (const [label, value] of [
  ['not JSON', '{oops'],
  ['empty descriptors', '{"descriptors":[]}'],
  ['descriptors not an array', '{"descriptors":"abc"}'],
  ['null value', 'null'],
  ['array at top level', '[[1,2,3]]'],
]) {
  test('storage: corrupt entry (' + label + ') is "not verified", not a crash', () => {
    store.set(KEY, value)
    assert.equal(loadReference(), null)
  })
}
for (const [label, descriptors] of [
  ['empty inner array', [[]]],
  ['wrong length (3 numbers)', [[0.1, 0.2, 0.3]]],
  ['non-numeric entries', [Array(128).fill('x')]],
  ['null entries inside', [Array(128).fill(null)]],
  ['NaN-like (null) values', [vec(71).map((x, i) => (i === 5 ? null : x))]],
  ['one good + one wrong length', [vec(72), [1]]],
]) {
  test('storage: a structurally invalid reference (' + label + ') is rejected on load', () => {
    store.set(KEY, JSON.stringify({ descriptors }))
    assert.equal(loadReference(), null, 'loadReference accepted ' + JSON.stringify(descriptors).slice(0, 60))
  })
}

// ---- threshold edges in score.js -------------------------------------------
const idd = (d) => evaluate({ ...clear, identity: { distance: d, faces: 1, unreadable: false } })
const idsOf = (r) => r.integrity.signals.map((s) => s.id)
test('policy edges: exactly 0.45 is a match, just above is weak; exactly 0.55 is weak, just above is blocked', () => {
  assert.deepEqual(idsOf(idd(IDENTITY.MATCH)).filter((i) => i.startsWith('identity')), [])
  assert.deepEqual(idsOf(idd(IDENTITY.MATCH + 1e-9)).filter((i) => i.startsWith('identity')), ['identity-weak'])
  assert.deepEqual(idsOf(idd(IDENTITY.MISMATCH)).filter((i) => i.startsWith('identity')), ['identity-weak'])
  assert.deepEqual(idsOf(idd(IDENTITY.MISMATCH + 1e-9)).filter((i) => i.startsWith('identity')), ['identity'])
})
test('policy edges: 0, negative-zero and Infinity behave sanely', () => {
  assert.equal(idd(0).role, 'main')
  assert.ok(idsOf(idd(Infinity)).includes('identity'))
  assert.ok(idd(Infinity).score <= 3)
})
test('policy edges: descriptor norms keep all-zero reference far from real faces (sanity of the 0.45 gate)', () => {
  // a real descriptor has per-component magnitude ~0.1; with 128 dims the norm is >> 0.45
  const f = vec(81)
  assert.ok(distance(f, Array(128).fill(0)) > IDENTITY.MISMATCH)
})
