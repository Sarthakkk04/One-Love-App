// Shared helpers for the UI end-to-end tests (tests/ui/*.mjs).
//
// Needs the dev server on http://127.0.0.1:5173 (owned by someone else: never
// started or stopped here). /api is NOT assumed to exist on the dev server, so
// every test controls it with page.route (see mockApi). All generated media and
// screenshots go to the OS temp dir: Vite reloads the page if the project folder
// changes mid-test.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { score as apiScore } from '../../server.mjs'

// Override with DATEPE_URL=http://127.0.0.1:9161/ to test against your own dev server.
export const URL_DEV = process.env.DATEPE_URL || 'http://127.0.0.1:5173/'
export const ROOT = resolve(import.meta.dirname, '..', '..')
export const pub = (f) => join(ROOT, 'public', f)
export const SAMPLE0 = pub('sample0.jpg')
export const SAMPLE1 = pub('sample1.jpg')
export const SAMPLE2 = pub('sample2.jpg')
export const DEMO = (n) =>
  join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo', 'sample' + n + '.jpg')
export const KEY = 'datepe.identity.v2'
export const SELFIE = JSON.parse(readFileSync(join(ROOT, 'fixtures', 'selfie.json'), 'utf8'))

// Everything generated lives here (screens, fixtures), never in the project.
export const OUT = join(tmpdir(), 'datepe-ui-e2e')
mkdirSync(OUT, { recursive: true })
export const shot = (name) => join(OUT, name + '.png')

// ---- tiny harness: PASS/FAIL lines, summary, non-zero exit on any failure ----
let fails = 0,
  runs = 0
