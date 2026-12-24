// Shared browser helpers: hard-timeout analysis of one hostile file in a FRESH
// page (a frozen main thread only kills that page), freeze detection, and
// image generators that run inside Chrome (canvas encoders).
import { chromium } from 'playwright'

export const APP_URL = process.env.DATEPE_URL || 'http://127.0.0.1:5173/'
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const raceTimeout = (p, ms, value) => Promise.race([p, sleep(ms).then(() => value)])

export async function launch() {
  return chromium.launch({ channel: 'chrome', args: ['--disable-background-timer-throttling'] })
}

// Close a browser even if a renderer is spinning.
export async function kill(browser) {
  await raceTimeout(browser.close().catch(() => {}), 8000)
}

async function freshPage(browser) {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('crash', () => errors.push('PAGE CRASHED'))
  const steps = []
  await page.exposeFunction('__pfStep', (s) => { steps.push(s) })
  await page.goto(APP_URL)
  await page.waitForFunction(() => window.__analyze, null, { timeout: 30000 })
  return { ctx, page, errors, steps }
}

// In-page: analyse bytes passed as base64. Returns { ok, m|message, ms }.
const inPage = async ([b64, mime, ref]) => {
  const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const t0 = performance.now()
  try {
    const url = URL.createObjectURL(new Blob([arr], { type: mime }))
    const m = await window.__analyze(url, (s) => { try { window.__pfStep(s) } catch {} }, ref)
    delete m.overlay
    return { ok: true, m, ms: performance.now() - t0 }
  } catch (e) {
    return { ok: false, message: String(e && e.message), ms: performance.now() - t0 }
  }
}

// status: 'ok' | 'error' (analyze rejected, message is user-facing) | 'frozen'
// (main thread unresponsive: HANG) | 'slow' (still running but responsive)
// | 'crashed'
export async function analyzeFile(browser, buf, mime = 'image/jpeg', { timeout = 20000, ref = null, keepOpen = false } = {}) {
  const { ctx, page, errors, steps } = await freshPage(browser)
  const t0 = Date.now()
  let out
  try {
    const job = page.evaluate(inPage, [Buffer.from(buf).toString('base64'), mime, ref]).catch((e) => ({ crashed: String(e) }))
    const r = await raceTimeout(job, timeout, null)
    if (r && r.crashed) out = { status: 'crashed', detail: r.crashed, errors }
    else if (r) out = { status: r.ok ? 'ok' : 'error', ...r, errors }
    else {
      // did not finish: is the main thread alive?
      const alive = await raceTimeout(page.evaluate(() => 1).then(() => true).catch(() => false), 4000, false)
      // parsers run between 'Reading the photo' and 'Loading vision models'
      const parsing = steps.length <= 1
      out = { status: alive ? 'slow' : 'frozen', stuckIn: parsing ? 'file parsing (before vision models)' : 'analysis: ' + steps[steps.length - 1], parsing, ms: Date.now() - t0, errors }
    }
  } finally {
    if (!keepOpen) await raceTimeout(ctx.close().catch(() => {}), 5000)
  }
  return out
}

// Encode inside Chrome: draws src (url) scaled to (w,h) and returns bytes.
export async function encode(page, srcUrl, { type = 'image/jpeg', quality = 0.9, w, h, draw } = {}) {
  const b64 = await page.evaluate(
    async ([srcUrl, type, quality, w, h, draw]) => {
      const img = new Image()
      img.src = srcUrl
      await img.decode()
      const W = w || img.naturalWidth,
        H = h || img.naturalHeight
      const cv = document.createElement('canvas')
      cv.width = W
      cv.height = H
      const c = cv.getContext('2d')
      c.fillStyle = '#fff'
      c.fillRect(0, 0, W, H)
      if (draw) new Function('c', 'img', 'W', 'H', draw)(c, img, W, H)
      else c.drawImage(img, 0, 0, W, H)
      const blob = await new Promise((r) => cv.toBlob(r, type, quality))
      const buf = new Uint8Array(await blob.arrayBuffer())
      let s = ''
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000))
      return btoa(s)
    },
    [srcUrl, type, quality, w, h, draw],
  )
  return Buffer.from(b64, 'base64')
}

export function reporter(name) {
  const rows = []
  let fails = 0
  const check = (ok, msg, extra) => {
    if (!ok) fails++
    rows.push({ ok, msg, extra })
    console.log((ok ? 'PASS ' : 'FAIL ') + msg + (extra && !ok ? '  -> ' + JSON.stringify(extra) : ''))
  }
  const done = () => {
    console.log(`\n${name}: ${rows.length - fails}/${rows.length} passed, ${fails} failed`)
    process.exit(fails ? 1 : 0)
  }
  return { check, done, rows, get fails() { return fails } }
}


