// Exact-threshold tests for every constant in score.js, plus a discontinuity
// scan that sweeps each continuous metric across its ramp.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, integrity, IDENTITY, MAIN_AT, USABLE_AT, MIN_SIDE } from '../../score.js'
import { GOOD, clone } from './gen.helper.js'

const ev = (over = {}, flags = {}) => evaluate({ ...clone(GOOD), ...over }, flags)
const row = (o, name) => o.rows.find((r) => r.name === name)
const ids = (o) => o.integrity.signals.map((s) => s.id)
const eps = 1e-7

test('constants are what the README documents', () => {
  assert.equal(MAIN_AT, 7.5)
  assert.equal(USABLE_AT, 6)
  assert.equal(MIN_SIDE, 400)
  assert.deepEqual(IDENTITY, { MATCH: 0.45, MISMATCH: 0.55 })
  assert.ok(IDENTITY.MATCH < IDENTITY.MISMATCH && IDENTITY.MISMATCH < 0.6)
})

// ---------------------------------------------------------------- identity
test('identity: exact thresholds 0.45 / 0.55 (strict greater-than on both)', () => {
  const at = (d) => ev({ identity: { distance: d, faces: 1, unreadable: false } })
  for (const d of [0, 0.25, 0.4499999, 0.45]) {
    const o = at(d)
    assert.equal(o.integrity.level, 'clear', 'd=' + d)
    assert.equal(o.role, 'main')
  }
  for (const d of [0.4500001, 0.5, 0.55]) {
    const o = at(d)
    assert.deepEqual(ids(o), ['identity-weak'], 'd=' + d)
    assert.equal(o.role, 'support')
    assert.equal(o.blocked, false)
  }
  for (const d of [0.5500001, 0.56, 0.6, 1, 1e9, Infinity]) {
    const o = at(d)
    assert.deepEqual(ids(o), ['identity'], 'd=' + d)
    assert.equal(o.role, 'skip')
    assert.equal(o.blocked, true)
    assert.ok(o.score <= 3 && o.potential === null)
  }
})

test('identity: null distance => unchecked (review, not blocked) unless unreadable (blocked)', () => {
  const unchecked = ev({ identity: { distance: null, faces: 0, unreadable: false } })
  assert.deepEqual(ids(unchecked), ['identity-unchecked'])
  assert.equal(unchecked.role, 'support')
  const unreadable = ev({ identity: { distance: null, faces: 0, unreadable: true } })
  assert.deepEqual(ids(unreadable), ['identity-unreadable'])
  assert.equal(unreadable.role, 'skip')
  assert.ok(unreadable.score <= 3)
  const undef = ev({ identity: {} })
  assert.deepEqual(ids(undef), ['identity-unchecked'])
  // no identity object at all (sample photos) => no identity signals whatsoever
  assert.deepEqual(ids(ev({})).filter((i) => i.startsWith('identity')), [])
})

test('identity: unreadable flag is ignored when a distance exists (distance wins)', () => {
  const o = ev({ identity: { distance: 0.3, faces: 1, unreadable: true } })
  assert.equal(o.integrity.level, 'clear')
})

test('identity: a numeric-looking distance that is NOT a finite number must fail closed (NaN / string / negative)', () => {
  // identity.closest() returns NaN if the first pair is NaN (corrupt stored selfie),
  // and every comparison with NaN is false, so NaN is silently treated as a perfect match.
  const nan = ev({ identity: { distance: NaN, faces: 1, unreadable: false } })
  assert.ok(ids(nan).some((i) => i.startsWith('identity')), 'NaN distance produced no identity signal: ' + JSON.stringify(ids(nan)) + ' role=' + nan.role)
  assert.notEqual(nan.role, 'main', 'a NaN distance lets a photo LEAD the profile')
})

// ---------------------------------------------------------------- size and pixels
test('MIN_SIDE: shortest edge 399 caps at 5; 400 does not; orientation does not matter', () => {
  for (const [w, h] of [[399, 2000], [2000, 399], [399, 399], [1, 5000]]) {
    const o = ev({ width: w, height: h })
    assert.ok(o.score <= 5, `${w}x${h} -> ${o.score}`)
    assert.notEqual(o.role, 'main')
  }
  for (const [w, h] of [[400, 2000], [2000, 400], [400, 400]]) {
    const o = ev({ width: w, height: h, size: 0.4 })
    assert.ok(!/too small/.test(o.capWhy), `${w}x${h} wrongly "too small": ${o.capWhy}`)
  }
  assert.ok(ev({ width: 400, height: 500 }).score > 5)
})

