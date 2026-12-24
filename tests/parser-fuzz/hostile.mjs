// Hostile / malformed uploads through the real window.__analyze in Chrome.
// Each file runs in a FRESH page with a 20 s hard timeout; a page whose main
// thread stops answering is a HANG (critical). Needs the dev server on :5173.
//   node tests/parser-fuzz/hostile.mjs
import { analyzeFile, encode, kill, launch, reporter, APP_URL } from './lib.mjs'
import * as C from './craft.js'

const R = reporter('hostile')
const FRIENDLY = /^(Could not read this image\. Try another JPEG, PNG or WebP\.|Please resize this photo to 36 megapixels or less\.)$/
let browser = await launch()

// ---- base images, encoded by Chrome so that they really decode ----
const boot = await browser.newPage()
await boot.goto(APP_URL)
await boot.waitForFunction(() => window.__analyze)
const src = APP_URL + 'sample1.jpg'
const J = await encode(boot, src, { type: 'image/jpeg', quality: 0.85, w: 320, h: 400 })
const P = await encode(boot, src, { type: 'image/png', w: 200, h: 250 })
const W = await encode(boot, src, { type: 'image/webp', quality: 0.8, w: 320, h: 400 }) // lossy: simple "VP8 " file
const WL = await encode(boot, src, { type: 'image/webp', quality: 1, w: 200, h: 250 }) // lossless
await boot.close()
console.log('bases', { jpeg: J.length, png: P.length, webp: W.length, webpLossless: WL.length, webpHead: W.subarray(0, 16).toString('latin1').replace(/[^ -~]/g, '.') })

const FF = (n) => Buffer.from([0xff, 0xff, 0xff, 0xff].slice(0, n))
const tiffStr = (extra = {}) =>
  C.tiff([{ tag: 0x010f, type: 2, count: 6, value: 8 + 2 + 12 + 4 }], { extra: C.ascii('Canon\0'), ...extra })
// splice raw bytes right after the PNG IHDR chunk
const pngWith = (...chunks) => Buffer.concat([P.subarray(0, 33), ...chunks, P.subarray(33)])
const cases = []
const add = (name, buf, mime, expect = {}) => cases.push({ name, buf, mime, expect })

// ---------------- JPEG ----------------
for (const len of [0, 1, 2, 3, 0xffff])
  add('jpeg APP1 Exif segment length field = ' + len, C.jpegWith(J, [C.app1Exif(tiffStr(), len)]), 'image/jpeg')