const failed = []
export function check(ok, msg, detail) {
  runs++
  if (!ok) {
    fails++
    failed.push(msg)
  }
  console.log((ok ? 'PASS ' : 'FAIL ') + msg + (!ok && detail !== undefined ? '  -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''))
  return ok
}
export function finish(name) {
  console.log('\n' + name + ': ' + (runs - fails) + '/' + runs + ' checks passed' + (fails ? ', ' + fails + ' FAILED' : ''))
  if (fails) console.log('Failed:\n - ' + failed.join('\n - '))
  process.exit(fails ? 1 : 0)
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function waitFor(fn, ms = 20000, every = 100) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(every)
  }
  return false
}
// Run a test body, turning a thrown error into a FAIL instead of aborting the file.
export async function step(name, fn) {
  try {
    await fn()
  } catch (e) {
    check(false, name + ' (threw)', String(e.stack || e).split('\n').slice(0, 3).join(' | '))
  }
}

export const launch = (opts = {}) => chromium.launch({ channel: 'chrome', ...opts })

// ---- a page with logging ----------------------------------------------------
// Console noise is collected, not ignored: tests assert on page.log.errors etc.
export async function openApp(browser, { url = URL_DEV, viewport = { width: 1280, height: 900 }, seeded = true, ctxOpts = {}, api = 'online', base = new globalThis.URL(url).origin } = {}) {
  const ctx = await browser.newContext({ viewport, ...ctxOpts })
  const page = await ctx.newPage()
  page.setDefaultTimeout(60000)
  page.log = { errors: [], warnings: [], pageErrors: [], external: [], failed: [], api: [] }
  page.on('console', (m) => {
    if (m.type() === 'error') page.log.errors.push(m.text())
    if (m.type() === 'warning') page.log.warnings.push(m.text())
  })
  page.on('pageerror', (e) => page.log.pageErrors.push(String(e.message)))
  page.on('requestfailed', (r) => page.log.failed.push(r.url() + ' ' + (r.failure()?.errorText || '')))
  page.on('request', (r) => {
    const u = r.url()
    if (!(u.startsWith(base + '/') || u.startsWith('blob:') || u.startsWith('data:'))) page.log.external.push(u)
  })
  if (api) await mockApi(page, api)
  await page.addInitScript(TRACK_URLS)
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
// Known third-party noise (MediaPipe, TF.js). Anything else is unexpected.
export const NOISE = [
  /XNNPACK delegate/,
  /odml\.pa\.googleapis\.com/, // MediaPipe telemetry, blocked by the CSP
  /gl_context\.cc/,
  /inference_feedback_manager/,
  /already registered/,
  /Platform browser has already been set/,
  /^The kernel '/,
  /Scoring API unavailable, scored locally/, // the app's own, expected when the API is down
]
export const unexpected = (page, extra = []) => {
  const bad = (t) => ![...NOISE, ...extra].some((re) => re.test(t))
  return {
    errors: page.log.errors.filter(bad),
    warnings: page.log.warnings.filter(bad),
    pageErrors: page.log.pageErrors,
  }
}
// Track blob: URLs made for images and which of them were never revoked.
export const TRACK_URLS = () => {
  const live = (window.__liveUrls = new Set())
  window.__madeUrls = 0
  const mk = URL.createObjectURL.bind(URL),
    rv = URL.revokeObjectURL.bind(URL)
  URL.createObjectURL = (b) => {
    const u = mk(b)
    if (b?.type?.startsWith?.('image/')) {
      live.add(u)
      window.__madeUrls++
    }
    return u
  }
  URL.revokeObjectURL = (u) => {
    live.delete(u)
    return rv(u)
  }
}
export const liveUrls = (page) => page.evaluate(() => window.__liveUrls.size)
// A real (trusted) OS-style file drop onto the middle of `selector`, through CDP.
export async function dropFiles(page, files, selector = 'button.drop') {
  const cdp = await page.context().newCDPSession(page)
  const b = await page.locator(selector).boundingBox()
  const x = b.x + b.width / 2,
    y = b.y + b.height / 2
  const data = { items: [], files, dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x, y, data })
  await cdp.detach().catch(() => {})
}
export const resetLog = (page) => {
  for (const k of Object.keys(page.log)) page.log[k] = []
}
export const input = (page) => page.locator('input[type=file]')
export const resultsReady = (page, ms = 120000) => page.locator('article.active').first().waitFor({ timeout: ms })

// ---- API control --------------------------------------------------------------
// modes: 'online' (the real score() from server.mjs, so parity is exact),
// 'offline' (connection refused), '500', 'html', 'garbage' (200 + not JSON),
// 'empty' ({}), 'noresults' ({results:[]}), function(route, request, body)
export async function mockApi(page, mode) {
  await page.unroute('**/api/**').catch(() => {})
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    let body = null
    try {
      body = JSON.parse(req.postData() || 'null')
    } catch {}
    page.log.api.push({ url: req.url(), method: req.method(), body })
    if (typeof mode === 'function') return mode(route, req, body)
    if (mode === 'offline') return route.abort('connectionrefused')
    if (mode === '500') return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })
    if (mode === 'html') return route.fulfill({ status: 200, contentType: 'text/html', body: '<html>proxy error</html>' })
    if (mode === 'garbage') return route.fulfill({ status: 200, contentType: 'application/json', body: '{not json' })
    if (mode === 'empty') return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    if (mode === 'noresults') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"results":[]}' })
    try {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(apiScore(body)) })
    } catch (e) {
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: e.message }) })
    }
  })
}
export const realScore = apiScore
// The real scorer, but each response waits for ctl.delays.shift() ms (default 0).
export function delayedApi(page) {
  const ctl = { delays: [], seen: [] }
  const ready = mockApi(page, async (route, req, body) => {
    const d = ctl.delays.shift() ?? 0
    ctl.seen.push({ d, flags: body?.items?.map((i) => i.flags) })
    if (d) await sleep(d)
    try {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(apiScore(body)) })
    } catch (e) {
      await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: String(e.message) }) }).catch(() => {})
    }
  })
  return { ctl, ready }
}

