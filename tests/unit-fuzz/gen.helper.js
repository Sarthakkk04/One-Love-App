// Shared helpers for the score.js fuzz tests: seeded PRNG, metric generators,
// deep utilities. No Math.random anywhere, every run is reproducible.
import { evaluate, spec } from '../../score.js'

// mulberry32: tiny, fast, good enough for fuzzing.
export function prng(seed) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const r = {
    next,
    range: (lo, hi) => lo + (hi - lo) * next(),
    int: (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()),
    bool: (p = 0.5) => next() < p,
    pick: (arr) => arr[Math.floor(next() * arr.length)],
  }
  return r
}

export const NUMERIC_FIELDS = [
  'count', 'bgPeople', 'width', 'height', 'size', 'cx', 'cy', 'eyeY', 'offset',
  'yaw', 'pitch', 'roll', 'smile', 'blink', 'frown', 'jaw', 'gazeH', 'gazeV',
  'eyeRatio', 'hi', 'range', 'clipped', 'balance', 'detail', 'cheekDetail',
  'busy', 'bgShare', 'confidence', 'panels',
]

const SOFTWARE = [
  '', 'Adobe Photoshop 25', 'Lightroom', 'Facetune', 'Snapseed', 'Canva',
  'Midjourney', 'Stable Diffusion', 'DALL-E 3', 'Adobe Firefly', 'GIMP 2.10',
  'iOS 17.2', 'Samsung Camera', 'Pixel Camera', 'Remini', 'PicsArt', 'Meitu',
]
const MIMES = ['image/jpeg', 'image/png', 'image/webp', '']
const DIMS = [
  [1170, 2532], [2532, 1170], [1080, 1920], [1920, 1080], [720, 1280],
  [400, 400], [399, 2000], [3000, 4000], [64, 64], [600, 600], [1080, 2400],
]

// Plausible output of analysis.js: finite, in the ranges the analyser produces.
export function realistic(R) {
  const count = R.pick([0, 1, 1, 1, 1, 1, 2, 3, R.int(0, 10)])
  const solo = count === 1
  const [w0, h0] = R.bool(0.4)
    ? R.pick(DIMS)
    : [R.int(100, 6000), R.int(100, 6000)]
  const m = {
    count,
    bgPeople: R.bool(0.2) ? R.int(0, 4) : 0,
    hasLm: R.bool(0.85),
    width: w0,
    height: h0,
    size: R.bool(0.1) ? R.range(0, 1.2) : R.range(0.03, 0.6),
    shot: R.pick(['portrait', 'half-body', 'full-body', 'close-up']),
    cx: R.range(0, 1),
    cy: R.range(0, 1),
    eyeY: R.range(0, 1),
    offset: R.range(0, 0.5),
    cut: R.bool(0.15),
    yaw: R.bool(0.3) ? R.range(0, 90) : R.range(0, 15),
    pitch: R.bool(0.3) ? R.range(0, 60) : R.range(0, 10),
    roll: R.bool(0.3) ? R.range(0, 45) : R.range(0, 8),
    smile: R.range(0, 1),
    blink: R.bool(0.15) ? R.range(0.5, 1) : R.range(0, 0.4),
    frown: R.range(0, 0.7),
    jaw: R.range(0, 0.7),
    gazeH: R.range(-1, 1) * (R.bool(0.5) ? 0.2 : 1),
    gazeV: R.range(-1, 1) * (R.bool(0.5) ? 0.2 : 1),
    eyeRatio: R.range(0.2, 1.3),
    hi: R.range(0, 255),
    range: R.range(0, 255),
    clipped: R.bool(0.2) ? R.range(0, 0.6) : R.range(0, 0.05),
    balance: R.range(0, 1),
    detail: R.bool(0.2) ? R.range(0, 1.5) : R.range(0, 14),
    cheekDetail: R.range(0, 14),
    busy: R.range(0, 0.5),
    bgShare: R.range(0, 1),
    confidence: R.range(0, 1),
  }
  if (R.bool(0.3)) m.panels = R.pick([1, 1, 2, 3, 4])
  if (R.bool(0.1)) m.aiMark = R.pick(['c2pa', 'SynthID', 'AI generated'])
  if (R.bool(0.1)) m.dup = R.int(0, 2)
  if (R.bool(0.7)) m.mime = R.pick(MIMES)
  if (R.bool(0.75)) {
    const e = {}
    if (R.bool(0.7)) e.make = R.pick(['Apple', 'samsung', 'Google'])
    if (R.bool(0.7)) e.model = R.pick(['iPhone 15', 'SM-S918B', 'Pixel 8'])
    if (R.bool(0.4)) e.software = R.pick(SOFTWARE)
    if (R.bool(0.6)) {
      e.ageYears = R.bool(0.3) ? R.range(0, 12) : R.range(0, 3.2)
      e.year = 2026 - Math.floor(e.ageYears)
    }
    m.exif = e
  }
  if (R.bool(0.3))
    m.mod = {
      explicit: R.bool(0.15) ? R.range(0.5, 1) : R.range(0, 0.5),
      sexy: R.range(0, 1),
      explicit_ok: R.bool(0.3),
    }
  if (R.bool(0.6)) {
    const kind = R.int(0, 6)
    m.identity =
      kind === 0
        ? { distance: null, faces: 0, unreadable: true }
        : kind === 1
          ? { distance: null, faces: 0, unreadable: false }
          : kind === 2
            ? { distance: R.range(0.15, 0.45), faces: 1, unreadable: false }
            : kind === 3
              ? { distance: R.range(0.45, 0.55), faces: 1, unreadable: false }
              : kind === 4
                ? { distance: R.range(0.55, 1.2), faces: 1, unreadable: false }
                : { distance: pickEdge(R), faces: 1, unreadable: R.bool(0.2) }
  }
  void solo
  return m
}
function pickEdge(R) {
  return R.pick([0, 0.45, 0.4500001, 0.55, 0.5500001, 5, 1e9, 0.4499999])
}

