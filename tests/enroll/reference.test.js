// The stored selfie reference (localStorage 'datepe.identity.v2') is untrusted input:
// bad JSON, wrong shapes, short arrays, NaN-ish values, huge arrays. loadReference()
// must treat all of it as "not verified", and a malformed reference must never turn
// into a clean trust verdict.   node --test tests/enroll
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closest, distance, loadReference } from '../../identity.js'
import { evaluate } from '../../score.js'

const KEY = 'datepe.identity.v2'
const set = (v) => {
  globalThis.localStorage = { getItem: (k) => (k === KEY ? v : null) }
}
const vec = (n = 128, f = (i) => Math.sin(i) / 10) => Array.from({ length: n }, (_, i) => f(i))
const store = (descriptors) => JSON.stringify({ descriptors, at: '2026-01-01T00:00:00.000Z' })

test('loadReference: a valid reference (2 x 128 finite numbers) is accepted', () => {
  set(store([vec(), vec(128, (i) => Math.cos(i) / 10)]))
  const r = loadReference()
  assert.equal(r.length, 2)
  assert.equal(r[0].length, 128)
})
test('loadReference: one 128-number descriptor is accepted', () => {
  set(store([vec()]))
  assert.equal(loadReference()?.length, 1)
})

const bad = {
  'missing key': null,
  'empty string': '',
  'not json': 'not json',
  'truncated json': '{"descriptors":[[0.1,0.2',
  'null': 'null',
  'number': '42',
  'string': '"abc"',
  'array root': '[[0.1]]',
  'empty object': '{}',
  'descriptors null': '{"descriptors":null}',
  'descriptors string': '{"descriptors":"abc"}',
  'descriptors empty': '{"descriptors":[]}',
  'descriptors object': '{"descriptors":{"length":1}}',
  'flat numbers': store([1, 2, 3]),
  'flat 128 numbers (not nested)': store(vec()),
  'one short descriptor [1,2,3]': store([[1, 2, 3]]),
  'empty descriptor': store([[]]),
  '127 numbers': store([vec(127)]),
  '129 numbers': store([vec(129)]),
  'valid + 127-length second': store([vec(), vec(127)]),
  '127-length first + valid': store([vec(127), vec()]),
  'strings that are not numbers': store([vec().map(() => 'abc')]),
  'NaN strings': store([vec().map(() => 'NaN')]),
  'null entries': store([vec().map(() => null)]),
  'null descriptor': store([null]),
  'numbers as descriptor': store([5]),
  'object descriptor': store([{ length: 128 }]),
  'Infinity (1e999)': '{"descriptors":[[' + vec().map(() => '1e999').join(',') + ']]}',
  'huge flat array (1,000,000 entries)': store(new Array(1e6).fill(0)),
  'wrong key name': JSON.stringify({ descriptor: [vec()] }),
}
for (const [label, raw] of Object.entries(bad)) {
  test('loadReference: ' + label + ' -> treated as not verified (null)', () => {
    set(raw)
    let r
    assert.doesNotThrow(() => (r = loadReference()))
    // (assert.ok, not equal: a failing equal would try to diff a 1,000,000-entry array)
    assert.ok(r === null, 'accepted a malformed reference of length ' + r?.length)
  })
}

// What a malformed reference does if it is accepted anyway: the photo-vs-selfie
// distance becomes NaN and every `d > threshold` test in score.js is false.
const face = vec(128, (i) => Math.sin(i * 1.3) / 10)
const clear = {
  count: 1, bgPeople: 0, hasLm: true, width: 1200, height: 1500, size: 0.4, shot: 'portrait', cx: 0.5, cy: 0.42,
  eyeY: 0.4, offset: 0.02, cut: false, yaw: 3, pitch: 4, roll: 3, smile: 0.6, blink: 0.1, frown: 0, jaw: 0,
  gazeH: 0.05, gazeV: 0, eyeRatio: 0.6, hi: 175, range: 110, clipped: 0, balance: 0.08, detail: 7, cheekDetail: 5,
  busy: 0.03, bgShare: 0.3, confidence: 1, exif: { make: 'Apple', model: 'iPhone 15', year: 2026, ageYears: 0.2 },
}
for (const [label, ref] of Object.entries({
  'short reference descriptor': [[1, 2, 3]],
  '127-number reference': [vec(127)],
  'string reference': [['a', 'b']],
  // ('[bad first, matching real second]' is not here: closest() deliberately skips
  // the bad pair and the real reference then matches, see the skip test below.
  // loadReference() rejects such a stored set anyway.)
})) {
  test('verdict: ' + label + ' must never yield a clean "clear" verdict for a photo', () => {
    const d = closest([face], ref)
    const r = evaluate({ ...clear, identity: { distance: d, faces: 1, unreadable: false } })
    assert.ok(
      // An uncomparable pair is "identity-unchecked": review, held back from the
      // lead (same as a face too small to compare), not a score cap.
      r.integrity.level !== 'clear' && r.role !== 'main',
      'distance=' + d + ' -> level ' + r.integrity.level + ', role ' + r.role + ', score ' + r.score,
    )
  })
}
test('closest: skips a NaN pair when a real reference follows it', () => {
  const d = closest([face], [vec(128, () => 'x'), face])
  assert.ok(Number.isFinite(d), 'got ' + d)
})
test('sanity: identical descriptors are at distance 0, and a stranger is far', () => {
  assert.equal(distance(face, face), 0)
  assert.ok(distance(face, vec()) > 0)
})
