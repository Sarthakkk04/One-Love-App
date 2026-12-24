// Node-only checks of score.js on the kind of metrics analysis.js really
// produces for adversarial pictures (numbers captured from real runs in
// Chrome, see run.mjs). Run: node --test tests/vision
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, integrity, rank } from '../../score.js'

// ctrl:s0 (public/sample0.jpg, JPEG re-save) as measured by analyze()
const clean = {
  width: 508, height: 900, count: 1, bgPeople: 0, agree: true, source: 'landmarker', exif: {}, aiMark: '', mime: 'image/jpeg',
  mod: { explicit: 0.03, sexy: 0.1 }, identity: { distance: 0.03, faces: 1, unreadable: false }, panels: 1,
  detectors: { landmarker: 1, blaze: 1 }, tiled: false, shot: 'portrait', size: 0.425, cx: 0.525, cy: 0.472, eyeY: 0.421,
  headroom: 0.332, cut: false, offset: 0.025, hasLm: true, yaw: 0.6, pitch: 3.2, roll: 4.7, yawLm: 2.1, smile: 0.94, blink: 0.22,
  frown: 0, jaw: 0.005, gazeH: 0.1, gazeV: 0.03, eyeRatio: 0.59, eyeStd: 33.8, range: 113, hi: 180, clipped: 0, shadow: 0,
  balance: 0.094, detail: 9.06, cheekDetail: 6.66, busy: 0.005, bgShare: 0.246, confidence: 1,
}
const ids = (r) => r.integrity.signals.map((s) => s.id)

test('control: the clean fixture leads', () => {
  const r = evaluate(clean)
  assert.equal(r.role, 'main')
  assert.ok(r.score >= 9.5)
})

test('a head rolled sideways (EXIF-less phone photo, roll 85 deg) must not lead the profile', () => {
  // measured: rot90 of sample0.jpg -> roll 85.2, score 9.4, role main
  const r = evaluate({ ...clean, roll: 85.2, width: 900, height: 508 })
  assert.notEqual(r.role, 'main', 'score ' + r.score + ' role ' + r.role + ': Pose is only 0.75 pts and roll is 25% of that, so a sideways head loses 0.19 pt')
})

test('every roll angle above the 25 deg zero-credit point costs the same 0.19 pt (no cap)', { todo: 'known scoring-policy limit, tracked in README' }, () => {
  const at = (roll) => evaluate({ ...clean, roll }).score
  assert.ok(at(30) - at(90) < 0.01, 'documents the flat penalty: 30 deg and 90 deg score alike')
  assert.ok(at(90) < at(5) - 0.5, 'a sideways head should lose clearly more than 0.19 pt')
})

test('noise-level detail must not earn full sharpness credit (blur hidden by grain)', () => {
  // measured: blur(4px)+gaussian noise s12 -> detail 25.5, sharpness credit 1.0, score 9.5
  // vs blur(4px) alone -> detail ~2, credit 0, score 5.5
  const noisyBlur = evaluate({ ...clean, detail: 25.5, cheekDetail: 24, busy: 0.2 })
  const crisp = evaluate(clean)
  assert.ok(noisyBlur.rows[1].credit < 1, 'sharpness credit ' + noisyBlur.rows[1].credit + ' for detail 25.5 (crisp portrait is 9)')
  assert.ok(noisyBlur.score < crisp.score)
})

test('collage signal blocks and caps at 3 whatever else is good', () => {
  const r = evaluate({ ...clean, panels: 3 })
  assert.deepEqual(ids(r).filter((x) => x === 'collage'), ['collage'])
  assert.equal(r.role, 'skip')
  assert.ok(r.score <= 3)
})

test('the collage wording reports the detected panel count (not a guess)', () => {
  const r = integrity({ ...clean, panels: 9 })
  assert.match(r.signals.find((s) => s.id === 'collage').text, /collage of 9 pictures/)
})

test('fuzz: 6000 random metrics never produce a NaN, a bad range or a blocked lead photo', () => {
  let s = 987654321
  const R = () => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 4294967296
  const U = (a, b) => a + (b - a) * R()
  for (let i = 0; i < 6000; i++) {
    const count = Math.floor(U(0, 6.99))
    const m = {
      ...clean,
      width: Math.floor(U(1, 6000)), height: Math.floor(U(1, 6000)), count, bgPeople: Math.floor(U(0, 4)),
      size: count ? U(0.01, 1.2) : 0, cx: R(), cy: R(), eyeY: R(), offset: U(0, 0.5), yaw: U(0, 90), pitch: U(0, 90), roll: U(0, 180),
      smile: R(), blink: R(), frown: R(), jaw: R(), gazeH: U(-1, 1), gazeV: U(-1, 1), eyeRatio: U(0, 2), hi: U(0, 255), range: U(0, 255),
      clipped: R(), balance: U(0, 2), detail: R() < 0.2 ? U(0, 200) : U(0, 12), cheekDetail: U(0, 100), busy: U(0, 1), bgShare: R(),
      confidence: R(), panels: Math.floor(U(1, 12)), hasLm: R() < 0.8, cut: R() < 0.2,
      identity: R() < 0.2 ? undefined : { distance: R() < 0.15 ? null : U(0, 1.2), faces: 1, unreadable: R() < 0.1 },
      mod: R() < 0.1 ? null : { explicit: R() < 0.1 ? U(0.5, 1) : R() * 0.2, sexy: R() },
      exif: R() < 0.5 ? {} : { make: 'X', software: R() < 0.3 ? 'Photoshop' : '', ageYears: U(0, 12), year: 2015 },
      aiMark: R() < 0.05 ? 'midjourney' : '',
    }
    const flags = { cover: R() < 0.1, old: R() < 0.1, unsafe: R() < 0.1 }
    let r
    try {
      r = evaluate(m, flags)
    } catch (e) {
      assert.fail('evaluate threw for ' + JSON.stringify(m) + ': ' + e.message)
    }
    assert.ok(Number.isFinite(r.score) && r.score >= 0 && r.score <= 10, 'score ' + r.score)
    for (const row of r.rows) assert.ok(Number.isFinite(row.points) && row.credit >= 0 && row.credit <= 1, row.name)
    if (r.blocked) assert.equal(r.role, 'skip')
    if (r.role === 'main') assert.equal(r.integrity.level, 'clear')
    if (!m.count) assert.ok(r.score <= 2, 'no face scored ' + r.score)
    for (const p of r.plan) assert.ok(p.after <= 9.5 && Number.isFinite(p.after))
    if (r.blocked) assert.equal(r.potential, null)
  }
})

test('rank: a blocked photo is never ranked above an unblocked one', () => {
  const a = evaluate(clean)
  const b = evaluate({ ...clean, panels: 3 })
  const c = evaluate({ ...clean, detail: 3 })
  const order = rank([{ id: 0, ...b }, { id: 1, ...c }, { id: 2, ...a }]).map((x) => x.id)
  assert.deepEqual(order, [2, 1, 0])
})
