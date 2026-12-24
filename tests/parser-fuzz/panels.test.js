// panelsOf (collage detector) on synthetic RGBA frames, real source from analysis.js.
// Run: node --test tests/parser-fuzz/panels.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { run, rng } from './harness.js'

// frame builder: fn(x, y) -> [r, g, b]
function frame(w, h, fn) {
  const px = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y)
      const i = (y * w + x) * 4
      px[i] = r
      px[i + 1] = g
      px[i + 2] = b
      px[i + 3] = 255
    }
  return px
}
const panels = async (px, w, h) => {
  const r = await run('panelsOf', px, { w, h })
  assert.equal(r.hang, false, 'panelsOf hung')
  assert.equal(r.ok, true, 'panelsOf threw ' + r.error)
  return r.result
}
// smooth, photo-like content: soft gradients plus gentle low-frequency variation
const photo = (w, h, seed = 1) => {
  const r = rng(seed)
  const ph = [r() * 6, r() * 6, r() * 6]
  return (x, y) => [
    128 + 50 * Math.sin(x / 37 + ph[0]) * Math.cos(y / 41),
    120 + 45 * Math.cos(x / 29 + ph[1]) * Math.sin(y / 53),
    110 + 40 * Math.sin((x + y) / 61 + ph[2]),
  ]
}

test('smooth photo-like frame => 1 panel', async () => {
  assert.equal(await panels(frame(300, 400, photo(300, 400)), 300, 400), 1)
})
test('left/right halves of different colours => 2 panels', async () => {
  const f = frame(300, 400, (x, y) => (x < 150 ? [250, 250, 250] : [10, 10, 10]))
  assert.equal(await panels(f, 300, 400), 2)
})
test('three vertical strips => 3 panels; 2x2 grid => 4', async () => {
  const a = frame(300, 300, (x) => [[255, 0, 0], [0, 255, 0], [0, 0, 255]][Math.floor(x / 100)])
  assert.equal(await panels(a, 300, 300), 3)
  const g = frame(300, 300, (x, y) => ((x < 150) !== (y < 150) ? [255, 255, 255] : [0, 0, 0]))
  assert.equal(await panels(g, 300, 300), 4)
})
test('degenerate sizes (1x1, 2x2, 4x4, 1xN, Nx1) do not throw', async () => {
  for (const [w, h] of [[1, 1], [2, 2], [4, 4], [1, 300], [300, 1], [5, 5], [9, 9]])
    await panels(frame(w, h, () => [1, 2, 3]), w, h)
})
test('all-white and all-black frames => 1 panel', async () => {
  assert.equal(await panels(frame(200, 200, () => [255, 255, 255]), 200, 200), 1)
  assert.equal(await panels(frame(200, 200, () => [0, 0, 0]), 200, 200), 1)
})
test('seam only 80% of the height (a figure crossing it) is NOT a collage', async () => {
  const f = frame(300, 300, (x, y) => (x < 150 || y < 60 ? [255, 255, 255] : [0, 0, 0]))
  assert.equal(await panels(f, 300, 300), 1)
})

// ---- false-positive probes: single photographs that fit the "straight seam" rule ----
test('high-contrast full-frame texture / sensor noise must NOT be reported as a collage', async () => {
  // per-pixel uniform noise: every column "differs sharply" from its neighbour
  const r = rng(99)
  const f = frame(300, 300, () => [r() * 255, r() * 255, r() * 255])
  assert.equal(await panels(f, 300, 300), 1, 'noise frame was read as a multi-panel collage')
})
test('a padded photo (white bars of 15% top and bottom, e.g. "fit without crop") must NOT be reported as a 3-picture collage', async () => {
  const w = 300, h = 400, inner = photo(w, h)
  const f = frame(w, h, (x, y) => (y < 60 || y >= 340 ? [255, 255, 255] : (() => { const [r, g, b] = inner(x, y); return [Math.min(r, 120), Math.min(g, 100), Math.min(b, 90)] })()))
  assert.equal(await panels(f, w, h), 1, 'letterboxed photo was read as a collage')
})
test('a dark-sea / bright-sky horizon across the whole frame (no subject crossing it) must NOT be a collage', { todo: 'medium: a hard seam is also what a real horizon looks like' }, async () => {
  const f = frame(300, 300, (x, y) => (y < 120 ? [240, 230, 200] : [40, 60, 90]))
  assert.equal(await panels(f, 300, 300), 1)
})
test('a small figure (10% of the width) standing on a hard horizon is not a collage', { todo: 'medium: silhouette on sunset' }, async () => {
  const f = frame(300, 300, (x, y) => (y < 120 ? (x > 140 && x < 170 ? [20, 20, 20] : [240, 230, 200]) : [40, 60, 90]))
  assert.equal(await panels(f, 300, 300), 1)
})

test('fuzz: random 8-bit frames of random size never throw / hang', async () => {
  const r = rng(5)
  for (let i = 0; i < 40; i++) {
    const w = 1 + Math.floor(r() * 120), h = 1 + Math.floor(r() * 120)
    const px = new Uint8Array(w * h * 4)
    for (let k = 0; k < px.length; k++) px[k] = r() * 256
    const n = await panels(px, w, h)
    assert.ok(Number.isInteger(n) && n >= 1, 'panels=' + n)
  }
})