test('size 0.12 reliability boundary: blink > 0.55 only counts at size >= 0.12', () => {
  const a = ev({ size: 0.12, blink: 0.56 })
  const b = ev({ size: 0.1199999, blink: 0.56 })
  assert.match(row(a, 'Eye contact').reason, /closed/)
  assert.doesNotMatch(row(b, 'Eye contact').reason, /closed/)
  // blink exactly 0.55 is NOT closed (strict >)
  assert.doesNotMatch(row(ev({ blink: 0.55 }), 'Eye contact').reason, /closed/)
  assert.match(row(ev({ blink: 0.5500001 }), 'Eye contact').reason, /closed/)
})

test('size < 0.12 cap (6) switches on exactly at 0.12', () => {
  // use a big image so Resolution is not the limiting factor
  const small = ev({ size: 0.1199999 })
  const ok = ev({ size: 0.12 })
  assert.equal(small.cap, 6)
  assert.notEqual(ok.cap, 6)
})

test('MAIN_AT 7.5 and USABLE_AT 6: role flips exactly at the rounded score', () => {
  // Degrade several things together so the score walks 10 -> 4.9 through both thresholds.
  const seen = {}
  for (let t = 0; t <= 1; t += 0.0005) {
    const o = ev({
      busy: 0.03 + t * 0.5, offset: t * 0.5, yaw: t * 60, roll: t * 40,
      eyeY: 0.4 + t * 0.4, size: 0.4 - t * 0.2, smile: 0.6 - t * 0.6,
      detail: 7 - t * 4, balance: t,
    })
    seen[o.score] = o.role
  }
  for (const [s, role] of Object.entries(seen)) {
    const n = Number(s)
    if (n >= MAIN_AT) assert.equal(role, 'main', 'score ' + s)
    else if (n >= USABLE_AT) assert.equal(role, 'support', 'score ' + s)
    else assert.equal(role, 'skip', 'score ' + s)
  }
  assert.ok(seen['7.5'] === 'main' && seen['7.4'] === 'support' && seen['6'] === 'support' && seen['5.9'] === 'skip', 'scan must straddle 7.5 and 6')
})

test('a main-eligible score just under MAIN_AT with eye contact < 0.5 is support, never main', () => {
  const o = ev({ gazeH: 0.9, gazeV: 0.5, yaw: 30 })
  assert.ok(row(o, 'Eye contact').credit < 0.5)
  assert.notEqual(o.role, 'main')
})

test('size 0.2: lead needs size >= 0.2 exactly', () => {
  assert.equal(ev({ size: 0.2 }).role === 'main', ev({ size: 0.2 }).score >= MAIN_AT)
  const just = ev({ size: 0.1999999 })
  assert.notEqual(just.role, 'main')
})

// ---------------------------------------------------------------- exif age
test('ageYears: > 2 caps Authenticity at 0.55; > 3 adds the "old" review signal; exactly 2 and 3 do neither', () => {
  const mk = (ageYears) => ev({ exif: { make: 'Apple', model: 'iPhone', year: 2023, ageYears } })
  assert.equal(row(mk(2), 'Authenticity').credit, 1)
  assert.equal(row(mk(2.0000001), 'Authenticity').credit, 0.55)
  assert.ok(!ids(mk(3)).includes('old'))
  assert.ok(ids(mk(3.0000001)).includes('old'))
  assert.ok(!ids(mk(0)).includes('old'))
  // negative age (photo dated in the future) is not an error and not "old"
  assert.ok(!ids(mk(-5)).includes('old'))
  assert.equal(row(mk(-5), 'Authenticity').credit, 1)
})

test('ageYears between 2 and 3 lowers the score but never raises integrity level', () => {
  const o = ev({ exif: { make: 'Apple', model: 'iPhone', year: 2024, ageYears: 2.5 } })
  assert.equal(o.integrity.level, 'clear')
  assert.ok(o.score < ev({}).score)
})

