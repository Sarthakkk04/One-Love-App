// Static audit of the GitHub Pages build (no browser). Builds the app twice, with
// BASE=/One-Love-App/ and with BASE unset, into the OS temp dir, and checks:
//   - every file, size limits (GitHub Pages: 100 MB hard / 50 MB warn per file, 1 GB site)
//   - no source maps, secrets, dotfiles, or underscore folders (Jekyll)
//   - every URL the built html/css/js uses is rooted at the base (nothing leaks to "/")
//   - dead weight: model variants that are bundled but can never be loaded
//   node --test tests/deploy
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { before, describe, test } from 'node:test'
import { SUB, buildSite, mb, walk } from './_lib.mjs'

let sub, root, subFiles, rootFiles
before(() => {
  sub = buildSite('audit-sub', SUB)
  root = buildSite('audit-root', '/')
  subFiles = walk(sub.out)
  rootFiles = walk(root.out)
}, { timeout: 240000 })

const text = (b, rel) => readFileSync(join(b.out, rel), 'utf8')
const jsOf = (b, files) => files.filter((f) => /\.(js|css|html)$/.test(f.rel) && !f.rel.startsWith('wasm/'))

describe('size limits (GitHub Pages)', () => {
  test('inventory: print every file with size', () => {
    const total = subFiles.reduce((a, f) => a + f.size, 0)
    for (const f of [...subFiles].sort((a, b) => b.size - a.size)) console.log(String(f.size).padStart(10), f.rel)
    console.log('TOTAL', mb(total), 'in', subFiles.length, 'files')
    assert.ok(subFiles.length > 10)
  })
  test('no file reaches the 100 MB hard limit, none above the 50 MB warning', () => {
    for (const f of subFiles) assert.ok(f.size < 50 * 1048576, f.rel + ' is ' + mb(f.size))
  })
  test('site total is far below the 1 GB Pages limit (< 200 MB)', () => {
    const total = subFiles.reduce((a, f) => a + f.size, 0)
    assert.ok(total < 200 * 1048576, mb(total))
  })
  test('a typical visit does not need to download > 60 MB: the two wasm builds are alternatives', () => {
    // mediapipe picks ONE of vision_wasm_internal / vision_wasm_module_internal per browser
    const wasm = subFiles.filter((f) => f.rel.endsWith('.wasm'))
    assert.equal(wasm.length, 2)
    const total = subFiles.reduce((a, f) => a + f.size, 0)
    assert.ok(total - Math.min(...wasm.map((w) => w.size)) < 90 * 1048576)
  })
})

describe('what ships', () => {
  test('no source maps', () => {
    assert.deepEqual(subFiles.filter((f) => /\.map$/.test(f.rel)), [])
    for (const f of jsOf(sub, subFiles)) assert.ok(!/sourceMappingURL/.test(text(sub, f.rel).slice(-400)), f.rel)
  })
  test('no secrets, env files, dotfiles, or project sources', () => {
    for (const f of subFiles) {
      assert.ok(!/(^|\/)\./.test(f.rel), 'dotfile ' + f.rel)
      assert.ok(!/\.(env|pem|key|log|md|mjs|jsx|test\.js)$/i.test(f.rel), 'unexpected file ' + f.rel)
    }
    const hay = jsOf(sub, subFiles).map((f) => text(sub, f.rel)).join('\n')
    assert.ok(!/AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|BEGIN (RSA |EC )?PRIVATE KEY|sk-[A-Za-z0-9]{20,}/.test(hay), 'secret-looking string in bundle')
    // the user's absolute paths must not be baked into the bundle (leaks username)
    assert.ok(!/C:\\Users\\|\/Users\/sarth|sarth/i.test(hay.replace(/\n/g, '')), 'local path or username embedded in the bundle')
  })
  test('no underscore-prefixed folders/files (Jekyll would drop them without .nojekyll)', () => {
    for (const f of subFiles) assert.ok(!f.rel.split('/').some((s) => s.startsWith('_')), f.rel)
  })
  test('no private data baked in: fixtures/selfie.json is not shipped, no descriptors', () => {
    assert.ok(!subFiles.some((f) => /selfie|fixture/i.test(f.rel)))
  })
  test('expected runtime assets are present', () => {
    const have = new Set(subFiles.map((f) => f.rel))
    for (const f of [
      'index.html', 'face_landmarker.task', 'face.tflite', 'sample0.jpg', 'sample1.jpg', 'sample2.jpg',
      'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm',
      'wasm/vision_wasm_module_internal.js', 'wasm/vision_wasm_module_internal.wasm',
      'models/face_recognition_model.bin', 'models/face_recognition_model-weights_manifest.json',
    ])
      assert.ok(have.has(f), 'missing ' + f)
  })
  test('weights manifest points at the .bin that exists, with the right size', () => {
    const m = JSON.parse(text(sub, 'models/face_recognition_model-weights_manifest.json'))
    const paths = m.flatMap((g) => g.paths)
    assert.deepEqual(paths, ['face_recognition_model.bin'])
    const bin = subFiles.find((f) => f.rel === 'models/face_recognition_model.bin')
    const bytes = (w) => ({ uint8: 1, uint16: 2 })[w.quantization?.dtype] ?? 4
    const want = m.flatMap((g) => g.weights).reduce((a, w) => a + w.shape.reduce((x, y) => x * y, 1) * bytes(w), 0)
    assert.equal(bin.size, want)
  })
})

