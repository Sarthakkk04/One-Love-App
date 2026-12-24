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
  IDENTITY,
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
  const r = evaluate({
    ...clear,
    size: 0.06,
    blink: 0.9,
    jaw: 0.9,
    frown: 0.9,
  })
  assert.ok(
    !r.rows.find((x) => x.name === 'Eye contact').reason.includes('closed'),
  )
})

// ---- live-selfie identity, collage, AI marks, resolution -------------------
const id = (distance, extra = {}) => ({ distance, faces: 1, ...extra })
test('IDENTITY: a face that matches the live selfie is fine and says so', () => {
  const r = evaluate({ ...clear, identity: id(0.3) })
  assert.equal(r.integrity.level, 'clear')
  assert.equal(r.role, 'main')
  assert.match(
    r.rows.find((x) => x.name === 'Authenticity').reason,
    /matches your live selfie/,
  )
})
test('IDENTITY: a different face is blocked, red and capped, however good the photo', () => {
  const r = evaluate({ ...clear, identity: id(0.88) })
  assert.equal(r.integrity.level, 'high')
  assert.ok(r.integrity.signals.some((s) => s.id === 'identity'))
  assert.equal(r.role, 'skip')
  assert.ok(r.score <= 3, 'score ' + r.score)
  assert.equal(r.potential, null)
  assert.match(r.headline, /cannot be used/)
})
test('IDENTITY: the in-between band asks for a retry but cannot lead', () => {
  const r = evaluate({ ...clear, identity: id(0.5) })
  assert.equal(r.integrity.level, 'review')
  assert.notEqual(r.role, 'main')
  assert.notEqual(r.role, 'skip')
})
test('IDENTITY: a big face the mesh model cannot read (idol, statue, mask) is blocked', () => {
  const r = evaluate({
    ...clear,
    identity: { distance: null, faces: 0, unreadable: true },
  })
  assert.ok(r.integrity.signals.some((s) => s.id === 'identity-unreadable'))
  assert.equal(r.role, 'skip')
  assert.ok(r.score <= 3)
})
test('IDENTITY: a face too small to compare is held back, not blocked', () => {
  const r = evaluate({
    ...clear,
    identity: { distance: null, faces: 0, unreadable: false },
  })
  assert.equal(r.integrity.level, 'review')
  assert.notEqual(r.role, 'main')
})
test('IDENTITY: no selfie on file (sample photos) adds no signal', () => {
  assert.equal(evaluate(clear).integrity.level, 'clear')
})
test('IDENTITY: thresholds are ordered', () => {
  assert.ok(IDENTITY.MATCH < IDENTITY.MISMATCH && IDENTITY.MISMATCH <= 0.6)
})
test('COLLAGE: several pictures in one are blocked', () => {
  const r = evaluate({ ...clear, panels: 4 })
  assert.ok(r.integrity.signals.some((s) => s.id === 'collage'))
  assert.equal(r.role, 'skip')
  assert.ok(r.score <= 3)
  assert.equal(evaluate({ ...clear, panels: 1 }).integrity.level, 'clear')
})
test('AI: an AI-generated content marker in the file blocks the photo', () => {
  const r = evaluate({ ...clear, aiMark: 'trainedAlgorithmicMedia' })
  assert.ok(r.integrity.signals.some((s) => s.id === 'ai'))
  assert.equal(r.role, 'skip')
  assert.ok(r.score <= 3)
})
test('RESOLUTION: a tiny picture cannot score above 5', () => {
  const r = evaluate({ ...clear, width: 240, height: 300 })
  assert.ok(r.score <= 5, 'score ' + r.score)
  assert.notEqual(r.role, 'main')
})
test('a blocked photo never outranks a clean one', () => {
  const good = { id: 0, ...evaluate(clear) }
  const bad = { id: 1, ...evaluate({ ...clear, identity: id(0.9) }) }
  assert.deepEqual(
    rank([bad, good]).map((x) => x.id),
    [0, 1],
  )
})

