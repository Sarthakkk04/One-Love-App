// Static / node-only review checks (no browser).
//   node --test tests/regression
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chip, closest, distance, CHIP } from '../../identity.js'
import { integrity, IDENTITY } from '../../score.js'

const ROOT = resolve(import.meta.dirname, '..', '..')

test('production bundle has no dev-only hooks or the pinned-challenge switch', { skip: !existsSync(join(ROOT, 'dist', 'assets')) }, () => {
  const dir = join(ROOT, 'dist', 'assets')
  const js = readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n')
  assert.ok(!js.includes('__analyze'), 'window.__analyze leaked into the production bundle')
  assert.ok(!js.includes('__identity'), 'window.__identity leaked into the production bundle')
  assert.ok(!/get\(["']challenges["']\)/.test(js), 'the ?challenges= liveness override is present in production')
})

test('integrity: NaN selfie distance is not silently "clear" (no comparison is true for NaN)', () => {
  const m = { count: 1, width: 1200, height: 1500, exif: { make: 'Apple' }, panels: 1, identity: { distance: NaN, faces: 1, unreadable: false } }
  assert.notEqual(integrity(m).level, 'clear')
})

test('closest(): a malformed first reference must not poison a valid second one', () => {
  const face = Array(128).fill(0.1)
  const good = Array(128).fill(0.1)
  const d = closest([face], [[1, 2, 3], good])
  assert.ok(Number.isFinite(d) && d < 1e-9, 'got ' + d)
})

test('thresholds are ordered and the match/mismatch boundaries land in the documented bands', () => {
  assert.ok(IDENTITY.MATCH < IDENTITY.MISMATCH)
  const sig = (d) => integrity({ count: 1, width: 1200, height: 1500, exif: { make: 'A' }, panels: 1, identity: { distance: d, faces: 1, unreadable: false } }).signals.map((s) => s.id).filter((id) => id !== 'unmeasured') // minimal metrics here are intentional
  assert.deepEqual(sig(IDENTITY.MATCH), [])
  assert.deepEqual(sig(IDENTITY.MISMATCH), ['identity-weak'])
  assert.deepEqual(sig(IDENTITY.MISMATCH + 1e-9), ['identity'])
})

test('chip(): puts the eye midpoint at (SIDE/2, SIDE*eyeY) and scales the eye gap to SIDE*eyeGap', () => {
  // minimal canvas stub that composes the transform
  let M = [1, 0, 0, 1, 0, 0]
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
  const ctx = {
    fillRect() {},
    translate: (x, y) => (M = mul(M, [1, 0, 0, 1, x, y])),
    rotate: (t) => (M = mul(M, [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0])),
    scale: (x, y) => (M = mul(M, [x, 0, 0, y, 0, 0])),
    drawImage() {},
  }
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) }
  const pts = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }))
  // tilted eyes: right iris (468) image-left, left iris (473) image-right, 20 degrees
  const w = 1000, h = 800, gap = 200, th = (20 * Math.PI) / 180
  const cx = 500, cy = 400
  const a = { x: cx - (gap / 2) * Math.cos(th), y: cy - (gap / 2) * Math.sin(th) }
  const b = { x: cx + (gap / 2) * Math.cos(th), y: cy + (gap / 2) * Math.sin(th) }
  pts[468] = { x: a.x / w, y: a.y / h }
  pts[473] = { x: b.x / w, y: b.y / h }
  chip({}, w, h, pts)
  const at = (p) => [M[0] * p.x + M[2] * p.y + M[4], M[1] * p.x + M[3] * p.y + M[5]]
  const [ax, ay] = at(a), [bx, by] = at(b)
  assert.ok(Math.abs((ax + bx) / 2 - 75) < 1e-6 && Math.abs((ay + by) / 2 - 150 * CHIP.eyeY) < 1e-6)
  assert.ok(Math.abs(ay - by) < 1e-6, 'eyes must be level after alignment')
  assert.ok(Math.abs(Math.hypot(bx - ax, by - ay) - 150 * CHIP.eyeGap) < 1e-6)
})

test('chip(): a mesh without iris landmarks (< 478 points) throws a TypeError instead of a clear error', () => {
  const pts = Array.from({ length: 468 }, () => ({ x: 0.5, y: 0.5 }))
  assert.throws(() => chip({}, 100, 100, pts), TypeError)
})
test('distance(): different descriptor lengths are never a match (Infinity, not a number that could pass)', () => {
  assert.equal(distance([1, 2, 3], [1, 2]), Infinity)
})
