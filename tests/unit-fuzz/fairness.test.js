// Fairness claims from the README, tested with randomised demographic-looking
// data: such fields must change nothing, outputs must be mirror/order symmetric
// and the wording must not address a person by gender, age or appearance.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate } from '../../score.js'
import { prng, realistic, flagsOf, clone, GOOD } from './gen.helper.js'

const DEMO_KEYS = [
  'age', 'gender', 'sex', 'race', 'ethnicity', 'skinTone', 'skin_tone', 'skinColor',
  'hairColor', 'hairStyle', 'attractiveness', 'beauty', 'bodyType', 'weight', 'height_cm',
  'clothing', 'religion', 'nationality', 'orientation', 'disability', 'makeup', 'beard',
  'glasses', 'headwear', 'emotion', 'happiness', 'fitzpatrick', 'estimatedAge',
]
function demographics(R) {
  const o = {}
  for (const k of DEMO_KEYS)
    if (R.bool(0.5))
      o[k] = R.pick([R.range(0, 100), R.pick(['female', 'male', 'dark', 'light', 'asian', 'black', 'white', 'young', 'old', 'hijab']), R.bool(), -1, 1e9, null])
  return o
}

test('randomised demographic-looking fields in metrics, exif, mod, identity and flags change nothing', () => {
  const R = prng(90)
  for (let i = 0; i < 3000; i++) {
    const m = realistic(R)
    const f = flagsOf(R)
    const base = evaluate(clone(m), { ...f })
    const dm = { ...clone(m), ...demographics(R) }
    if (dm.exif) dm.exif = { ...dm.exif, ...demographics(R) }
    if (dm.mod) dm.mod = { ...dm.mod, ...demographics(R) }
    if (dm.identity) dm.identity = { ...dm.identity, ...demographics(R) }
    const out = evaluate(dm, { ...f, ...demographics(R) })
    // flags are an allow-list in practice, but unknown flag keys must not matter either
    assert.deepStrictEqual(out, base, 'case ' + i)
  }
})

test('key order of the metrics object never matters', () => {
  const R = prng(91)
  for (let i = 0; i < 1500; i++) {
    const m = realistic(R)
    const keys = Object.keys(m).sort(() => R.next() - 0.5)
    const shuffled = Object.fromEntries(keys.map((k) => [k, clone(m[k])]))
    assert.deepStrictEqual(evaluate(shuffled, {}), evaluate(clone(m), {}))
  }
})

test('left/right mirror symmetry: flipping gaze direction and horizontal position leaves the result identical', () => {
  const R = prng(92)
  for (let i = 0; i < 3000; i++) {
    const m = realistic(R)
    const mirrored = { ...clone(m), gazeH: -m.gazeH, gazeV: -m.gazeV, cx: 1 - m.cx }
    const a = evaluate(clone(m), {}), b = evaluate(mirrored, {})
    assert.equal(b.score, a.score, `case ${i}`)
    assert.equal(b.role, a.role)
    assert.deepStrictEqual(b.rows.map((r) => r.points), a.rows.map((r) => r.points))
  }
})

test('skin-tone neutrality of Lighting: any face whose brightest tone is >= 105 scores the same exposure credit', () => {
  const R = prng(93)
  for (let i = 0; i < 1000; i++) {
    const m = { ...clone(GOOD), hi: R.range(105, 255), clipped: 0, range: 110, balance: 0.08 }
    const l = evaluate(m, {}).rows.find((r) => r.name === 'Lighting').credit
    assert.equal(l, 1, 'hi=' + m.hi)
  }
})

test('Lighting never depends on eyeRatio / skin tone proxies, only on exposure, clipping, side balance, range', () => {
  const R = prng(94)
  for (let i = 0; i < 1500; i++) {
    const m = realistic(R)
    if (!m.count) continue
    const a = evaluate({ ...clone(m), eyeRatio: 0.9 }, {}).rows.find((r) => r.name === 'Lighting')
    const b = evaluate({ ...clone(m), eyeRatio: 0.5 }, {}).rows.find((r) => r.name === 'Lighting')
    assert.equal(a.credit, b.credit)
  }
})

test('darker-but-well-exposed vs lighter face with the same highlight tone and the same clipping scores identically', () => {
  // README: "A test compares a darker and a lighter face with healthy highlights and requires equal scores."
  const light = evaluate({ ...clone(GOOD), hi: 190, range: 120 }, {})
  const dark = evaluate({ ...clone(GOOD), hi: 120, range: 60 }, {})
  assert.equal(dark.score, light.score)
})

test('a plausible well-exposed deep-skin face (brightest face tone 80-100, normal contrast) is not capped or marked "underexposed"', () => {
  // Informational boundary: README says darker skin is not marked down, but the exposure ramp
  // only reaches full credit at hi >= 105 and caps at 5.5 below hi ~ 65.
  const bad = []
  for (const hi of [70, 80, 90, 100]) {
    const o = evaluate({ ...clone(GOOD), hi }, {})
    const l = o.rows.find((r) => r.name === 'Lighting')
    if (l.credit < 0.9) bad.push(`hi=${hi}: Lighting credit ${l.credit} (${l.reason}), score ${o.score}`)
  }
  assert.equal(bad.length, 0, 'well-exposed deep-skin range is penalised as underexposed: ' + bad.join(' | '))
})

test('all user-facing text is free of gendered, age or appearance wording about the person', () => {
  const R = prng(95)
  const re = /\b(he|she|his|hers?|him|man|woman|men|women|male|female|boy|girl|lady|guy|handsome|beautiful|pretty|ugly|attractive|young|elderly|fat|thin|slim|skinny|race|racial|ethnic\w*|skin colou?r|dark[- ]skinned|fair[- ]skinned)\b/i
  const bad = new Set()
  const walk = (o) => {
    if (typeof o === 'string') { const m = re.exec(o); if (m) bad.add(m[0] + ' in "' + o.slice(0, 80) + '"') }
    else if (o && typeof o === 'object') for (const v of Object.values(o)) walk(v)
  }
  for (let i = 0; i < 4000; i++) walk(evaluate(realistic(R), flagsOf(R)))
  assert.equal(bad.size, 0, [...bad].slice(0, 5).join('\n'))
})

test('the Authenticity row never reads the person: same metrics with only identity distance differ only through the documented bands', () => {
  const R = prng(96)
  for (let i = 0; i < 500; i++) {
    const m = realistic(R)
    delete m.identity
    const d1 = R.range(0, 0.45), d2 = R.range(0, 0.45)
    const a = evaluate({ ...clone(m), identity: { distance: d1, faces: 1, unreadable: false } }, {})
    const b = evaluate({ ...clone(m), identity: { distance: d2, faces: 1, unreadable: false } }, {})
    // within the match band the exact distance (a proxy for how typical a face looks to the model) must not change the score
    assert.equal(a.score, b.score)
    assert.deepStrictEqual(a.rows.map((r) => r.points), b.rows.map((r) => r.points))
  }
})
