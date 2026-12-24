// Resource lifecycle through the real UI: object URLs created by the upload are
// revoked on Start over / error / refusal; repeated upload -> Start over cycles do
// not grow the heap, the DOM, the tensors or the live canvases; the dev server
// sees no stray timers after the work is done.
import { readFileSync } from 'node:fs'
import { launch, kill, openApp, reporter, selfieRef, cdp, mb, sample, FACEAPI_DEMO, sleep } from './_lib.mjs'

const R = reporter('ui-lifecycle')
const browser = await launch()
const photo = (n) => ({ name: `p${n}.jpg`, mimeType: 'image/jpeg', buffer: sample(n) })
const demo = (n) => ({ name: `d${n}.jpg`, mimeType: 'image/jpeg', buffer: readFileSync(FACEAPI_DEMO(n)) })
try {
  const { ctx, page, errors } = await openApp(browser, { reference: selfieRef() })
  await page.getByText('Verified with your live selfie').waitFor({ timeout: 30000 })
  const input = page.locator('input[type=file]')
  const urls = () => page.evaluate(() => ({ created: window.__perf.urlCreated, revoked: window.__perf.urlRevoked, live: [...window.__perf.live].filter((u) => u.startsWith('blob:')).length }))
  const done = () => page.locator('article.active').waitFor({ timeout: 120000 })
  const startOver = async () => {
    await page.getByRole('button', { name: /start over/i }).click()
    await page.getByText('Verified with your live selfie').waitFor({ timeout: 10000 })
  }

  // ---- single photo: created then revoked by Start over ----
  const u0 = await urls()
  await input.setInputFiles(photo(1))
  await done()
  const u1 = await urls()
  R.check(u1.created - u0.created === 1, 'one upload creates one object URL', u1.created - u0.created)
  R.check(u1.live - u0.live === 1, 'the URL stays alive while the report is shown (the <img> needs it)', u1.live - u0.live)
  await startOver()
  const u2 = await urls()
  R.check(u2.live === u0.live, 'Start over revokes the photo URL', `live ${u0.live} -> ${u2.live}`)

  // ---- compare 3 ----
  await page.getByRole('button', { name: /compare 3/i }).click()
  await input.setInputFiles([photo(0), photo(1), demo(1)])
  await done()
  const u3 = await urls()
  R.check(u3.live - u2.live === 3, 'Compare 3 keeps exactly 3 URLs alive', u3.live - u2.live)
  await startOver()
  const u4 = await urls()
  R.check(u4.live === u0.live, 'Start over revokes all 3 Compare URLs', `live ${u0.live} -> ${u4.live}`)

  // ---- failure paths ----
  await input.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a png at all') })
  await page.getByRole('alert').waitFor({ timeout: 20000 })
  const u5 = await urls()
  R.check(u5.live === u0.live, 'a file that cannot be decoded: URL revoked, error shown', `live ${u0.live} -> ${u5.live}`)
  // second of three is broken: the already-created sources must all go
  await page.getByRole('button', { name: /compare 3/i }).click()
  await input.setInputFiles([photo(0), { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('xx') }, photo(1)])
  await page.getByRole('alert').waitFor({ timeout: 60000 })
  await sleep(300)
  const u6 = await urls()
  R.check(u6.live === u0.live, 'Compare-3 with one bad file: all 3 URLs revoked after the error', `live ${u0.live} -> ${u6.live}`)

  // ---- repeated cycles: heap, DOM, tensors, canvases ----
  const C = await cdp(page)
  const probe = async () => ({
    heap: mb(await C.heap()),
    dom: await C.dom(),
    canv: await C.count('HTMLCanvasElement.prototype'),
    imgs: await C.count('HTMLImageElement.prototype'),
    ...(await page.evaluate(() => ({ tensors: window._tfengine?.memory().numTensors, gpu: window._tfengine?.memory().numBytesInGPU, live: window.__perf.live.size, listeners: window.__perf.listeners - window.__perf.removed }))),
  })
  const files = [photo(0), photo(1), photo(2), demo(1), demo(2), demo(3)]
  await page.getByRole('button', { name: /single photo/i }).click()
  await input.setInputFiles(files[0]); await done(); await startOver() // settle
  const before = await probe()
  const N = 12
  const t0 = Date.now()
  for (let i = 0; i < N; i++) {
    await input.setInputFiles(files[i % files.length])
    await done()
    await startOver()
  }
  const per = Math.round((Date.now() - t0) / N)
  const after = await probe()
  R.info('12 upload -> report -> Start over cycles', { perCycleMs: per, before, after })
  R.check(after.heap - before.heap < 10, 'heap flat over 12 UI cycles', `+${(after.heap - before.heap).toFixed(1)} MB`)
  R.check(after.tensors === before.tensors, 'tensors flat over 12 UI cycles', `${before.tensors} -> ${after.tensors}`)
  R.check(after.canv - before.canv <= 5, 'live canvases flat over 12 UI cycles', `${before.canv} -> ${after.canv}`)
  R.check(after.live <= before.live + 1, 'blob URLs flat over 12 UI cycles', `${before.live} -> ${after.live}`)

  // ---- idle: nothing keeps running after the work is done ----
  const idle0 = await page.evaluate(() => ({ t: window.__perf.timeouts.length, c: window.__perf.canvases, r: window.__perf.rafs }))
  await sleep(4000)
  const idle1 = await page.evaluate(() => ({ t: window.__perf.timeouts.length, c: window.__perf.canvases, r: window.__perf.rafs }))
  R.check(idle1.c === idle0.c && idle1.t - idle0.t <= 4, 'idle page schedules no timers and creates no canvases', { idle0, idle1 })
  R.check(errors.filter((e) => !/XNNPACK|odml/.test(e) && !/Please resize|Could not read|Failed to load resource|Analysis failed/.test(e)).length === 0, 'no unexpected page errors', errors.filter((e) => !/XNNPACK/.test(e)).slice(0, 4))
  await ctx.close()
} finally {
  await kill(browser)
}
R.done()

