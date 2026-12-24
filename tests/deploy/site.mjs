// Real-Chrome tests of the static GitHub Pages deploy, at the sub-path
// (http://127.0.0.1:9180/One-Love-App/) AND at the root (http://127.0.0.1:9181/).
// Builds into the OS temp dir, serves with a GitHub-Pages-like static server (no API,
// no SPA fallback). Does not touch the project folder or the dev server.
//   node tests/deploy/site.mjs            (about 4-8 minutes)
// Exits 1 on any failure.
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import {
  KEY, SAMPLE0, SAMPLE1, SELFIE, STRANGER, SUB, WORK,
  bad404, buildSite, check, expect, finish, instrument, launch, mkdirp, pagesServer, sleep,
} from './_lib.mjs'

const CFGS = [
  { name: 'subpath', base: SUB, prefix: '/One-Love-App', port: 9180 },
  { name: 'root', base: '/', prefix: '', port: 9181 },
].filter((c) => !process.env.ONLY || process.env.ONLY === c.name)

const get = (url, method = 'GET') =>
  new Promise((ok, bad) => {
    const r = http.request(url, { method }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('latin1') }))
    })
    r.on('error', bad)
    r.end()
  })

// console errors we tolerate: the browser's own "Failed to load resource" line for the
// POST to the API that a static host cannot answer. Anything else is a bug.
const isApiNoise = (m) => /api\/score/.test(m.url) || /Failed to load resource/.test(m.text)
// mediapipe's wasm prints an INFO line to stderr, which Chrome surfaces as a console ERROR (same in dev)
const isWasmInfo = (m) => /^INFO: /.test(m.text)
const unexpectedConsole = (rec) => rec.console.filter((m) => m.type === 'error' && !isApiNoise(m) && !isWasmInfo(m))

async function newPage(browser, srv, { seed = false, camera = false } = {}) {
  const ctx = await browser.newContext({ permissions: camera ? ['camera'] : [], viewport: { width: 1280, height: 900 } })
  if (seed)
    await ctx.addInitScript(
      ([k, v]) => {
        if (!localStorage.getItem(k)) localStorage.setItem(k, v)
      },
      [KEY, SELFIE],
    )
  const page = await ctx.newPage()
  const rec = instrument(page, srv.origin)
  return { ctx, page, rec }
}

const clean = (cfg, rec, label) => {
  const tag = '[' + cfg.name + '] ' + label + ': '
  check(bad404(rec).length === 0, tag + 'zero 4xx/5xx GET responses', bad404(rec).map((r) => r.status + ' ' + r.url))
  check(rec.offsite.length === 0, tag + 'zero requests outside the origin', rec.offsite)
  check(rec.csp.length === 0, tag + 'zero CSP violations', rec.csp)
  check(rec.failed.length === 0, tag + 'zero failed requests', rec.failed)
  check(rec.pageErrors.length === 0, tag + 'zero uncaught page errors', rec.pageErrors)
  check(unexpectedConsole(rec).length === 0, tag + 'zero unexpected console errors', unexpectedConsole(rec))
  if (cfg.prefix) {
    const leaks = rec.requests
      .map((r) => new URL(r.url))
      .filter((u) => u.protocol === 'http:')
      .filter((u) => u.origin === 'http://127.0.0.1:' + cfg.port && u.pathname !== cfg.prefix && !/^\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.startsWith(cfg.prefix + '/'))
    check(leaks.length === 0, tag + 'every request stays under ' + cfg.prefix + '/', leaks.map((u) => u.pathname))
  }
}
const mime = (rec, part) => expect(rec, part).find((r) => r.status === 200)?.type