add('jpeg marker byte without 0xFF before the segments', Buffer.concat([J.subarray(0, 2), Buffer.from([0x00]), J.subarray(2)]), 'image/jpeg')
add('jpeg 300 repeated APPn segments then XMP AI marker', C.jpegWith(J, [...Array.from({ length: 300 }, (_, i) => C.seg(0xe3 + (i % 10), C.ascii('p' + i))), C.app1Xmp('trainedAlgorithmicMedia')]), 'image/jpeg', { aiMark: true })
add('jpeg truncated before SOS (no pixel data)', J.subarray(0, 400), 'image/jpeg')
add('jpeg EXIF count=0xFFFFFFFF LE', C.jpegWith(J, [C.app1Exif(C.tiff([{ tag: 0x010f, type: 2, count: 0xffffffff, value: 0x7ffffff0 }]))]), 'image/jpeg')
add('jpeg EXIF count=0xFFFFFFFF BE', C.jpegWith(J, [C.app1Exif(C.tiff([{ tag: 0x0131, type: 2, count: 0xffffffff, value: 8 }], { le: false }))]), 'image/jpeg')
add('jpeg EXIF IFD0 offset 0xFFFFFFFF', C.jpegWith(J, [C.app1Exif((() => { const t = tiffStr(); t.writeUInt32LE(0xffffffff, 4); return t })())]), 'image/jpeg')
add('jpeg EXIF self-referencing IFD0 + SubIFD', C.jpegWith(J, [C.app1Exif(C.tiff([{ tag: 0x8769, type: 4, count: 1, value: 8 }, { tag: 0x9003, type: 2, count: 20, value: 8 }]))]), 'image/jpeg')
add('jpeg EXIF string offset beyond buffer', C.jpegWith(J, [C.app1Exif(C.tiff([{ tag: 0x0110, type: 2, count: 30, value: 0x20000 }]))]), 'image/jpeg')
add('jpeg EXIF entry count 0xFFFF', C.jpegWith(J, [C.app1Exif((() => { const t = tiffStr(); t.writeUInt16LE(0xffff, 8); return t })())]), 'image/jpeg')
add('jpeg clean EXIF with real make/model/date (must NOT flag)', C.jpegWith(J, [C.app1Exif(C.tiff([{ tag: 0x010f, type: 2, count: 6, value: 8 + 2 + 12 * 3 + 4 }, { tag: 0x0110, type: 2, count: 4, value: Buffer.from('X1\0') }, { tag: 0x0132, type: 2, count: 20, value: 8 + 2 + 12 * 3 + 4 + 6 }], { extra: Buffer.concat([C.ascii('Canon\0'), C.ascii('2024:05:17 10:00:00\0')]) }))]), 'image/jpeg', { aiMark: false })
add('jpeg + XMP trainedAlgorithmicMedia', C.jpegWith(J, [C.app1Xmp('<x>trainedAlgorithmicMedia</x>')]), 'image/jpeg', { aiMark: true })
add('jpeg + COM "Midjourney"', C.jpegWith(J, [C.seg(0xfe, C.ascii('Midjourney'))]), 'image/jpeg', { aiMark: true })
add('jpeg AI marker split across two COM segments (segments are joined, so it is still found)', C.jpegWith(J, [C.seg(0xfe, C.ascii('mid')), C.seg(0xfe, C.ascii('journey'))]), 'image/jpeg', { aiMark: true })
add('jpeg two unrelated COM segments ending in Dall / starting with ey (must NOT flag)', C.jpegWith(J, [C.seg(0xfe, C.ascii('Taken at Dall')), C.seg(0xfe, C.ascii('ey road'))]), 'image/jpeg', { aiMark: false })
add('jpeg marker text only after SOS in entropy data (must NOT flag)', Buffer.concat([J, C.ascii('midjourney trainedAlgorithmicMedia')]), 'image/jpeg', { aiMark: false })
add('jpeg + XMP creator "Randall Ellis" (must NOT flag)', C.jpegWith(J, [C.app1Xmp('<dc:creator>Randall Ellis</dc:creator>')]), 'image/jpeg', { aiMark: false })
add('jpeg polyglot: JPEG with a WebP/RIFF tail', Buffer.concat([J, C.riff([C.riffChunk('XMP ', C.ascii('midjourney'))])]), 'image/jpeg', { aiMark: false })
add('jpeg declared as image/png', J, 'image/png')
add('jpeg declared as empty mime', J, '')

// ---------------- PNG ----------------
add('png tEXt chunk length 0xFFFFFFFF', pngWith(C.pchunk('tEXt', C.ascii('k\0v'), { len: 0xffffffff })), 'image/png')
add('png tEXt chunk length 0x80000000', pngWith(C.pchunk('tEXt', C.ascii('k\0v'), { len: 0x80000000 })), 'image/png')
add('png missing IEND', P.subarray(0, P.length - 12), 'image/png')
add('png 100000 tiny tEXt chunks', pngWith(...Array.from({ length: 100000 }, () => C.text('a', 'b'))), 'image/png')
add('png 5000 tEXt then A1111 "Negative prompt:"', pngWith(...Array.from({ length: 5000 }, () => C.text('a', 'b')), C.text('parameters', 'Negative prompt: x')), 'image/png', { aiMark: true })
add('png iTXt uncompressed DALL-E', pngWith(C.itxt('Comment', 'made with DALL-E')), 'image/png', { aiMark: true })
add('png zTXt compressed settings (evasion)', pngWith(C.ztxt('parameters', 'Negative prompt: x\nSteps: 20, Sampler: Euler')), 'image/png', { aiMark: false, note: 'documented gap' })
add('png marker inside IDAT only (must NOT flag)', Buffer.concat([P.subarray(0, P.length - 12), C.pchunk('IDAT', C.ascii('midjourney Negative prompt:')), P.subarray(P.length - 12)]), 'image/png', { aiMark: false })
add('png JPEG-extension mismatch (png bytes, jpeg mime)', P, 'image/jpeg')

