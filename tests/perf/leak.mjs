// Memory / resource leak hunt. 30 consecutive analyze() calls (with a selfie
// reference, so the face-api descriptor path runs) over mixed photos, then 120
// inspect() calls (the enrol loop body). After each batch, forced GC through CDP:
//   - JS heap growth (slope per call)
//   - tf.js tensors / GPU bytes (the single shared tfjs engine, `window._tfengine`)
//     covers BOTH copies: nsfwjs' @tensorflow/tfjs and face-api's bundled tfjs
//   - live HTMLCanvasElement / ImageBitmap / HTMLImageElement / Blob counts
//   - DOM node count, listeners added vs removed, object URLs
import { launch, kill, openApp, makeImage, reporter, selfieRef, cdp, mb, sample, FACEAPI_DEMO, saveResult } from './_lib.mjs'
import { readFileSync } from 'node:fs'

const R = reporter('leak')
const ref = selfieRef()
const browser = await launch()
const out = {}
try {
  const { page, errors } = await openApp(browser)
  const C = await cdp(page)
  // a few different photos, all built inside the page
  const demo = [1, 2, 3, 4, 5, 6].map((n) => readFileSync(FACEAPI_DEMO(n)).toString('base64'))
  const mk = ([b64s, w, h]) => ({ b64: b64s, w, h })
  await page.evaluate(async ({ photos, s0, s1, s2 }) => {
    const toUrl = (b64) => URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }))
    window.__set = [s0, s1, s2, ...photos].map(toUrl)
  }, { photos: demo, s0: sample(0).toString('base64'), s1: sample(1).toString('base64'), s2: sample(2).toString('base64') })

  const probe = () =>
    page.evaluate(() => {
      const m = window._tfengine?.memory?.() || {}
      const P = window.__perf
      return { tensors: m.numTensors, gpuBytes: m.numBytesInGPU, buffers: m.numDataBuffers, created: P.canvases, listeners: P.listeners - P.removed, urls: P.live.size, timeouts: P.timeouts.length }
    })
  const snap = async (label) => {
    const heap = await C.heap()
    const p = await probe()
    const canv = await C.count('HTMLCanvasElement.prototype')
    const imgs = await C.count('HTMLImageElement.prototype')
    const bmp = await C.count('ImageBitmap.prototype').catch(() => 0)
    const dom = await C.dom()
    return { label, heapMB: mb(heap), canvasesAlive: canv, imagesAlive: imgs, bitmapsAlive: bmp, dom, ...p }
  }

  // ---- warm up (loads every model once) then baseline ----
  for (let i = 0; i < 2; i++) await page.evaluate(([u, r]) => window.__analyze(u, () => {}, r), [await page.evaluate(() => window.__set[0]), ref])
  const base = await snap('baseline')
  out.baseline = base
  R.info('baseline', base)

  const snaps = [base]
  const N = 30
  const times = []
  for (let i = 1; i <= N; i++) {
    const t = await page.evaluate(async ([idx, r]) => {
      const u = window.__set[idx % window.__set.length]
      const t0 = performance.now()
      const m = await window.__analyze(u, () => {}, r)
      return { ms: Math.round(performance.now() - t0), count: m.count }
    }, [i, ref])
    times.push(t.ms)
    if (i % 10 === 0) snaps.push(await snap('after ' + i))
  }
  out.analyze = snaps
  R.info('analyze x30 per-call ms', times)
  for (const s of snaps.slice(1)) R.info(s.label, s)
  const last = snaps[snaps.length - 1]
  const growth = last.heapMB - base.heapMB
  R.check(growth < 8, 'JS heap after GC grows < 8 MB over 30 analyses', `+${growth.toFixed(1)} MB`)
  R.check(last.tensors === base.tensors, 'tf tensor count is flat over 30 analyses (no leaked tensor in nsfwjs classify or computeFaceDescriptor)', `${base.tensors} -> ${last.tensors}`)
  R.check(last.gpuBytes - base.gpuBytes < 2e6, 'tf GPU bytes flat', `${base.gpuBytes} -> ${last.gpuBytes}`)
  R.check(last.buffers === base.buffers, 'tf data buffers flat', `${base.buffers} -> ${last.buffers}`)
  R.check(last.canvasesAlive - base.canvasesAlive <= 5, 'live <canvas> elements after GC do not accumulate', `${base.canvasesAlive} -> ${last.canvasesAlive}`)
  R.check(last.imagesAlive - base.imagesAlive <= 5, 'live Image objects after GC do not accumulate', `${base.imagesAlive} -> ${last.imagesAlive}`)
  R.check(last.dom - base.dom < 50, 'DOM nodes flat', `${base.dom} -> ${last.dom}`)
  R.check(last.listeners - base.listeners < 10, 'event listeners added during analyze are removed', `${base.listeners} -> ${last.listeners}`)
  const slow = times.slice(5)
  R.check(Math.max(...slow) < 3 * Math.max(...times.slice(0, 5)) + 500, 'warm call time does not degrade over 30 calls', `first5 max ${Math.max(...times.slice(0, 5))} last max ${Math.max(...slow)}`)
  R.info('canvases created per analyze (hook)', Math.round((last.created - base.created) / N))

  // ---- the enrol-loop body: inspect(canvas) x120, every 10th with a print ----
  await page.evaluate(async () => {
    const img = new Image()
    img.src = window.__set[0]
    await img.decode()
    const cv = document.createElement('canvas')
    cv.width = 640
    cv.height = 480
    cv.getContext('2d').drawImage(img, 60, 100, 600, 450, 0, 0, 640, 480)
    window.__frame = cv
  })
  for (let i = 0; i < 5; i++) await page.evaluate((w) => window.__inspect(window.__frame, w), i % 2 === 0)
  const b2 = await snap('inspect baseline')
  const it0 = Date.now()
  const N2 = 120
  await page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) await window.__inspect(window.__frame, i % 10 === 0)
  }, N2)
  const perCall = (Date.now() - it0) / N2
  const a2 = await snap('inspect after ' + N2)
  out.inspect = [b2, a2]
  R.info('inspect', { perCallMs: Math.round(perCall), before: b2, after: a2 })
  R.check(a2.heapMB - b2.heapMB < 6, 'JS heap flat over 120 inspect() calls', `+${(a2.heapMB - b2.heapMB).toFixed(1)} MB`)
  R.check(a2.tensors === b2.tensors, 'tensors flat over 120 inspect() calls (12 with face prints)', `${b2.tensors} -> ${a2.tensors}`)
  R.check(a2.canvasesAlive - b2.canvasesAlive <= 5, 'canvases flat over 120 inspect() calls', `${b2.canvasesAlive} -> ${a2.canvasesAlive}`)
  R.check(perCall < 130 + 60, 'inspect() fits within the 130 ms loop tick (so the loop is not starved)', Math.round(perCall) + ' ms/call')
  R.check(errors.filter((e) => !/XNNPACK/.test(e)).length === 0, 'no page errors', errors)
} finally {
  await kill(browser)
}
saveResult('leak', out)
R.done()
