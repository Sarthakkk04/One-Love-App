// Collage detector with real photographs: true collages must be seen, padded or
// letterboxed single photos must not be called collages.   node tests/parser-fuzz/collage.mjs
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { kill, launch, reporter, APP_URL } from './lib.mjs'
import { ROOT } from './extract.js'

const R = reporter('collage')
const browser = await launch()
const page = await browser.newPage()
page.setDefaultTimeout(600000)
await page.goto(APP_URL)
await page.waitForFunction(() => window.__analyze)

// draw(c, A, B, W, H): A = sample0, B = sample1 images
const cases = [
  // [name, W, H, draw, expectedPanels]
  ['single photo, untouched', 508, 900, 0, 1],
  ['TRUE collage: two photos side by side', 1016, 900, 1, 2],
  ['TRUE collage: three photos stacked', 508, 1800, 2, 3],
  ['TRUE collage: 2x2 grid', 1016, 1800, 3, 4],
  ['polaroid-style 8% white frame (outside the seam search band)', 600, 900, 4, 1],
  ['letterbox: white bars 15% top and bottom (photo padded to fit)', 508, 1286, 5, 1],
  ['letterbox: black bars 15% top and bottom', 508, 1286, 6, 1],
  ['pillarbox: white bars 15% left and right (photo padded to square-ish)', 760, 900, 7, 1],
  ['story-style: photo on a coloured 9:16 canvas with 20% bars', 508, 1125, 8, 1],
  ['screen-style: photo with 12% grey toolbar on top', 508, 1018, 9, 1],
  ['TRUE collage: two photos of DIFFERENT scenes side by side', 1016, 900, 10, 2],
  ['TRUE collage: two photos with a 12 px white gutter between them', 1028, 900, 11, 2],
  ['TRUE collage: same person, same room, with a 12 px white gutter', 1028, 900, 12, 2],
  ['TRUE collage: three portraits in a row (same person)', 1524, 900, 13, 3],
]
const out = await page.evaluate(async ([cases, a, b, e]) => {
  const load = async (u) => { const i = new Image(); i.src = u; await i.decode(); return i }
  const A = await load(a), B = await load(b)
  const E = await load(URL.createObjectURL(new Blob([Uint8Array.from(atob(e), (ch) => ch.charCodeAt(0))], { type: 'image/jpeg' })))
  const res = []
  for (const [name, W, H, draw] of cases) {
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H
    const c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, W, H)
    const D = [
      () => c.drawImage(A, 0, 0, W, H),
      () => { c.drawImage(A, 0, 0, W / 2, H); c.drawImage(B, W / 2, 0, W / 2, H) },
      () => { c.drawImage(A, 0, 0, W, H / 3); c.drawImage(B, 0, H / 3, W, H / 3); c.drawImage(A, 0, (2 * H) / 3, W, H / 3) },
      () => { c.drawImage(A, 0, 0, W / 2, H / 2); c.drawImage(B, W / 2, 0, W / 2, H / 2); c.drawImage(B, 0, H / 2, W / 2, H / 2); c.drawImage(A, W / 2, H / 2, W / 2, H / 2) },
      () => c.drawImage(A, 48, 48, W - 96, H - 96),
      () => c.drawImage(A, 0, 193, W, 900),
      () => { c.fillStyle = '#000'; c.fillRect(0, 0, W, H); c.drawImage(A, 0, 193, W, 900) },
      () => c.drawImage(A, 114, 0, 532, H),
      () => { c.fillStyle = '#1a1a2e'; c.fillRect(0, 0, W, H); c.drawImage(A, 0, 112, W, 900) },
      () => { c.fillStyle = '#888'; c.fillRect(0, 0, W, H); c.drawImage(A, 0, 118, W, 900) },
      () => { c.drawImage(A, 0, 0, W / 2, H); c.drawImage(E, W / 2, 0, W / 2, H) },
      () => { c.drawImage(A, 0, 0, 508, H); c.drawImage(E, 520, 0, 508, H) },
      () => { c.drawImage(A, 0, 0, 508, H); c.drawImage(B, 520, 0, 508, H) },
      () => { c.drawImage(A, 0, 0, 508, H); c.drawImage(B, 508, 0, 508, H); c.drawImage(A, 1016, 0, 508, H) },
    ]
    D[draw]()
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.9))
    try {
      const m = await window.__analyze(URL.createObjectURL(blob), () => {})
      res.push({ name, panels: m.panels, count: m.count })
    } catch (e) { res.push({ name, error: e.message }) }
  }
  return res
}, [cases, APP_URL + 'sample0.jpg', APP_URL + 'sample1.jpg', readFileSync(join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo', 'sample3.jpg')).toString('base64')])
cases.forEach(([name, , , , want], i) => {
  const r = out[i]
  R.check(!r.error && r.panels === want, `${name}: panels=${r.panels} (want ${want})${r.error ? ' ERROR ' + r.error : ''}`, r)
})
await kill(browser)
R.done()


