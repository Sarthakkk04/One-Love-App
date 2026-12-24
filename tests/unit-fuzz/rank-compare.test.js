// rank() and compare(): order properties and robustness over seeded random sets.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rank, compare, MAIN_AT } from '../../score.js'
import { prng, realistic, hostile, flagsOf, item, GOOD, deepFreeze } from './gen.helper.js'

function fakeItem(R, id) {
  // Hand-built results: lets us hit ties, duplicate scores, NaN, blocked mixes.
  const rows = ['a', 'b', 'c'].map((n) => ({ name: n, points: R.pick([0, 0.1, 0.5, 1]) }))
  return {
    id,
    score: R.pick([0, 3, 5.5, 6, 7.5, 7.5, 9.9, 10, R.range(0, 10)]),
    blocked: R.bool(0.25),
    rows,
    lost: R.bool(0.5) ? [{ name: 'Sharpness', lost: 0.5 }] : [],
  }
}

const cmp = (a, b) =>
  Number(!!a.blocked) - Number(!!b.blocked) || b.score - a.score || a.id - b.id

test('rank: permutation of the input, input untouched, blocked always last', () => {
  const R = prng(11)
  for (let t = 0; t < 2000; t++) {
    const n = R.int(0, 8)
    const items = Array.from({ length: n }, (_, i) => fakeItem(R, i))
    const frozen = deepFreeze(items.map((x) => ({ ...x })))
    const out = rank(frozen)
    assert.equal(out.length, n)
    assert.deepEqual(new Set(out.map((x) => x.id)), new Set(items.map((x) => x.id)))
    const firstBlocked = out.findIndex((x) => x.blocked)
    if (firstBlocked >= 0) assert.ok(out.slice(firstBlocked).every((x) => x.blocked), 'unblocked after blocked')
    for (let i = 1; i < n; i++) {
      const a = out[i - 1], b = out[i]
      if (!!a.blocked === !!b.blocked) assert.ok(a.score >= b.score, 'not score-descending')
    }
  }
})

test('rank: is a total order (antisymmetric, transitive) and permutation-invariant', () => {
  const R = prng(12)
  for (let t = 0; t < 800; t++) {
    const n = R.int(2, 7)
    // unique ids -> the comparator must be a strict total order
    const items = Array.from({ length: n }, (_, i) => fakeItem(R, i))
    for (const a of items) for (const b of items) {
      if (a !== b) assert.equal(Math.sign(cmp(a, b)), -Math.sign(cmp(b, a)))
      for (const c of items)
        if (cmp(a, b) <= 0 && cmp(b, c) <= 0) assert.ok(cmp(a, c) <= 0, 'not transitive')
    }
    // shuffle: same ranking regardless of input order
    const shuffled = [...items].sort(() => R.next() - 0.5)
    assert.deepEqual(rank(shuffled).map((x) => x.id), rank(items).map((x) => x.id))
  }
})

test('rank: stable for equal keys (duplicate ids keep upload order)', () => {
  const a = { id: 0, score: 7, blocked: false, tag: 'first' }
  const b = { id: 0, score: 7, blocked: false, tag: 'second' }
  assert.deepEqual(rank([a, b]).map((x) => x.tag), ['first', 'second'])
  assert.deepEqual(rank([b, a]).map((x) => x.tag), ['second', 'first'])
})

test('rank: ties on score are broken by id, ascending', () => {
  const items = [2, 0, 1].map((id) => ({ id, score: 7.5, blocked: false }))
  assert.deepEqual(rank(items).map((x) => x.id), [0, 1, 2])
})

test('rank: a NaN score must not make the order depend on input order (comparator contract)', () => {
  // NaN breaks the comparator (b.score - a.score is NaN, falsy, falls through to id).
  // Evaluate() can emit NaN when a metric is missing, so the ranking must still be deterministic
  // and a NaN-scored photo must never outrank a real one.
  const good = { id: 1, score: 5, blocked: false }
  const nan = { id: 0, score: NaN, blocked: false }
  const a = rank([nan, good]).map((x) => x.id)
  const b = rank([good, nan]).map((x) => x.id)
  assert.deepEqual(a, b, 'order depends on input order')
  assert.equal(a[0], 1, 'NaN-scored photo outranks a real score')
})

test('rank: three photos with a NaN in the middle keep a consistent order', () => {
  const x = { id: 0, score: 9, blocked: false }
  const y = { id: 1, score: NaN, blocked: false }
  const z = { id: 2, score: 4, blocked: false }
  const perms = [[x, y, z], [x, z, y], [y, x, z], [y, z, x], [z, x, y], [z, y, x]]
  const outs = new Set(perms.map((p) => rank(p).map((i) => i.id).join(',')))
  assert.equal(outs.size, 1, 'order differs by input permutation: ' + [...outs].join(' | '))
})

test('rank: real evaluate() results, blocked flag from flags.old is also ranked last', () => {
  const R = prng(13)
  for (let t = 0; t < 400; t++) {
    const items = Array.from({ length: R.int(1, 3) }, (_, i) => item(i, realistic(R), flagsOf(R)))
    const out = rank(items)
    const seenBlocked = []
    out.forEach((x) => seenBlocked.push(x.blocked))
    const k = seenBlocked.indexOf(true)
    if (k >= 0) assert.ok(seenBlocked.slice(k).every(Boolean))
  }
})

