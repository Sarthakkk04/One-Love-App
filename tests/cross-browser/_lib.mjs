// Shared helpers for the cross-browser tests (tests/cross-browser/*.mjs).
//
// Needs the dev server on http://127.0.0.1:5173 (owned by someone else: never
// started or stopped here). Every generated file goes to the OS temp dir: Vite
// reloads the page if the project folder changes mid-test.
//
// Engines: Chrome (channel 'chrome'), Edge (channel 'msedge') and, when the
// Playwright downloads exist, Firefox and WebKit. An engine that cannot be
// launched is reported as SKIP (never silently as PASS) and the file exits 0
// only if every engine that DID launch passed. Set ENGINES=chrome,msedge to pick.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, firefox, webkit, devices } from 'playwright'
import { score as apiScore } from '../../server.mjs'

export { devices }
// BASE_URL overrides the dev server (default: the user's server on 5173).
export const URL_DEV = process.env.BASE_URL || 'http://127.0.0.1:5173/'
const ORIGIN = new URL(URL_DEV).origin + '/'
export const ROOT = resolve(import.meta.dirname, '..', '..')
export const pub = (f) => join(ROOT, 'public', f)
export const SAMPLE0 = pub('sample0.jpg')
export const SAMPLE1 = pub('sample1.jpg')
export const SAMPLE2 = pub('sample2.jpg')
export const DEMO = (n) => join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo', 'sample' + n + '.jpg')
export const KEY = 'datepe.identity.v2'
export const SELFIE = JSON.parse(readFileSync(join(ROOT, 'fixtures', 'selfie.json'), 'utf8'))
export const OUT = join(tmpdir(), 'datepe-cross-browser')
mkdirSync(OUT, { recursive: true })

// ---- harness ----------------------------------------------------------------
let fails = 0,
  runs = 0
const failed = []
export const notes = []
export function check(ok, msg, detail) {
  runs++
  if (!ok) {
    fails++
    failed.push(msg)
  }
  console.log((ok ? 'PASS ' : 'FAIL ') + msg + (!ok && detail !== undefined ? '  -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''))
  return ok
}
export const note = (msg) => {
  notes.push(msg)
  console.log('NOTE ' + msg)
}
export function finish(name) {
  console.log('\n' + name + ': ' + (runs - fails) + '/' + runs + ' checks passed' + (fails ? ', ' + fails + ' FAILED' : ''))
  if (fails) console.log('Failed:\n - ' + failed.join('\n - '))
  process.exit(fails ? 1 : 0)
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function step(name, fn) {
  try {
    return await fn()
  } catch (e) {
    check(false, name + ' (threw)', String(e.stack || e).split('\n').slice(0, 3).join(' | '))
  }
}

// ---- engines ------------------------------------------------------------------
export const ENGINES = {
  chrome: { type: chromium, opts: { channel: 'chrome' }, mobile: 'Pixel 7' },
  msedge: { type: chromium, opts: { channel: 'msedge' }, mobile: 'Pixel 7' },
  firefox: { type: firefox, opts: {}, mobile: null },
  webkit: { type: webkit, opts: {}, mobile: 'iPhone 13' },
}
const want = (process.env.ENGINES || 'chrome,msedge,firefox,webkit').split(',')
export async function launchAll(extra = {}) {
  const out = []
  for (const name of want) {
    const e = ENGINES[name]
    if (!e) continue
    try {
      const browser = await e.type.launch({ ...e.opts, ...extra })
      out.push({ name, browser, version: browser.version(), mobile: e.mobile })
    } catch (err) {
      note('SKIP engine ' + name + ': cannot launch (' + String(err.message).split('\n')[0] + ')')
    }
  }
  return out
}

// ---- page with logging ----------------------------------------------------------
// Known third-party noise (MediaPipe / TF.js telemetry etc.).
export const NOISE = [
  /XNNPACK delegate/,
  /odml\.pa\.googleapis\.com/,
  /gl_context/,
  /inference_feedback_manager/,
  /already registered/,
  /Platform browser has already been set/,
  /^The kernel '/,
  /Scoring API unavailable, scored locally/,
]
export async function mockApi(page, mode = 'online') {
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    let body = null
    try {
      body = JSON.parse(req.postData() || 'null')
    } catch {}
    page.log.api.push(req.url())
    if (mode === 'offline') return route.abort('connectionrefused')
    try {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(apiScore(body)) })
    } catch (e) {
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: e.message }) })
    }
  })
}
export async function openApp(browser, { url = URL_DEV, seeded = true, ctxOpts = {}, api = 'online', viewport = { width: 1280, height: 900 } } = {}) {
  const ctx = await browser.newContext({ ...(ctxOpts.userAgent || ctxOpts.isMobile ? {} : { viewport }), ...ctxOpts })
  const page = await ctx.newPage()
  page.setDefaultTimeout(90000)
  page.log = { errors: [], warnings: [], pageErrors: [], failed: [], external: [], api: [] }
  page.on('console', (m) => {
    if (m.type() === 'error') page.log.errors.push(m.text())
    if (m.type() === 'warning') page.log.warnings.push(m.text())
  })
  page.on('pageerror', (e) => page.log.pageErrors.push(String(e.message)))
  page.on('requestfailed', (r) => page.log.failed.push(r.url() + ' ' + (r.failure()?.errorText || '')))
  page.on('request', (r) => {
    const u = r.url()
    if (!(u.startsWith(ORIGIN) || u.startsWith('blob:') || u.startsWith('data:'))) page.log.external.push(u)
  })
  if (api) await mockApi(page, api)
  await page.goto(url)
  if (seeded) await seed(page)
  else await page.evaluate(() => localStorage.clear())
  await page.reload()
  return page
}
export async function seed(page) {
  await page.evaluate(
    ([k, d]) => localStorage.setItem(k, JSON.stringify({ descriptors: d, at: new Date().toISOString() })),
    [KEY, SELFIE.descriptors],
  )
}
export const unexpected = (page, extra = []) => {
  const bad = (t) => ![...NOISE, ...extra].some((re) => re.test(t))
  return { errors: page.log.errors.filter(bad), warnings: page.log.warnings.filter(bad), pageErrors: page.log.pageErrors }
}
export const input = (page) => page.locator('input[type=file]')
export const resultsReady = (page, ms = 150000) => page.locator('article.active').first().waitFor({ timeout: ms })
export async function summary(page, n = 0) {
  const a = page.locator('article.panel').nth(n)
  return {
    score: parseFloat(await a.locator('.ring b').innerText()),
    verdict: (await a.locator('h2').innerText()).trim(),
    chips: (await a.locator('.chips').innerText()).replace(/\s+/g, ' ').trim(),
    trust: (await a.locator('.integrity b').innerText()).trim(),
    via: (await a.locator('.xcheck b').innerText()).trim(),
  }
}