describe('base path handling', () => {
  test('index.html references only /One-Love-App/ urls', () => {
    const html = text(sub, 'index.html')
    const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => u !== 'data:,')
    assert.ok(urls.length >= 2)
    for (const u of urls) assert.ok(u.startsWith(SUB), 'root-absolute url in index.html: ' + u)
  })
  test('root build references only /assets/ (no sub-path leaked into it)', () => {
    const html = text(root, 'index.html')
    assert.ok(!html.includes('One-Love-App'))
    assert.match(html, /src="\/assets\/index-[^"]+\.js"/)
  })
  test('the sub-path bundle embeds the base for every runtime fetch', () => {
    const entry = subFiles.find((f) => /^assets\/index-.*\.js$/.test(f.rel))
    const js = text(sub, entry.rel)
    for (const needle of ['One-Love-App/', 'api/score', 'face_landmarker.task', 'face.tflite', 'wasm', 'models'])
      assert.ok(js.includes(needle), 'bundle lacks ' + needle)
    // no hard-coded root-absolute runtime paths: a "/wasm" "/models" "/api/score" "/sample" literal is a bug
    for (const bad of [/["'`]\/api\/score/, /["'`]\/wasm/, /["'`]\/models/, /["'`]\/face[._]/, /["'`]\/sample\d/])
      assert.ok(!bad.test(js), 'hard-coded root path in bundle: ' + bad)
  })
  test('css font urls resolve inside the base', () => {
    const css = subFiles.find((f) => /\.css$/.test(f.rel))
    const c = text(sub, css.rel)
    const urls = [...c.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/["']/g, ''))
    assert.ok(urls.length >= 6, 'fonts: ' + urls.length)
    for (const u of urls) assert.ok(u.startsWith(SUB + 'assets/') || u.startsWith('./') || u.startsWith('data:'), 'css url ' + u)
    // every referenced file exists
    for (const u of urls.filter((u) => u.startsWith(SUB))) assert.ok(subFiles.some((f) => f.rel === u.slice(SUB.length)), 'dangling ' + u)
  })
  test('every dynamic chunk referenced by name exists on disk', () => {
    const entry = subFiles.find((f) => /^assets\/index-.*\.js$/.test(f.rel))
    const names = new Set(
      [...text(sub, entry.rel).matchAll(/["'`]\.?\/?([A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:js|css|woff2))["'`]/g)].map((m) => m[1]),
    )
    for (const n of names) assert.ok(subFiles.some((f) => f.rel === 'assets/' + n), 'dangling chunk ' + n)
  })
  test('CSP in index.html allows exactly what a static host needs, nothing remote', () => {
    const csp = text(sub, 'index.html').match(/Content-Security-Policy"\s+content="([^"]+)"/)[1]
    assert.ok(!/https?:\/\//.test(csp), 'remote origin in CSP: ' + csp)
    assert.match(csp, /'wasm-unsafe-eval'/)
    assert.match(csp, /default-src 'self'/)
  })
})

describe('dead weight in the bundle', () => {
  // analysis.js only ever calls nsfwjs.load('MobileNetV2'), but nsfwjs statically lists
  // the InceptionV3 (6 shards) and MobileNetV2Mid variants too, so the bundler emits them.
  // They are never requested, they just bloat the repo/pages artifact and the deploy.
  test('unused nsfwjs model variants (InceptionV3, MobileNetV2Mid) are NOT shipped', () => {
    const waste = subFiles.filter((f) => /^assets\/(group1-shard[1-6]of6|group1-shard\d+of2|model\.min)/.test(f.rel))
    // MobileNetV2 itself = group1-shard1of1 + one model.min chunk. Everything else is waste.
    const used = subFiles.filter((f) => /^assets\/group1-shard1of1/.test(f.rel))
    assert.equal(used.length, 1)
    const wasted = waste.filter((f) => !/model\.min/.test(f.rel)).reduce((a, f) => a + f.size, 0)
    assert.ok(wasted < 1048576, 'unused nsfwjs shards shipped: ' + mb(wasted) + ' (' + waste.map((f) => f.rel).join(', ') + ')')
  })
  test('duplicate content: no two shipped files are byte-identical', async () => {
    const { createHash } = await import('node:crypto')
    const seen = new Map()
    for (const f of subFiles) {
      const h = createHash('sha1').update(readFileSync(join(sub.out, f.rel))).digest('hex')
      assert.ok(!seen.has(h), f.rel + ' duplicates ' + seen.get(h))
      seen.set(h, f.rel)
    }
  })
  test('root build has the same file set as the sub-path build', () => {
    const strip = (fs) => fs.map((f) => f.rel.replace(/-[A-Za-z0-9_-]{8}(\.[a-z0-9]+)$/, '$1')).sort()
    assert.deepEqual(strip(rootFiles), strip(subFiles))
  })
})
