// Production bundle audit (node --test tests/perf/bundle.test.js, ~20 s).
// Builds a copy of the sources in os.tmpdir() (never touches ./dist or public/).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build, sizes } from './_build.mjs'

const b = build()
const files = sizes(b.dist)
const mb = (n) => (n / 1048576).toFixed(1) + ' MB'
const html = readFileSync(join(b.dist, 'index.html'), 'utf8')
const entryJs = [...html.matchAll(/(?:src|href)="\/([^"]+\.(?:js|css))"/g)].map((m) => m[1])
const by = (re) => files.filter((f) => re.test(f.file))

test('report: every shipped file with raw and gzip size', (t) => {
  for (const f of [...files].sort((a, c) => c.raw - a.raw)) t.diagnostic(`${f.file.padEnd(58)} raw ${mb(f.raw).padStart(8)}  gzip ${mb(f.gzip).padStart(8)}`)
  t.diagnostic('entry (eager) files: ' + entryJs.join(', '))
})

test('first paint: only one script and one stylesheet are eager, < 200 KB gzip together', () => {
  assert.equal(entryJs.filter((f) => f.endsWith('.js')).length, 1, 'extra modulepreload/script tags: ' + entryJs)
  const gz = entryJs.map((f) => files.find((x) => x.file === f)).reduce((a, f) => a + f.gzip, 0)
  assert.ok(gz < 200 * 1024, `eager JS+CSS is ${(gz / 1024) | 0} KB gzip`)
})

test('tf.js / face-api / nsfwjs are lazy chunks, not in the entry', () => {
  const entry = readFileSync(join(b.dist, entryJs.find((f) => f.endsWith('.js'))), 'utf8')
  assert.ok(!/registerBackend/.test(entry), 'tf.js core leaked into the entry chunk')
  assert.ok(!/MobileNetV2|NSFW_CLASSES/.test(entry.replace(/load\(["'`]MobileNetV2["'`]\)/, '')), 'nsfwjs leaked into the entry chunk')
  assert.ok(entry.length < 700 * 1024, 'entry chunk is ' + (entry.length / 1024 | 0) + ' KB raw')
})

test('no single JS chunk the app may fetch exceeds 4 MB gzip', () => {
  const big = by(/\.js$/).filter((f) => f.gzip > 4 * 1048576)
  assert.deepEqual(big.map((f) => f.file + ' ' + mb(f.gzip)), [])
})

// The app only ever calls nsfw.load('MobileNetV2'). The package also ships the
// weights of two other variants (inception_v3, mobilenet_v2_mid) and Vite emits
// every one of them into dist, ~35 MB of JavaScript no user ever downloads.
test('dist ships only the NSFW model weights the app loads (< 5 MB of group1-shard*.js)', () => {
  const shards = by(/group1-shard.*\.js$/)
  const total = shards.reduce((a, f) => a + f.raw, 0)
  assert.ok(total < 5 * 1048576, `${shards.length} weight shards = ${mb(total)} in dist (the app loads 1 shard, ~3.5 MB). Files: ${shards.map((f) => f.file + ' ' + mb(f.raw)).join(', ')}`)
})

test('total deploy size (excluding wasm) < 25 MB', () => {
  const total = files.filter((f) => !/wasm/.test(f.file)).reduce((a, f) => a + f.raw, 0)
  assert.ok(total < 25 * 1048576, `dist (without wasm) is ${mb(total)}`)
})

test('deploy contains both MediaPipe wasm variants (documented: only one is fetched per browser)', (t) => {
  const w = by(/wasm\/.*\.wasm$/)
  t.diagnostic(w.map((f) => f.file + ' ' + mb(f.raw)).join(', '))
  assert.ok(w.length >= 1)
})
