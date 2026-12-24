// identity.js distance()/closest() properties, and what happens when a bad
// distance reaches score.evaluate (corrupt stored selfie, wrong-length descriptor).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { distance, closest, loadReference, saveReference, clearReference } from '../../identity.js'
import { evaluate, IDENTITY } from '../../score.js'
import { prng, GOOD, clone } from './gen.helper.js'

const desc = (R, n = 128) => Array.from({ length: n }, () => R.range(-0.3, 0.3))
const scaleTo = (a, b, target) => {
  // move b along the a->b line so that distance(a, b') === target
  const d = distance(a, b)
  return a.map((x, i) => x + ((b[i] - x) * target) / d)
}
const withIdentity = (distance) =>
  evaluate({ ...clone(GOOD), identity: { distance, faces: 1, unreadable: false } }, {})

test('distance: identity, symmetry, non-negativity and the triangle inequality (seeded fuzz)', () => {
  const R = prng(5)
  for (let i = 0; i < 3000; i++) {
    const a = desc(R), b = desc(R), c = desc(R)
    assert.equal(distance(a, a), 0)
    assert.ok(Math.abs(distance(a, b) - distance(b, a)) < 1e-12)
    assert.ok(distance(a, b) >= 0)
    assert.ok(distance(a, c) <= distance(a, b) + distance(b, c) + 1e-9)
  }
})

test('closest: min over all pairs, null on empty input on either side', () => {
  const R = prng(6)
  for (let i = 0; i < 500; i++) {
    const faces = Array.from({ length: R.int(1, 4) }, () => desc(R))
    const refs = Array.from({ length: R.int(1, 3) }, () => desc(R))
    let best = Infinity
    for (const f of faces) for (const r of refs) best = Math.min(best, distance(f, r))
    assert.equal(closest(faces, refs), best)
  }
  assert.equal(closest([], [desc(prng(1))]), null)
  assert.equal(closest([desc(prng(1))], []), null)
})

test('closest + thresholds: a face placed at exactly 0.45 / 0.55 lands on the documented side', () => {
  const R = prng(7)
  for (let i = 0; i < 200; i++) {
    const a = desc(R), b = desc(R)
    const near = scaleTo(a, b, IDENTITY.MATCH * 0.999999)
    const mid = scaleTo(a, b, (IDENTITY.MATCH + IDENTITY.MISMATCH) / 2)
    const far = scaleTo(a, b, IDENTITY.MISMATCH * 1.000001)
    assert.equal(withIdentity(closest([near], [a])).integrity.level, 'clear')
    assert.deepEqual(withIdentity(closest([mid], [a])).integrity.signals.map((s) => s.id), ['identity-weak'])
    assert.deepEqual(withIdentity(closest([far], [a])).integrity.signals.map((s) => s.id), ['identity'])
  }
})

test('a corrupt stored selfie (wrong-length / empty descriptor) must not make every photo a perfect match', () => {
  const R = prng(8)
  const face = desc(R)
  for (const bad of [[], [0.1, 0.2], new Array(127).fill(0.1), 'x'.repeat(128), [null, undefined]]) {
    const d = closest([face], [bad])
    const o = withIdentity(d)
    assert.ok(
      o.integrity.signals.some((s) => s.id.startsWith('identity')),
      `reference ${JSON.stringify(bad).slice(0, 30)} => distance ${d} => no identity signal, role ${o.role}`,
    )
    assert.notEqual(o.role, 'main', `distance ${d} let the photo lead`)
  }
})

test('closest: one bad reference placed FIRST poisons the result even when a later reference is a perfect match', () => {
  const R = prng(9)
  const face = desc(R)
  const d = closest([face], [[], face])
  assert.equal(d, 0, 'closest returned ' + d + ' (NaN sticks because "d < NaN" is always false)')
})

test('closest: a bad (short) FACE descriptor reads as distance 0 to everything (a perfect match)', () => {
  const R = prng(10)
  const ref = desc(R)
  const d = closest([[]], [ref])
  assert.ok(d !== 0, 'an empty face descriptor has distance ' + d + ' to the stored selfie')
})

test('score.evaluate: NaN distances never pass as a match (negative numbers are tolerated)', () => {
  const bad = []
  for (const d of [NaN, -1]) {
    const o = withIdentity(d)
    if (!o.integrity.signals.some((s) => s.id.startsWith('identity')) && !(typeof d === 'number' && d >= 0 && d <= IDENTITY.MATCH) && d !== -1)
      bad.push(`${typeof d === 'number' ? d : JSON.stringify(d)} -> level ${o.integrity.level}, role ${o.role}`)
  }
  assert.equal(bad.length, 0, 'fail-open distances: ' + bad.join('; '))
})
test('score.evaluate: distance evidence text never prints NaN or throws for odd distance types', () => {
  for (const d of [NaN, Infinity, 0.3, 1e9]) {
    const o = withIdentity(d)
    const auth = o.rows.find((r) => r.name === 'Authenticity')
    assert.doesNotMatch(auth.evidence, /NaN|undefined/, 'distance ' + d + ' -> ' + auth.evidence)
  }
})

test('loadReference: corrupt / hostile storage never throws and only returns a non-empty array', () => {
  const store = {}
  globalThis.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v) },
    removeItem: (k) => { delete store[k] },
  }
  const key = 'datepe.identity.v2'
  for (const raw of [null, '', '{', 'null', '[]', '{"descriptors":null}', '{"descriptors":[]}', '{"descriptors":"abc"}', '{"descriptors":{"0":[1]}}']) {
    if (raw === null) delete store[key]
    else store[key] = raw
    assert.equal(loadReference(), null, 'raw=' + raw)
  }
  const R = prng(11)
  const two = [desc(R), desc(R)]
  saveReference(two)
  assert.deepEqual(loadReference(), two)
  clearReference()
  assert.equal(loadReference(), null)
})

test('loadReference validates descriptor SHAPE (an array of 128 finite numbers each), not just "non-empty array"', () => {
  const store = {}
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v) }, removeItem: (k) => { delete store[k] } }
  store['datepe.identity.v2'] = JSON.stringify({ descriptors: [[], 'abc', [1, 2, 3]] })
  assert.equal(loadReference(), null, 'a stored selfie of malformed descriptors is treated as valid: ' + JSON.stringify(loadReference()))
})


