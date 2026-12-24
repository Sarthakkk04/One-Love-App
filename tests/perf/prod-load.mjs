// Production bundle, real Chrome: what is transferred at first paint vs at first
// analysis, Lighthouse-style basics (FCP, LCP, CLS, TBT proxy), cold analysis time
// through the real UI, and which shipped files are never fetched (dead weight).
// Builds into os.tmpdir() (see _build.mjs). Serves on 9200 with gzip.
import { build, serve, sizes } from './_build.mjs'
import { launch, kill, reporter, sample, selfieRef, mb, saveResult, sleep, TMP } from './_lib.mjs'
import { join } from 'node:path'

const R = reporter('prod-load')
const PORT = 9200
const b = build()
R.info('build', { cached: b.cached, seconds: b.seconds })
const files = sizes(b.dist)
const server = await serve(b.dist, PORT)
const URL0 = `http://127.0.0.1:${PORT}/`
const browser = await launch()
try {
  const ctx = await browser.newContext()
  await ctx.addInitScript(() => {
    window.__vit = { cls: 0, lcp: 0, fcp: 0, longtasks: [] }
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.__vit.cls += e.hadRecentInput ? 0 : e.value))).observe({ type: 'layout-shift', buffered: true })
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.__vit.lcp = e.startTime))).observe({ type: 'largest-contentful-paint', buffered: true })
    new PerformanceObserver((l) => l.getEntries().forEach((e) => e.name === 'first-contentful-paint' && (window.__vit.fcp = e.startTime))).observe({ type: 'paint', buffered: true })
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__vit.longtasks.push([e.startTime, e.duration]))).observe({ type: 'longtask', buffered: true })
  })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  const reqs = new Map()
  cdp.on('Network.requestWillBeSent', (e) => reqs.set(e.requestId, { url: e.request.url, t: e.timestamp }))
  cdp.on('Network.loadingFinished', (e) => {
    const r = reqs.get(e.requestId)
    if (r) r.enc = e.encodedDataLength
  })
  const snapshot = () => [...reqs.values()].map((r) => ({ url: r.url.replace(URL0, '/'), enc: r.enc || 0 }))

  const t0 = Date.now()
  await page.goto(URL0, { waitUntil: 'load' })
  await page.getByText('Verify it’s you, once').waitFor({ timeout: 30000 })
  const tInteractive = Date.now() - t0
  await sleep(1500)
  const initial = snapshot()
  const initBytes = initial.reduce((a, r) => a + r.enc, 0)
  const initJs = initial.filter((r) => r.url.endsWith('.js')).reduce((a, r) => a + r.enc, 0)
  const vit = await page.evaluate(() => window.__vit)
  R.info('first load', { ms: tInteractive, requests: initial.length, transferredKB: Math.round(initBytes / 1024), jsKB: Math.round(initJs / 1024), fcp: Math.round(vit.fcp), lcp: Math.round(vit.lcp), cls: vit.cls })
  R.check(initBytes < 1.5 * 1048576, 'initial page transfers < 1.5 MB (gzip)', Math.round(initBytes / 1024) + ' KB')
  R.check(initial.filter((r) => /group1-shard|face-api|esm-/.test(r.url)).length === 0, 'no model weights or tf chunks fetched before they are needed', initial.map((r) => r.url).filter((u) => /group1|face-api|esm-/.test(u)))
  R.check(vit.fcp < 2500, 'FCP < 2.5 s on localhost', Math.round(vit.fcp))
  R.check(vit.cls < 0.1, 'CLS < 0.1', vit.cls)
  const tbt = vit.longtasks.filter(([s]) => s < 5000).reduce((a, [, d]) => a + Math.max(0, d - 50), 0)
  R.check(tbt < 600, 'total blocking time at load < 600 ms', Math.round(tbt))
  const heavy = initial.filter((r) => r.enc > 400 * 1024)
  R.info('initial >400KB', heavy)
  R.check(!initial.some((r) => /vision_wasm|face_landmarker|face\.tflite/.test(r.url)), 'WASM/model files are not fetched until the first analysis (the selfie screen is the first thing shown, camera needs them only on click)', initial.map((r) => r.url).filter((u) => /wasm|task|tflite/.test(u)))

  // ---- first analysis through the UI (cold), with the selfie reference seeded ----
  await page.evaluate((d) => localStorage.setItem('datepe.identity.v2', JSON.stringify({ descriptors: d })), selfieRef())
  await page.reload()
  await page.getByText('Verified with your live selfie').waitFor({ timeout: 20000 })
  const before = new Set(snapshot().map((r) => r.url))
  const marks = []
  const input = page.locator('input[type=file]')
  const t1 = Date.now()
  await input.setInputFiles({ name: 'p.jpg', mimeType: 'image/jpeg', buffer: sample(1) })
  const sawStages = []
  const poll = setInterval(async () => {
    try {
      const t = await page.locator('.drop.busy').innerText({ timeout: 200 })
      const last = t.trim().split('\n').pop()
      if (sawStages[sawStages.length - 1]?.[0] !== last) sawStages.push([last, Date.now() - t1])
    } catch {}
  }, 150)
  await page.locator('article.active').waitFor({ timeout: 180000 })
  clearInterval(poll)
  const cold = Date.now() - t1
  const total = snapshot()
  const delta = total.filter((r) => !before.has(r.url) || true)
  const nsfwBytes = total.filter((r) => /group1-shard|model\.min/.test(r.url)).reduce((a, r) => a + r.enc, 0)
  R.info('cold analysis via UI', { ms: cold, stages: sawStages })
  R.check(cold < 30000, 'cold first analysis (model download+init) < 30 s on localhost', cold)
  R.info('lazy payload during first analysis', {
    nsfwWeightsMB: mb(nsfwBytes),
    totalMB: mb(total.reduce((a, r) => a + r.enc, 0)),
    files: total.filter((r) => r.enc > 200 * 1024).map((r) => [r.url, Math.round(r.enc / 1024) + 'KB']),
  })
  // warm: a second photo
  await page.getByRole('button', { name: /start over/i }).click()
  const t2 = Date.now()
  await input.setInputFiles({ name: 'p2.jpg', mimeType: 'image/jpeg', buffer: sample(0) })
  await page.locator('article.active').waitFor({ timeout: 60000 })
  const warm = Date.now() - t2
  R.info('warm analysis via UI (incl. fixed 350 ms UI pause)', warm)
  R.check(warm < 8000, 'warm analysis through the UI < 8 s', warm)

  // ---- dead weight: files shipped but never requested by a full flow ----
  const fetched = new Set(snapshot().map((r) => r.url.split('?')[0]))
  const never = files.filter((f) => !fetched.has('/' + f.file) && f.file !== 'index.html')
  const deadBytes = never.reduce((a, f) => a + f.raw, 0)
  R.info('shipped but never requested during load + first analysis + selfie model', { count: never.length, MB: mb(deadBytes), files: never.map((f) => f.file + ' ' + mb(f.raw) + 'MB') })
  const deadJs = never.filter((f) => f.file.endsWith('.js'))
  R.check(deadJs.reduce((a, f) => a + f.raw, 0) < 5 * 1048576, 'unused JS weight shards shipped in dist < 5 MB', mb(deadJs.reduce((a, f) => a + f.raw, 0)) + ' MB in ' + deadJs.length + ' files')
  R.check(errors.length === 0, 'no page errors', errors)
  saveResult('prod-load', { initial: initial.length, initBytes, cold, warm, dead: never.map((f) => f.file) })
} finally {
  await kill(browser)
  await server.close()
}
R.done()
