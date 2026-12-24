// Shared helpers for the enroll-liveness browser tests (tests/enroll/*.mjs).
// Needs the dev server on http://127.0.0.1:5173 (never started/stopped here).
// All temp media goes to the OS temp dir: Vite reloads the page if the project
// folder changes mid-test.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import ffmpeg from '@ffmpeg-installer/ffmpeg'

export const URL = process.env.DATEPE_URL || 'http://127.0.0.1:5173/'
export const ROOT = resolve(import.meta.dirname, '..', '..')
export const SAMPLE0 = join(ROOT, 'public', 'sample0.jpg')
export const SAMPLE1 = join(ROOT, 'public', 'sample1.jpg')
export const DEMO = (n) =>
  join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo', 'sample' + n + '.jpg')
export const tmp = mkdtempSync(join(tmpdir(), 'datepe-enroll-'))
export const KEY = 'datepe.identity.v2'

// ---- tiny assertion harness: prints PASS/FAIL lines, exit code 1 on failure
let fails = 0,
  runs = 0
export const results = []
export function check(ok, msg) {
  runs++
  if (!ok) fails++
  results.push({ ok, msg })
  console.log((ok ? 'PASS ' : 'FAIL ') + msg)
  return ok
}
export function finish(name) {
  console.log(
    '\n' + name + ': ' + (runs - fails) + '/' + runs + ' checks passed' + (fails ? ', ' + fails + ' FAILED' : ''),
  )
  process.exit(fails ? 1 : 0)
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- ffmpeg helpers
export const sh = (args) =>
  execFileSync(ffmpeg.path, ['-y', '-loglevel', 'error', ...args])
const FACE_CROP = 'crop=440:330:60:240,scale=640:480,setsar=1'
// Looping y4m "webcam" from a still image and a video filter chain.
export function video(name, input, vf, seconds = 8) {
  const out = join(tmp, name + '.y4m')
  const src = Array.isArray(input) ? input : ['-loop', '1', '-t', String(seconds), '-i', input]
  sh([...src, '-vf', vf + ',fps=10', '-pix_fmt', 'yuv420p', out])
  return out
}
export const faceVideo = (name, file = SAMPLE0, extra = '') =>
  video(name, file, FACE_CROP + extra)

// ---- browser sessions
export async function launch({ fakeVideo = null, fakeDevice = true } = {}) {
  const args = []
  if (fakeDevice) {
    args.push('--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream')
    if (fakeVideo) args.push('--use-file-for-fake-video-capture=' + fakeVideo)
  }
  return chromium.launch({ channel: 'chrome', args })
}

// A page with a scripted canvas "webcam" (window.__cam) instead of a device.
// The test decides, frame by frame, what the camera sees, and every stream and
// track handed to the app is recorded so leaks can be asserted.
export const CAM_INIT = () => {
  const cam = (window.__cam = {
    calls: 0,
    streams: [],
    imgs: {},
    scene: { layers: [] },
    deny: null, // error name to reject with
    delay: 0, // ms getUserMedia takes
    W: 640,
    H: 480,
  })
  // enroll's frame loop sleeps with setTimeout(130): count those to see a loop that is still alive
  cam.t130 = 0
  const st = window.setTimeout
  window.setTimeout = function (fn, ms, ...a) {
    if (ms === 130) cam.t130++
    return st.call(this, fn, ms, ...a)
  }
  // count frames the app pulls from the <video> (one per loop iteration)
  cam.videoDraws = 0
  const draw = CanvasRenderingContext2D.prototype.drawImage
  CanvasRenderingContext2D.prototype.drawImage = function (src, ...r) {
    if (src instanceof HTMLVideoElement) cam.videoDraws++
    return draw.call(this, src, ...r)
  }
  const cv = document.createElement('canvas')
  cv.width = cam.W
  cv.height = cam.H
  const ctx = cv.getContext('2d')
  const paint = () => {
    const s = cam.scene
    ctx.filter = 'none'
    ctx.fillStyle = s.fill || '#808080'
    ctx.fillRect(0, 0, cam.W, cam.H)
    for (const l of s.layers) {
      ctx.filter = l.filter || s.filter || 'none'
      if (l.rect) {
        ctx.fillStyle = l.rect.color
        ctx.fillRect(...l.rect.xywh)
      } else {
        const im = cam.imgs[l.img]
        if (im) ctx.drawImage(im, ...l.crop, ...l.dest)
      }
    }
    ctx.filter = 'none'
  }
  setInterval(paint, 50)
  const real = navigator.mediaDevices
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: async () => {
        cam.calls++
        if (cam.delay) await new Promise((r) => setTimeout(r, cam.delay))
        if (cam.deny) {
          const e = new Error(cam.denyMsg || 'scripted')
          e.name = cam.deny
          throw e
        }
        const s = cv.captureStream(15)
        cam.streams.push(s)
        return s
      },
    },
  })
  cam.liveTracks = () =>
    cam.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length
  cam.real = real
}

