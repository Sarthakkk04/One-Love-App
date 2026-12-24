// Decode behaviour for unusual formats and geometries through window.__analyze.
// Fresh page per file, hard timeout, freeze detection.   node tests/parser-fuzz/decode.mjs [filter]
import { analyzeFile, encode, kill, launch, reporter, APP_URL } from './lib.mjs'
import * as C from './craft.js'

const R = reporter('decode')
const FRIENDLY = /^(Could not read this image\. Try another JPEG, PNG or WebP\.|Please resize this photo to 36 megapixels or less\.)$/
let browser = await launch()
const only = process.argv[2]

const boot = await browser.newPage()
await boot.goto(APP_URL)
await boot.waitForFunction(() => window.__analyze)
const src = APP_URL + 'sample1.jpg'
const px1 = {
  jpeg: await encode(boot, src, { type: 'image/jpeg', w: 1, h: 1 }),
  png: await encode(boot, src, { type: 'image/png', w: 1, h: 1 }),
  webp: await encode(boot, src, { type: 'image/webp', quality: 1, w: 1, h: 1 }),
}
const lossless = await encode(boot, src, { type: 'image/webp', quality: 1, w: 120, h: 150 })
const photoJpeg = await encode(boot, src, { type: 'image/jpeg', quality: 0.9, w: 480, h: 600 })
await boot.close()

