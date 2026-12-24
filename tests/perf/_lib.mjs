// Shared helpers for the perf-memory suite. Everything generated (images, videos,
// builds, JSON results) goes to os.tmpdir(): Vite's file watcher reloads the dev
// page when anything inside the project changes mid-test.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
// Dev server: the user's 5173 when it is up, else a private one on 9201 (started
// by the suite owner with `node node_modules/vite/bin/vite.js --port 9201 --bypass-lock`).
const up = (u) => fetch(u, { signal: AbortSignal.timeout(2500) }).then((r) => r.ok, () => false)
export const APP_URL = process.env.DATEPE_URL || ((await up('http://127.0.0.1:5173/')) ? 'http://127.0.0.1:5173/' : 'http://127.0.0.1:9201/')
export const TMP = join(tmpdir(), 'datepe-perf')
mkdirSync(TMP, { recursive: true })
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const sample = (n) => readFileSync(join(ROOT, 'public', `sample${n}.jpg`))
export const FACEAPI_DEMO = (n) =>
  join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo', `sample${n}.jpg`)
export const selfieRef = () => JSON.parse(readFileSync(join(ROOT, 'fixtures', 'selfie.json'), 'utf8')).descriptors

// ---- tiny assertion/report harness ------------------------------------------
export function reporter(name) {
  const rows = []
  let failed = 0
  return {
    rows,
    check(ok, msg, detail) {
      if (!ok) failed++
      const line = (ok ? 'PASS ' : 'FAIL ') + msg + (detail !== undefined ? '  ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')
      rows.push(line)
      console.log(line)
    },
    info(msg, obj) {
      console.log('INFO ' + msg + (obj !== undefined ? ' ' + JSON.stringify(obj) : ''))
    },
    done() {
      console.log(`\n${name}: ${rows.length - failed} passed, ${failed} failed`)
      process.exitCode = failed ? 1 : 0
      return failed
    },
  }
}

// ---- browser ---------------------------------------------------------------
const BASE_ARGS = ['--enable-precise-memory-info', '--js-flags=--expose-gc', '--disable-background-timer-throttling', '--disable-renderer-backgrounding']
export async function launch({ cpuOnly = false, args = [] } = {}) {
  return chromium.launch({
    channel: 'chrome',
    args: [...BASE_ARGS, ...(cpuOnly ? ['--disable-gpu', '--disable-gpu-compositing'] : []), ...args],
  })
}
export async function kill(browser) {
  await Promise.race([browser.close().catch(() => {}), sleep(10000)])
}

// Installed BEFORE any app code: counts object URLs, timers, canvases, long tasks.
export const HOOKS = () => {
  const w = window
  w.__perf = {
    urlCreated: 0,
    urlRevoked: 0,
    live: new Set(),
    timeouts: [], // {t: performance.now(), ms}
    intervals: 0,
    clearedIntervals: 0,
    rafs: 0,
    canvases: 0,
    longtasks: [],
    tracks: [],
    listeners: 0,
    removed: 0,
  }
  const P = w.__perf
  const c = URL.createObjectURL.bind(URL)
  const r = URL.revokeObjectURL.bind(URL)
  URL.createObjectURL = (o) => {
    const u = c(o)
    P.urlCreated++
    P.live.add(u)
    return u
  }
  URL.revokeObjectURL = (u) => {
    P.urlRevoked++
    P.live.delete(u)
    return r(u)
  }
  const st = w.setTimeout.bind(w)
  w.setTimeout = (fn, ms, ...a) => {
    P.timeouts.push({ t: performance.now(), ms: ms ?? 0 })
    return st(fn, ms, ...a)
  }
  const si = w.setInterval.bind(w)
  const ci = w.clearInterval.bind(w)
  w.setInterval = (...a) => {
    P.intervals++
    return si(...a)
  }
  w.clearInterval = (...a) => {
    P.clearedIntervals++
    return ci(...a)
  }
  const raf = w.requestAnimationFrame.bind(w)
  w.requestAnimationFrame = (f) => {
    P.rafs++
    return raf(f)
  }
  const cc = document.createElement.bind(document)
  document.createElement = (tag, o) => {
    if (String(tag).toLowerCase() === 'canvas') P.canvases++
    return cc(tag, o)
  }
  const ael = EventTarget.prototype.addEventListener
  const rel = EventTarget.prototype.removeEventListener
  EventTarget.prototype.addEventListener = function (...a) {
    P.listeners++
    return ael.apply(this, a)
  }
  EventTarget.prototype.removeEventListener = function (...a) {
    P.removed++
    return rel.apply(this, a)
  }
  const gum = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
  if (gum)
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await gum(c)
      s.getTracks().forEach((t) => P.tracks.push(t))
      return s
    }
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) P.longtasks.push({ start: e.startTime, dur: e.duration })
    }).observe({ type: 'longtask', buffered: true })
  } catch {}
}

export async function openApp(browser, { url = APP_URL, reference = null, hooks = true, context = {} } = {}) {
  const ctx = await browser.newContext(context)
  if (hooks) await ctx.addInitScript(HOOKS)
  if (reference)
    await ctx.addInitScript((d) => {
      try {
        localStorage.setItem('datepe.identity.v2', JSON.stringify({ descriptors: d }))
      } catch {}
    }, reference)
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('crash', () => errors.push('PAGE CRASHED'))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console.error: ' + m.text().slice(0, 200))
  })
  await page.goto(url)
  await page.waitForFunction(() => window.__analyze && window.__identity, null, { timeout: 30000 })
  return { ctx, page, errors }
}

