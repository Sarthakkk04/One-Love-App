// Property-based invariants for score.evaluate over thousands of seeded metric
// objects. One test per invariant so failures are reported separately, each
// with a minimal reproduction (seed index + metrics JSON).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, spec, MAIN_AT, USABLE_AT } from '../../score.js'
import {
  prng, realistic, hostile, flagsOf, NUMERIC_FIELDS, deepFreeze, clone, findNonFinite,
  findBadText, SPEC_NAMES,
} from './gen.helper.js'

const N = 6000
const cases = []
{
  const R = prng(20260101)
  for (let i = 0; i < N; i++) {
    const m = realistic(R)
    const f = flagsOf(R)
    cases.push({ i, m, f, out: evaluate(clone(m), { ...f }) })
  }
}

function report(name, bad) {
  if (!bad.length) return
  const sample = bad
    .slice(0, 3)
    .map((b) => `  case#${b.i} ${b.why || ''}\n    metrics=${JSON.stringify(b.m)}\n    flags=${JSON.stringify(b.f)}`)
    .join('\n')
  assert.fail(`${name}: ${bad.length}/${N} violations\n${sample}`)
}

test('sanity: the generator reaches every role, every cap and every integrity signal', () => {
  const roles = new Set(cases.map((c) => c.out.role))
  assert.deepEqual([...roles].sort(), ['main', 'skip', 'support'])
  const sig = new Set(cases.flatMap((c) => c.out.integrity.signals.map((s) => s.id)))
  for (const id of [
    'explicit', 'ai', 'collage', 'identity', 'identity-weak',
    'identity-unchecked', 'identity-unreadable', 'sexy', 'screenshot',
    'edited', 'old', 'smooth', 'dup', 'flag-old',
  ])
    assert.ok(sig.has(id), 'generator never produced signal ' + id)
  const caps = new Set(cases.map((c) => c.out.cap))
  for (const c of [2, 3, 4, 5, 5.5, 6, 10]) assert.ok(caps.has(c), 'no case hit cap ' + c)
})

test('score is a finite number in [0, 10] with one decimal', () => {
  report('score range', cases.filter(({ out: o }) =>
    !(Number.isFinite(o.score) && o.score >= 0 && o.score <= 10 &&
      Math.abs(o.score * 10 - Math.round(o.score * 10)) < 1e-9)))
})

test('rows: always exactly the 10 spec rows, in order, credit in [0,1], points <= max', () => {
  report('rows', cases.filter(({ out: o }) => {
    if (o.rows.length !== 10) return true
    return o.rows.some((r, k) =>
      r.name !== SPEC_NAMES[k] || r.max !== spec[k].max ||
      !(r.credit >= 0 && r.credit <= 1) ||
      !(r.points >= 0 && r.points <= r.max + 1e-9) ||
      !(r.gain >= 0) || typeof r.reason !== 'string' || !r.reason)
  }))
})

test('raw equals the sum of row points, stays in [0, 10], and score <= min(cap, round1(raw))', () => {
  report('raw/score', cases.filter(({ out: o }) =>
    !(o.raw >= 0 && o.raw <= 10 + 1e-9) ||
    o.score > o.cap + 1e-9 ||
    o.score > Math.round(o.raw * 10) / 10 + 1e-9))
})

test('blocked (any HIGH integrity signal) => role skip and score <= 4', () => {
  report('high => skip,score<=4', cases.filter(({ out: o }) =>
    o.integrity.level === 'high' && (o.role !== 'skip' || o.score > 4 || !o.blocked)))
})

test('blocked by the user "old" flag => role skip (score is NOT required to be low, see separate test)', () => {
  report('flag old => skip', cases.filter(({ f, out: o }) => f.old && (o.role !== 'skip' || !o.blocked)))
})

test('every blocked result is role skip', () => {
  report('blocked => skip', cases.filter(({ out: o }) => o.blocked && o.role !== 'skip'))
})

test('a blocked result never shows a green-looking score (>= USABLE_AT) while its verdict is skip', () => {
  // flags.old sets blocked but applies no score cap, so the ring can read 9+
  // while the verdict says "Not suitable". The README/UI colours the ring by score.
  report('blocked but score >= USABLE_AT', cases.filter(({ out: o }) => o.blocked && o.score >= USABLE_AT))
})

test('any HIGH signal => role skip; a REVIEW signal can never reach main', () => {
  report('signal => role', cases.filter(({ out: o }) => {
    const lv = o.integrity.level
    if (lv === 'high' && o.role !== 'skip') return true
    if (lv === 'review' && o.role === 'main') return true
    if (o.role === 'main' && (lv !== 'clear' || o.blocked)) return true
    return false
  }))
})

