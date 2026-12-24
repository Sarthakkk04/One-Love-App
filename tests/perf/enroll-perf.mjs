// Enrolment loop: CPU cost, responsiveness, video fps, and lifecycle (does the
// frame loop and the camera stop when the user cancels?). Fake webcam made with
// ffmpeg (y4m in os.tmpdir()), dev server, ?challenges=turn,smile so a still face
// stays on the head-turn step and the loop keeps running without completing.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { chromium } from 'playwright'
import { APP_URL, TMP, ROOT, reporter, sleep, kill, saveResult } from './_lib.mjs'

const R = reporter('enroll-perf')
const y4m = join(TMP, 'still-face.y4m')
execFileSync(ffmpeg.path, ['-y', '-loglevel', 'error', '-loop', '1', '-t', '6', '-i', join(ROOT, 'public', 'sample0.jpg'), '-vf', 'crop=440:330:60:240,scale=640:480,setsar=1,fps=15', '-pix_fmt', 'yuv420p', y4m])

const INIT = () => {
  const P = (window.__e = { draws: 0, drawT: [], t130: 0, long: [], tracks: [], rafT: [], loops: 0 })
  const draw = CanvasRenderingContext2D.prototype.drawImage
  CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) {
    if (src instanceof HTMLVideoElement) {
      P.draws++
      P.drawT.push(performance.now())
    }
    return draw.call(this, src, ...a)
  }
  const st = window.setTimeout
  window.setTimeout = function (fn, ms, ...a) {
    if (ms === 130) P.t130++
    return st.call(this, fn, ms, ...a)
  }
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = async (c) => {
    const s = await gum(c)
    P.tracks.push(...s.getTracks())
    return s
  }
  new PerformanceObserver((l) => l.getEntries().forEach((e) => P.long.push([Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: 'longtask', buffered: true })
  const tick = (t) => {
    P.rafT.push(t)
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}
const state = (page) =>
  page.evaluate(() => ({ draws: window.__e.draws, t130: window.__e.t130, live: window.__e.tracks.filter((t) => t.readyState === 'live').length, tracks: window.__e.tracks.length, now: performance.now() }))
// draw rate over the next `ms`
const rate = async (page, ms) => {
  const a = await state(page)
  await sleep(ms)
  const b = await state(page)
  return { perSec: ((b.draws - a.draws) / (b.now - a.now)) * 1000, draws: b.draws - a.draws, live: b.live }
}

const mkPage = async (browser) => {
  const ctx = await browser.newContext({ permissions: ['camera'] })
  await ctx.addInitScript(INIT)
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(APP_URL + '?challenges=turn,smile')
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  return { page, errors }
}
const launchCam = () =>
  chromium.launch({
    channel: 'chrome',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + y4m, '--enable-precise-memory-info'],
  })
const out = {}
const warm = (page) =>
  page.evaluate(async () => {
    const img = new Image()
    img.src = '/sample0.jpg'
    await img.decode()
    const cv = document.createElement('canvas')
    cv.width = 640
    cv.height = 480
    cv.getContext('2d').drawImage(img, 60, 240, 440, 330, 0, 0, 640, 480)
    for (let i = 0; i < 3; i++) await window.__inspect(cv, true)
  })
const open = (page) => page.getByRole('button', { name: /open camera/i })

// ---------- A: steady-state loop ----------
{
  const browser = await launchCam()
  try {
    const { page, errors } = await mkPage(browser)
    // Warm every model first (the first descriptor compiles WebGL shaders for ~20 s,
    // measured separately in section A0 below) so this section measures steady state.
    await warm(page)

    await open(page).click()
    await page.locator('.steps li').first().waitFor({ timeout: 60000 })
    await sleep(2500) // let the loop settle
    const hintBefore = await page.locator('.hint').innerText()
    const t0 = await page.evaluate(() => performance.now())
    const r = await rate(page, 12000)
    const m = await page.evaluate(
      ([t0]) => {
        const e = window.__e
        const raf = e.rafT.filter((t) => t > t0)
        const gaps = raf.slice(1).map((t, i) => t - raf[i])
        const v = document.querySelector('.camera video')
        const q = v.getVideoPlaybackQuality()
        return {
          fps: (raf.length / ((raf[raf.length - 1] - raf[0]) / 1000)) | 0,
          maxGap: Math.round(Math.max(...gaps)),
          p95Gap: Math.round(gaps.sort((a, b) => a - b)[Math.floor(gaps.length * 0.95)]),
          long: e.long.filter(([s]) => s > t0),
          vidFrames: q.totalVideoFrames,
          vidDropped: q.droppedVideoFrames,
          paused: v.paused,
        }
      },
      [t0],
    )
    out.steady = { ...r, ...m, hint: hintBefore }
    R.info('enrol loop steady state (12 s)', out.steady)
    R.check(r.perSec >= 3, 'frame loop runs at >= 3 inspections per second (liveness needs responsive sampling)', r.perSec.toFixed(1) + '/s')
    R.check(r.perSec <= 8, 'frame loop is throttled (<= 8/s), i.e. not a busy loop', r.perSec.toFixed(1) + '/s')
    R.check(m.fps >= 30, 'page keeps rendering >= 30 fps (rAF) while the loop runs', m.fps + ' fps, p95 gap ' + m.p95Gap + ' ms, max gap ' + m.maxGap + ' ms')
    R.check(m.maxGap < 1000, 'no frame gap > 1 s once warm (UI does not freeze during enrolment)', m.maxGap + ' ms')
    const sum = m.long.reduce((a, [, d]) => a + d, 0)
    R.check(m.long.every(([, d]) => d < 700), 'no main-thread long task > 700 ms during the steady loop', m.long.filter(([, d]) => d >= 700))
    R.check(sum / 12000 < 0.7, 'enrol loop leaves >= 30% of the main thread idle', Math.round((sum / 12000) * 100) + '% busy in long tasks')
    R.check(m.vidDropped / Math.max(1, m.vidFrames) < 0.2, 'camera preview drops < 20% of frames', `${m.vidDropped}/${m.vidFrames}`)
    // ---- B: Cancel stops the loop and the camera ----
    await page.getByRole('button', { name: /cancel/i }).click()
    await sleep(700)
    const after = await rate(page, 3000)
    out.afterCancel = after
    R.check(after.live === 0, 'Cancel releases the camera (all tracks ended)', after.live + ' live tracks')
    R.check(after.draws === 0, 'Cancel stops the frame loop (no more frames pulled from <video>)', after.draws + ' frames in 3 s after cancel')
    R.check(errors.length === 0, 'no page errors', errors)
  } finally {
    await kill(browser)
  }
}

// ---------- A0: cold enrolment, first face print ----------
// The first computeFaceDescriptor compiles the ResNet's WebGL shaders on the main
// thread. Measure the longest stall the user sees (frozen oval / stale hint).
{
  const browser = await launchCam()
  try {
    const { page, errors } = await mkPage(browser)
    await open(page).click()
    await page.locator('.steps li').first().waitFor({ timeout: 60000 })
    const t0 = await page.evaluate(() => performance.now())
    await sleep(45000)
    const m = await page.evaluate(
      ([t0]) => {
        const e = window.__e
        const raf = e.rafT.filter((t) => t > t0)
        const gaps = raf.slice(1).map((t, i) => t - raf[i])
        return { maxGap: Math.round(Math.max(...gaps)), long: e.long.filter(([s]) => s > t0), draws: e.draws }
      },
      [t0],
    )
    const worst = Math.max(0, ...m.long.map(([, d]) => d))
    const blocked = m.long.reduce((a, [, d]) => a + d, 0)
    out.coldEnrol = { worstLongTaskMs: worst, totalBlockedMs: blocked, maxFrameGapMs: m.maxGap, longTasks: m.long.length }
    R.info('cold enrolment (first 45 s after the camera opens)', out.coldEnrol)
    R.check(worst < 1000, 'no main-thread stall > 1 s while enrolling cold (first face print)', worst + ' ms worst long task, ' + m.long.length + ' long tasks, ' + blocked + ' ms blocked in total')
    R.check(m.maxGap < 2000, 'camera UI never freezes for > 2 s', m.maxGap + ' ms')
    R.check(errors.length === 0, 'no page errors', errors)
  } finally {
    await kill(browser)
  }
}

// ---------- C: Cancel while the vision models are still loading (cold page) ----------
{
  const browser = await launchCam()
  try {
    const { page, errors } = await mkPage(browser)
    await open(page).click()
    // the Cancel button exists as soon as getUserMedia resolved: click it during `await ready()`
    await page.getByRole('button', { name: /cancel/i }).click({ timeout: 20000 })
    const tCancel = Date.now()
    const live0 = (await state(page)).live
    R.check(live0 === 0, 'camera released immediately by Cancel during model load', live0 + ' live')
    // give models time to finish loading (cold, ~5-20 s) then watch for a resurrected loop
    await sleep(25000)
    const r = await rate(page, 5000)
    const visible = await page.locator('.steps').count()
    out.cancelDuringLoad = { ...r, stepsVisible: visible }
    R.info('after cancel during model load', out.cancelDuringLoad)
    R.check(r.draws === 0, 'a Cancel during model loading must not leave a zombie frame loop running forever', r.draws + ' <video> frames pulled in 5 s with the enrol UI closed (' + r.perSec.toFixed(1) + '/s)')
    // and if the user then tries again, the zombie and the new loop both run
    await open(page).click()
    await page.locator('.steps li').first().waitFor({ timeout: 30000 })
    await sleep(2500)
    const second = await rate(page, 6000)
    out.reopenAfterZombie = second
    R.info('loop rate after reopening on top of the zombie (a single healthy loop is ~5-6/s warm)', second)
    R.check(second.perSec < 8, 'after Cancel-during-load + reopen only ONE loop runs (the zombie does not double the CPU work)', second.perSec.toFixed(1) + '/s')
    R.check(errors.length === 0, 'no page errors', errors)
  } finally {
    await kill(browser)
  }
}

// ---------- D: Cancel then immediately reopen: exactly one loop ----------
{
  const browser = await launchCam()
  try {
    const { page, errors } = await mkPage(browser)
    await warm(page)
    await open(page).click()
    await page.locator('.steps li').first().waitFor({ timeout: 60000 })
    await sleep(1500)
    const single = await rate(page, 5000)
    await page.getByRole('button', { name: /cancel/i }).click()
    await open(page).click() // immediately: the old loop is still sleeping in its 130 ms timer / awaiting inspect
    await page.locator('.steps li').first().waitFor({ timeout: 30000 })
    await sleep(2500)
    const again = await rate(page, 8000)
    out.reopen = { single, again }
    R.info('loop rate: first open vs cancel + reopen', { first: single.perSec, reopened: again.perSec })
    R.check(again.perSec < single.perSec * 1.6, 'cancel + immediate reopen runs ONE loop (rate not doubled by a zombie loop)', `first ${single.perSec.toFixed(1)}/s, reopened ${again.perSec.toFixed(1)}/s`)
    R.check(errors.length === 0, 'no page errors', errors)
  } finally {
    await kill(browser)
  }
}
saveResult('enroll-perf', out)
R.done()