// ---- handcrafted containers ----
const gifFrame = (rgb) => Buffer.concat([
  Buffer.from([0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00]), // GCE, 100 ms
  Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0]), // image descriptor 1x1
  Buffer.from([0x02, 0x02, 0x44, 0x01, 0x00]), // LZW: index 0
])
const gif = (frames) => Buffer.concat([
  C.ascii('GIF89a'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0]), Buffer.from([255, 0, 0, 0, 0, 255]),
  ...frames.map(gifFrame), Buffer.from([0x3b]),
])
const bmp = (w, h) => {
  const row = Math.ceil((w * 3) / 4) * 4
  const data = Buffer.alloc(row * h, 0x80)
  const head = Buffer.alloc(54)
  head.write('BM'); head.writeUInt32LE(54 + data.length, 2); head.writeUInt32LE(54, 10)
  head.writeUInt32LE(40, 14); head.writeInt32LE(w, 18); head.writeInt32LE(h, 22)
  head.writeUInt16LE(1, 26); head.writeUInt16LE(24, 28); head.writeUInt32LE(data.length, 34)
  return Buffer.concat([head, data])
}
const tiff = Buffer.concat([C.ascii('II'), Buffer.from([42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0])])
// animated WebP: VP8X(anim) + ANIM + 2 x ANMF wrapping the VP8L chunk of a lossless file
const vp8l = (() => { const i = lossless.indexOf('VP8L'); return lossless.subarray(i, i + 8 + lossless.readUInt32LE(i + 4) + (lossless.readUInt32LE(i + 4) & 1)) })()
const u24 = (n) => Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255])
const anmf = () => C.riffChunk('ANMF', Buffer.concat([u24(0), u24(0), u24(119), u24(149), u24(100), Buffer.from([0]), vp8l]))
const animWebp = C.riff([
  C.riffChunk('VP8X', Buffer.concat([Buffer.from([0x12, 0, 0, 0]), u24(119), u24(149)])),
  C.riffChunk('ANIM', Buffer.from([255, 255, 255, 255, 0, 0])),
  anmf(),
  anmf(),
])
const svg = (a, body = '<rect width="100%" height="100%" fill="#c33"/>') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${a}>${body}</svg>`)

const cases = []
const add = (name, buf, mime, o = {}) => cases.push({ name, buf: Promise.resolve(buf), mime, ...o })

add('0-byte file', Buffer.alloc(0), 'image/png', { want: 'friendly' })
add('1x1 JPEG', px1.jpeg, 'image/jpeg', { want: 'ok' })
add('1x1 PNG', px1.png, 'image/png', { want: 'ok' })
add('1x1 WebP (lossless)', px1.webp, 'image/webp', { want: 'ok' })
add('static GIF 1x1', gif([1]), 'image/gif', { want: 'ok|friendly' })
add('animated GIF (2 frames)', gif([1, 2]), 'image/gif', { want: 'ok|friendly' })
add('animated WebP (2 frames)', animWebp, 'image/webp', { want: 'ok|friendly' })
add('BMP 40x40', bmp(40, 40), 'image/bmp', { want: 'ok|friendly' })
add('TIFF (tiny, Chrome cannot decode)', tiff, 'image/tiff', { want: 'friendly' })
add('AVIF-shaped (ftyp avif, no image data)', Buffer.concat([Buffer.from([0, 0, 0, 24]), C.ascii('ftypavif'), Buffer.alloc(40)]), 'image/avif', { want: 'friendly' })
add('HEIC-shaped (ftyp heic)', Buffer.concat([Buffer.from([0, 0, 0, 24]), C.ascii('ftypheic'), Buffer.alloc(40)]), 'image/heic', { want: 'friendly' })
add('SVG 200x200', svg('width="200" height="200"'), 'image/svg+xml', { want: 'ok|friendly' })
add('SVG without intrinsic size (viewBox only)', svg('viewBox="0 0 10 10"'), 'image/svg+xml', { want: 'ok|friendly' })
add('SVG with <script> and external image', svg('width="64" height="64"', '<script>parent.pwned=1</script><image href="http://127.0.0.1:1/x.png"/>'), 'image/svg+xml', { want: 'ok|friendly' })
add('SVG declaring 100000 x 100000 px', svg('width="100000" height="100000"'), 'image/svg+xml', { want: 'ok|friendly|resize', timeout: 40000 })
add('SVG with 0 x 0 size', svg('width="0" height="0"'), 'image/svg+xml', { want: 'ok|friendly' })
add('HTML document masquerading as image', Buffer.from('<html><script>alert(1)</script></html>'), 'image/jpeg', { want: 'friendly' })

// geometry limits (solid grey PNGs, streamed)
const big = (w, h, name, o) => cases.push({ name, buf: C.pngSolid(w, h), mime: 'image/png', ...o })
big(6000, 6000, '36,000,000 px exactly (6000x6000) is accepted', { want: 'ok', timeout: 60000 })
big(6000, 6001, '36,006,000 px (6000x6001) is refused with the resize message', { want: 'resize', timeout: 60000 })
big(8000, 8000, '64 MP (8000x8000) is refused with the resize message', { want: 'resize', timeout: 60000 })
big(20000, 20000, '400 MP decompression bomb (20000x20000, ~0.4 MB file) is refused quickly', { want: 'resize', timeout: 60000, bomb: true })
big(30000, 1200, '36 MP panorama strip 30000x1200', { want: 'ok', timeout: 60000 })
// thin images: the small-face tile scan is proportional to (long edge / short edge)^2
big(20000, 20, 'thin image 20000x20 (no face: tiled rescan)', { want: 'ok|friendly', timeout: 45000, thin: true })
big(20, 20000, 'thin image 20x20000', { want: 'ok|friendly', timeout: 45000, thin: true })
big(20000, 1, 'thin image 20000x1', { want: 'ok|friendly', timeout: 45000, thin: true })
big(1, 20000, 'thin image 1x20000', { want: 'ok|friendly', timeout: 45000, thin: true })
big(5000, 10, 'thin image 5000x10', { want: 'ok|friendly', timeout: 45000, thin: true })
big(2000, 200, 'wide banner 2000x200 (a normal wide image)', { want: 'ok', timeout: 45000, thin: true })
big(1200, 1200, 'plain 1200x1200 (no face)', { want: 'ok', timeout: 45000 })
add('real photo + blank 12 MP tail is not touched (photo 480x600 sanity)', photoJpeg, 'image/jpeg', { want: 'ok' })

for (const c of cases) {
  if (only && !c.name.includes(only)) continue
  const buf = await c.buf
  const t = Date.now()
  const timeout = c.timeout || 25000
  let r = await analyzeFile(browser, buf, c.mime, { timeout })
  if (['frozen', 'slow'].includes(r.status) && !r.parsing) {
    // parsers finished; model work is just slow (shared, loaded machine): measure how slow
    await kill(browser)
    browser = await launch()
    r = await analyzeFile(browser, buf, c.mime, { timeout: 170000 })
    r.retried = true
  }
  const wall = Date.now() - t
  const info = `${c.name} [${(buf.length / 1024).toFixed(0)} KiB file, ${r.status}${r.ms ? ' ' + Math.round(r.ms) + ' ms' : ''}${r.message ? ', ' + JSON.stringify(r.message) : ''}]`
  if (['frozen', 'slow', 'crashed'].includes(r.status)) {
    R.check(false, `${info} -> ${r.status.toUpperCase()} after ${wall} ms in ${r.parsing ? 'FILE PARSING' : r.stuckIn}, ${r.detail || r.errors.join(';')}`)
    if (r.status !== 'slow') { await kill(browser); browser = await launch() }
    continue
  }
  const want = c.want.split('|')
  const kind = r.status === 'ok' ? 'ok' : /36 megapixels/.test(r.message) ? 'resize' : FRIENDLY.test(r.message) ? 'friendly' : 'RAW:' + r.message
  R.check(want.includes(kind) && r.errors.length === 0, info + ` expected ${c.want}, got ${kind}`)
  if (c.bomb) R.check(wall < 15000, `${c.name}: decode of the bomb took ${wall} ms`)
  if (c.thin) R.check(r.ms < 20000, `${c.name}: analysis took ${Math.round(r.ms)} ms (UI is blocked this long)`)
}
await kill(browser)
R.done()