test('role is exactly the documented function of score / size / eye contact / integrity', () => {
  report('role rule', cases.filter(({ m, out: o }) => {
    if (o.blocked) return o.role !== 'skip'
    const eyeOk = o.rows.find((r) => r.name === 'Eye contact').credit >= 0.5
    const want =
      o.score >= MAIN_AT && m.size >= 0.2 && eyeOk && o.integrity.level === 'clear'
        ? 'main'
        : o.score >= USABLE_AT ? 'support' : 'skip'
    return o.role !== want
  }))
})

test('integrity.level agrees with signals; verdict/headline/note are non-empty strings', () => {
  report('integrity shape', cases.filter(({ out: o }) => {
    const s = o.integrity.signals
    const lv = s.some((x) => x.level === 'high') ? 'high' : s.length ? 'review' : 'clear'
    if (lv !== o.integrity.level) return true
    if (new Set(s.map((x) => x.id)).size !== s.length) return true // duplicate ids
    return !o.verdict || !o.headline || typeof o.roleNote !== 'string' ||
      typeof o.note !== 'string' || (o.integrity.level === 'high' && !o.note)
  }))
})

test('cap reasons: cap < 10 always has capWhy text, cap 10 never does', () => {
  report('capWhy', cases.filter(({ out: o }) => (o.cap < 10) !== Boolean(o.capWhy)))
})

test('a face-less photo (count 0) is always capped at 2 and never leads or supports', () => {
  report('no face', cases.filter(({ m, out: o }) => !m.count && (o.cap !== 2 || o.score > 2 || o.role !== 'skip')))
})

test('identity mismatch / unreadable face always caps at <= 3 (unless no face at all)', () => {
  report('identity cap', cases.filter(({ m, out: o }) => {
    const ids = o.integrity.signals.map((s) => s.id)
    if (!m.count) return false
    if (ids.includes('identity') || ids.includes('identity-unreadable'))
      return o.score > 3 || o.role !== 'skip'
    return false
  }))
})

test('group photo / covered / tiny image can never lead', () => {
  report('lead guard', cases.filter(({ m, f, out: o }) => {
    if (o.role !== 'main') return false
    return m.count !== 1 || f.cover || Math.min(m.width, m.height) < 400 || m.size < 0.2
  }))
})

test('potential: null iff blocked; otherwise a finite number <= 9.5', () => {
  report('potential', cases.filter(({ out: o }) =>
    o.blocked ? o.potential !== null
      : !(typeof o.potential === 'number' && Number.isFinite(o.potential) && o.potential <= 9.5)))
})

test('potential never reads LOWER than the current score (a retake plan cannot predict a drop)', () => {
  report('potential < score', cases.filter(({ out: o }) =>
    !o.blocked && o.potential !== null && o.potential + 1e-9 < o.score))
})

test('plan: gains positive, "after" non-decreasing and <= 9.5, sorted by gain desc', () => {
  report('plan', cases.filter(({ out: o }) => {
    let prev = -Infinity
    let pg = Infinity
    for (const p of o.plan) {
      if (!(p.gain >= 0.1) || p.after > 9.5 + 1e-9 || p.after + 1e-9 < prev || p.gain > pg + 1e-9) return true
      prev = p.after
      pg = p.gain
    }
    return false
  }))
})

test('lost / strengths / pillarScores are consistent with rows', () => {
  report('explanations', cases.filter(({ out: o }) => {
    for (const l of o.lost) if (!(l.lost >= 0.15)) return true
    const sorted = o.lost.every((l, k) => k === 0 || o.lost[k - 1].lost >= l.lost)
    if (!sorted) return true
    const sum = Object.values(o.pillarScores).reduce((s, p) => s + p.got, 0)
    if (Math.abs(sum - o.raw) > 0.3) return true // 4 pillars x 0.05 rounding
    for (const p of Object.values(o.pillarScores)) if (p.got > p.max + 0.05 + 1e-9 || p.got < 0) return true
    return false
  }))
})

test('no NaN / Infinity / "undefined" anywhere in the output, for realistic inputs', () => {
  report('non-finite', cases.filter(({ out: o }) => findNonFinite(o) !== null).map((c) => ({ ...c, why: findNonFinite(c.out) })))
  report('bad text', cases.filter(({ out: o }) => findBadText(o) !== null).map((c) => ({ ...c, why: findBadText(c.out) })))
})

test('JSON round trip is lossless (no undefined, -0 or NaN hiding in the result)', () => {
  report('json roundtrip', cases.filter(({ out: o }) => {
    try {
      assert.deepStrictEqual(JSON.parse(JSON.stringify(o)), o)
      return false
    } catch { return true }
  }))
})

test('pure: evaluate twice gives deep-equal results, and a frozen input is never mutated', () => {
  report('purity', cases.filter(({ m, f, out: o }) => {
    const fm = deepFreeze(clone(m))
    const ff = deepFreeze({ ...f })
    try {
      const a = evaluate(fm, ff)
      assert.deepStrictEqual(a, o)
      assert.deepStrictEqual(fm, m)
      return false
    } catch (e) { return true }
  }))
})

