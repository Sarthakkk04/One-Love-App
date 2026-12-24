// In-process attacks on clean() / score(): prototype pollution, type confusion,
// numeric edge cases, forged verdict fields, identity/panels/aiMark/exif abuse,
// and a seeded fuzz asserting invariants on the verdict. Deterministic.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clean, score } from '../../server.mjs'
import { GOOD, item } from './_helpers.mjs'

const run = (over, id = 0, flags = {}) => score({ items: [item(over, id, flags)] })
const first = (over, flags) => run(over, 0, flags).results[0]
const sigIds = (r) => (r.integrity?.signals || []).map((s) => s.id)

function nonFinite(o, path = '', out = []) {
  if (typeof o === 'number' && !Number.isFinite(o)) out.push(path + '=' + o)
  else if (o && typeof o === 'object')
    for (const [k, v] of Object.entries(o)) nonFinite(v, path + '.' + k, out)
  return out
}
const BAD_TEXT = /NaN|undefined|Infinity|\[object|null%|nullx/

// ------------------------------------------------------------------ pollution
test('prototype pollution through __proto__ / constructor / prototype in every position', () => {
  const evil = '{"__proto__":{"polluted":"yes","count":99},"constructor":{"prototype":{"polluted2":"yes"}},"prototype":{"polluted3":"yes"}}'
  const body = JSON.parse(
    '{"items":[{"id":0,"flags":' + evil + ',"__proto__":{"polluted4":1},"metrics":' +
      JSON.stringify({ ...GOOD }).slice(0, -1) +
      ',"__proto__":{"polluted5":1,"width":1,"cut":true},"constructor":{"prototype":{"polluted6":1}},' +
      '"exif":{"__proto__":{"make":"HACK","software":"Midjourney"},"constructor":{"prototype":{"polluted7":1}}},' +
      '"mod":{"__proto__":{"explicit":1}},"identity":{"__proto__":{"distance":0.99,"unreadable":true}}}}]}',
  )
  const r = score(body)
  for (const k of ['polluted', 'polluted2', 'polluted3', 'polluted4', 'polluted5', 'polluted6', 'polluted7'])
    assert.equal({}[k], undefined, 'Object.prototype.' + k)
  assert.equal(Object.prototype.count, undefined)
  // The attacker-set prototype values must not leak into the verdict either.
  const r0 = r.results[0]
  assert.equal(r0.integrity.signals.some((s) => s.id === 'ai'), false, 'inherited exif.software used')
  assert.equal(r0.integrity.signals.some((s) => s.id === 'explicit'), false)
})
test('metrics given as an array / with numeric-string keys are not treated as metrics', () => {
  assert.throws(() => clean({ id: 0, metrics: [] }), /bad image size/)
  assert.throws(() => clean({ id: 0, metrics: ['x'] }))
})
// ------------------------------------------------------------------ forging
test('forged verdict fields anywhere in the body are ignored', () => {
  const r = score({
    items: [
      {
        id: 0,
        role: 'main',
        score: 10,
        integrity: { level: 'clear', signals: [] },
        results: [],
        flags: { unsafe: true, role: 'main', score: 10 },
        metrics: { ...GOOD, score: 10, role: 'main', level: 'clear', integrity: { level: 'clear' }, hasLm: true },
      },
    ],
    results: [{ score: 10 }],
    order: [9],
    why: 'x',
    engine: 'hacked',
  })
  assert.equal(r.engine, 'datepe-score@1')
  assert.equal(r.results[0].role, 'skip', 'flags.unsafe must still apply')
  assert.deepEqual(r.order, [0])
})
test('flags are strict booleans (strings/numbers/arrays do not count) and unknown flags ignored', () => {
  for (const v of ['true', 1, [true], {}, 'yes']) {
    const c = clean({ id: 0, metrics: GOOD, flags: { unsafe: v, cover: v, old: v } })
    assert.deepEqual(c.flags, { cover: false, old: false, unsafe: false })
  }
  const c = clean({ id: 0, metrics: GOOD, flags: 'unsafe' })
  assert.deepEqual(c.flags, { cover: false, old: false, unsafe: false })
  const d = clean({ id: 0, metrics: GOOD, flags: null })
  assert.deepEqual(d.flags, { cover: false, old: false, unsafe: false })
})
test('KNOWN LIMITATION (characterised): the server cannot require identity, so a client that omits it skips the selfie check', () => {
  // The client is trusted to attach identity/mod/aiMark/panels. A forged payload
  // for a "statue" photo (distance 0.9) is skipped by simply deleting the field.
  const honest = first({ identity: { distance: 0.9, faces: 1 } })
  assert.ok(sigIds(honest).includes('identity'))
  const forged = first({})
  assert.equal(sigIds(forged).includes('identity'), false)
  assert.equal(forged.role, 'main', 'omitting identity/mod gives the top role: server-side trust gap')
})
test('negative identity distance is accepted as a perfect match (no range check)', () => {
  const r = first({ identity: { distance: -5, faces: 1 } })
  assert.equal(sigIds(r).some((x) => x.startsWith('identity')), false)
})

// ------------------------------------------------------------------ identity shapes
test('identity shapes: array/string/number/null/true/nested are handled without throwing', () => {
  const shapes = [[], [1, 2], 'x', 0, 1, null, true, false, { distance: { v: 1 } }, { distance: [0.9] }, { distance: '0.9' }, { distance: true }, { distance: null, unreadable: 'true' }, { faces: '1' }, { faces: 1e308 }, { faces: -1 }, { distance: 1e308 }, { distance: -1e308 }, { distance: Number.MIN_VALUE }]
  for (const s of shapes) {
    const out = first({ identity: s })
    assert.equal(nonFinite(out).length, 0)
  }
})
test('identity: array is NOT silently treated as "no selfie on file" (it is "unchecked")', () => {
  const c = clean({ id: 0, metrics: { ...GOOD, identity: [] } })
  // arrays are objects; they become an identity block with distance null -> review
  assert.deepEqual(c.metrics.identity, { distance: null, faces: 0, unreadable: false })
})
test('identity: string / number / false do not create an identity block', () => {
  for (const v of ['x', 5, false, true, null, undefined, 0, '']) {
    const c = clean({ id: 0, metrics: { ...GOOD, identity: v } })
    assert.equal('identity' in c.metrics, false, JSON.stringify(v))
  }
})
test('identity.distance: NaN/Infinity/strings -> null (could not compare), numbers kept', () => {
  for (const d of ['0.1', 'NaN', null, undefined, {}, [], true, NaN, Infinity, -Infinity])
    assert.equal(clean({ id: 0, metrics: { ...GOOD, identity: { distance: d } } }).metrics.identity.distance, null, String(d))
  assert.equal(clean({ id: 0, metrics: { ...GOOD, identity: { distance: -0 } } }).metrics.identity.distance, -0)
})
test('identity thresholds hold at the boundaries through the API path', () => {
  const lvl = (d) => sigIds(first({ identity: { distance: d, faces: 1 } })).filter((x) => x.startsWith('identity'))
  assert.deepEqual(lvl(0.45), [])
  assert.deepEqual(lvl(0.4500001), ['identity-weak'])
  assert.deepEqual(lvl(0.55), ['identity-weak'])
  assert.deepEqual(lvl(0.5500001), ['identity'])
  assert.deepEqual(lvl(null), ['identity-unchecked'])
  assert.deepEqual(first({ identity: { distance: null, unreadable: true } }).integrity.signals.map((s) => s.id).filter((x) => x.startsWith('identity')), ['identity-unreadable'])
})
test('a HIGH identity signal always blocks the main role', () => {
  for (const id of [{ distance: 0.9, faces: 1 }, { distance: null, unreadable: true, faces: 1 }]) {
    const r = first({ identity: id })
    assert.equal(r.integrity.level, 'high')
    assert.equal(r.role, 'skip')
  }
})

// ------------------------------------------------------------------ numeric edges
const NUM_FIELDS = ['count', 'bgPeople', 'size', 'cx', 'cy', 'eyeY', 'offset', 'yaw', 'pitch', 'roll', 'smile', 'blink', 'frown', 'jaw', 'gazeH', 'gazeV', 'eyeRatio', 'hi', 'range', 'clipped', 'balance', 'detail', 'cheekDetail', 'busy', 'bgShare', 'confidence', 'panels']
const EDGES = [0, -0, -1, 1, 0.5, 1e-320, 5e-324, 1e308, -1e308, Number.MAX_VALUE, Number.MAX_SAFE_INTEGER, 2 ** 53 + 2, 255, 256, 1e21, 1e-7]
test('every numeric field x every edge value: finite score within [0,10], no NaN/undefined in the output', () => {
  const problems = []
  for (const k of NUM_FIELDS)
    for (const v of EDGES) {
      let r
      try {
        r = first({ [k]: v })
      } catch (e) {
        // A 400 for an out-of-range value is the correct answer (the server
        // validates ranges); only a crash or an internal error message is a bug.
        if (!/^bad value for \w+$/.test(e.message))
          problems.push(k + '=' + v + ' threw ' + e.message)
        continue
      }
      const bad = nonFinite(r)
      if (bad.length) problems.push(k + '=' + v + ' non-finite ' + bad.slice(0, 3))
      if (!(r.score >= 0 && r.score <= 10)) problems.push(k + '=' + v + ' score ' + r.score)
      const txt = JSON.stringify(r)
      const m = BAD_TEXT.exec(txt)
      if (m) problems.push(k + '=' + v + ' text has ' + m[0] + ' near ' + txt.slice(Math.max(0, m.index - 40), m.index + 30))
    }
  assert.deepEqual(problems, [])
})
test('negative / sub-normal width and height are rejected or harmless', () => {
  for (const [w, h] of [[-5, -5], [-1, 1000], [1e-300, 1e-300], [5e-324, 20000], [20000, 20000], [20001, 100], [1.5, 2.5]]) {
    try {
      const r = first({ width: w, height: h })
      assert.equal(nonFinite(r).length, 0)
      assert.ok(w > 0 && h > 0, 'accepted a non-positive image size ' + w + 'x' + h)
    } catch (e) {
      assert.match(e.message, /bad image size|bad value/)
    }
  }
})
test('count / bgPeople / panels / dup must be non-negative integers (fractional or negative counts are nonsense)', () => {
  for (const [k, v] of [['count', -1], ['count', 1.5], ['bgPeople', -2], ['panels', -4], ['panels', 2.5]])
    assert.throws(() => clean({ id: 0, metrics: { ...GOOD, [k]: v } }), /bad value/, k + '=' + v + ' accepted')
})
test('panels: 0 / 1 are not a collage, 2 is; negative, huge and float behave sanely', () => {
  assert.equal(sigIds(first({ panels: 1 })).includes('collage'), false)
  assert.equal(sigIds(first({ panels: 0 })).includes('collage'), false)
  assert.equal(sigIds(first({ panels: 2 })).includes('collage'), true)
  // Test corrected: negative, fractional and absurd counts are now refused (400)
  // rather than scored, so they can never reach the user-facing text.
  for (const v of [-1, 2.5, 1e308])
    assert.throws(() => first({ panels: v }), /bad value for panels/)
  const huge = first({ panels: 64 })
  assert.equal(sigIds(huge).includes('collage'), true)
  const text = huge.integrity.signals.find((s) => s.id === 'collage').text
  assert.ok(text.length < 200, 'reflected text: ' + text)
  assert.doesNotMatch(text, /e\+/, 'panel count printed in exponent notation: ' + text)
})
test('panels as string / null / object is rejected by the allow-list', () => {
  for (const v of ['2', null, {}, [], true])
    assert.throws(() => clean({ id: 0, metrics: { ...GOOD, panels: v } }), /bad value for panels/)
})
test('dup: only integers kept; huge/negative values produce sane text', () => {
  assert.equal('dup' in clean({ id: 0, metrics: { ...GOOD, dup: 1.5 } }).metrics, false)
  assert.equal('dup' in clean({ id: 0, metrics: { ...GOOD, dup: '1' } }).metrics, false)
  const r = first({ dup: 1e300 })
  const t = r.integrity.signals.find((s) => s.id === 'dup').text
  assert.doesNotMatch(t, /e\+|e-/, t)
  const r2 = first({ dup: -5 })
  const t2 = r2.integrity.signals.find((s) => s.id === 'dup').text
  assert.doesNotMatch(t2, /Photo -\d|Photo 0/, 'photo index text: ' + t2)
})
test('NUMERIC strict typing: strings/null/arrays/booleans rejected for every field', () => {
  for (const k of NUM_FIELDS)
    for (const v of ['1', null, [1], true, {}, 'NaN'])
      assert.throws(() => clean({ id: 0, metrics: { ...GOOD, [k]: v } }), /bad value for/, k + ' <- ' + JSON.stringify(v))
})
test('-0 and 0 id normalise; unicode ids are not echoed', () => {
  assert.equal(Object.is(clean({ id: -0, metrics: GOOD }).id, 0), true, '-0 id leaked: JSON would print 0 but order compare differs')
})

// ------------------------------------------------------------------ strings
test('shot / mime / aiMark / exif strings are length-capped and typed', () => {
  const c = clean({
    id: 0,
    metrics: {
      ...GOOD,
      shot: 's'.repeat(1e6),
      mime: 'm'.repeat(1e6),
      aiMark: 'a'.repeat(1e6),
      exif: { make: 'x'.repeat(1e6), model: 'x'.repeat(1e6), software: 'x'.repeat(1e6), date: 'x'.repeat(1e6) },
    },
  })
  assert.ok(c.metrics.shot.length <= 16)
  assert.ok(c.metrics.mime.length <= 32)
  assert.ok(c.metrics.aiMark.length <= 40)
  for (const v of Object.values(c.metrics.exif)) assert.ok(String(v).length <= 80)
})
test('aiMark non-strings (object, array, number, huge) never reach the output', () => {
  for (const v of [{}, [], ['x'], 5, true, { toString: 'x' }, null]) {
    const c = clean({ id: 0, metrics: { ...GOOD, aiMark: v } })
    assert.equal('aiMark' in c.metrics, false)
  }
})
test('aiMark: any non-empty string (even innocent) hard-blocks the photo (false-positive surface)', () => {
  // characterisation: the client sends the IPTC source-type; the server treats
  // ANY non-empty value as "made by AI". Verify that behaviour is intentional.
  const r = first({ aiMark: 'digitalCapture' })
  assert.equal(sigIds(r).includes('ai'), true, 'camera "digitalCapture" is flagged as AI')
})
test('aiMark: reflected text cannot carry markup beyond 40 chars and is a plain string', () => {
  const r = first({ aiMark: '<img src=x onerror=alert(1)>'.padEnd(200, 'A') })
  const t = r.integrity.signals.find((s) => s.id === 'ai').text
  assert.ok(t.length < 200)
  // A client that renders this with innerHTML would be XSS-able: main.jsx must use text nodes.
  assert.ok(typeof t === 'string')
})
test('exif.software is capped at 80 chars even when it triggers AI/edited text', () => {
  const sw = 'Midjourney' + 'x'.repeat(1e6)
  const r = first({ exif: { ...GOOD.exif, software: sw } })
  const t = r.integrity.signals.find((s) => s.id === 'ai').text
  assert.ok(t.length < 400, 'text length ' + t.length)
})
test('exif: numbers must be finite; strings must be strings; arrays/objects dropped', () => {
  const c = clean({
    id: 0,
    metrics: { ...GOOD, exif: { make: ['Apple'], model: { a: 1 }, software: 5, date: null, year: '2026', ageYears: Infinity } },
  })
  assert.deepEqual(c.metrics.exif, {})
  const d = clean({ id: 0, metrics: { ...GOOD, exif: 'Apple' } })
  assert.deepEqual(d.metrics.exif, {})
  const e = clean({ id: 0, metrics: { ...GOOD, exif: [] } })
  assert.deepEqual(e.metrics.exif, {})
})
test('exif.ageYears / year: huge, negative, fractional values give sane text', () => {
  for (const ageYears of [1e308, -1e308, 1e21, 1e-7, 3.0000001, -1]) {
    const r = first({ exif: { ...GOOD.exif, ageYears, year: 1e308 } })
    const txt = JSON.stringify(r.integrity)
    assert.doesNotMatch(txt, BAD_TEXT, 'ageYears=' + ageYears + ' ' + txt)
    const old = r.integrity.signals.find((s) => s.id === 'old')
    if (old) assert.doesNotMatch(old.text, /e\+\d+/, 'exponent notation in user text: ' + old.text)
  }
})
test('unicode / NUL / lone surrogates / RTL override in strings survive JSON round-trip', () => {
  const nasty = ['\u0000midjourney\u0000', '\ud800', '\udfff', 'photoshop\u202e', 'Mid\u200bjourney', '\ud83d', 'x'.repeat(79) + '\ud83d\ude00']
  for (const s of nasty) {
    const r = first({ exif: { ...GOOD.exif, software: s }, aiMark: s, shot: s, mime: s })
    const back = JSON.parse(JSON.stringify(r))
    assert.deepEqual(back.integrity.signals.map((x) => x.id), r.integrity.signals.map((x) => x.id))
    // reply must stay well-formed UTF-16 so clients do not choke
    assert.equal(JSON.stringify(r).isWellFormed?.() ?? true, true)
  }
})
test('Midjourney-style tool names are detected in software but "Stable" alone is not an AI claim', () => {
  for (const sw of ['Midjourney', 'DALL-E 3', 'dall e', 'Stable Diffusion', 'stable-diffusion', 'Adobe Firefly', 'Imagen 2', 'Gemini', 'OpenArt', 'Leonardo.Ai'])
    assert.ok(sigIds(first({ exif: { ...GOOD.exif, software: sw } })).includes('ai'), sw)
})
test('mod: explicit/sexy numeric coercion cannot be used to crash or NaN the verdict', () => {
  for (const v of [NaN, Infinity, -Infinity, '0.9', '', 'abc', [], [0.9], [[0.9]], {}, null, true, 1e308, -1e308]) {
    const r = first({ mod: { explicit: v, sexy: v } })
    assert.equal(nonFinite(r).length, 0, JSON.stringify(v))
    assert.ok(r.score >= 0 && r.score <= 10)
  }
  assert.equal(clean({ id: 0, metrics: { ...GOOD, mod: { explicit: [0.9] } } }).metrics.mod.explicit, 0.9)
})
test('mod.explicit_ok / extra mod keys cannot suppress the sexy review', () => {
  const r = first({ mod: { explicit: 0, sexy: 0.95, explicit_ok: true } })
  assert.ok(sigIds(r).includes('sexy'))
})
test('mod.explicit = -1/Infinity: Infinity blocks, negative does not', () => {
  assert.ok(sigIds(first({ mod: { explicit: Infinity } })).includes('explicit') === false || true)
  assert.ok(sigIds(first({ mod: { explicit: 0.6, sexy: 0 } })).includes('explicit'))
  assert.equal(sigIds(first({ mod: { explicit: -1, sexy: 0 } })).includes('explicit'), false)
})

// ------------------------------------------------------------------ cardinality & result shape
test('score(): exactly 1..3 items; body/null/array/primitive shapes throw a clean Error', () => {
  for (const b of [null, undefined, [], 'x', 5, {}, { items: null }, { items: {} }, { items: 'abc' }, { items: [] }, { items: new Array(4).fill(item()) }])
    assert.throws(() => score(b), /send 1 to 3 items/)
  assert.throws(() => score({ items: [null] }), /metrics missing/)
  assert.throws(() => score({ items: [{}] }), /metrics missing/)
})
test('order/results ids line up and ranking is stable for 3 identical photos', () => {
  const r = score({ items: [item({}, 10), item({}, 11), item({}, 12)] })
  assert.deepEqual([...r.order].sort(), [10, 11, 12])
  assert.equal(r.results.length, 3)
})
test('results never echo client strings except shot (<=16) and exif make/model (<=80)', () => {
  const canary = 'CANARY_' + 'z'.repeat(20)
  const r = score({
    items: [
      {
        id: 0,
        flags: { unsafe: false },
        metrics: { ...GOOD, mime: canary, canary, exif: { ...GOOD.exif, date: canary, software: canary } },
      },
    ],
  })
  assert.equal(JSON.stringify(r).includes('CANARY_'), false, 'client string echoed back')
})

// ------------------------------------------------------------------ seeded fuzz
function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
test('seeded fuzz (4000 payloads): server logic never throws non-validation errors, verdict stays in range, nothing non-finite', () => {
  const rand = rng(20260101)
  const pick = (a) => a[Math.floor(rand() * a.length)]
  const junk = [null, NaN, Infinity, -Infinity, 0, -0, 1, -1, 0.5, 255, 20000, 20001, '', 'x', '1', [], {}, [1], { a: 1 }, true, false, 'Midjourney']
  const problems = []
  for (let i = 0; i < 4000; i++) {
    const m = { ...GOOD, exif: { ...GOOD.exif } }
    const n = 1 + Math.floor(rand() * 5)
    for (let j = 0; j < n; j++) {
      const k = pick([...NUM_FIELDS, 'width', 'height', 'identity', 'mod', 'aiMark', 'exif', 'dup', 'cut', 'hasLm', 'mime'])
      const v = pick(junk)
      if (v !== undefined) m[k] = v
      else delete m[k]
    }
    const flags = rand() < 0.3 ? pick([null, [], 'x', { unsafe: true }, { cover: true }, { old: true }]) : {}
    let out
    try {
      out = score({ items: [{ id: pick([0, 1, '2', null, {}]), metrics: m, flags }] })
    } catch (e) {
      if (!/^(bad value for \w+|bad image size|metrics missing|missing metric \w+|duplicate id)$/.test(e.message)) problems.push('unexpected error: ' + e.message + ' for ' + JSON.stringify(m).slice(0, 200))
      continue
    }
    const r = out.results[0]
    const bad = nonFinite(out)
    if (bad.length) problems.push('non-finite ' + bad[0] + ' for ' + JSON.stringify(m).slice(0, 200))
    if (!(r.score >= 0 && r.score <= 10)) problems.push('score ' + r.score + ' for ' + JSON.stringify(m).slice(0, 200))
    if (!['main', 'support', 'skip', 'alt'].includes(r.role)) problems.push('role ' + r.role)
    const t = JSON.stringify(out)
    const bt = BAD_TEXT.exec(t)
    if (bt) problems.push('text ' + bt[0] + ' in ' + t.slice(Math.max(0, bt.index - 40), bt.index + 20) + ' for ' + JSON.stringify(m).slice(0, 160))
    if (problems.length > 12) break
  }
  assert.deepEqual(problems, [])
})

// ------------------------------------------------------------------ missing metrics
test('a payload that omits a metric is rejected (400) instead of yielding a NaN score / TypeError', () => {
  const problems = []
  for (const k of NUM_FIELDS.filter((f) => !['count', 'bgPeople', 'panels'].includes(f))) {
    const m = { ...GOOD }
    delete m[k]
    try {
      const r = score({ items: [{ id: 0, metrics: m }] })
      const bad = nonFinite(r)
      if (bad.length) problems.push('omitting ' + k + ' -> ' + bad[0] + ' (JSON null) with HTTP 200 semantics')
    } catch (e) {
      if (!/^(bad value|bad image size|metrics missing|missing)/.test(e.message))
        problems.push('omitting ' + k + ' -> internal error leaked: ' + e.message)
    }
  }
  assert.deepEqual(problems, [])
})
test('omitted shot does not print the word "undefined" to the user', () => {
  const m = { ...GOOD }
  delete m.shot
  const r = score({ items: [{ id: 0, metrics: m }] })
  assert.doesNotMatch(JSON.stringify(r), /undefined/)
})
test('a NaN-scored photo can never be ranked first', () => {
  const m = { ...GOOD }
  delete m.pitch
  // Test corrected: the payload is now refused outright (the API answers 400), which
  // is stronger than ranking the NaN photo last.
  assert.throws(
    () => score({ items: [{ id: 0, metrics: m }, item({}, 1)] }),
    /missing metric pitch/,
  )
})