async function runCfg(cfg, browser, srv) {
  const U = srv.origin + cfg.base
  const tag = '[' + cfg.name + '] '

  // ---------------------------------------------------------------- 1. page load
  {
    const { ctx, page, rec } = await newPage(browser, srv)
    await page.goto(U, { waitUntil: 'load' })
    await page.locator('h1').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await sleep(500)
    check(/Put your best/.test(await page.locator('h1').innerText()), tag + 'page renders the hero')
    check((await page.title()).includes('DatePe'), tag + 'title')
    const imgs = await page.$$eval('.art img', (l) => l.map((i) => [i.complete, i.naturalWidth]))
    check(imgs.length === 3 && imgs.every(([c, w]) => c && w > 0), tag + '3 hero images decoded', imgs)
    const fonts = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family))
    check(fonts.some((f) => /DM Sans/.test(f)) && fonts.some((f) => /Fraunces/.test(f)), tag + 'DM Sans + Fraunces fonts loaded', fonts)
    const used = await page.evaluate(() => getComputedStyle(document.querySelector('h1')).fontFamily + ' | ' + getComputedStyle(document.body).fontFamily)
    check(/Fraunces|DM Sans/.test(used), tag + 'fonts applied to h1/body: ' + used)
    check(/text\/html/.test(rec.responses[0].type), tag + 'index.html MIME ' + rec.responses[0].type)
    for (const r of rec.responses.filter((r) => /\.woff2$/.test(r.url))) check(/font\/woff2/.test(r.type), tag + 'woff2 MIME ' + r.type)
    check(rec.responses.filter((r) => /\.jpg$/.test(r.url)).every((r) => r.type === 'image/jpeg'), tag + 'jpg MIME')
    check(rec.responses.some((r) => /assets\/index-.*\.css$/.test(r.url) && /text\/css/.test(r.type)), tag + 'css MIME text/css')
    check(rec.responses.some((r) => /assets\/index-.*\.js$/.test(r.url) && /javascript/.test(r.type)), tag + 'js MIME javascript')
    check(rec.requests.filter((r) => /wasm|face_landmarker|face\.tflite|models\//.test(r.url)).length === 0, tag + 'heavy models are NOT fetched just by opening the page', rec.requests.map((r) => r.url))
    // window.__analyze etc. are dev-only
    check(await page.evaluate(() => !('__analyze' in window) && !('__identity' in window) && !('__prints' in window)), tag + 'dev probes are not exposed in the production build')
    check(await page.evaluate((k) => localStorage.getItem(k) === null, KEY), tag + 'no stored selfie on a fresh browser; upload is locked')
    check(await page.getByRole('button', { name: /open camera/i }).isVisible(), tag + 'Open camera shown')
    check((await page.locator('input[type=file]').count()) === 1 && !(await page.getByText('Choose photo').count()), tag + 'file drop zone is not offered before the selfie check')
    clean(cfg, rec, 'load')
    await ctx.close()
  }

  // ---------------------------------------------- 2. AI sample + API 404 fallback
  {
    srv.post.status = 404
    srv.log.length = 0
    const { ctx, page, rec } = await newPage(browser, srv)
    await page.goto(U)
    await page.getByRole('button', { name: /try an ai sample/i }).click()
    const t0 = Date.now()
    await page.locator('.progress').waitFor({ timeout: 15000 })
    check(true, tag + 'progress UI shows while analysing')
    await page.waitForSelector('article.panel', { timeout: 240000 })
    console.log('INFO  ' + tag + 'first sample analysis (cold, localhost): ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s')
    const score = parseFloat(await page.locator('.ring b').first().innerText())
    check(score >= 0 && score <= 10, tag + 'sample produced a score ' + score)
    check(await page.getByText('Scored in your browser (API offline)').first().isVisible(), tag + 'label "Scored in your browser (API offline)" is shown')
    check(!(await page.getByText('Scored by the DatePe scoring API').count()), tag + 'API label NOT shown')
    const posts = srv.log.filter((l) => l.method === 'POST')
    check(posts.length === 1 && posts[0].path === cfg.prefix + '/api/score', tag + 'exactly one POST, to ' + cfg.prefix + '/api/score', posts)
    check(!(await page.locator('[role=alert]').count()), tag + 'no error banner')
    // every runtime resource came from the base with 200 and the right MIME
    const need = [
      ['vision_wasm', 200, /javascript/],
      ['.wasm', 200, /application\/wasm/],
      ['face_landmarker.task', 200, /octet-stream/],
      ['face.tflite', 200, /octet-stream/],
      ['group1-shard1of1', 200, /javascript/],
    ]
    for (const [part, st, re] of need) {
      const hit = expect(rec, part)
      check(hit.length > 0 && hit.every((h) => h.status === st), tag + part + ' loaded ' + hit.map((h) => h.status).join(','))
      check(re.test(hit[0]?.type || ''), tag + part + ' MIME ' + hit[0]?.type)
    }
    const wasm = srv.log.filter((l) => l.method === 'GET' && /\.wasm$/.test(l.path)).map((l) => l.path.split('/').pop())
    console.log('INFO  ' + tag + 'server-side .wasm GETs for one cold analysis: ' + wasm.join(', '))
    check(new Set(wasm).size === 1, tag + 'exactly one wasm build is downloaded (not both)', wasm)
    check(wasm.length === 1, tag + 'the 14.7 MB wasm is fetched ONCE per cold load (landmarker + blaze are created in parallel)', wasm)
    const dead = rec.requests.filter((r) => /shard\d+of[26]|inception|mobilenet_v2_mid/i.test(r.url))
    check(dead.length === 0, tag + 'unused nsfwjs variants are never requested', dead.map((d) => d.url))
    check(expect(rec, 'face_recognition_model').length === 0, tag + 'AI sample does not load the face-recognition model (sample skips the match)')
    check(rec.console.some((m) => m.type === 'warning' && /Scoring API unavailable/.test(m.text)), tag + 'fallback is logged as a warning, not an error')
    const apiErrs = rec.console.filter((m) => m.type === 'error' && isApiNoise(m))
    console.log('INFO  ' + tag + 'browser-generated console errors from the API miss: ' + apiErrs.length + ' ' + JSON.stringify(apiErrs.map((e) => e.text)))
    check(apiErrs.length <= 1, tag + 'at most one console error line for the API miss per scoring call', apiErrs.length)
    // toggling a flag re-scores (second API call) and stays usable
    const flag = page.locator('.flags button, [aria-pressed]').filter({ hasText: /glasses|covered|outdated|edited|explicit|consent/i }).first()
    if (await flag.count()) {
      await flag.click()
      await sleep(1500)
      check(!(await page.locator('[role=alert]').count()) && rec.pageErrors.length === 0, tag + 'flag toggle re-scores without errors in offline mode')
    }
    clean(cfg, rec, 'AI sample')
    // second run in same page: caches are warm, nothing new should 404
    await page.getByRole('button', { name: /start over/i }).click()
    await page.getByRole('button', { name: /try an ai sample/i }).click()
    await page.waitForSelector('article.panel', { timeout: 120000 })
    check(bad404(rec).length === 0 && rec.pageErrors.length === 0, tag + 'second analysis in the same page is clean')
    await ctx.close()
  }

  // --------------------------------- 3. what the API 'host' might answer instead
  const variants = [
    ['405 Method Not Allowed (what many static hosts send for POST)', { status: 405, type: 'text/html', body: 'Not allowed' }],
    ['200 with the HTML shell (SPA-style fallback)', { status: 200, type: 'text/html', body: '<!doctype html><title>x</title>' }],
    ['200 with unrelated JSON', { status: 200, type: 'application/json', body: '{"ok":true}' }],
    ['200 with truncated JSON', { status: 200, type: 'application/json', body: '{"results":[{"id":' }],
    ['502 from a proxy', { status: 502, type: 'text/html', body: 'Bad gateway' }],
  ]
  for (const [label, v] of variants) {
    srv.post = v
    const { ctx, page, rec } = await newPage(browser, srv)
    await page.goto(U)
    await page.getByRole('button', { name: /try an ai sample/i }).click()
    const ok = await page.waitForSelector('article.panel', { timeout: 240000 }).then(() => true, () => false)
    check(ok, tag + 'API answers ' + label + ' -> result still shown')
    if (ok) check(await page.getByText('Scored in your browser (API offline)').first().isVisible(), tag + '   ... local-fallback label for ' + v.status)
    check(rec.pageErrors.length === 0, tag + '   ... no uncaught error', rec.pageErrors)
    check(!(await page.locator('[role=alert]').count()), tag + '   ... no error banner')
    await ctx.close()
  }
  // an API host that accepts the connection and never answers (dead / very slow backend):
  // the page must not stay on "Scoring 10 factors" forever.
  {
    srv.post = { hang: true }
    const { ctx, page, rec } = await newPage(browser, srv)
    await page.goto(U)
    await page.getByRole('button', { name: /try an ai sample/i }).click()
    const ok = await page.waitForSelector('article.panel', { timeout: 45000 }).then(() => true, () => false)
    const stuckOn = ok ? '' : await page.locator('.progress li.now').innerText().catch(() => '?')
    check(ok, tag + 'API that never answers: result shown within 45 s (no fetch timeout otherwise)', 'still on step "' + stuckOn + '" after 45 s')
    check(rec.pageErrors.length === 0, tag + '   ... no uncaught error while waiting')
    await ctx.close()
    srv.dropHung()
  }

  // ------------------------------------------- 4. identity: upload on the subpath
  {
    srv.post = { status: 404, type: 'text/html; charset=utf-8', body: '<h1>404</h1>' }
    const { ctx, page, rec } = await newPage(browser, srv, { seed: true })
    await page.goto(U)
    check(await page.getByText(/Verified with your live selfie/).isVisible(), tag + 'seeded selfie -> "Verified with your live selfie"')
    check(!(await page.getByRole('button', { name: /open camera/i }).count()), tag + 'camera step is skipped when verified')
    const photo = async (file) => {
      await page.locator('input[type=file]').setInputFiles(file)
      await page.waitForSelector('article.panel', { timeout: 240000 })
      const out = {
        chips: (await page.locator('.chips').first().innerText()).replace(/\s+/g, ' '),
        trust: await page.locator('.integrity b').first().innerText(),
        score: parseFloat(await page.locator('.ring b').first().innerText()),
        via: await page.getByText(/Scored (by|in)/).first().innerText(),
      }
      await page.getByRole('button', { name: /start over/i }).click()
      return out
    }
    const own = await photo(SAMPLE1)
    check(/Matches your selfie/.test(own.chips) && /no integrity/.test(own.trust), tag + 'her other photo matches the stored selfie', own)
    check(/API offline/.test(own.via), tag + 'upload path also falls back to local scoring: ' + own.via)
    const man = expect(rec, 'face_recognition_model-weights_manifest.json')
    const bin = expect(rec, 'face_recognition_model.bin')
    check(man.length === 1 && man[0].status === 200 && /json/.test(man[0].type), tag + 'weights manifest loaded from ' + cfg.base + 'models/ (JSON)', man)
    check(bin.length === 1 && bin[0].status === 200 && /octet-stream/.test(bin[0].type), tag + 'face_recognition_model.bin loaded (octet-stream)', bin)
    check(bin[0]?.url.startsWith(srv.origin + cfg.base + 'models/'), tag + 'model fetched from the sub-path: ' + bin[0]?.url)
    const other = await photo(STRANGER)
    check(/Not you/.test(other.chips) && /blocked/.test(other.trust) && other.score <= 3, tag + 'a stranger is blocked and scored red', other)
    check(expect(rec, 'face_recognition_model.bin').length === 1, tag + 'the model is fetched once, not per photo')
    // not-an-image / wrong type / huge are refused client side
    await page.locator('input[type=file]').setInputFiles({ name: 'x.jpg', mimeType: 'text/plain', buffer: Buffer.from('hello') })
    check(await page.getByRole('alert').isVisible(), tag + 'a non-image is refused with a message')
    clean(cfg, rec, 'verified upload')
    // "Redo the selfie check" returns to the camera step
    await page.getByRole('button', { name: /redo the selfie check/i }).click()
    check(await page.getByRole('button', { name: /open camera/i }).isVisible(), tag + 'Redo -> Open camera is back')
    check(await page.evaluate((k) => localStorage.getItem(k), KEY) === null, tag + 'Redo clears the stored descriptors')
    await ctx.close()
  }

  // ------------------------------------- 5. camera: permission step and denial
  {
    const { ctx, page, rec } = await newPage(browser, srv)
    await page.goto(U)
    await page.getByRole('button', { name: /open camera/i }).click()
    await page.getByRole('alert').waitFor({ timeout: 15000 })
    const msg = await page.getByRole('alert').innerText()
    check(/blocked|No camera|could not/i.test(msg), tag + 'no camera / denied -> readable error: "' + msg + '"')
    check(await page.getByRole('button', { name: /try again/i }).isVisible(), tag + '"Try again" offered')
    check(rec.pageErrors.length === 0, tag + 'denied camera raises no uncaught error', rec.pageErrors)
    await ctx.close()
  }
  {
    // a fake webcam showing the sample photo, frozen: look-straight passes, which loads
    // the face model from the sub-path; the random second prompt (turn/smile/blink) must NOT pass.
    const still = join(WORK, cfg.name + '-still.y4m')
    execFileSync(ffmpeg.path, ['-y', '-loglevel', 'error', '-loop', '1', '-t', '6', '-i', SAMPLE0, '-vf', 'crop=440:330:60:240,scale=640:480,setsar=1,fps=10', '-pix_fmt', 'yuv420p', still])
    const cam = await launch({ camera: true, fakeVideo: still })
    const { ctx, page, rec } = await newPage(cam, srv, { camera: true })
    await page.goto(U)
    await page.getByRole('button', { name: /open camera/i }).click()
    await page.locator('.steps').waitFor({ timeout: 120000 })
    check(await page.locator('video').evaluate((v) => !!v.srcObject), tag + 'camera stream attached (permission step reached)')
    const steps = await page.locator('.steps li').allInnerTexts()
    check(steps.length === 4 && /straight/i.test(steps[0]) && /again/i.test(steps[3]), tag + 'four enrolment steps: ' + JSON.stringify(steps.map((s) => s.replace(/\s+/g, ' '))))
    const t0 = Date.now()
    let passedFront = false
    while (Date.now() - t0 < 90000 && !passedFront) {
      passedFront = (await page.locator('.steps li.done').count()) >= 1
      if (!passedFront) await sleep(500)
    }
    check(passedFront, tag + 'first step (look straight) completes with the live camera frames')
    await sleep(3000)
    const bin = expect(rec, 'face_recognition_model.bin')
    check(bin.length === 1 && bin[0].status === 200 && bin[0].url.startsWith(srv.origin + cfg.base + 'models/'), tag + 'face model loaded from ' + cfg.base + 'models/ during enrolment', bin)
    check(/octet-stream/.test(bin[0]?.type || ''), tag + 'model MIME ' + bin[0]?.type)
    const chunk = rec.responses.filter((r) => /face-api/.test(r.url))
    check(chunk.length === 1 && chunk[0].status === 200, tag + 'face-api chunk loaded lazily from the base', chunk)
    const stuck = !(await page.getByText(/Verified with your live selfie/).count())
    check(stuck, tag + 'a frozen photo does not complete the random live prompts (replay blocked)')
    check(await page.evaluate((k) => localStorage.getItem(k), KEY) === null, tag + 'nothing stored for a replayed photo')
    clean(cfg, rec, 'enrolment')
    await cam.close()
  }

  // ----------------------------------------------- 6. URL handling of the host
  {
    const pre = cfg.prefix
    if (pre) {
      let r = await get(srv.origin + pre)
      check(r.status === 301 && r.headers.location === pre + '/', tag + 'no trailing slash -> 301 to ' + pre + '/ (GitHub Pages behaviour)')
      r = await get(srv.origin + pre + '/index.html')
      check(r.status === 200, tag + '/index.html explicit')
      r = await get(srv.origin + pre + '/does-not-exist')
      check(r.status === 404, tag + 'unknown path -> 404 (no SPA fallback; the app has no client routes)')
      r = await get(srv.origin + pre.toLowerCase() + '/')
      check(r.status === 404, tag + 'wrong-case URL -> 404 (Pages is case-sensitive)')
      r = await get(srv.origin + '/')
      check(r.status === 404, tag + 'origin root has nothing (project pages only serve the sub-path)')
      for (const f of ['api/score', 'wasm/vision_wasm_internal.wasm', 'models/face_recognition_model.bin', 'face_landmarker.task'])
        check((await get(srv.origin + '/' + f)).status === 404, tag + 'root-absolute /' + f + ' is NOT served (so the app must never request it)')
      const { ctx, page, rec } = await newPage(browser, srv)
      await page.goto(srv.origin + pre)
      check(page.url() === srv.origin + pre + '/', tag + 'browser lands on ' + page.url())
      await page.locator('h1').waitFor()
      clean(cfg, rec, 'no-slash entry')
      await page.goto(U + '?utm_source=x#top')
      await page.locator('h1').waitFor()
      check(true, tag + 'query string + hash entry renders')
      await page.reload()
      await page.locator('h1').waitFor()
      check(true, tag + 'reload renders')
      await ctx.close()
    }
  }
}

mkdirp(WORK)
const browser = await launch()
const servers = []
try {
  for (const cfg of CFGS) {
    console.log('\n===== ' + cfg.name + ' (' + cfg.base + ') =====')
    const built = buildSite('site-' + cfg.name, cfg.base)
    const srv = await pagesServer({ dir: built.site, port: cfg.port, prefix: cfg.prefix })
    servers.push(srv)
    await runCfg(cfg, browser, srv)
  }
} catch (e) {
  check(false, 'script crashed: ' + (e.stack || e))
} finally {
  await browser.close()
  await Promise.all(servers.map((s) => s.close()))
}
finish('deploy/site')