// ---------------------------------------------------------------- pose ramps
test('Pose ramps: yaw 20->45, pitch 15->35, roll 8->25, exact endpoints and midpoints', () => {
  const pose = (over) => row(ev(over), 'Pose').credit
  const near = (a, b) => Math.abs(a - b) < 1e-9
  // all-neutral
  assert.ok(near(pose({ yaw: 0, pitch: 0, roll: 0 }), 1))
  assert.ok(near(pose({ yaw: 20 }), 1))
  assert.ok(near(pose({ yaw: 45 }), 0.5))
  assert.ok(near(pose({ yaw: 32.5 }), 0.75))
  assert.ok(near(pose({ yaw: 400 }), 0.5))
  assert.ok(near(pose({ pitch: 15 }), 1))
  assert.ok(near(pose({ pitch: 35 }), 0.75))
  assert.ok(near(pose({ roll: 8 }), 1))
  assert.ok(near(pose({ roll: 25 }), 0.75))
  assert.ok(near(pose({ yaw: 45, pitch: 35, roll: 25 }), 0))
})

test('Pose and Eye contact are unmeasured (0.5, neutral) without landmarks, and the extreme pose cannot go below 0', () => {
  const o = ev({ hasLm: false })
  assert.equal(row(o, 'Pose').credit, 0.5)
  assert.equal(row(o, 'Eye contact').credit, 0.5)
  assert.equal(row(o, 'Expression').credit, 0.5)
})

test('Eye contact: floor of 0.2 for away-gaze, 0.1 closed, 0.3 sunglasses, never above 1', () => {
  assert.equal(row(ev({ gazeH: 1, gazeV: 1, yaw: 90 }), 'Eye contact').credit, 0.2)
  assert.equal(row(ev({ blink: 0.9 }), 'Eye contact').credit, 0.1)
  assert.equal(row(ev({ eyeRatio: 0.2 }), 'Eye contact').credit, 0.3)
  assert.equal(row(ev({}), 'Eye contact').credit, 1)
})

// ---------------------------------------------------------------- eyes
test('sunglasses / shaded boundaries: eyeRatio 0.38 and 0.47, and size >= 0.08', () => {
  const face = (over) => row(ev(over), 'Face visibility').credit
  assert.equal(face({ eyeRatio: 0.3799999 }), 0.2)
  assert.equal(face({ eyeRatio: 0.38 }), 0.65)
  assert.equal(face({ eyeRatio: 0.4699999 }), 0.65)
  assert.equal(face({ eyeRatio: 0.47 }), 1)
  // sunglasses needs size >= 0.08: a smaller face with dark eyes is not called sunglasses
  assert.equal(face({ eyeRatio: 0.2, size: 0.0799999 }), 1)
  assert.equal(face({ eyeRatio: 0.2, size: 0.08 }), 0.2)
})

test('sunglasses cap is 5 and blocks lead; flag cover has the same cap', () => {
  assert.equal(ev({ eyeRatio: 0.2 }).cap, 5)
  assert.equal(ev({}, { cover: true }).cap, 5)
})

// ---------------------------------------------------------------- integrity thresholds
test('explicit: mod.explicit >= 0.6 is high; 0.5999999 is not; explicit_ok / sexy >= 0.8 is review', () => {
  assert.ok(ids(ev({ mod: { explicit: 0.6 } })).includes('explicit'))
  assert.ok(!ids(ev({ mod: { explicit: 0.5999999 } })).includes('explicit'))
  assert.equal(ev({ mod: { explicit: 0.6 } }).role, 'skip')
  assert.ok(ids(ev({ mod: { explicit: 0, sexy: 0.8 } })).includes('sexy'))
  assert.ok(!ids(ev({ mod: { explicit: 0, sexy: 0.7999999 } })).includes('sexy'))
  assert.ok(!ids(ev({ mod: { explicit: 0, sexy: 1, explicit_ok: true } })).includes('sexy'))
  // the user "unsafe" flag only fires when the model did not already (no duplicate signal)
  assert.equal(ids(ev({ mod: { explicit: 0.9 } }, { unsafe: true })).filter((i) => i === 'explicit').length, 1)
})

