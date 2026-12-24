// Shared browser harness for the identity evaluation. Drives the already-running
// dev server (http://127.0.0.1:5173, never restarted) in system Chrome.
// Never writes inside the project during a run (Vite's watcher reloads the page):
// caches and artifacts go to os.tmpdir().
import { chromium } from 'playwright'
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const DEV_URL = process.env.DEV_URL || 'http://127.0.0.1:5173/'
export const MATCH = 0.45
export const MISMATCH = 0.55
export const DEMO = join(ROOT, 'node_modules/@vladmandic/face-api/demo')
export const TMP = join(tmpdir(), 'datepe-identity-eval')
mkdirSync(TMP, { recursive: true })

export const dist = (a, b) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2
  return Math.sqrt(s)
}
export const SOURCES = {
  s0: join(ROOT, 'public/sample0.jpg'),
  s1: join(ROOT, 'public/sample1.jpg'),
  s2: join(ROOT, 'public/sample2.jpg'),
  d1: join(DEMO, 'sample1.jpg'),
  d2: join(DEMO, 'sample2.jpg'),
  d3: join(DEMO, 'sample3.jpg'),
  d4: join(DEMO, 'sample4.jpg'),
  d5: join(DEMO, 'sample5.jpg'),
  d6: join(DEMO, 'sample6.jpg'),
}

export async function open() {
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage()
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message))
  await page.goto(DEV_URL)
  await page.waitForFunction(() => window.__prints && window.__inspect && window.__identity, null, { timeout: 120000 })
  await page.evaluate(installHelpers)
  for (const [k, f] of Object.entries(SOURCES))
    await page.evaluate(([k, b64]) => window.__h.reg(k, b64), [k, readFileSync(f).toString('base64')])
  const api = {
    browser,
    page,
    // face geometry of a source (needs exactly one face): {cx,cy,fw,W,H} in source px
    geom: (k) => page.evaluate((k) => window.__h.geom(k), k),
    boxes: (k, side) => page.evaluate(([k, side]) => window.__h.boxes(k, side), [k, side]),
    // rendered probe/reference print. via 'prints' = photo-upload path (analysis.prints),
    // 'inspect' = live-camera path (analysis.inspect). Returns {print|null, w, h, fw?}
    render: (k, spec, via = 'prints', g) => page.evaluate(([k, spec, via, g]) => window.__h.run(k, spec, via, g), [k, spec, via, g]),
    // prints of every face >=60px in an unmodified source
    allPrints: (k) => page.evaluate((k) => window.__prints(window.__h.urls[k]), k),
    close: () => browser.close(),
  }
  return api
}