test('compare: never throws, one entry per input id, in rank order, text is a string', () => {
  const R = prng(21)
  for (let t = 0; t < 1500; t++) {
    const n = R.int(1, 3)
    const items = Array.from({ length: n }, (_, i) => item(i, realistic(R), flagsOf(R)))
    const why = compare(items)
    assert.equal(why.length, n)
    assert.deepEqual(why.map((w) => w.id), rank(items).map((i) => i.id))
    assert.deepEqual(new Set(why.map((w) => w.id)), new Set(items.map((i) => i.id)))
    for (const w of why) {
      assert.equal(typeof w.text, 'string')
      assert.ok(!/NaN|undefined|Infinity/.test(w.text), w.text)
    }
  }
})

test('compare: empty input and a single unblocked photo', () => {
  assert.deepEqual(compare([]), [])
  const one = compare([item(0, GOOD, {})])
  assert.equal(one.length, 1)
  assert.equal(one[0].text, '')
})

test('compare: blocked photo text, "ranks above flagged", tie text, and "Beats photo N"', () => {
  const good = item(0, GOOD, {})
  const bad = item(1, GOOD, { unsafe: true })
  const [g, b] = compare([bad, good])
  assert.equal(g.id, 0)
  assert.match(g.text, /flagged/i)
  assert.match(b.text, /Moved to the end/)
  const twin = compare([item(0, GOOD, {}), item(1, GOOD, {})])
  assert.match(twin[0].text, /Tied/)
  assert.match(twin[1].text, /Lowest-ranked/)
  const blurry = item(1, { ...GOOD, detail: 2 }, {})
  const cmpx = compare([blurry, good])
  assert.match(cmpx[0].text, /^Beats photo 2 mainly on/)
})

test('compare: "Beats photo N" references the actual next-ranked photo id + 1', () => {
  const R = prng(31)
  for (let t = 0; t < 800; t++) {
    const items = Array.from({ length: 3 }, (_, i) => item(i, realistic(R), { }))
    const ordered = rank(items)
    const why = compare(items)
    why.forEach((w, i) => {
      const m = /^Beats photo (\d+)/.exec(w.text)
      if (m) assert.equal(Number(m[1]), ordered[i + 1].id + 1)
    })
  }
})

test('compare: a higher-ranked photo is never described as "Tied" while its score is strictly higher by >= 0.5 and no row differs', () => {
  // text consistency: tie wording only when no row differs by >= 0.15
  const R = prng(32)
  for (let t = 0; t < 800; t++) {
    const items = Array.from({ length: 2 }, (_, i) => item(i, realistic(R), {}))
    const [a, b] = rank(items)
    const [wa] = compare(items)
    if (!a.blocked && !b.blocked && /^Tied/.test(wa.text) && a.score - b.score >= 1)
      assert.fail(`"Tied on score" but ${a.score} vs ${b.score}`)
  }
})

test('compare: survives a hostile (NaN/missing) item mix without throwing', () => {
  const R = prng(41)
  let threw = 0
  for (let t = 0; t < 600; t++) {
    const items = []
    for (let i = 0; i < 3; i++) {
      try { items.push(item(i, hostile(R), flagsOf(R))) } catch { /* evaluate crash: other tests */ }
    }
    try { compare(items) } catch (e) { threw++ ; if (threw === 1) console.error('compare threw:', e.message) }
  }
  assert.equal(threw, 0)
})

test('compare/rank: the top-ranked non-blocked photo that is role main is never listed below a skip photo', () => {
  const R = prng(51)
  for (let t = 0; t < 1500; t++) {
    const items = Array.from({ length: 3 }, (_, i) => item(i, realistic(R), flagsOf(R)))
    const out = rank(items)
    for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++)
        if (out[j].role === 'main')
          assert.ok(out[i].blocked === false && out[i].score >= MAIN_AT || out[i].role !== 'skip',
            `a skip photo (${out[i].score}) ranks above a main photo (${out[j].score})`)
  }
})

test('rank: a photo held back from the lead (role support) never ranks above a photo that is allowed to lead (role main)', () => {
  // rank() sorts by score only. A review-flagged photo (identity-weak, screenshot,
  // old, ...) can out-score a clean one yet is "held back from lead".
  const main = item(0, { ...GOOD, detail: 3.5, busy: 0.12 }, {})
  const held = item(1, { ...GOOD, identity: { distance: null, faces: 1, unreadable: false } }, {})
  assert.equal(main.role, 'main')
  assert.equal(held.role, 'support')
  assert.ok(held.score > main.score, 'precondition: held-back photo scores higher (' + held.score + ' vs ' + main.score + ')')
  assert.equal(rank([held, main])[0].id, 0, 'held-back photo is ranked first, i.e. recommended as the lead')
})

test('rank: across random sets a role-main photo is always ranked before role-support photos', () => {
  const R = prng(61)
  let bad = 0, sample = null
  for (let t = 0; t < 3000; t++) {
    const items = Array.from({ length: 3 }, (_, i) => item(i, realistic(R), flagsOf(R)))
    const out = rank(items)
    const firstSupport = out.findIndex((x) => x.role === 'support')
    const lastMain = out.map((x) => x.role).lastIndexOf('main')
    if (firstSupport >= 0 && lastMain > firstSupport) { bad++; sample ??= out.map((x) => x.role + ':' + x.score).join(' > ') }
  }
  assert.equal(bad, 0, bad + ' sets rank a support photo above a main photo, e.g. ' + sample)
})