// ---- fixtures built in a page canvas, then written to the temp dir -----------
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
export function xmpAi(jpg) {
  const xmp = Buffer.from(
    'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>',
  )
  const seg = Buffer.concat([Buffer.from([0xff, 0xe1, (xmp.length + 2) >> 8, (xmp.length + 2) & 255]), xmp])
  return Buffer.concat([jpg.subarray(0, 2), seg, jpg.subarray(2)])
}
// All the odd files used across scripts. Idempotent.
export async function fixtures(page) {
  const f = {}
  const s1 = readFileSync(SAMPLE1)
  const W = 508,
    H = 900
  const cacheOk = existsSync(join(OUT, 'collage.jpg')) && existsSync(join(OUT, 'tiny.jpg'))
  if (!cacheOk) {
    write(
      'collage.jpg',
      await canvasFile(page, [{ file: SAMPLE1, x: 0, y: 0, w: W, h: H }, { file: SAMPLE0, x: W, y: 0, w: W, h: H }], W * 2, H),
    )
    write('tiny.jpg', await canvasFile(page, [{ file: SAMPLE1, x: 0, y: 0, w: 180, h: 319 }], 180, 319))
  }
  f.collage = join(OUT, 'collage.jpg')
  f.tiny = join(OUT, 'tiny.jpg')
  f.ai = write('ai-marked.jpg', xmpAi(s1))
  f.stranger = DEMO(2)
  f.sample0 = SAMPLE0
  f.sample1 = SAMPLE1
  f.sample2 = SAMPLE2
  f.zero = write('zero.jpg', Buffer.alloc(0))
  // > 10 MB: a valid JPEG followed by padding
  f.big = write('big.jpg', Buffer.concat([s1, Buffer.alloc(10 * 1024 * 1024 + 1024)]))
  // exactly 10 MB (the limit is "> 10 MB", so this must be accepted)
  f.exact10 = write('exact10.jpg', Buffer.concat([s1, Buffer.alloc(10 * 1024 ** 2 - s1.length)]))
  f.pdf = write('doc.pdf', Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF'))
  f.txt = write('note.txt', Buffer.from('hello'))
  f.gif = write('pic.gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'))
  f.svg = write('pic.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="red"/></svg>'))
  f.fakejpg = write('fake.jpg', Buffer.from('this is not an image at all'))
  f.pdfAsJpg = write('pdf-as.jpg', Buffer.from('%PDF-1.4\n%%EOF'))
  f.svgAsPng = write('svg-as.png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="red"/></svg>'))
  // same pixels, a different encoding (used for duplicate detection)
  f.sample1b = write('sample1-recompressed.jpg', await canvasFile(page, [{ file: SAMPLE1, x: 0, y: 0, w: 508, h: 900 }], 508, 900, 'image/jpeg', 0.6))
  return f
}

// Read a visible report summary: score, role chip, verdict etc. for article n
export async function summary(page, n = 0) {
  const a = page.locator('article.panel').nth(n)
  return {
    score: parseFloat(await a.locator('.ring b').innerText()),
    verdict: (await a.locator('h2').innerText()).trim(),
    chips: (await a.locator('.chips').innerText()).replace(/\s+/g, ' ').trim(),
    trust: (await a.locator('.integrity b').innerText()).trim(),
    integrityClass: await a.locator('.integrity').getAttribute('class'),
    eyebrow: (await a.locator('.eyebrow').innerText()).replace(/\s+/g, ' ').trim(),
    via: (await a.locator('.xcheck b').innerText()).trim(),
  }
}
export const horizontalOverflow = (page) =>
  page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
    bw: document.body.scrollWidth,
  }))
// Every element whose box sticks out past the viewport's right edge
export const overflowers = (page) =>
  page.evaluate(() => {
    const W = document.documentElement.clientWidth
    const out = []
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') continue
      const r = el.getBoundingClientRect()
      if (r.width && r.right > W + 1 && !el.closest('dialog:not([open])')) {
        // ignore if some ancestor clips it
        let p = el.parentElement,
          clipped = false
        while (p && p !== document.body) {
          const o = getComputedStyle(p).overflowX
          if (o !== 'visible' && p.getBoundingClientRect().right <= W + 1) {
            clipped = true
            break
          }
          p = p.parentElement
        }
        if (!clipped) out.push(el.tagName.toLowerCase() + '.' + (el.className?.baseVal ?? el.className) + ' right=' + Math.round(r.right))
      }
    }
    return out.slice(0, 8)
  })