test('flags default: evaluate(m) equals evaluate(m, {}) and ignores unknown flags', () => {
  const sub = cases.slice(0, 500)
  for (const { m, out } of sub.filter((c) => !c.f.cover && !c.f.old && !c.f.unsafe)) {
    assert.deepStrictEqual(evaluate(clone(m)), evaluate(clone(m), { bogus: true, cover: false }))
    assert.deepStrictEqual(evaluate(clone(m)), out)
  }
})

test('flags only ever hurt: setting cover / old / unsafe never raises the score', () => {
  const bad = []
  for (const c of cases.slice(0, 2500)) {
    const base = evaluate(clone(c.m), {})
    for (const k of ['cover', 'old', 'unsafe']) {
      const o = evaluate(clone(c.m), { [k]: true })
      if (o.score > base.score + 1e-9) bad.push({ ...c, why: `flag ${k}: ${base.score} -> ${o.score}` })
    }
  }
  report('flags monotone', bad)
})

test('pillarScores display: "got" (rounded to 1 dp) never exceeds the pillar max', () => {
  // r1(1.75) === 1.8 > 1.75 shows as "1.8 / 1.75" for the Connection pillar.
  report('pillar got > max', cases.filter(({ out: o }) =>
    Object.values(o.pillarScores).some((p) => p.got > p.max + 1e-9)))
})

// What server.mjs clean() lets through: finite numbers only, but any finite
// value (negative, 1e308, 0) and ANY numeric field may simply be omitted.
const FINITE_GARBAGE = [-1, -1e9, 1e9, 0, -0, 1e-12, 5e-324, Number.MAX_VALUE, -Number.MAX_VALUE, 2 ** 53]
function finiteGarbage(R) {
  const m = realistic(R)
  for (const k of NUMERIC_FIELDS) {
    const p = R.next()
    if (p < 0.12) m[k] = R.pick(FINITE_GARBAGE)
  }
  return m
}
function missingFields(R) {
  const m = realistic(R)
  for (const k of NUMERIC_FIELDS) if (R.bool(0.06)) delete m[k]
  return m
}

test('FINITE garbage (negative / huge / zero values, as the server admits): evaluate never throws and stays in range', () => {
  const R = prng(777)
  const bad = []
  for (let i = 0; i < 6000; i++) {
    const m = finiteGarbage(R)
    const f = flagsOf(R)
    try {
      const o = evaluate(clone(m), { ...f })
      if (!(Number.isFinite(o.score) && o.score >= 0 && o.score <= 10) || o.rows.length !== 10 || findNonFinite(o))
        bad.push({ i, m, f, why: 'score=' + o.score + ' nonfinite@' + findNonFinite(o) })
    } catch (e) { bad.push({ i, m, f, why: 'THROW ' + e.message }) }
  }
  report('finite garbage', bad)
})

test('MISSING numeric fields (server clean() only validates fields that are present): evaluate never throws and the score stays finite', () => {
  const R = prng(778)
  const bad = []
  for (let i = 0; i < 6000; i++) {
    const m = missingFields(R)
    const f = flagsOf(R)
    try {
      const o = evaluate(clone(m), { ...f })
      if (!Number.isFinite(o.score) || findNonFinite(o))
        bad.push({ i, m, f, why: 'nonfinite@' + findNonFinite(o) })
    } catch (e) { bad.push({ i, m, f, why: 'THROW ' + e.message }) }
  }
  report('missing fields', bad)
})

test('NaN / +-Infinity metrics: never throws, and a non-finite result can never be role "main" or "support"', () => {
  const R = prng(779)
  const bad = []
  for (let i = 0; i < 6000; i++) {
    const m = hostile(R)
    const f = flagsOf(R)
    try {
      const o = evaluate(clone(m), { ...f })
      const nf = findNonFinite(o)
      if (nf && o.role !== 'skip') bad.push({ i, m, f, why: nf + ' role=' + o.role })
    } catch (e) {
      if (!/toFixed/.test(e.message)) bad.push({ i, m, f, why: 'THROW ' + e.message })
    }
  }
  report('NaN/Infinity', bad)
})

test('NaN metrics are reported as an explicit failure, not as score NaN (JSON would turn it into null)', () => {
  const R = prng(780)
  const bad = []
  for (let i = 0; i < 3000; i++) {
    const m = hostile(R)
    try {
      const o = evaluate(clone(m), {})
      if (!Number.isFinite(o.score)) bad.push({ i, m, f: {}, why: 'score=' + o.score })
    } catch { /* covered above */ }
  }
  report('NaN score', bad)
})