// Everything below runs in the page.
function installHelpers() {
  const urls = {}
  const load = (u) =>
    new Promise((res, rej) => {
      const i = new Image()
      i.onload = () => res(i)
      i.onerror = () => rej(new Error('image load'))
      i.src = u
    })
  const mk = (w, h) => {
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w))
    c.height = Math.max(1, Math.round(h))
    return c
  }
  const rng = (seed) => {
    let s = seed >>> 0 || 1
    return () => {
      s ^= s << 13
      s >>>= 0
      s ^= s >>> 17
      s ^= s << 5
      s >>>= 0
      return s / 4294967296
    }
  }
  const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r())
  const toBlob = (cv, type, q) => new Promise((r) => cv.toBlob(r, type, q))

  async function geom(k) {
    const im = await load(urls[k])
    const W = im.naturalWidth, H = im.naturalHeight
    const cv = mk(W, H)
    cv.getContext('2d').drawImage(im, 0, 0)
    const r = await window.__inspect(cv, false)
    if (r.count !== 1) return { count: r.count, W, H }
    // inspect(): size = landmark bbox width (normalised), centre = bbox centre (normalised)
    return { count: 1, W, H, fw: r.size * W, cx: r.centre[0] * W, cy: r.centre[1] * H }
  }

  // Build the degraded picture. Order: occlusion (source px) -> one affine
  // (scale/rotate/mirror/crop) -> photometric -> encode.
  async function render(k, spec, g) {
    const im = await load(urls[k])
    const W = im.naturalWidth, H = im.naturalHeight
    const fw = g.fw, fx = g.cx, fy = g.cy
    // 1. occlusion on a copy of the source, in source coordinates
    const src = mk(W, H)
    const sc = src.getContext('2d')
    sc.drawImage(im, 0, 0)
    // landmark-bbox geometry: top of box ~ hairline/forehead, bottom ~ chin
    const fh = fw * 1.25
    const top = fy - fh / 2
    const eyeY = top + fh * 0.4
    const mouthY = top + fh * 0.76
    if (spec.bar) { // sunglasses
      sc.fillStyle = '#0b0b0b'
      sc.fillRect(fx - fw * 0.55, eyeY - fw * 0.09 * spec.bar, fw * 1.1, fw * 0.18 * spec.bar)
    }
    if (spec.mask) { // surgical mask: nose-bridge-ish down to chin
      sc.fillStyle = '#9ec9e6'
      sc.fillRect(fx - fw * 0.55, top + fh * 0.58, fw * 1.1, fh * 0.5)
    }
    if (spec.half) { // partial occlusion: cover one side of the face
      sc.fillStyle = '#404040'
      sc.fillRect(fx + (spec.half > 0 ? 0 : -fw), top - fh * 0.1, fw * Math.abs(spec.half), fh * 1.3)
    }
    if (spec.hat) { // hat brim + shadow over forehead and eyebrows
      const grd = sc.createLinearGradient(0, top - fh * 0.1, 0, top + fh * 0.5 * spec.hat)
      grd.addColorStop(0, 'rgba(10,10,10,1)')
      grd.addColorStop(0.7, 'rgba(10,10,10,0.8)')
      grd.addColorStop(1, 'rgba(10,10,10,0)')
      sc.fillStyle = grd
      sc.fillRect(fx - fw * 0.8, top - fh * 0.1, fw * 1.6, fh * 0.6 * spec.hat)
    }
    if (spec.hand) { // hand-ish skin patch over the mouth/chin
      sc.fillStyle = '#d9a07c'
      sc.beginPath()
      sc.ellipse(fx, mouthY + fw * 0.05, fw * 0.3, fw * 0.22, 0, 0, 7)
      sc.fill()
    }
    // 2. affine
    const s = spec.faceW ? spec.faceW / fw : spec.scale || 1
    const fwOut = fw * s
    let OW, OH, Qx, Qy, Px, Py
    if (spec.crop) {
      OW = spec.crop.k * fwOut
      OH = OW * (spec.crop.aspect || 1)
      Px = fx; Py = fy
      Qx = OW / 2 + (spec.crop.ox || 0) * fwOut
      Qy = OH / 2 + (spec.crop.oy || 0) * fwOut
    } else {
      const d = spec.rot ? Math.hypot(W, H) * s : 0
      OW = spec.rot ? d : W * s
      OH = spec.rot ? d : H * s
      Px = W / 2; Py = H / 2; Qx = OW / 2; Qy = OH / 2
    }
    const cv = mk(OW, OH)
    const c = cv.getContext('2d', { willReadFrequently: true })
    c.fillStyle = spec.bg || '#808080'
    c.fillRect(0, 0, cv.width, cv.height)
    c.imageSmoothingQuality = 'high'
    c.translate(Qx, Qy)
    c.rotate(((spec.rot || 0) * Math.PI) / 180)
    c.scale(spec.mirror ? -s : s, s)
    c.translate(-Px, -Py)
    c.drawImage(src, 0, 0)
    c.setTransform(1, 0, 0, 1, 0, 0)
    // 3. photometric
    let cur = cv
    const filt = []
    if (spec.bright != null) filt.push(`brightness(${spec.bright})`)
    if (spec.contrast != null) filt.push(`contrast(${spec.contrast})`)
    if (spec.sat != null) filt.push(`saturate(${spec.sat})`)
    if (spec.blur) filt.push(`blur(${spec.blur}px)`)
    if (spec.hue) filt.push(`hue-rotate(${spec.hue}deg)`)
    if (filt.length) {
      const n = mk(cur.width, cur.height)
      const nc = n.getContext('2d', { willReadFrequently: true })
      nc.filter = filt.join(' ')
      nc.drawImage(cur, 0, 0)
      cur = n
    }
    if (spec.cast || spec.gamma || spec.noise) {
      const cc = cur.getContext('2d', { willReadFrequently: true })
      const id = cc.getImageData(0, 0, cur.width, cur.height)
      const d = id.data
      const r = rng(spec.seed || 12345)
      const cast = spec.cast || [1, 1, 1]
      const sg = spec.noise || 0
      for (let i = 0; i < d.length; i += 4) {
        let nz = sg ? gauss(r) * sg : 0
        for (let j = 0; j < 3; j++) {
          let v = d[i + j] * cast[j]
          if (spec.gamma) v = 255 * Math.pow(Math.min(255, v) / 255, spec.gamma)
          d[i + j] = Math.max(0, Math.min(255, v + nz))
        }
      }
      cc.putImageData(id, 0, 0)
    }
    return cur
  }

  // every single-face window of a multi-face photo -> face boxes in source px
  async function boxes(k, side) {
    const im = await load(urls[k])
    const W = im.naturalWidth, H = im.naturalHeight
    const found = []
    const t = mk(side, side)
    const tc = t.getContext('2d', { willReadFrequently: true })
    const step = Math.round(side / 3)
    for (let y0 = 0; y0 + side <= H + step; y0 += step)
      for (let x0 = 0; x0 + side <= W + step; x0 += step) {
        const sx = Math.min(x0, W - side), sy = Math.min(y0, H - side)
        tc.drawImage(im, sx, sy, side, side, 0, 0, side, side)
        const r = await window.__inspect(t, false)
        if (r.count !== 1) continue
        const fw = r.size * side, cx = sx + r.centre[0] * side, cy = sy + r.centre[1] * side
        const off = Math.hypot(r.centre[0] - 0.5, r.centre[1] - 0.5)
        found.push({ cx, cy, fw, off })
      }
    found.sort((a, b) => a.off - b.off)
    const keep = []
    for (const f of found)
      if (!keep.some((q) => Math.hypot(q.cx - f.cx, q.cy - f.cy) < Math.max(q.fw, f.fw) * 0.7)) keep.push(f)
    return keep.filter((f) => f.fw >= 90).sort((a, b) => a.cx - b.cx)
  }

  window.__h = {
    urls,
    geom,
    boxes,
    async reg(k, b64) {
      const bin = atob(b64)
      const arr = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
      urls[k] = URL.createObjectURL(new Blob([arr], { type: 'image/jpeg' }))
    },
    async run(k, spec, via, g) {
      const cv = await render(k, spec, g)
      const out = { w: cv.width, h: cv.height }
      if (spec.dump) out.png = cv.toDataURL('image/png')
      if (via === 'blob') {
        // a blob: URL of the rendered picture, for window.__analyze (data: URLs are blocked by CSP)
        const b = await toBlob(cv, spec.jpeg ? 'image/jpeg' : 'image/png', spec.jpeg || undefined)
        out.url = URL.createObjectURL(b)
        return out
      }
      if (via === 'inspect') {
        // live camera path: frame canvas straight into inspect(), no file encode
        const r = await window.__inspect(cv, true)
        out.count = r.count
        out.print = r.print || null
        out.size = r.size
        if (r.count === 1) { out.yaw = r.yaw; out.light = r.light }
        return out
      }
      const q = spec.jpeg
      const blob = await toBlob(cv, q ? 'image/jpeg' : 'image/png', q || undefined)
      out.bytes = blob.size
      const u = URL.createObjectURL(blob)
      const ps = await window.__prints(u)
      URL.revokeObjectURL(u)
      out.prints = ps
      out.print = ps[0] || null
      out.n = ps.length
      return out
    },
  }
}

// disk cache so reruns are quick and the evaluation is reproducible
const cacheFile = join(TMP, 'cache.json')
let cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {}
export function cached(key, fn) {
  return async () => {
    if (cache[key]) return cache[key]
    const v = await fn()
    cache[key] = v
    return v
  }
}
export function saveCache() {
  writeFileSync(cacheFile, JSON.stringify(cache))
}
export function clearCache() {
  cache = {}
}

