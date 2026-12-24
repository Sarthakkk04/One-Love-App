// Deterministic work-bound check for the "small face" tiled rescan in analyze().
// The rescan draws one 320x320 tile per step with the 9-argument drawImage and
// runs two face detectors on each. The step size is a fraction of the SHORT
// edge, so the tile count grows like (long/short)^1 per row: a 20000x20 image of
// a single kilobyte needs ~12,000 tiles (minutes of frozen UI).
// We count tile draws with a patched drawImage and abort the analysis at CAP,
// so this test is fast and independent of machine speed.
//   node tests/parser-fuzz/tiles.mjs
import { kill, launch, reporter, APP_URL } from './lib.mjs'
import * as C from './craft.js'

const R = reporter('tiles')
const CAP = 400 // tiles; a normal 4:3 photo needs 15, a 10:1 banner ~60
const LIMIT = 300 // acceptable tiles for ANY upload
const browser = await launch()

async function tiles(buf, mime = 'image/png') {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await page.addInitScript((cap) => {
    window.__tiles = 0
    const orig = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (...a) {
      if (a.length === 9 && ++window.__tiles > cap) throw new Error('TILE_CAP')
      return orig.apply(this, a)
    }
  }, CAP)
  await page.goto(APP_URL)
  await page.waitForFunction(() => window.__analyze)
  const r = await page.evaluate(async ([b64, mime]) => {
    const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    try {
      await window.__analyze(URL.createObjectURL(new Blob([arr], { type: mime })), () => {})
      return { done: true, tiles: window.__tiles }
    } catch (e) {
      return { done: false, tiles: window.__tiles, message: String(e.message) }
    }
  }, [buf.toString('base64'), mime])
  await ctx.close()
  return r
}

// expected tile count from the source's loop bounds (for the report only)
const predict = (w, h) => {
  const side = 0.5 * Math.min(w, h), uw = side / w, vh = side / h
  let n = 0
  for (let v = 0; v + vh <= 1.001; v += vh / 2) for (let u = 0; u + uw <= 1.001; u += uw / 2) n++
  return n
}
for (const [w, h] of [[1200, 1200], [1600, 1200], [2000, 200], [5000, 500], [4000, 100], [5000, 10], [20000, 20], [20, 20000], [20000, 1], [1, 20000], [30000, 1200]]) {
  const r = await tiles(await C.pngSolid(w, h))
  const ok = r.done && r.tiles <= LIMIT
  R.check(ok, `${w}x${h} solid PNG (${predict(w, h)} tiles predicted): ${r.done ? r.tiles + ' tiles scanned' : 'ABORTED after ' + r.tiles + ' tiles (cap ' + CAP + ', ' + r.message + ')'}; limit ${LIMIT}`, r)
}
await kill(browser)
R.done()