export async function camPage(browser, query = '', { deny = null, denyMsg = null, delay = 0, clear = true } = {}) {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  page.errors = []
  page.on('pageerror', (e) => page.errors.push(e.message))
  await page.addInitScript(CAM_INIT)
  await page.goto(URL + query)
  if (clear) {
    await page.evaluate(() => localStorage.clear())
    await page.reload()
  }
  await page.evaluate(([d, m, ms]) => {
    window.__cam.deny = d
    window.__cam.denyMsg = m
    window.__cam.delay = ms
  }, [deny, denyMsg, delay])
  return page
}

const b64 = (f) => 'data:image/jpeg;base64,' + readFileSync(f).toString('base64')
// Load images into the scripted camera: { A: path, B: path }
export async function loadImages(page, files) {
  const urls = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, b64(f)]))
  await page.evaluate(async (urls) => {
    for (const [k, u] of Object.entries(urls)) {
      const i = new Image()
      i.src = u
      await i.decode()
      window.__cam.imgs[k] = i
    }
  }, urls)
}
export const scene = (page, s) => page.evaluate((s) => (window.__cam.scene = s), s)
// sample0 close-up cropped like the ffmpeg fixtures (crop 440x330 at 60,240)
export const A_FACE = { layers: [{ img: 'A', crop: [60, 240, 440, 330], dest: [0, 0, 640, 480] }] }

export const openCamera = (page) => page.getByRole('button', { name: /open camera|try again/i })
export const hint = (page) => page.locator('.hint').innerText().catch(() => '')
export const stepNow = (page) => page.locator('.steps li.now').innerText().catch(() => '')
export const isVerified = (page) => page.getByText(/Verified with your live selfie/).isVisible().catch(() => false)
export async function waitFor(fn, ms = 20000, every = 100) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(every)
  }
  return false
}
// Wait for the guided steps to be on the page (camera live, models loaded)
export const waitLive = (page, ms = 30000) =>
  waitFor(() => page.locator('.steps li').count().then((n) => n > 0), ms)
export const stored = (page) => page.evaluate((k) => localStorage.getItem(k), KEY)

// Open the camera, wait for the guided steps, and wait for a hint matching `re`.
// Then keep watching `hold` ms: the check must neither progress nor verify.
// Returns { matched, hint, done, verified }, and cancels back to the intro.
export async function probeHint(page, re, { within = 20000, hold = 2500 } = {}) {
  await openCamera(page).click()
  const live = await waitLive(page, 40000)
  let matched = false,
    last = ''
  if (live)
    matched = !!(await waitFor(async () => {
      last = await hint(page)
      return re.test(last)
    }, within, 80))
  await sleep(hold)
  const done = await page.locator('.steps li.done').count()
  const verified = await isVerified(page)
  last = (await hint(page)) || last
  if (live) await page.getByRole('button', { name: /cancel/i }).click()
  await page.getByRole('button', { name: /open camera/i }).waitFor({ timeout: 5000 }).catch(() => {})
  return { live, matched, hint: last, done, verified }
}

// Sample the hint line and the step list every 40 ms into window.__log
// ([{t, hint, now, done}] on change). Lets tests see messages that flash by.
export const trackHints = (page) =>
  page.evaluate(() => {
    const log = (window.__log = [])
    const t0 = (window.__t0 = performance.now())
    let last = ''
    setInterval(() => {
      const lis = [...document.querySelectorAll('.steps li')]
      // the restart explanation lives in .notice, the per-frame prompt in .hint
      const h = [...document.querySelectorAll('.notice, .hint')].map((e) => e.textContent).join(' ')
      const now = lis.findIndex((l) => l.classList.contains('now'))
      const done = lis.filter((l) => l.classList.contains('done')).length
      const key = h + '|' + now + '|' + done + '|' + lis.map((l) => l.textContent).join('/')
      if (key !== last) {
        last = key
        log.push({ t: Math.round(performance.now() - t0), hint: h, now, done, steps: lis.map((l) => l.textContent) })
      }
    }, 40)
  })
export const readLog = (page) => page.evaluate(() => window.__log)
// "now" on the log's clock: the last entry only says when something LAST changed,
// so a message that is still on screen must be measured up to this moment instead
export const logNow = (page) => page.evaluate(() => Math.round(performance.now() - window.__t0))
// ms a hint matching `re` stayed on screen, longest stretch
export function shownFor(log, re, end) {
  let best = 0
  for (let i = 0; i < log.length; i++) {
    if (!re.test(log[i].hint)) continue
    // the log also gets an entry when only the steps change (done count, new list), so
    // the stretch runs until the first entry whose hint no longer matches
    let j = i
    while (j + 1 < log.length && re.test(log[j + 1].hint)) j++
    const stop = j + 1 < log.length ? log[j + 1].t : end
    best = Math.max(best, stop - log[i].t)
  }
  return best
}
