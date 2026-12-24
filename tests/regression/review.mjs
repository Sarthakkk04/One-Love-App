// Code-review follow-ups, driven through the real analysis + scoring pipeline
// in Chrome. Each check encodes the policy the README / UI text promises.
// Prints PASS/FAIL lines and the raw numbers; exits 1 on any FAIL.
//   DATEPE_URL=http://127.0.0.1:9211/ node tests/regression/review.mjs   (default http://127.0.0.1:5173/)
// Uses the dev build hooks window.__analyze / window.__prints. Temp files: none.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { evaluate } from '../../score.js'

const URL = process.env.DATEPE_URL || 'http://127.0.0.1:5173/'
const ROOT = resolve(import.meta.dirname, '..', '..')
const pub = (f) => readFileSync(join(ROOT, 'public', f))
const demo = (n) => readFileSync(join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo', 'sample' + n + '.jpg'))
let fails = 0
const check = (ok, msg) => {
  if (!ok) fails++
  console.log((ok ? 'PASS ' : 'FAIL ') + msg)
}
const b64 = (b) => Buffer.from(b).toString('base64')

const browser = await chromium.launch({ channel: 'chrome' })
const p = await browser.newPage()
p.on('pageerror', (e) => console.log('pageerror', e.message))
await p.goto(URL)
await p.waitForFunction(() => window.__analyze && window.__prints)

// page helpers --------------------------------------------------------------
await p.evaluate(() => {
  const toBlob = (b64, type) => {
    const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    return new Blob([arr], { type })
  }
  window.__load = async (b64, type = 'image/jpeg') => {
    const i = new Image()
    i.src = URL.createObjectURL(toBlob(b64, type))
    await i.decode()
    return i
  }
  window.__run = async (b64, mime, ref) => {
    const src = URL.createObjectURL(toBlob(b64, mime))
    const m = await window.__analyze(src, () => {}, ref)
    delete m.overlay
    return m
  }
  window.__prints1 = async (b64) =>
    window.__prints(URL.createObjectURL(toBlob(b64, 'image/jpeg')))
  // compose: ops = [{img:b64,x,y,w,h,flip}|{rect:true,x,y,w,h,fill}]
  window.__mk = async (w, h, bg, ops, type = 'image/jpeg') => {
    const cv = document.createElement('canvas')
    cv.width = w
    cv.height = h
    const c = cv.getContext('2d')
    c.fillStyle = bg
    c.fillRect(0, 0, w, h)
    for (const o of ops) {
      if (o.rect) {
        c.fillStyle = o.fill
        c.fillRect(o.x, o.y, o.w, o.h)
      } else {
        const i = await window.__load(o.img)
        c.save()
        if (o.flip) {
          c.translate(o.x + o.w, o.y)
          c.scale(-1, 1)
          c.drawImage(i, 0, 0, o.w, o.h)
        } else c.drawImage(i, o.x, o.y, o.w, o.h)
        c.restore()
      }
    }
    const blob = await new Promise((r) => cv.toBlob(r, type, 0.92))
    const buf = new Uint8Array(await blob.arrayBuffer())
    let s = ''
    for (let k = 0; k < buf.length; k += 8192) s += String.fromCharCode(...buf.subarray(k, k + 8192))
    return btoa(s)
  }
})
const dims = (buf) => p.evaluate(async (b) => {
  const i = await window.__load(b)
  return [i.naturalWidth, i.naturalHeight]
}, b64(buf))
const mk = (w, h, bg, ops, type) => p.evaluate(([w, h, bg, ops, type]) => window.__mk(w, h, bg, ops, type), [w, h, bg, ops, type])
const run = (b64s, mime, ref) => p.evaluate(([b, m, r]) => window.__run(b, m, r), [b64s, mime, ref])
const judge = async (b64s, mime, ref) => {
  const m = await run(b64s, mime, ref)
  const r = evaluate(JSON.parse(JSON.stringify(m)), {})
  return { m, r, ids: r.integrity.signals.map((s) => s.id) }
}

const S0 = pub('sample0.jpg'),
  S1 = pub('sample1.jpg')
const ref = await p.evaluate((b) => window.__prints1(b), b64(S0))
check(ref.length === 1 && ref[0].length === 128, 'reference descriptor built from sample0 (1 x 128)')

const base = await judge(b64(S1), 'image/jpeg', ref)
console.log('  control sample1:', base.r.score, base.r.role, base.ids, 'distance', base.m.identity?.distance)
check(base.ids.length === 0, 'control: her own photo has no integrity signals')
const [W1, H1] = await dims(S1)

// ---- 1. collage detector vs ordinary single photos with straight edges -------
// Pillarbox / letterbox bars and a door frame are common in real uploads.
{
  const h = 900,
    w = Math.round((W1 / H1) * h),
    side = 300
  for (const bg of ['#ffffff', '#000000']) {
    const img = await mk(w + side * 2, h, bg, [{ img: b64(S1), x: side, y: 0, w, h }])
    const j = await judge(img, 'image/jpeg', ref)
    console.log('  pillarbox', bg, '->', j.r.score, j.r.role, j.ids, 'panels', j.m.panels)
    check(!j.ids.includes('collage'), 'one photo with ' + bg + ' side bars is NOT a collage (panels=' + j.m.panels + ')')
  }
  const wide = 1100,
    bar = 260
  const img = await mk(wide, 1000, '#ffffff', [{ img: b64(S1), x: 0, y: bar, w: wide, h: 1000 - 2 * bar }])
  const j = await judge(img, 'image/jpeg', ref)
  console.log('  letterbox white top/bottom ->', j.r.score, j.r.role, j.ids, 'panels', j.m.panels)
  check(!j.ids.includes('collage'), 'one photo letterboxed with white bars (4:5 canvas) is NOT a collage (panels=' + j.m.panels + ')')
  const frame = await mk(W1, H1, '#fff', [
    { img: b64(S1), x: 0, y: 0, w: W1, h: H1 },
    { rect: true, x: Math.round(W1 * 0.14), y: 0, w: Math.round(W1 * 0.05), h: H1, fill: '#1a1a1a' },
  ])
  const jf = await judge(frame, 'image/jpeg', ref)
  console.log('  door frame (5% dark bar, full height) ->', jf.r.score, jf.r.role, jf.ids, 'panels', jf.m.panels)
  check(!jf.ids.includes('collage'), 'a full-height dark door frame/pole in the background is NOT a collage')
}

// ---- 2. AI-marker scan vs ordinary words in captions -------------------------
{
  const seg = (marker, payload) => {
    const body = Buffer.from(payload, 'latin1')
    return Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body])
  }
  const withSeg = (s) => Buffer.concat([S1.subarray(0, 2), s, S1.subarray(2)])
  for (const [label, buf] of [
    ['COM "Fireflies at dusk"', withSeg(seg(0xfe, 'Fireflies at dusk'))],
    ['XMP caption "Vista dalle Dolomiti" (Italian: from the)', withSeg(seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><dc:description>Vista dalle Dolomiti</dc:description></x:xmpmeta>'))],
    ['COM "Imagen de mi viaje" is not in the regex (control)', withSeg(seg(0xfe, 'Imagen de mi viaje'))],
  ]) {
    const j = await judge(b64(buf), 'image/jpeg', ref)
    console.log('  ' + label + ' ->', j.r.score, j.ids, JSON.stringify(j.m.aiMark))
    check(!j.ids.includes('ai'), 'a harmless caption (' + label + ') must not mark the photo as AI-generated, got "' + j.m.aiMark + '"')
  }
}

// ---- 3. own face, partly covered: block, review or pass? ---------------------
{
  const { cx, cy, size } = base.m
  const short = Math.min(W1, H1)
  const fw = size * short
  const fx = cx * W1,
    fy = cy * H1
  console.log('  face box guess: centre', Math.round(fx), Math.round(fy), 'width', Math.round(fw))
  const cases = {
    'white surgical mask (nose to chin)': [{ rect: true, x: fx - fw * 0.5, y: fy - fw * 0.05, w: fw, h: fw * 0.7, fill: '#e8f0f5' }],
    'hand over the lower face (skin tone)': [{ rect: true, x: fx - fw * 0.45, y: fy - fw * 0.1, w: fw * 0.9, h: fw * 0.75, fill: '#c68f72' }],
    'hand over the whole face': [{ rect: true, x: fx - fw * 0.6, y: fy - fw * 0.75, w: fw * 1.2, h: fw * 1.5, fill: '#c68f72' }],
  }
  for (const [label, ops] of Object.entries(cases)) {
    const img = await mk(W1, H1, '#fff', [{ img: b64(S1), x: 0, y: 0, w: W1, h: H1 }, ...ops])
    const j = await judge(img, 'image/jpeg', ref)
    console.log('  ' + label + ' ->', j.r.score, j.r.role, j.ids, JSON.stringify(j.m.identity))
    // Policy under test: the user's OWN covered face should never be called "a statue, idol, painting or mask"
    // with a hard block; at most a review signal.
    check(!j.ids.includes('identity-unreadable'), label + ': own face is not hard-blocked as unreadable ("statue, idol, painting, mask")')
  }
}

// ---- 4. mirrored photo (front cameras save mirrored files) -------------------
{
  const img = await mk(W1, H1, '#fff', [{ img: b64(S1), x: 0, y: 0, w: W1, h: H1, flip: true }])
  const j = await judge(img, 'image/jpeg', ref)
  const d = j.m.identity?.distance
  console.log('  mirrored own photo ->', j.r.score, j.r.role, j.ids, 'distance', d)
  check(d != null && d <= 0.45, 'mirrored copy of her own photo matches her selfie (distance ' + d + ' <= 0.45)')
}

// ---- 5. someone else's photo where the face is under 60 px -------------------
{
  const stranger = demo(2)
  const outcomes = []
  const [SW, SH] = await dims(stranger)
  for (const sw of [300, 450, 600, 800, 1000]) {
    const img = await mk(1200, 1600, '#d8d4cf', [{ img: b64(stranger), x: 100, y: 600, w: sw, h: Math.round((sw * SH) / SW) }])
    const j = await judge(img, 'image/jpeg', ref)
    outcomes.push({ sw, facePx: Math.round(j.m.size * 1200), score: j.r.score, role: j.r.role, ids: j.ids, id: j.m.identity, count: j.m.count })
  }
  console.log('  stranger with a tiny face:', JSON.stringify(outcomes))
  const bypass = outcomes.filter((o) => o.id && o.id.distance == null && !o.id.unreadable && o.role !== 'skip')
  check(bypass.length === 0, "a stranger's photo whose face is too small to compare is not offered as a usable photo (" + bypass.length + ' of ' + outcomes.length + ' cases returned support/main)')
}

// ---- 6. record.mjs assumes the upload drop zone exists on a fresh visit ------
{
  const ctx = await browser.newContext()
  const q = await ctx.newPage()
  await q.goto(URL)
  await q.locator('.panel.upload').waitFor()
  const drop = await q.locator('.drop').count()
  const primary = (await q.locator('.primary').first().innerText()).trim()
  console.log('  fresh visit: .drop count', drop, '| first .primary button:', JSON.stringify(primary))
  check(drop > 0 && !/camera/i.test(primary), 'record.mjs (waits for .drop, clicks .primary to choose files) still works on a fresh visit')
  await ctx.close()
}

await browser.close()
console.log(fails ? fails + ' FAILED' : 'review checks passed')
process.exit(fails ? 1 : 0)