// ---- regression: findings from the testing campaign -------------------------
test('IDENTITY: a distance that is not a number is "unchecked", never a match', () => {
  for (const d of [NaN, -Infinity, undefined, '0.1', {}]) {
    const r = evaluate({ ...clear, identity: { distance: d, faces: 1 } })
    assert.ok(
      r.integrity.signals.some((s) => s.id === 'identity-unchecked'),
      String(d),
    )
    assert.notEqual(r.role, 'main')
    assert.doesNotMatch(
      r.rows.find((x) => x.name === 'Authenticity').evidence,
      /NaN|Infinity|undefined/,
    )
  }
  const far = evaluate({ ...clear, identity: { distance: Infinity } })
  assert.ok(far.integrity.signals.some((s) => s.id === 'identity'))
})
test('CAPS: the lowest applicable cap wins, so an extra defect never raises a score', () => {
  const blurry = { ...clear, detail: 1.5, cheekDetail: 1.2 }
  const a = evaluate(blurry)
  const b = evaluate({ ...blurry, blink: 0.9 })
  assert.equal(a.cap, 5.5)
  assert.ok(b.cap <= a.cap && b.score <= a.score && b.role === 'skip')
  const tiny = evaluate({ ...blurry, size: 0.11 })
  assert.ok(tiny.cap <= 5.5 && tiny.role === 'skip')
  const dark = { ...clear, hi: 40 }
  assert.ok(evaluate({ ...dark, blink: 0.9 }).score <= evaluate(dark).score)
})
test('CAPS: a photo flagged as outdated cannot show a usable score', () => {
  const r = evaluate(clear, { old: true })
  assert.equal(r.role, 'skip')
  assert.ok(r.score < 6, 'score ' + r.score)
  assert.ok(r.capWhy)
})
test('FLAGS: marking a photo as covered never raises the score of dark lenses', () => {
  const dark = { ...clear, eyeRatio: 0.2, detail: 1, hi: 60 }
  assert.ok(evaluate(dark, { cover: true }).score <= evaluate(dark).score)
})
test('ROBUST: missing or non-finite measurements neither throw nor give NaN, and fail toward review', () => {
  for (const k of [
    'size',
    'detail',
    'hi',
    'width',
    'offset',
    'yaw',
    'eyeRatio',
  ]) {
    for (const v of [undefined, null, NaN, Infinity, 'x']) {
      const r = evaluate({ ...clear, [k]: v })
      assert.ok(Number.isFinite(r.score), k + '=' + v)
      assert.ok(
        r.score < 6 && r.role === 'skip',
        k + '=' + v + ' -> ' + r.score,
      )
      assert.ok(r.integrity.signals.some((s) => s.id === 'unmeasured'))
      assert.ok(!/NaN|undefined|Infinity/.test(JSON.stringify(r)), k + '=' + v)
    }
  }
  assert.ok(Number.isFinite(evaluate({}).score))
  assert.ok(Number.isFinite(evaluate(null).score))
  assert.equal(evaluate({ ...clear, confidence: NaN }).confidence, 0)
})
test('ROBUST: a non-finite content-screen reading asks for a human look', () => {
  const r = evaluate({ ...clear, mod: { explicit: NaN, sexy: 0 } })
  assert.ok(r.integrity.signals.some((s) => s.id === 'unscreened'))
  assert.notEqual(r.role, 'main')
})
test('RANK: a photo held back from leading never outranks one allowed to lead', () => {
  const lead = {
    id: 0,
    ...evaluate({ ...clear, detail: 3.5, busy: 0.12 }),
  }
  const held = {
    id: 1,
    ...evaluate({
      ...clear,
      identity: { distance: 0.5, faces: 1, unreadable: false },
    }),
  }
  assert.equal(lead.role, 'main')
  assert.equal(held.role, 'support')
  assert.ok(held.score > lead.score)
  for (const list of [
    [held, lead],
    [lead, held],
  ]) {
    assert.deepEqual(
      rank(list).map((x) => x.id),
      [0, 1],
    )
    assert.match(compare(list)[0].text, /^Beats photo 2 because/)
  }
})
test('RANK: a score that is not a number goes last and the order is stable', () => {
  const good = { id: 1, score: 5, blocked: false }
  const nan = { id: 0, score: NaN, blocked: false }
  assert.deepEqual(
    rank([nan, good]).map((x) => x.id),
    [1, 0],
  )
  assert.deepEqual(
    rank([good, nan]).map((x) => x.id),
    [1, 0],
  )
})
test('DISPLAY: a pillar never shows more than its maximum', () => {
  for (const smile of [0.05, 0.15, 0.4]) {
    const r = evaluate({ ...clear, smile, frown: 0, gazeH: 0.2 })
    for (const [p, v] of Object.entries(r.pillarScores))
      assert.ok(v.got <= pillarMax[p], p + ' ' + v.got)
  }
  const r = evaluate({ ...clear, smile: 0.2, gazeH: 0.45 })
  assert.ok(r.pillarScores.Connection.got <= pillarMax.Connection)
})
test('DISPLAY: collage text prints a whole number of pictures', () => {
  const t = integrity({ ...clear, panels: 2.6 }).signals.find(
    (s) => s.id === 'collage',
  ).text
  assert.match(t, /collage of 3 pictures/)
  assert.equal(
    integrity({ ...clear, panels: NaN }).signals.some(
      (s) => s.id === 'collage',
    ),
    false,
  )
})

