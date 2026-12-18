import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  evaluate,
  rank,
  compare,
  weights,
  spec,
  pillarMax,
  integrity,
} from './score.js'

const clear = {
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
  exif: { make: 'Apple', model: 'iPhone 15', year: 2026, ageYears: 0.2 },
}

test('weights add up to exactly ten, and pillars partition them', () => {
  assert.equal(
    spec.reduce((a, s) => a + s.max, 0),
    10,
  )
  assert.equal(
    Object.values(pillarMax).reduce((a, b) => a + b),
    10,
  )
  assert.ok(Object.keys(weights).length === 10)
})
test('a clear, direct, well-lit portrait earns top marks and leads', () => {
  const r = evaluate(clear)
  assert.ok(r.score >= 9.8)
  assert.equal(r.role, 'main')
  assert.equal(r.plan.length, 0)
})
for (const [label, change, limit, role] of [
  ['no face', { count: 0 }, 2, 'skip'],
  ['group photo', { count: 3 }, 5, 'skip'],
  ['sunglasses', { eyeRatio: 0.15 }, 5, 'skip'],
  ['eyes closed', { blink: 0.9 }, 6, 'support'],
  ['tiny face', { size: 0.07 }, 6, 'support'],
  ['blurry', { detail: 0.9 }, 5.5, 'skip'],
  ['underexposed', { hi: 40 }, 5.5, 'skip'],
]) {
  test('cap and role for ' + label, () => {
    const r = evaluate({ ...clear, ...change })
    assert.ok(r.score <= limit, label + ' scored ' + r.score)
    assert.notEqual(r.role, 'main')
    assert.ok(r.plan.length > 0, 'must say how to improve')
    if (role === 'skip') assert.ok(r.score < 6 || r.role === 'skip')
  })
}
test('looking away is a great second photo but not the lead', () => {
  const r = evaluate({ ...clear, gazeH: 0.95 })
  assert.equal(r.role, 'support')
  assert.ok(r.score >= 7.5)
})
test('improvement plan is sorted by gain and projected score never exceeds 9.5', () => {
  const r = evaluate({ ...clear, detail: 2, busy: 0.18, size: 0.15 })
  const g = r.plan.map((p) => p.gain)
  assert.deepEqual(
    g,
    [...g].sort((a, b) => b - a),
  )
  assert.ok(r.potential > r.score && r.potential <= 9.5)
})
test('manual flags override recommendations', () => {
  assert.equal(evaluate(clear, { cover: true }).score <= 5, true)
  for (const flag of ['unsafe', 'old'])
    assert.equal(evaluate(clear, { [flag]: true }).role, 'skip')
})
test('FAIRNESS: demographic fields and skin tone never change the result', () => {
  assert.deepEqual(
    evaluate(clear),
    evaluate({
      ...clear,
      age: 30,
      gender: 'x',
      skinTone: 'dark',
      attractive: 0,
    }),
  )
})
test('FAIRNESS: darker skin in good light scores the same as lighter skin', () => {
  // Exposure is judged on the brightest part of the face, with eyes compared
  // to the same person's cheeks, so a darker face with healthy highlights is not
  // penalised. Only exposure *problems* lose points.
  const dark = evaluate({ ...clear, hi: 118, eyeRatio: 0.58 })
  const light = evaluate({ ...clear, hi: 225, eyeRatio: 0.6, clipped: 0 })
  assert.equal(dark.score, light.score)
})
test('flags last, highest score first, then upload order', () => {
  const entries = [
    { id: 0, score: 10, blocked: true },
    { id: 1, score: 7 },
    { id: 2, score: 7 },
    { id: 3, score: 9 },
  ]
  assert.deepEqual(
    rank(entries).map((i) => i.id),
    [3, 1, 2, 0],
  )
})
test('comparison explains each position', () => {
  const a = { id: 0, ...evaluate(clear) }
  const b = { id: 1, ...evaluate({ ...clear, busy: 0.19, gazeH: 0.9 }) }
  const out = compare([b, a])
  assert.equal(out[0].id, 0)
  assert.match(out[0].text, /Beats photo 2 mainly on/)
})

test('INTEGRITY: clean camera photo has no signals', () => {
  assert.equal(integrity(clear).level, 'clear')
})
test('INTEGRITY: explicit screen blocks; borderline only asks for review', () => {
  const hard = evaluate({ ...clear, mod: { explicit: 0.9, sexy: 0.1 } })
  assert.equal(hard.role, 'skip')
  assert.equal(hard.blocked, true)
  const soft = evaluate({ ...clear, mod: { explicit: 0.05, sexy: 0.9 } })
  assert.equal(soft.integrity.level, 'review')
  assert.notEqual(soft.role, 'main')
  assert.equal(soft.blocked, false)
})
test('INTEGRITY: screenshot, editor, old photo and duplicate need review, never auto-block', () => {
  const nocam = { ...clear, exif: {} }
  const shot = integrity({ ...nocam, width: 1170, height: 2532 })
  assert.ok(shot.signals.some((s) => s.id === 'screenshot'))
  assert.ok(
    integrity({
      ...clear,
      exif: { ...clear.exif, software: 'Facetune' },
    }).signals.some((s) => s.id === 'edited'),
  )
  assert.ok(
    integrity({
      ...clear,
      exif: { ...clear.exif, ageYears: 5, year: 2021 },
    }).signals.some((s) => s.id === 'old'),
  )
  const dup = evaluate({ ...clear, dup: 0 })
  assert.ok(dup.integrity.signals.some((s) => s.id === 'dup'))
  assert.equal(dup.blocked, false)
  assert.notEqual(dup.role, 'main')
})
test('INTEGRITY: file declaring AI generation is held back', () => {
  const r = evaluate({ ...clear, exif: { software: 'Midjourney' } })
  assert.equal(r.role, 'skip')
})
test('INTEGRITY: skin tone, age and gender never create a signal', () => {
  assert.deepEqual(
    integrity(clear),
    integrity({ ...clear, age: 19, gender: 'f', skinTone: 'dark' }),
  )
})
test('tiny faces do not trigger closed-eyes or expression penalties from noise', () => {
  const r = evaluate({ ...clear, size: 0.06, blink: 0.9, jaw: 0.9, frown: 0.9 })
  assert.ok(
    !r.rows.find((x) => x.name === 'Eye contact').reason.includes('closed'),
  )
})
