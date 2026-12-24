// enroll.jsx pick(): how the production default draws its 2 challenges.
// The test extracts the exact draw expression from the source (so it fails if the
// source changes to something else), runs it 120,000 times and checks fairness.
//   node --test tests/enroll/pick.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = readFileSync(
  join(import.meta.dirname, '..', '..', 'enroll.jsx'),
  'utf8',
)
// The draw is `shuffle(Object.keys(POOL)).slice(0, 2)`; shuffle() is a Fisher-Yates
// function in the source. Both are extracted so the test fails if the source changes.
const shuffleSrc = src.match(/function shuffle\([\s\S]*?\n\}\n/)?.[0] ?? ''
const draw =
  src.match(/shuffle\(Object\.keys\(POOL\)\)([\s\S]*?)\n\s*return \[/)?.[1] ??
  ''
const POOL = { turn: 1, smile: 2, blink: 3 }
const pick = () => {
  // eslint-disable-next-line no-new-func
  const fn = new Function(
    'POOL',
    shuffleSrc +
      '\nreturn shuffle(Object.keys(POOL))' +
      draw.replace(/\s+$/, ''),
  )
  return fn(POOL)
}
const N = 120000

test('source: the production draw is not pinned by anything but the DEV-only guard', () => {
  assert.match(
    src,
    /import\.meta\.env\.DEV\s*\n?\s*\?\s*new URLSearchParams\(location\.search\)\.get\('challenges'\)\s*\n?\s*:\s*null/,
  )
})
test('pick: always 2 distinct challenges from the pool', () => {
  for (let i = 0; i < 2000; i++) {
    const ids = pick()
    assert.equal(ids.length, 2)
    assert.notEqual(ids[0], ids[1])
    assert.ok(ids.every((k) => k in POOL))
  }
})
test('pick: every challenge is drawn about 2/3 of the time (fair shuffle)', () => {
  const c = { turn: 0, smile: 0, blink: 0 }
  for (let i = 0; i < N; i++) for (const k of pick()) c[k]++
  const share = Object.fromEntries(
    Object.entries(c).map(([k, v]) => [k, +(v / N).toFixed(3)]),
  )
  console.log(
    '# share of starts that include each challenge (fair = 0.667):',
    JSON.stringify(share),
  )
  for (const [k, s] of Object.entries(share))
    assert.ok(
      Math.abs(s - 2 / 3) < 0.03,
      k +
        ' appears in ' +
        s +
        ' of starts, fair is 0.667: ' +
        JSON.stringify(share),
    )
})
test('pick: every ordered pair is possible and none dominates (at most 2x another)', () => {
  const c = {}
  for (let i = 0; i < N; i++) {
    const k = pick().join('>')
    c[k] = (c[k] || 0) + 1
  }
  console.log('# ordered pair counts:', JSON.stringify(c))
  assert.equal(Object.keys(c).length, 6)
  const v = Object.values(c)
  assert.ok(Math.max(...v) / Math.min(...v) < 2, JSON.stringify(c))
})