test('screenshot: exact device sizes (both orientations) and PNG ratio > 1.9, camera EXIF suppresses it', () => {
  const noCam = { exif: {} }
  assert.ok(ids(ev({ ...noCam, width: 1170, height: 2532 })).includes('screenshot'))
  assert.ok(ids(ev({ ...noCam, width: 2532, height: 1170 })).includes('screenshot'))
  assert.ok(!ids(ev({ ...noCam, width: 1171, height: 2532 })).includes('screenshot'))
  assert.ok(ids(ev({ ...noCam, mime: 'image/png', width: 1000, height: 1901 })).includes('screenshot'))
  assert.ok(!ids(ev({ ...noCam, mime: 'image/png', width: 1000, height: 1900 })).includes('screenshot'))
  assert.ok(!ids(ev({ ...noCam, mime: 'image/jpeg', width: 1000, height: 2500 })).includes('screenshot'))
  assert.ok(!ids(ev({ width: 1170, height: 2532 })).includes('screenshot')) // GOOD has camera EXIF
})

test('smooth skin: needs detail > 5 AND cheekDetail < 0.3*detail AND solo AND no camera', () => {
  const s = (over) => ids(ev({ exif: {}, ...over }))
  assert.ok(s({ detail: 5.0001, cheekDetail: 1 }).includes('smooth'))
  assert.ok(!s({ detail: 5, cheekDetail: 0 }).includes('smooth'))
  assert.ok(!s({ detail: 10, cheekDetail: 3 }).includes('smooth')) // exactly 0.3 -> strict
  assert.ok(s({ detail: 10, cheekDetail: 2.9999 }).includes('smooth'))
  assert.ok(!s({ detail: 10, cheekDetail: 1, count: 2 }).includes('smooth'))
  assert.ok(!ids(ev({ detail: 10, cheekDetail: 1 })).includes('smooth')) // has camera
})

test('collage / ai / dup / edited signal wiring', () => {
  assert.ok(ids(ev({ panels: 2 })).includes('collage'))
  assert.ok(!ids(ev({ panels: 1 })).includes('collage'))
  assert.ok(!ids(ev({ panels: 0 })).includes('collage'))
  assert.ok(!ids(ev({ panels: NaN })).includes('collage'))
  assert.ok(ids(ev({ aiMark: 'c2pa' })).includes('ai'))
  assert.ok(!ids(ev({ aiMark: '' })).includes('ai'))
  for (const sw of ['Midjourney v6', 'Stable Diffusion', 'stable-diffusion', 'DALL-E 3', 'dalle', 'Adobe Firefly', 'Imagen', 'Gemini', 'OpenArt', 'Leonardo.Ai'])
    assert.ok(ids(ev({ exif: { make: 'X', software: sw } })).includes('ai'), sw)
  assert.ok(ids(ev({ dup: 0 })).includes('dup')) // index 0 is a valid duplicate target
  assert.match(integrity({ ...clone(GOOD), dup: 0 }).signals.find((s) => s.id === 'dup').text, /Photo 1\b/)
  assert.ok(ids(ev({ exif: { make: 'X', software: 'Adobe Photoshop' } })).includes('edited'))
})

test('collage text on non-integer / absurd panel counts stays human readable', () => {
  const t = (p) => integrity({ ...clone(GOOD), panels: p }).signals.find((s) => s.id === 'collage')?.text
  assert.match(t(1.5), /collage of \d+ pictures/, 'non-integer panels leak into the text: ' + t(1.5))
})

// ---------------------------------------------------------------- weird counts
test('count: 0 / 2 / 10 follow the documented caps, non-integer or negative count never leads', () => {
  assert.equal(ev({ count: 0 }).cap, 2)
  assert.equal(ev({ count: 2 }).cap, 5)
  assert.equal(ev({ count: 10 }).cap, 5)
  for (const c of [-1, 0.5, 1.5, 2.5, 1e9]) {
    const o = ev({ count: c })
    assert.notEqual(o.role, 'main', 'count=' + c)
  }
})