// ---- fixtures (built in a page canvas, written to the temp dir) --------------------
const b64 = (f) => 'data:image/jpeg;base64,' + readFileSync(f).toString('base64')
export async function canvasFile(page, draw, w, h, type = 'image/jpeg', quality = 0.92) {
  const urls = draw.map((d) => ({ ...d, u: b64(d.file) }))
  const arr = await page.evaluate(
    async ([draw, w, h, type, q]) => {
      const load = async (u) => {
        const i = new Image()
        i.src = u
        await i.decode()
        return i
      }
      const cv = document.createElement('canvas')
      cv.width = w
      cv.height = h
      const c = cv.getContext('2d')
      c.fillStyle = '#fff'
      c.fillRect(0, 0, w, h)
      for (const d of draw) c.drawImage(await load(d.u), d.x, d.y, d.w, d.h)
      const blob = await new Promise((r) => cv.toBlob(r, type, q))
      return Array.from(new Uint8Array(await blob.arrayBuffer()))
    },
    [urls, w, h, type, quality],
  )
  return Buffer.from(arr)
}
export function write(name, buf) {
  const p = join(OUT, name)
  writeFileSync(p, buf)
  return p
}
// Fixtures are generated once, by Chrome, and reused by every engine, so a
// canvas difference between engines cannot hide inside the fixture itself.
export async function fixtures(page) {
  const W = 508,
    H = 900
  if (!existsSync(join(OUT, 'collage.jpg'))) {
    write('collage.jpg', await canvasFile(page, [{ file: SAMPLE1, x: 0, y: 0, w: W, h: H }, { file: SAMPLE0, x: W, y: 0, w: W, h: H }], W * 2, H))
  }
  return { collage: join(OUT, 'collage.jpg'), stranger: DEMO(2), own: SAMPLE1, sample0: SAMPLE0, sample2: SAMPLE2 }
}
export const bytes = (f) => readFileSync(f)
export const horizontalOverflow = (page) =>
  page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }))
