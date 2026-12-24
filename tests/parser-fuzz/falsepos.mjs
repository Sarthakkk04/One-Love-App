// False-flag check: ordinary photographs, re-encoded at many qualities, sizes and
// formats by Chrome, must come back with NO ai marker and NO collage panels.
// Run in ONE page (models loaded once).   node tests/parser-fuzz/falsepos.mjs
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { kill, launch, reporter, APP_URL } from './lib.mjs'
import { ROOT } from './extract.js'

const R = reporter('falsepos')
const dirs = [
  ['sample', join(ROOT, 'public'), /^sample\d\.jpg$/],
  ['faceapi', join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo'), /^sample[1-6]\.jpg$/],
]
const sources = []
for (const [prefix, dir, re] of dirs)
  for (const f of readdirSync(dir).filter((f) => re.test(f)))
    sources.push({ name: prefix + '/' + f, b64: readFileSync(join(dir, f)).toString('base64') })
console.log('sources:', sources.map((s) => s.name).join(', '))

const browser = await launch()
const page = await browser.newPage()
page.setDefaultTimeout(900000)
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(e.message))
await page.goto(APP_URL)
await page.waitForFunction(() => window.__analyze)

// variants: [type, quality, maxWidth]
const variants = [
  ['original', 0, 0],
  ...[0.3, 0.5, 0.65, 0.8, 0.92, 1].map((q) => ['image/jpeg', q, 0]),
  ['image/jpeg', 0.75, 1080],
  ['image/jpeg', 0.6, 480],
  ['image/png', 1, 640],
  ['image/webp', 0.75, 0],
]
const results = await page.evaluate(
  async ([sources, variants]) => {
    const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const out = []
    for (const s of sources) {
      const orig = bytes(s.b64)
      const img = new Image()
      img.src = URL.createObjectURL(new Blob([orig], { type: 'image/jpeg' }))
      await img.decode()
      for (const [type, q, maxW] of variants) {
        let blob
        if (type === 'original') blob = new Blob([orig], { type: 'image/jpeg' })
        else {
          const k = maxW ? Math.min(1, maxW / img.naturalWidth) : 1
          const cv = document.createElement('canvas')
          cv.width = Math.round(img.naturalWidth * k)
          cv.height = Math.round(img.naturalHeight * k)
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height)
          blob = await new Promise((r) => cv.toBlob(r, type, q))
        }
        const row = { name: s.name, variant: type + ' q' + q + ' w' + maxW, bytes: blob.size }
        try {
          const m = await window.__analyze(URL.createObjectURL(blob), () => {})
          Object.assign(row, { aiMark: m.aiMark, panels: m.panels, count: m.count, make: m.exif && m.exif.make, w: m.width, h: m.height })
        } catch (e) {
          row.error = String(e.message)
        }
        out.push(row)
      }
    }
    return out
  },
  [sources, variants],
)
let n = 0
for (const r of results) {
  n++
  const bad = r.error || r.aiMark || r.panels !== 1
  R.check(!bad, `${r.name} ${r.variant} (${r.w}x${r.h}, ${r.bytes} B): aiMark=${JSON.stringify(r.aiMark)} panels=${r.panels}${r.error ? ' ERROR ' + r.error : ''}`, r)
}
R.check(n >= 50, `ran ${n} (>= 50) re-encoded variants`)
R.check(pageErrors.length === 0, 'no uncaught page errors', pageErrors)
await kill(browser)
R.done()
