// What a visitor sees when ONE runtime file is missing from the Pages deploy (a partial
// upload, a typo in the base, an excluded folder). The app must degrade with a readable
// message, never a blank spinner, an uncaught exception, or a wrong "trust" verdict.
// Served at http://127.0.0.1:9184/One-Love-App/.   node tests/deploy/missing-assets.mjs
import { KEY, SAMPLE1, SELFIE, SUB, buildSite, check, finish, instrument, launch, mkdirp, pagesServer, sleep, WORK } from './_lib.mjs'

mkdirp(WORK)
const built = buildSite('missing', SUB)
const srv = await pagesServer({ dir: built.site, port: 9184, prefix: '/One-Love-App' })
const U = srv.origin + SUB
const browser = await launch()

async function scenario(label, block, { upload = false } = {}) {
  srv.block = block
  const ctx = await browser.newContext()
  if (upload)
    await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v) }, [KEY, SELFIE])
  const page = await ctx.newPage()
  const rec = instrument(page, srv.origin)
  await page.goto(U)
  await page.locator('h1').waitFor()
  if (upload) await page.locator('input[type=file]').setInputFiles(SAMPLE1)
  else await page.getByRole('button', { name: /try an ai sample/i }).click()
  const outcome = await Promise.race([
    page.getByRole('alert').first().waitFor({ timeout: 90000 }).then(() => 'alert'),
    page.waitForSelector('article.panel', { timeout: 90000 }).then(() => 'result'),
  ]).catch(() => 'stuck')
  const alert = outcome === 'alert' ? await page.getByRole('alert').first().innerText() : ''
  const trust = outcome === 'result' ? await page.locator('.integrity b').first().innerText().catch(() => '') : ''
  const score = outcome === 'result' ? parseFloat(await page.locator('.ring b').first().innerText()) : null
  console.log('INFO  ' + label + ' -> ' + outcome + (alert ? ' "' + alert + '"' : '') + (score !== null ? ' score ' + score + ' trust "' + trust + '"' : ''))
  const r = { outcome, alert, trust, score, rec, busy: await page.locator('.progress').count() }
  await ctx.close()
  return r
}

try {
  for (const [label, re] of [
    ['wasm loader js missing', /vision_wasm_internal\.js$|vision_wasm_module_internal\.js$/],
    ['wasm binary missing', /\.wasm$/],
    ['face_landmarker.task missing', /face_landmarker\.task$/],
    ['face.tflite missing', /face\.tflite$/],
  ]) {
    const r = await scenario(label, re)
    check(r.outcome === 'alert', label + ': a readable error is shown (got ' + r.outcome + ')')
    check(/fail|could not|try|reload/i.test(r.alert), label + ': message tells the user what to do: "' + r.alert + '"')
    check(r.busy === 0, label + ': spinner is gone')
    check(r.rec.pageErrors.length === 0, label + ': no uncaught exception', r.rec.pageErrors)
  }
  {
    // nsfw model missing: moderation() returns null, analysis must continue (documented design)
    const r = await scenario('nsfwjs MobileNetV2 chunk missing', /group1-shard1of1|model\.min-/)
    check(r.outcome === 'result' || r.outcome === 'alert', 'nsfw chunk missing: ends in a result or a readable error, never a stuck spinner (' + r.outcome + ')')
    check(r.rec.pageErrors.length === 0, 'nsfw chunk missing: no uncaught exception', r.rec.pageErrors)
    if (r.outcome === 'result')
      check(!/no integrity signals found/i.test(r.trust), 'nsfw chunk missing: the missing safety screen is not silently treated as "safe" (trust "' + r.trust + '", score ' + r.score + ')')
  }
  {
    // identity model missing: the upload must NOT pass as verified; the photo has to be blocked or an error shown
    const r = await scenario('face_recognition_model.bin missing (upload with a stored selfie)', /face_recognition_model/, { upload: true })
    check(r.outcome !== 'stuck', 'identity model missing: not a stuck spinner (' + r.outcome + ')')
    check(r.rec.pageErrors.length === 0, 'identity model missing: no uncaught exception', r.rec.pageErrors)
    if (r.outcome === 'result')
      check(!/no integrity/i.test(r.trust), 'identity model missing: the photo is NOT waved through as "no integrity issues" (trust "' + r.trust + '", score ' + r.score + ')')
  }
  {
    // index.html and assets are fine but the wrong base was built: simulate by hiding the sample photos
    const r = await scenario('sample photo missing (hero + sample)', /sample1\.jpg$/)
    check(r.outcome !== 'stuck', 'sample photo missing: not a stuck spinner (' + r.outcome + ')')
    check(r.rec.pageErrors.length === 0, 'sample photo missing: no uncaught exception', r.rec.pageErrors)
  }
} catch (e) {
  check(false, 'script crashed: ' + (e.stack || e))
} finally {
  srv.block = null
  await browser.close()
  await srv.close()
}
finish('deploy/missing-assets')