// ---------------- WebP / RIFF ----------------
const riffSize = (b) => b.readUInt32LE(4)
// trailing bytes AFTER the RIFF payload: the decoder ignores them, readMarks walks into them
const trailing = (base, ...extra) => Buffer.concat([base, ...extra])
add('webp (lossy) + trailing chunk header length 0xFFFFFFF8 (-8)', trailing(W, C.rawRiffHeader('JUNK', 0xfffffff8), Buffer.alloc(32)), 'image/webp')
add('webp (lossy) + trailing chunk header length 0xFFFFFFF7 (-9)', trailing(W, C.rawRiffHeader('JUNK', 0xfffffff7), Buffer.alloc(32)), 'image/webp')
add('webp (lossy) + trailing chunk jumps back to offset 12', trailing(W, C.rawRiffHeader('JUNK', (-(W.length - 12) - 8) >>> 0), Buffer.alloc(32)), 'image/webp')
add('webp (lossless) + trailing chunk length 0xFFFFFFF8', trailing(WL, C.rawRiffHeader('JUNK', 0xfffffff8), Buffer.alloc(32)), 'image/webp')
add('webp (lossy) + trailing chunk length 0x80000000', trailing(W, C.rawRiffHeader('JUNK', 0x80000000), Buffer.alloc(32)), 'image/webp')
add('webp (lossy) + trailing chunk length 0xFFFFFFFF (-1)', trailing(W, C.rawRiffHeader('JUNK', 0xffffffff), Buffer.alloc(32)), 'image/webp')
add('webp (lossy) + trailing chunk length 0x7FFFFFFF', trailing(W, C.rawRiffHeader('XMP ', 0x7fffffff), Buffer.alloc(32)), 'image/webp')
add('webp RIFF size field covers the bad trailing chunk', (() => { const b = trailing(W, C.rawRiffHeader('JUNK', 0xfffffff8), Buffer.alloc(32)); b.writeUInt32LE(b.length - 8, 4); return b })(), 'image/webp')
add('webp + XMP chunk after image with AI marker (RIFF size covers it)', (() => { const b = trailing(W, C.riffChunk('XMP ', C.ascii('trainedAlgorithmicMedia'))); b.writeUInt32LE(b.length - 8, 4); return b })(), 'image/webp', { aiMark: true })
add('webp 5000 zero-length chunks after image', (() => { const b = trailing(W, ...Array.from({ length: 5000 }, () => C.riffChunk('JUNK', Buffer.alloc(0)))); b.writeUInt32LE(b.length - 8, 4); return b })(), 'image/webp')
add('webp truncated header (12 bytes)', W.subarray(0, 12), 'image/webp')
add('webp truncated in the middle', W.subarray(0, Math.floor(W.length / 2)), 'image/webp')
add('webp RIFF size 0xFFFFFFFF', (() => { const b = Buffer.from(W); b.writeUInt32LE(0xffffffff, 4); return b })(), 'image/webp')

// ---------------- degenerate containers ----------------
add('0 bytes', Buffer.alloc(0), 'image/png')
add('single 0xFF byte', Buffer.from([0xff]), 'image/jpeg')
add('"RIFF" only', C.ascii('RIFF'), 'image/webp')
add('PNG signature only', C.PNG_SIG, 'image/png')
add('random garbage 4 KiB', Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919 + 13) & 255)), 'image/jpeg')

// ---------------- run ----------------
const only = process.argv[2]
for (const c of cases) {
  if (only && !c.name.includes(only)) continue
  const t = Date.now()
  let r = await analyzeFile(browser, c.buf, c.mime, { timeout: 20000 })
  if (['frozen', 'slow'].includes(r.status) && !r.parsing) {
    // parsers finished; this is just heavy model work on a busy machine: wait longer
    await kill(browser)
    browser = await launch()
    r = await analyzeFile(browser, c.buf, c.mime, { timeout: 120000 })
    r.retried = true
  }
  const wall = Date.now() - t
  const tag = c.name
  if (r.status === 'frozen' || r.status === 'slow' || r.status === 'crashed') {
    R.check(false, `${tag}: ${r.status.toUpperCase()} in ${r.parsing ? 'FILE PARSING (parser HANG)' : r.stuckIn} (no result in ${r.retried ? 120 : 20} s${r.status === 'frozen' ? ', main thread not answering' : ''})`, { wall })
    if (r.status !== 'slow') {
      await kill(browser)
      browser = await launch()
    }
    continue
  }
  if (r.status === 'error') {
    R.check(FRIENDLY.test(r.message), `${tag}: rejected with a friendly message (${JSON.stringify(r.message)})`, { message: r.message })
    continue
  }
  R.check(r.errors.length === 0, `${tag}: analysed OK in ${Math.round(r.ms)} ms, aiMark=${JSON.stringify(r.m.aiMark)}, exif=${JSON.stringify(r.m.exif)}`, r.errors)
  if ('aiMark' in c.expect) R.check(!!r.m.aiMark === c.expect.aiMark, `${tag}: aiMark ${c.expect.aiMark ? 'detected' : 'NOT raised'}${c.expect.note ? ' [' + c.expect.note + ']' : ''}`, { got: r.m.aiMark })
}
await kill(browser)
R.done()



