// Page-side toolkit for the vision-robustness suite. This file is injected as a
// STRING into the running dev page (never imported), so it must be plain
// browser JS. It defines window.V: image registry, deterministic canvas
// transforms and the analyze() wrapper.
window.V = (() => {
  const V = { imgs: {}, urls: {}, faces: {}, C: [] }

  // ---------- canvas helpers ----------
  const cvs = (w, h, fill) => {
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w))
    c.height = Math.max(1, Math.round(h))
    const x = c.getContext('2d', { willReadFrequently: true })
    if (fill) {
      x.fillStyle = fill
      x.fillRect(0, 0, c.width, c.height)
    }
    return c
  }
  const cx = (c) => c.getContext('2d')
  const copy = (c) => {
    const o = cvs(c.width, c.height)
    cx(o).drawImage(c, 0, 0)
    return o
  }
  const fromImg = (im) => {
    const o = cvs(im.naturalWidth, im.naturalHeight)
    cx(o).drawImage(im, 0, 0)
    return o
  }
  let seed = 12345
  const rnd = () => {
    // mulberry32: deterministic
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const gauss = () =>
    Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd())
  const reseed = (s) => (seed = s)

  V.cvs = cvs
  V.copy = copy
  V.rnd = rnd
  V.reseed = reseed

  // ---------- image registry ----------
  V.reg = async (key, b64, mime) => {
    if (V.imgs[key]) return true
    const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([arr], { type: mime }))
    const im = new Image()
    im.src = url
    await im.decode()
    V.imgs[key] = im
    V.urls[key] = url
    return true
  }
  V.load = async (key) => {
    if (V.imgs[key]) return V.imgs[key]
    const im = new Image()
    im.src = key
    await im.decode()
    V.imgs[key] = im
    V.urls[key] = key
    return im
  }
  V.src = async (key) => fromImg(await V.load(key))

  // ---------- transforms (all return a NEW canvas) ----------
  const T = (V.T = {})
  T.rot = (c, deg) => {
    const r = ((deg % 360) + 360) % 360
    const sw = r === 90 || r === 270
    const o = cvs(sw ? c.height : c.width, sw ? c.width : c.height, '#808080')
    const x = cx(o)
    x.translate(o.width / 2, o.height / 2)
    x.rotate((r * Math.PI) / 180)
    x.drawImage(c, -c.width / 2, -c.height / 2)
    return o
  }
  // tilt keeping the frame size; the exposed corners are filled by edge colour
  T.tilt = (c, deg) => {
    const o = cvs(c.width, c.height, '#808080')
    const x = cx(o)
    // pad with a mirrored copy so the corners are not flat grey
    x.translate(o.width / 2, o.height / 2)
    x.rotate((deg * Math.PI) / 180)
    const k = 1.0
    x.drawImage(c, (-c.width / 2) * k, (-c.height / 2) * k, c.width * k, c.height * k)
    return o
  }
  T.mirror = (c) => {
    const o = cvs(c.width, c.height)
    const x = cx(o)
    x.translate(c.width, 0)
    x.scale(-1, 1)
    x.drawImage(c, 0, 0)
    return o
  }
  T.resize = (c, w, h, smooth = true) => {
    const o = cvs(w, h)
    const x = cx(o)
    x.imageSmoothingEnabled = smooth
    x.imageSmoothingQuality = 'high'
    x.drawImage(c, 0, 0, o.width, o.height)
    return o
  }
  T.short = (c, n, smooth = true) => {
    const k = n / Math.min(c.width, c.height)
    return T.resize(c, c.width * k, c.height * k, smooth)
  }
  T.long = (c, n, smooth = true) => {
    const k = n / Math.max(c.width, c.height)
    return T.resize(c, c.width * k, c.height * k, smooth)
  }
  T.crop = (c, x0, y0, w, h) => {
    x0 = Math.max(0, Math.round(x0))
    y0 = Math.max(0, Math.round(y0))
    w = Math.max(1, Math.min(c.width - x0, Math.round(w)))
    h = Math.max(1, Math.min(c.height - y0, Math.round(h)))
    const o = cvs(w, h)
    cx(o).drawImage(c, x0, y0, w, h, 0, 0, w, h)
    return o
  }
  T.filt = (c, f) => {
    const o = cvs(c.width, c.height)
    const x = cx(o)
    x.filter = f
    x.drawImage(c, 0, 0)
    return o
  }
  T.noise = (c, sigma, mono = true, s = 777) => {
    reseed(s)
    const o = copy(c)
    const x = cx(o)
    const id = x.getImageData(0, 0, o.width, o.height)
    const d = id.data
    for (let i = 0; i < d.length; i += 4) {
      const n = gauss() * sigma
      d[i] = Math.max(0, Math.min(255, d[i] + (mono ? n : gauss() * sigma)))
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + (mono ? n : gauss() * sigma)))
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + (mono ? n : gauss() * sigma)))
    }
    x.putImageData(id, 0, 0)
    return o
  }
  T.poster = (c, levels) => {
    const o = copy(c)
    const x = cx(o)
    const id = x.getImageData(0, 0, o.width, o.height)
    const d = id.data
    const st = 255 / (levels - 1)
    for (let i = 0; i < d.length; i += 4)
      for (let k = 0; k < 3; k++) d[i + k] = Math.round(d[i + k] / st) * st
    x.putImageData(id, 0, 0)
    return o
  }
  T.vignette = (c, strength) => {
    const o = copy(c)
    const x = cx(o)
    const g = x.createRadialGradient(
      o.width / 2, o.height / 2, Math.min(o.width, o.height) * 0.25,
      o.width / 2, o.height / 2, Math.hypot(o.width, o.height) * 0.55,
    )
    g.addColorStop(0, 'rgba(0,0,0,0)')
    g.addColorStop(1, 'rgba(0,0,0,' + strength + ')')
    x.fillStyle = g
    x.fillRect(0, 0, o.width, o.height)
    return o
  }
  T.cast = (c, color, alpha) => {
    const o = copy(c)
    const x = cx(o)
    x.globalCompositeOperation = 'multiply'
    x.globalAlpha = alpha
    x.fillStyle = color
    x.fillRect(0, 0, o.width, o.height)
    return o
  }
  // blur that grows from the top (sharp) to the bottom (max blur)
  T.blurGrad = (c, px, dir = 'down') => {
    const b = T.filt(c, 'blur(' + px + 'px)')
    const x = cx(b)
    x.globalCompositeOperation = 'destination-in'
    const g = dir === 'down'
      ? x.createLinearGradient(0, 0, 0, b.height)
      : x.createLinearGradient(0, 0, b.width, 0)
    g.addColorStop(0, 'rgba(0,0,0,0)')
    g.addColorStop(1, 'rgba(0,0,0,1)')
    x.fillStyle = g
    x.fillRect(0, 0, b.width, b.height)
    const o = copy(c)
    cx(o).drawImage(b, 0, 0)
    return o
  }
  T.rect = (c, x0, y0, w, h, color, alpha = 1) => {
    const o = copy(c)
    const x = cx(o)
    x.globalAlpha = alpha
    x.fillStyle = color
    x.fillRect(x0, y0, w, h)
    return o
  }
  T.text = (c, str, x0, y0, size, color, o = {}) => {
    const out = copy(c)
    const x = cx(out)
    x.save()
    x.globalAlpha = o.alpha ?? 1
    x.fillStyle = color
    x.font = (o.weight || 'bold') + ' ' + size + 'px ' + (o.font || 'Arial, sans-serif')
    x.textBaseline = 'middle'
    x.textAlign = o.align || 'left'
    x.translate(x0, y0)
    if (o.rot) x.rotate((o.rot * Math.PI) / 180)
    x.fillText(str, 0, 0)
    x.restore()
    return out
  }
  T.border = (c, px, color) => {
    const o = cvs(c.width + 2 * px, c.height + 2 * px, color)
    cx(o).drawImage(c, px, px)
    return o
  }
  // sketch: colour-dodge of grayscale against an inverted blur
  T.sketch = (c) => {
    const g = T.filt(c, 'grayscale(1)')
    const inv = T.filt(g, 'invert(1) blur(6px)')
    const a = cx(g).getImageData(0, 0, g.width, g.height)
    const b = cx(inv).getImageData(0, 0, g.width, g.height)
    for (let i = 0; i < a.data.length; i += 4) {
      const v = Math.min(255, (a.data[i] * 255) / (255 - b.data[i] + 1))
      a.data[i] = a.data[i + 1] = a.data[i + 2] = v
    }
    const o = cvs(g.width, g.height)
    cx(o).putImageData(a, 0, 0)
    return o
  }

  // ---------- faces of a registered image (from the app's own detector) ----------
  V.face = async (key) => {
    if (V.faces[key]) return V.faces[key]
    await V.load(key)
    const m = await window.__analyze(V.urls[key])
    const im = V.imgs[key]
    const W = im.naturalWidth, H = im.naturalHeight
    if (!m.count || !m.overlay.box) throw Error('no face in base ' + key)
    const [bx, by, bw, bh] = m.overlay.box
    const f = {
      x: bx * W, y: by * H, w: bw * W, h: bh * H,
      cx: (bx + bw / 2) * W, cy: (by + bh / 2) * H,
      eyes: (m.overlay.iris || [[0.4, 0.4], [0.6, 0.4]]).map(([x, y]) => [x * W, y * H]),
      W, H, count: m.count,
    }
    V.faces[key] = f
    return f
  }

  // ---------- analysis wrapper ----------
  V.enc = (c, type = 'image/jpeg', q = 0.92) =>
    new Promise((r) => c.toBlob(r, type, q))
  const finite = (o, path = '') => {
    const bad = []
    for (const [k, v] of Object.entries(o || {})) {
      if (typeof v === 'number' && !Number.isFinite(v)) bad.push(path + k)
      else if (v && typeof v === 'object' && !Array.isArray(v)) bad.push(...finite(v, path + k + '.'))
    }
    return bad
  }
  V.analyzeCanvas = async (c, type, q, ref) => {
    const blob = await V.enc(c, type, q)
    if (!blob) throw Error('canvas.toBlob returned null for ' + c.width + 'x' + c.height)
    const url = URL.createObjectURL(blob)
    try {
      const m = await window.__analyze(url, () => {}, ref || null)
      return { m, bytes: blob.size, nonFinite: finite(m) }
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  V.refOf = async (key) => window.__prints(V.urls[key])
  V.ready = true
  return V
})()