export function flagsOf(R) {
  return {
    cover: R.bool(0.12),
    old: R.bool(0.1),
    unsafe: R.bool(0.06),
  }
}

// Garbage in: NaN, +-Infinity, negatives, huge, wrong types, missing.
const WEIRD = [NaN, Infinity, -Infinity, -1, -1e9, 1e9, 0, -0, 1e-12, 5e-324, Number.MAX_VALUE, 2 ** 53]
export function hostile(R) {
  const m = realistic(R)
  for (const k of NUMERIC_FIELDS) {
    const p = R.next()
    if (p < 0.12) m[k] = R.pick(WEIRD)
    else if (p < 0.16) delete m[k]
  }
  if (R.bool(0.1)) m.identity = { distance: R.pick(WEIRD) }
  if (R.bool(0.05)) m.identity = {}
  if (R.bool(0.05)) m.exif = { ageYears: R.pick(WEIRD), year: R.pick(WEIRD) }
  if (R.bool(0.05)) m.mod = { explicit: R.pick(WEIRD), sexy: R.pick(WEIRD) }
  return m
}

export function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o)) deepFreeze(v)
  }
  return o
}
export const clone = (o) => structuredClone(o)

// Path of the first non-finite number found, or null.
export function findNonFinite(o, path = '$') {
  if (typeof o === 'number') return Number.isFinite(o) ? null : path
  if (o && typeof o === 'object') {
    for (const [k, v] of Object.entries(o)) {
      const p = findNonFinite(v, path + '.' + k)
      if (p) return p
    }
  }
  return null
}
// Any string containing NaN / undefined / Infinity (user-visible garbage).
export function findBadText(o, path = '$') {
  if (typeof o === 'string')
    return /\bNaN\b|undefined|\bInfinity\b|\[object/.test(o) ? path + ' = ' + JSON.stringify(o) : null
  if (o && typeof o === 'object') {
    for (const [k, v] of Object.entries(o)) {
      const p = findBadText(v, path + '.' + k)
      if (p) return p
    }
  }
  return null
}

export const SPEC_NAMES = spec.map((s) => s.name)
export const ev = (m, f) => evaluate(clone(m), { ...f })
// Build a result item the way server.mjs does.
export const item = (id, m, f) => ({ id, ...evaluate(clone(m), { ...f }) })

export const GOOD = {
  count: 1, bgPeople: 0, hasLm: true, width: 1200, height: 1500, size: 0.4,
  shot: 'portrait', cx: 0.5, cy: 0.42, eyeY: 0.4, offset: 0.02, cut: false,
  yaw: 3, pitch: 4, roll: 3, smile: 0.6, blink: 0.1, frown: 0, jaw: 0,
  gazeH: 0.05, gazeV: 0, eyeRatio: 0.6, hi: 175, range: 110, clipped: 0,
  balance: 0.08, detail: 7, cheekDetail: 5, busy: 0.03, bgShare: 0.3,
  confidence: 1,
  exif: { make: 'Apple', model: 'iPhone 15', year: 2026, ageYears: 0.2 },
}