// Build an image INSIDE the page (nothing touches the disk) from the sample bytes.
// kind: 'photo' (sample0 scaled to cover w x h, with the face kept in frame),
// 'noise' (face-free low-contrast gradient + noise), 'flat'. Returns {url, w, h, bytes}.
export const MAKE_IMAGE = async ({ b64, w, h, kind, type = 'image/jpeg', q = 0.85, id = 'img', faces = 1 }) => {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const src = await createImageBitmap(new Blob([bin], { type: 'image/jpeg' }))
  const cv = new OffscreenCanvas(w, h)
  const g = cv.getContext('2d')
  if (kind === 'photo') {
    g.fillStyle = '#9ab'
    g.fillRect(0, 0, w, h)
    const k = Math.max(w / src.width, h / src.height)
    const dw = src.width * k, dh = src.height * k
    g.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh)
  } else if (kind === 'grid') {
    // `faces` copies of the portrait in a grid
    g.fillStyle = '#789'
    g.fillRect(0, 0, w, h)
    const cols = Math.ceil(Math.sqrt(faces)), rows = Math.ceil(faces / cols)
    const cw = w / cols, ch = h / rows
    const k = Math.min(cw / src.width, ch / src.height)
    for (let i = 0; i < faces; i++) {
      const x = (i % cols) * cw + (cw - src.width * k) / 2
      const y = Math.floor(i / cols) * ch + (ch - src.height * k) / 2
      g.drawImage(src, x, y, src.width * k, src.height * k)
    }
  } else if (kind === 'noise') {
    const gr = g.createLinearGradient(0, 0, w, h)
    gr.addColorStop(0, '#6a7f55')
    gr.addColorStop(1, '#a9b6c9')
    g.fillStyle = gr
    g.fillRect(0, 0, w, h)
    // sparse speckle (kept cheap for 36 MP)
    const n = Math.min(4000, (w * h) / 2000)
    for (let i = 0; i < n; i++) {
      g.fillStyle = `rgb(${(i * 53) % 255},${(i * 97) % 255},${(i * 29) % 255})`
      g.fillRect((i * 7919) % w, (i * 104729) % h, 3, 3)
    }
  } else {
    g.fillStyle = '#808080'
    g.fillRect(0, 0, w, h)
  }
  const blob = await cv.convertToBlob({ type, quality: q })
  const url = URL.createObjectURL(blob)
  window.__imgs ??= {}
  window.__imgs[id] = { url, w, h, bytes: blob.size }
  return { id, w, h, bytes: blob.size }
}
export const makeImage = (page, opts) => page.evaluate(MAKE_IMAGE, { b64: sample(opts.sample ?? 0).toString('base64'), ...opts })

// Analyse an in-page image by id with stage timing from the step() callbacks.
export const ANALYZE_TIMED = async ({ id, ref, tf }) => {
  const img = window.__imgs[id]
  const marks = []
  const t0 = performance.now()
  const step = (s) => marks.push([s, performance.now() - t0])
  let out
  try {
    const m = await window.__analyze(img.url, step, ref || null)
    out = { ok: true, count: m.count, tiled: m.tiled, source: m.source, hasId: !!m.identity, dist: m.identity?.distance ?? null }
  } catch (e) {
    out = { ok: false, message: String(e && e.message) }
  }
  const total = performance.now() - t0
  const stages = []
  for (let i = 0; i < marks.length; i++) {
    const end = i + 1 < marks.length ? marks[i + 1][1] : total
    stages.push([marks[i][0], Math.round(end - marks[i][1])])
  }
  return { ...out, total: Math.round(total), stages, tensors: tf ? window._tfengine?.state?.numTensors ?? null : undefined }
}

// CDP: force GC and read the JS heap + live object counts of selected prototypes.
export async function cdp(page) {
  const s = await page.context().newCDPSession(page)
  await s.send('HeapProfiler.enable').catch(() => {})
  await s.send('Runtime.enable')
  const gc = async () => {
    for (let i = 0; i < 3; i++) await s.send('HeapProfiler.collectGarbage')
  }
  const heap = async () => {
    await gc()
    const u = await s.send('Runtime.getHeapUsage')
    return u.usedSize
  }
  const count = async (expr) => {
    await gc()
    const { result } = await s.send('Runtime.evaluate', { expression: expr })
    const q = await s.send('Runtime.queryObjects', { prototypeObjectId: result.objectId })
    const r = await s.send('Runtime.callFunctionOn', {
      objectId: q.objects.objectId,
      functionDeclaration: 'function(){return this.length}',
      returnByValue: true,
    })
    await s.send('Runtime.releaseObject', { objectId: q.objects.objectId }).catch(() => {})
    return r.result.value
  }
  const dom = async () => (await s.send('Memory.getDOMCounters')).nodes
  return { s, gc, heap, count, dom }
}

export const mb = (n) => Math.round((n / 1048576) * 10) / 10
export const stats = (a) => {
  const s = [...a].sort((x, y) => x - y)
  return { min: s[0], med: s[Math.floor(s.length / 2)], max: s[s.length - 1], mean: Math.round(a.reduce((x, y) => x + y, 0) / a.length) }
}
export function saveResult(name, obj) {
  const f = join(TMP, name + '.json')
  writeFileSync(f, JSON.stringify(obj, null, 2))
  return f
}
export { existsSync, join }