// ---- identity.js: untrusted descriptors and stored references --------------
const KEY = 'datepe.identity.v2'
const vec = (n = 128, f = (i) => Math.sin(i) / 10) =>
  Array.from({ length: n }, (_, i) => f(i))
const stub = (raw) => {
  const store = { [KEY]: raw }
  globalThis.localStorage = {
    getItem: (k) => store[k] ?? null,
    removeItem: (k) => delete store[k],
  }
  return store
}
test('identity.distance: anything that cannot be compared is Infinity, never small', async () => {
  const { distance } = await import('./identity.js')
  assert.equal(distance(vec(), vec()), 0)
  assert.equal(distance([], vec()), Infinity)
  assert.equal(distance([], []), Infinity)
  assert.equal(distance(vec(127), vec()), Infinity)
  assert.equal(distance(vec(), vec(129)), Infinity)
  assert.equal(
    distance(
      vec(),
      vec(128, () => NaN),
    ),
    Infinity,
  )
  assert.equal(
    distance(
      vec(),
      vec(128, () => 'x'),
    ),
    Infinity,
  )
  assert.equal(
    distance(
      vec(),
      vec(128, () => null),
    ),
    Infinity,
  )
  assert.equal(distance('x'.repeat(128), vec()), Infinity)
})
test('identity.closest: skips pairs that cannot be compared', async () => {
  const { closest } = await import('./identity.js')
  const face = vec(128, (i) => Math.cos(i) / 10)
  assert.equal(closest([face], [[], face]), 0)
  assert.equal(closest([face], [[]]), null)
  assert.equal(closest([[]], [face]), null)
  assert.equal(closest([face], [vec(128, () => NaN)]), null)
})
test('identity.loadReference: only 1 to 4 descriptors of 128 finite numbers are trusted, else cleared', async () => {
  const { loadReference } = await import('./identity.js')
  const save = (d) => JSON.stringify({ descriptors: d })
  stub(save([vec(), vec(128, (i) => i / 500)]))
  assert.equal(loadReference().length, 2)
  for (const bad of [
    [[]],
    [[1, 2, 3]],
    [vec(127)],
    [vec(), vec(129)],
    [vec().map(() => null)],
    [vec().map(() => 'NaN')],
    [vec(), 'abc'],
    [1, 2, 3],
    vec(),
    Array.from({ length: 5 }, () => vec()),
  ]) {
    const store = stub(save(bad))
    assert.equal(loadReference(), null)
    assert.equal(store[KEY], undefined, 'malformed reference is cleared')
  }
  stub(
    '{"descriptors":[[' +
      vec()
        .map(() => '1e999')
        .join(',') +
      ']]}',
  )
  assert.equal(loadReference(), null)
  stub('not json')
  assert.equal(loadReference(), null)
})

test('a skipped selfie check is reviewed, never blocked, and cannot lead', () => {
  const r = evaluate({
    ...clear,
    identity: { distance: null, faces: 1, unreadable: false, skipped: true },
  })
  assert.ok(r.integrity.signals.some((s) => s.id === 'identity-skipped'))
  assert.equal(r.integrity.level, 'review')
  assert.notEqual(r.role, 'main')
  assert.ok(r.score >= 6, 'scored on quality, not capped to red')
})