// ---------------------------------------------------------------- discontinuity scan
function sweep(field, lo, hi, base = {}, steps = 4000) {
  const out = []
  for (let i = 0; i <= steps; i++) {
    const v = lo + ((hi - lo) * i) / steps
    out.push({ v, o: ev({ ...base, [field]: v }) })
  }
  return out
}
// raw (before caps) should be continuous: no jump bigger than `tol` between adjacent steps.
function jumps(list, tol) {
  const j = []
  for (let i = 1; i < list.length; i++) {
    const d = list[i].o.raw - list[i - 1].o.raw
    if (Math.abs(d) > tol) j.push({ at: +list[i].v.toFixed(5), d: +d.toFixed(3) })
  }
  return j
}

test('continuity: raw score moves smoothly across every ramp (no jump > 0.05 per 1/4000th of the range; smile/range tiers are intentional steps and excluded)', { todo: 'known scoring-policy limit, tracked in README' }, () => {
  const fields = {
    detail: [0, 8, { cheekDetail: 8 }],
    hi: [20, 140, {}],
    clipped: [0, 0.3, {}],
    balance: [0, 1, {}],
    busy: [0, 0.3, {}],
    size: [0.02, 1.05, {}],
    offset: [0, 0.5, {}],
    eyeY: [0.3, 0.9, {}],
    yaw: [0, 60, {}],
    pitch: [0, 50, {}],
    roll: [0, 40, {}],
    gazeH: [0, 1, {}],
    eyeRatio: [0.2, 0.6, {}],
    width: [200, 800, {}],
  }
  const bad = []
  for (const [f, [lo, hi, base]] of Object.entries(fields)) {
    const tol = 0.05
    for (const j of jumps(sweep(f, lo, hi, base), tol)) bad.push(f + ' @' + j.at + ' raw jump ' + j.d)
  }
  assert.equal(bad.length, 0, 'discontinuities in the raw score: ' + bad.slice(0, 12).join('; '))
})

test('cliffs: the user-facing score jumps by more than 1.0 only at the documented caps', { todo: 'known scoring-policy limit, tracked in README' }, () => {
  // detail 2.3 (blur cap 5.5), hi 65 (exposure cap 5.5), size 0.12 (cap 6), width 400 (MIN_SIDE),
  // eyeRatio 0.38 (sunglasses), blink 0.55 (closed eyes).
  const allowed = { detail: [2.304], hi: [65], size: [0.1204], width: [400.1], eyeRatio: [0.38], blink: [0.5505] }
  const bad = []
  const fields = { detail: [0, 8], hi: [20, 140], size: [0.02, 1.05], width: [200, 800], eyeRatio: [0.2, 0.6], blink: [0, 1] }
  for (const [f, [lo, hi]] of Object.entries(fields)) {
    const list = sweep(f, lo, hi, f === 'detail' ? { cheekDetail: 8 } : {}, 2000)
    for (let i = 1; i < list.length; i++) {
      const d = list[i].o.score - list[i - 1].o.score
      const near = allowed[f].some((a) => Math.abs(a - list[i].v) < (hi - lo) / 100)
      if (Math.abs(d) > 1.0 && !near) bad.push(f + ' @' + list[i].v.toFixed(4) + ' ' + list[i - 1].o.score + '->' + list[i].o.score)
    }
  }
  assert.equal(bad.length, 0, bad.slice(0, 12).join('; '))
})

test('cliff size: no single metric step may move the final score by more than 3 points (400 px vs 399 px is 4.8)', { todo: 'known scoring-policy limit, tracked in README' }, () => {
  const a = ev({ width: 399, height: 1500 }), b = ev({ width: 400, height: 1500 })
  assert.ok(b.score - a.score <= 3, `399px -> ${a.score}, 400px -> ${b.score}`)
  const c = ev({ eyeRatio: 0.3799 }), d = ev({ eyeRatio: 0.38 })
  assert.ok(d.score - c.score <= 3, `eyeRatio 0.3799 -> ${c.score}, 0.38 -> ${d.score}`)
})
test('smooth-skin cliff: a SHARPER photo must not score lower than a blurrier one (detail 5.0 -> 5.01 with low cheek detail, no EXIF)', { todo: 'known scoring-policy limit, tracked in README' }, () => {
  const at = (d) => ev({ exif: {}, detail: d, cheekDetail: 0.5, count: 1 })
  const a = at(4.99), b = at(5.01)
  assert.ok(b.raw >= a.raw - 1e-9, `raw drops ${a.raw.toFixed(3)} -> ${b.raw.toFixed(3)} as detail increases past 5`)
})



