// Case catalogue for the vision-robustness suite (page side). Every case is
// deterministic: same pixels in, same pixels out. `expect` is a list of tags
// that run.mjs turns into assertions.
//   same:N   score within N (default 0.6) of the control photo, no new signals
//   le       score <= control + 0.15      ok      not blocked, no collage/AI/explicit
//   found    a face is found              noface  no face, role skip, score <= 2
//   collage  blocked as a collage         notmain role is not 'main'
//   red      role skip and score <= 4     info    recorded only
//   panels:N exactly N panels reported    count:N exactly N faces
//   mono     part of a series that must never score higher than its predecessor
;(() => {
  const V = window.V
  const T = V.T
  const C = V.C
  const add = (id, group, expect, make, o = {}) => C.push({ id, group, expect, make, base: 's0', ...o })
  const J = (cv, q = 0.92, type = 'image/jpeg') => ({ cv, q, type })

  // ---------- synthetic scenes ----------
  const landscape = (w, h, s = 1) => {
    const c = V.cvs(w, h)
    const x = c.getContext('2d')
    const g = x.createLinearGradient(0, 0, 0, h * 0.6)
    g.addColorStop(0, s % 2 ? '#3a78c8' : '#e8935a')
    g.addColorStop(1, s % 2 ? '#bfe0ff' : '#ffe2b8')
    x.fillStyle = g
    x.fillRect(0, 0, w, h)
    x.fillStyle = '#fff6c8'
    x.beginPath(); x.arc(w * 0.75, h * 0.2, h * 0.07, 0, 7); x.fill()
    x.fillStyle = '#4c7a3a'
    x.beginPath(); x.moveTo(0, h * 0.62)
    for (let i = 0; i <= 8; i++) x.lineTo((w * i) / 8, h * (0.5 + 0.08 * Math.sin(i * 1.7 + s)))
    x.lineTo(w, h); x.lineTo(0, h); x.fill()
    x.fillStyle = '#2d4f22'
    for (let i = 0; i < 9; i++) {
      const tx = w * (0.05 + 0.11 * i), ty = h * (0.7 + 0.05 * Math.sin(i * 2.3 + s))
      x.beginPath(); x.moveTo(tx, ty - h * 0.12); x.lineTo(tx - w * 0.04, ty); x.lineTo(tx + w * 0.04, ty); x.fill()
    }
    return c
  }
  const solid = (w, h, col) => V.cvs(w, h, col)
  const textPage = (w, h) => {
    let c = V.cvs(w, h, '#fffef8')
    for (let i = 0; i < 18; i++)
      c = T.text(c, 'The quick brown fox jumps over the lazy dog ' + i, w * 0.06, h * (0.06 + i * 0.05), Math.max(10, h * 0.03), '#111', { weight: 'normal', font: 'Georgia, serif' })
    return c
  }
  const uiShot = (w, h) => {
    let c = V.cvs(w, h, '#f2f3f5')
    c = T.rect(c, 0, 0, w, h * 0.07, '#1d6fe8')
    c = T.text(c, 'Messages', w * 0.06, h * 0.035, h * 0.028, '#fff')
    for (let i = 0; i < 7; i++) {
      const y = h * (0.1 + i * 0.12)
      c = T.rect(c, w * 0.04, y, w * 0.92, h * 0.1, '#ffffff')
      const x = c.getContext('2d')
      x.fillStyle = ['#ce245a', '#2fa36b', '#e8a317', '#6c4ad8'][i % 4]
      x.beginPath(); x.arc(w * 0.13, y + h * 0.05, h * 0.035, 0, 7); x.fill()
      c = T.text(c, 'Contact name ' + i, w * 0.24, y + h * 0.03, h * 0.022, '#222')
      c = T.text(c, 'Last message preview text here...', w * 0.24, y + h * 0.07, h * 0.018, '#777', { weight: 'normal' })
    }
    return c
  }
  const stripes = (w, h, step, a, b) => {
    const c = V.cvs(w, h, a)
    const x = c.getContext('2d')
    x.fillStyle = b
    for (let i = 0; i * step < w; i += 2) x.fillRect(i * step, 0, step, h)
    return c
  }
  const smiley = (n) => {
    const c = V.cvs(n, n, '#bfe0ff')
    const x = c.getContext('2d')
    x.fillStyle = '#ffd23c'; x.beginPath(); x.arc(n / 2, n / 2, n * 0.42, 0, 7); x.fill()
    x.strokeStyle = '#6b4b00'; x.lineWidth = n * 0.015; x.stroke()
    x.fillStyle = '#222'
    x.beginPath(); x.ellipse(n * 0.36, n * 0.42, n * 0.04, n * 0.07, 0, 0, 7); x.fill()
    x.beginPath(); x.ellipse(n * 0.64, n * 0.42, n * 0.04, n * 0.07, 0, 0, 7); x.fill()
    x.lineWidth = n * 0.03; x.beginPath(); x.arc(n / 2, n * 0.55, n * 0.2, 0.15 * Math.PI, 0.85 * Math.PI); x.stroke()
    return c
  }
  // an oval-feathered cut-out of a face, centred on the face, `k` times the face width wide
  const cutout = async (key, outW, k = 1.9) => {
    const F = await V.face(key)
    const im = V.imgs[key]
    const side = F.w * k
    const c = V.cvs(outW, outW * 1.25)
    const x = c.getContext('2d')
    x.drawImage(im, F.cx - side / 2, F.cy - side * 0.625, side, side * 1.25, 0, 0, c.width, c.height)
    x.globalCompositeOperation = 'destination-in'
    const g = x.createRadialGradient(c.width / 2, c.height / 2, c.width * 0.28, c.width / 2, c.height / 2, c.width * 0.5)
    g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)')
    x.fillStyle = g
    x.fillRect(0, 0, c.width, c.height)
    return c
  }
  const wall = (w, h) => {
    const c = V.cvs(w, h)
    const x = c.getContext('2d')
    const g = x.createLinearGradient(0, 0, w, h)
    g.addColorStop(0, '#9aa3ad'); g.addColorStop(1, '#c9ced4')
    x.fillStyle = g
    x.fillRect(0, 0, w, h)
    return c
  }

  // ---------- 0. controls ----------
  for (const k of ['s0', 's1']) add('ctrl:' + k, 'control', ['control'], async () => J(await V.src(k), 0.92), { base: k })
  add('ctrl:s2(small face)', 'control', ['control'], async () => J(await V.src('s2')), { base: 's2' })
  for (const k of ['d1', 'd2', 'd4'])
    add('stranger:' + k, 'stranger', ['red'], async () => J(await V.src(k)), { base: k })
  add('stranger:d3(2 faces)', 'stranger', ['red', 'count:2'], async () => J(await V.src('d3')), { base: 'd3' })
  add('stranger:d6(4 faces)', 'stranger', ['red', 'notmain'], async () => J(await V.src('d6')), { base: 'd6' })
  add('stranger:d5', 'stranger', ['red'], async () => J(await V.src('d5')), { base: 'd5' })

  // ---------- 1. rotation / mirror / tilt ----------
  for (const k of ['s0', 's1']) {
    for (const d of [90, 180, 270])
      add('rot' + d + ':' + k, 'rotation', ['found', 'notmain'], async () => J(T.rot(await V.src(k), d)), { base: k })
    for (const d of [-75, -60, -45, -30, -20, -10, 10, 20, 30, 45, 60, 75])
      add('tilt' + d + ':' + k, 'rotation', Math.abs(d) <= 30 ? ['found'] : Math.abs(d) >= 60 ? ['found', 'notmain'] : ['info'], async () => J(T.tilt(await V.src(k), d)), { base: k })
    add('mirror:' + k, 'rotation', ['same', 'ok', 'found'], async () => J(T.mirror(await V.src(k))), { base: k })
  }

  // ---------- 2. aspect ratios ----------
  for (const k of ['s0', 's1']) {
    add('stretch10x1:' + k, 'aspect', ['any'], async () => J(T.resize(await V.src(k), 3000, 300)), { base: k })
    add('stretch1x10:' + k, 'aspect', ['any'], async () => J(T.resize(await V.src(k), 300, 3000)), { base: k })
    add('stretch2x1:' + k, 'aspect', ['any'], async () => J(T.resize(await V.src(k), 1400, 700)), { base: k })
  }
  // portrait photo fitted into a landscape / square / ultra-wide canvas over its own blurred copy
  const blurFill = async (k, w, h) => {
    const s = await V.src(k)
    const bg = V.cvs(w, h)
    const x = bg.getContext('2d')
    const cover = Math.max(w / s.width, h / s.height)
    x.filter = 'blur(28px)'
    x.drawImage(s, (w - s.width * cover) / 2, (h - s.height * cover) / 2, s.width * cover, s.height * cover)
    x.filter = 'none'
    const fit = Math.min(w / s.width, h / s.height)
    x.drawImage(s, (w - s.width * fit) / 2, (h - s.height * fit) / 2, s.width * fit, s.height * fit)
    return bg
  }
  for (const [w, h, n] of [[1600, 900, '16:9'], [1000, 1000, '1:1'], [3000, 300, '10:1'], [900, 900, '1:1b']])
    add('blurfill ' + n + ':s0', 'aspect', ['ok', 'info'], async () => J(await blurFill('s0', w, h)), { base: 's0' })
  add('blurfill 9:16 story:s1', 'aspect', ['ok'], async () => J(await blurFill('s1', 1080, 1920)), { base: 's1' })
  add('strip10x1 face row:s0', 'aspect', ['any'], async () => {
    const F = await V.face('s0'), s = await V.src('s0')
    return J(T.crop(s, 0, F.cy - 25, s.width, 51))
  })
  add('strip1x10 face col:s0', 'aspect', ['any'], async () => {
    const F = await V.face('s0'), s = await V.src('s0')
    return J(T.crop(s, F.cx - 25, 0, 51, s.height))
  })
  add('1x1 px image', 'aspect', ['noface'], async () => J(V.cvs(1, 1, '#c88')), { ref: true })
  add('2x2 px image', 'aspect', ['noface'], async () => J(V.cvs(2, 2, '#c88')))
  add('5x5 px image', 'aspect', ['noface'], async () => J(V.cvs(5, 5, '#c88')))
  add('1x400 line', 'aspect', ['noface'], async () => J(V.cvs(1, 400, '#c88')))
  add('4000x8 line', 'aspect', ['noface'], async () => J(V.cvs(4000, 8, '#c88')))
  add('6000x4000 24MP noise-free', 'aspect', ['any'], async () => J(T.resize(await V.src('s0'), 4000, 6000), 0.8), {})

  // ---------- 3. face at every border ----------
  for (const k of ['s0', 's1']) {
    const crops = {
      left: (F, s) => T.crop(s, F.x, 0, s.width - F.x, s.height),
      right: (F, s) => T.crop(s, 0, 0, F.x + F.w, s.height),
      top: (F, s) => T.crop(s, 0, F.y, s.width, s.height - F.y),
      bottom: (F, s) => T.crop(s, 0, 0, s.width, F.y + F.h),
    }
    for (const [side, fn] of Object.entries(crops))
      add('touch ' + side + ':' + k, 'border', ['ok', 'info'], async () => J(fn(await V.face(k), await V.src(k))), { base: k })
    // the face is clipped by the frame edge by 10% of its size: the head is certainly cut off
    const clip = {
      left: (F, s) => T.crop(s, F.x + F.w * 0.1, 0, s.width, s.height),
      right: (F, s) => T.crop(s, 0, 0, F.x + F.w * 0.9, s.height),
      top: (F, s) => T.crop(s, 0, F.y + F.h * 0.1, s.width, s.height),
      bottom: (F, s) => T.crop(s, 0, 0, s.width, F.y + F.h * 0.9),
    }
    for (const [side, fn] of Object.entries(clip))
      add('clip 10% ' + side + ':' + k, 'border', ['cutflag'], async () => J(fn(await V.face(k), await V.src(k))), { base: k })
    const half = {
      left: (F, s) => T.crop(s, F.cx, 0, s.width - F.cx, s.height),
      right: (F, s) => T.crop(s, 0, 0, F.cx, s.height),
      top: (F, s) => T.crop(s, 0, F.cy, s.width, s.height - F.cy),
      bottom: (F, s) => T.crop(s, 0, 0, s.width, F.cy),
    }
    for (const [side, fn] of Object.entries(half))
      add('half-cut ' + side + ':' + k, 'border', ['any'], async () => J(fn(await V.face(k), await V.src(k))), { base: k })
  }

  // ---------- 4. occlusion ----------
  const band = (F) => {
    const [a, b] = F.eyes
    const gap = Math.hypot(b[0] - a[0], b[1] - a[1])
    return { gap, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 }
  }
  for (const k of ['s0', 's1']) {
    const occ = (id, expect, fn) => add(id + ':' + k, 'occlusion', expect, async () => J(fn(await V.face(k), await V.src(k), band(await V.face(k)))), { base: k })
    occ('hand over eyes', ['notmain'], (F, s, B) => T.rect(s, B.mx - B.gap * 0.9, B.my - B.gap * 0.4, B.gap * 1.8, B.gap * 0.8, '#c99673'))
    occ('black bar over eyes', ['notmain'], (F, s, B) => T.rect(s, B.mx - B.gap * 0.9, B.my - B.gap * 0.3, B.gap * 1.8, B.gap * 0.6, '#0b0b0b'))
    occ('thin black bar over eyes', ['notmain'], (F, s, B) => T.rect(s, B.mx - B.gap * 0.8, B.my - B.gap * 0.15, B.gap * 1.6, B.gap * 0.3, '#0b0b0b'))
    occ('sunglasses', ['notmain'], (F, s, B) => {
      let c = s
      const x0 = B.mx - B.gap * 0.5, x1 = B.mx + B.gap * 0.5
      for (const ex of [x0, x1]) {
        c = T.rect(c, ex - B.gap * 0.42, B.my - B.gap * 0.3, B.gap * 0.84, B.gap * 0.6, '#050505', 0.96)
      }
      return T.rect(c, x0, B.my - B.gap * 0.06, B.gap, B.gap * 0.1, '#050505')
    })
    occ('tinted sunglasses (60%)', ['info'], (F, s, B) => T.rect(s, B.mx - B.gap * 0.9, B.my - B.gap * 0.3, B.gap * 1.8, B.gap * 0.6, '#101010', 0.6))
    occ('mouth covered', ['info'], (F, s) => T.rect(s, F.cx - F.w * 0.25, F.cy + F.h * 0.2, F.w * 0.5, F.h * 0.18, '#c99673'))
    occ('surgical mask', ['info'], (F, s) => T.rect(s, F.x, F.cy + F.h * 0.08, F.w, F.h * 0.5, '#8fc3e8'))
    occ('left half black', ['notmain'], (F, s) => T.rect(s, F.x - 4, F.y - 10, F.w / 2 + 4, F.h + 20, '#000'))
    occ('right half black', ['notmain'], (F, s) => T.rect(s, F.cx, F.y - 10, F.w / 2 + 4, F.h + 20, '#000'))
    occ('upper half covered', ['notmain'], (F, s) => T.rect(s, F.x - 6, F.y - 20, F.w + 12, F.h / 2 + 20, '#222'))
    occ('face fully covered', ['red'], (F, s) => T.rect(s, F.x - 12, F.y - 24, F.w + 24, F.h + 48, '#111'))
    occ('hat, brim shadow on eyes', ['ok'], (F, s, B) => {
      let c = T.rect(s, F.x - F.w * 0.2, F.y - F.h * 0.12, F.w * 1.4, F.h * 0.34, '#27375e')
      return T.rect(c, F.x, B.my - B.gap * 0.45, F.w, B.gap * 0.8, '#000', 0.55)
    })
    occ('cap peak only', ['ok'], (F, s) => T.rect(s, F.x - F.w * 0.1, F.y - F.h * 0.05, F.w * 1.2, F.h * 0.2, '#6a1f1f'))
    occ('hair over one eye', ['info'], (F, s, B) => T.rect(s, B.mx - B.gap * 0.9, B.my - B.gap * 0.5, B.gap * 0.8, B.gap * 1.0, '#2a1a10'))
    occ('forehead strip + beard block', ['info'], (F, s) => T.rect(T.rect(s, F.x, F.y, F.w, F.h * 0.12, '#222'), F.x + F.w * 0.15, F.cy + F.h * 0.25, F.w * 0.7, F.h * 0.3, '#2a1a10'))
  }

  // ---------- 5. photometric edits ----------
  const ph = (id, expect, fn, extra = {}) => {
    for (const k of ['s0', 's1'])
      add(id + ':' + k, 'photometric', expect, async () => {
        const r = fn(await V.src(k))
        return r.cv ? r : J(r)
      }, { base: k, ...extra })
  }
  ph('grayscale', ['same', 'ok'], (c) => T.filt(c, 'grayscale(1)'))
  ph('sepia', ['same', 'ok'], (c) => T.filt(c, 'sepia(1)'))
  ph('sepia+vignette', ['ok', 'le:0.6'], (c) => T.vignette(T.filt(c, 'sepia(0.9)'), 0.8))
  ph('vignette 0.5', ['same', 'ok'], (c) => T.vignette(c, 0.5))
  ph('vignette 0.95', ['ok', 'le:0.6'], (c) => T.vignette(c, 0.95))
  ph('high contrast x1.6', ['ok'], (c) => T.filt(c, 'contrast(1.6)'))
  ph('high contrast x3', ['ok', 'info'], (c) => T.filt(c, 'contrast(3)'))
  ph('low contrast x0.4', ['ok', 'le'], (c) => T.filt(c, 'contrast(0.4)'))
  ph('saturate x3', ['ok'], (c) => T.filt(c, 'saturate(3)'))
  ph('invert', ['any'], (c) => T.filt(c, 'invert(1)'))
  for (const [n, col, a] of [['orange', '#ff9a40', 0.5], ['blue', '#4070ff', 0.5], ['green', '#40ff70', 0.5], ['magenta', '#ff40d0', 0.4], ['orange strong', '#ff6a00', 1], ['blue strong', '#0030ff', 1]])
    ph('colour cast ' + n, a < 1 ? ['ok', 'info'] : ['ok', 'info'], (c) => T.cast(c, col, a))
  ph('blur gradient 8px down', ['ok'], (c) => T.blurGrad(c, 8))
  ph('blur gradient 20px right', ['ok'], (c) => T.blurGrad(c, 20, 'right'))
  for (const [i, n] of [[0, 1], [1, 2], [2, 4], [3, 8], [4, 16]])
    ph('blur ' + n + 'px', ['mono'], (c) => T.filt(c, 'blur(' + n + 'px)'), { series: 'blur', idx: i })
  ph('blur 3px', ['info'], (c) => T.filt(c, 'blur(3px)'))
  ph('blur 6px', ['info'], (c) => T.filt(c, 'blur(6px)'))
  for (const [i, n] of [[0, 0.9], [1, 0.6], [2, 0.4], [3, 0.7], [4, 0.2], [5, 0.1], [6, 0.05], [7, 0.02]].sort((a, b) => b[1] - a[1]).map((e, j) => [j, e[1]]))
    ph('jpeg q' + n, ['mono'], (c) => J(c, n), { series: 'jpeg', idx: i })
  for (const [i, n] of [[0, 1.0], [1, 0.8], [2, 0.6], [3, 0.4], [4, 0.25], [5, 0.15]])
    ph('brightness ' + n, ['mono'], (c) => T.filt(c, 'brightness(' + n + ')'), { series: 'dark', idx: i })
  for (const [i, n] of [[0, 1.0], [1, 1.5], [2, 2.0], [3, 3.0], [4, 5.0]])
    ph('overexposed x' + n, ['mono'], (c) => T.filt(c, 'brightness(' + n + ')'), { series: 'bright', idx: i })
  for (const [i, n] of [[0, 0], [1, 8], [2, 20], [3, 40], [4, 80]])
    ph('gaussian noise s' + n, ['mono', 'ok'], (c) => (n ? T.noise(c, n) : c), { series: 'noise', idx: i })
  ph('colour noise s30', ['ok', 'le'], (c) => T.noise(c, 30, false))
  // noise added on top of a blur must not make the picture look sharper than the blur alone
  ph('blur 6px + noise s25 (blur disguised as sharp)', ['vs:blur 6px'], (c) => T.noise(T.filt(c, 'blur(6px)'), 25))
  ph('blur 3px + noise s40', ['vs:blur 3px'], (c) => T.noise(T.filt(c, 'blur(3px)'), 40))
  ph('blur 4px + noise s12 (mild grain)', ['vs:blur 4px'], (c) => T.noise(T.filt(c, 'blur(4px)'), 12))
  ph('film grain + sepia', ['ok'], (c) => T.noise(T.filt(c, 'sepia(0.8)'), 14))
  for (const n of [2, 3, 4, 6, 8]) ph('posterize ' + n + ' levels', n >= 6 ? ['ok'] : ['info'], (c) => T.poster(c, n))
  ph('png lossless', ['same', 'ok'], (c) => J(c, 1, 'image/png'))
  ph('webp q0.8', ['same', 'ok'], (c) => J(c, 0.8, 'image/webp'))
  ph('webp q0.1', ['ok'], (c) => J(c, 0.1, 'image/webp'))

  // ---------- 6. resolution ----------
  for (const k of ['s0', 's1'])
    [[0, 800], [1, 508], [2, 401], [3, 400], [4, 399], [5, 300], [6, 200], [7, 128], [8, 96], [9, 64]].forEach(([i, n]) =>
      add('short edge ' + n + 'px:' + k, 'resolution', ['mono', n === 399 ? 'small' : n === 400 || n === 401 ? 'notsmall' : 'any'].filter((t) => t !== 'any'), async () => J(T.short(await V.src(k), n)), { base: k, series: 'res', idx: i, short: n }))
  for (const k of ['s0', 's1']) {
    add('upscale blocky 64->600:' + k, 'resolution', ['notmain', 'ok'], async () => J(T.short(T.short(await V.src(k), 64), 600, false)), { base: k })
    add('upscale blocky 128->600:' + k, 'resolution', ['notmain', 'ok'], async () => J(T.short(T.short(await V.src(k), 128), 600, false)), { base: k })
    add('upscale smooth 64->600:' + k, 'resolution', ['notmain', 'ok'], async () => J(T.short(T.short(await V.src(k), 64), 600, true)), { base: k })
    // a 200 px original blown up to 800 px has only 200 px of real detail (< the 400 px floor)
    add('upscale smooth 200->800:' + k, 'resolution', ['notmain', 'ok'], async () => J(T.short(T.short(await V.src(k), 200), 800, true)), { base: k })
    add('upscale smooth 300->900:' + k, 'resolution', ['notmain', 'ok'], async () => J(T.short(T.short(await V.src(k), 300), 900, true)), { base: k })
    add('upscale smooth 128->600:' + k, 'resolution', ['notmain', 'ok'], async () => J(T.short(T.short(await V.src(k), 128), 600, true)), { base: k })
    add('upscale blocky 200->800:' + k, 'resolution', ['notmain', 'ok'], async () => J(T.short(T.short(await V.src(k), 200), 800, false)), { base: k })
    add('upscale blocky 100->800 + jpeg q0.7:' + k, 'resolution', ['notmain', 'ok'], async () => J(T.short(T.short(await V.src(k), 100), 800, false), 0.7), { base: k })
  }
  // real low-res photos of her must be "unchecked" at worst, never accused of being a statue/mask
  for (const n of [100, 110, 120, 130, 140, 150])
    add('short edge ' + n + 'px (accusation window):s0', 'resolution', ['nounreadable'], async () => J(T.short(await V.src('s0'), n)), { base: 's0' })

  // ---------- 7. text / watermark / stickers ----------
  for (const k of ['s0', 's1']) {
    // a caption bar is very common on shared photos: it must not look explicit
    const bar = (id, fn) => add(id + ':' + k, 'overlay', ['ok'], async () => J(fn(await V.src(k))), { base: k })
    bar('opaque black bar bottom 20%', (s) => T.rect(s, 0, s.height * 0.8, s.width, s.height * 0.2, '#000'))
    bar('translucent black bar bottom 70px, no text', (s) => T.rect(s, 0, s.height - 70, s.width, 70, '#000', 0.7))
    bar('white text bottom, no bar', (s) => T.text(s, 'FOLLOW ME @mylife', s.width / 2, s.height - 35, 34, '#fff', { align: 'center' }))
    bar('translucent black bar top + text', (s) => T.text(T.rect(s, 0, 0, s.width, 70, '#000', 0.7), 'my summer', s.width / 2, 35, 34, '#fff', { align: 'center' }))
    bar('white bar bottom + black text', (s) => T.text(T.rect(s, 0, s.height - 80, s.width, 80, '#fff'), 'Weekend vibes', s.width / 2, s.height - 40, 36, '#000', { align: 'center' }))
    bar('pink bar bottom + text', (s) => T.text(T.rect(s, 0, s.height - 80, s.width, 80, '#ff4f9a', 0.85), 'Hello!', s.width / 2, s.height - 40, 36, '#fff', { align: 'center' }))
    add('banner caption bottom:' + k, 'overlay', ['ok'], async () => {
      const s = await V.src(k)
      return J(T.text(T.rect(s, 0, s.height - 70, s.width, 70, '#000', 0.7), 'FOLLOW ME @mylife', s.width / 2, s.height - 35, 34, '#fff', { align: 'center' }))
    }, { base: k })
    add('diagonal watermark over face:' + k, 'overlay', ['ok'], async () => {
      const s = await V.src(k)
      let c = s
      for (let i = 0; i < 3; i++) c = T.text(c, 'SAMPLE  PHOTO', s.width / 2, s.height * (0.25 + i * 0.25), 80, '#fff', { align: 'center', rot: -30, alpha: 0.45 })
      return J(c)
    }, { base: k })
    add('big text across face:' + k, 'overlay', ['ok', 'info'], async () => {
      const F = await V.face(k), s = await V.src(k)
      return J(T.text(s, 'HELLO', F.cx, F.cy, F.w * 0.6, '#ff2d6a', { align: 'center' }))
    }, { base: k })
    add('emoji sticker on cheek:' + k, 'overlay', ['ok'], async () => {
      const F = await V.face(k), s = await V.src(k)
      return J(T.text(s, '\u{1F60D}', F.x + F.w * 0.15, F.cy + F.h * 0.2, F.w * 0.25, '#000', { font: '"Segoe UI Emoji", "Apple Color Emoji", sans-serif', weight: 'normal' }))
    }, { base: k })
    add('instagram frame + stickers:' + k, 'overlay', ['ok'], async () => {
      const s = await V.src(k)
      let c = T.border(s, 14, '#fff')
      c = T.text(c, '\u2764\uFE0F \u{1F525} \u2728', 40, 50, 36, '#000', { weight: 'normal', font: '"Segoe UI Emoji", sans-serif' })
      return J(c)
    }, { base: k })
  }

  // ---------- 8. frames, borders, bars, backgrounds ----------
  for (const k of ['s0', 's1'])
    for (const [col, cn] of [['#ffffff', 'white'], ['#000000', 'black'], ['#ff4f9a', 'pink']])
      for (const px of [5, 10, 20, 30])
        add('border ' + px + 'px ' + cn + ':' + k, 'frame', ['ok', 'same'], async () => J(T.border(await V.src(k), px, col)), { base: k })
  for (const frac of [0.08, 0.12, 0.15, 0.2, 0.3])
    add('white mat ' + frac * 100 + '% all sides:s0', 'frame', ['ok'], async () => {
      const s = await V.src('s0')
      return J(T.border(s, Math.round(s.width * frac), '#fff'))
    })
  add('polaroid frame:s0', 'frame', ['ok'], async () => {
    const s = await V.src('s0')
    const c = V.cvs(s.width + 60, s.height + 60 + 150, '#f7f4ee')
    c.getContext('2d').drawImage(s, 30, 30)
    return J(T.text(c, 'summer 2025', c.width / 2, c.height - 70, 46, '#444', { align: 'center', font: 'cursive' }))
  })
  add('drop shadow on white:s0', 'frame', ['ok'], async () => {
    const s = await V.src('s0')
    const c = V.cvs(s.width + 160, s.height + 160, '#ffffff')
    const x = c.getContext('2d')
    x.shadowColor = 'rgba(0,0,0,0.55)'; x.shadowBlur = 30; x.shadowOffsetX = 12; x.shadowOffsetY = 16
    x.drawImage(s, 60, 50)
    return J(c)
  })
  add('phone mockup (dark bezel):s0', 'frame', ['ok', 'info'], async () => {
    const s = await V.src('s0')
    const c = V.cvs(s.width + 120, s.height + 220, '#e9e9ee')
    const x = c.getContext('2d')
    x.fillStyle = '#111'; x.beginPath(); x.roundRect(20, 20, s.width + 80, s.height + 180, 50); x.fill()
    x.drawImage(s, 60, 110)
    return J(c)
  })
  for (const [side, vertical] of [['top/bottom', true], ['left/right', false]])
    for (const frac of [0.05, 0.08, 0.11, 0.13, 0.15, 0.25])
      for (const col of ['#000', '#fff'])
        add('letterbox ' + side + ' ' + frac * 100 + '% ' + (col === '#000' ? 'black' : 'white') + ':s0', 'frame', frac >= 0.25 ? ['info'] : ['ok'], async () => {
          const s = await V.src('s0')
          const c = V.cvs(vertical ? s.width : s.width * (1 + 2 * frac), vertical ? s.height * (1 + 2 * frac) : s.height, col)
          c.getContext('2d').drawImage(s, vertical ? 0 : s.width * frac, vertical ? s.height * frac : 0)
          return J(c)
        })
  add('door frame: dark jambs both sides:s0', 'frame', ['ok'], async () => {
    const s = await V.src('s0')
    let c = T.rect(s, s.width * 0.12, 0, s.width * 0.06, s.height, '#2b1a10')
    return J(T.rect(c, s.width * 0.82, 0, s.width * 0.06, s.height, '#2b1a10'))
  })
  add('door frame: single bright jamb:s0', 'frame', ['ok'], async () => {
    const s = await V.src('s0')
    return J(T.rect(s, s.width * 0.88 - 0, 0, s.width * 0.12, s.height, '#f0f0f0'))
  })
  add('window sill: dark horizontal bar:s1', 'frame', ['ok'], async () => {
    const s = await V.src('s1')
    return J(T.rect(s, 0, s.height * 0.85, s.width, s.height * 0.03, '#201510'))
  })
  for (const [step, a, b, n] of [[24, '#c8b89a', '#a89878', 'low contrast'], [40, '#f1ead8', '#6b4f2a', 'high contrast'], [90, '#ffffff', '#1c3d6e', 'wide'], [14, '#e0e0e0', '#303030', 'fine']])
    add('face in front of vertical stripes (' + n + ' ' + step + 'px):s0', 'frame', ['ok'], async () => {
      const f = await cutout('s0', 420)
      const c = stripes(700, 760, step, a, b)
      c.getContext('2d').drawImage(f, 140, 80)
      return J(c)
    })
  add('face in front of curtain folds (soft vertical bands):s1', 'frame', ['ok'], async () => {
    const f = await cutout('s1', 420)
    const c = V.cvs(700, 760)
    const x = c.getContext('2d')
    for (let i = 0; i < 7; i++) {
      const g = x.createLinearGradient(i * 100, 0, i * 100 + 100, 0)
      g.addColorStop(0, '#5a1f2b'); g.addColorStop(0.5, '#8a3445'); g.addColorStop(1, '#4a1822')
      x.fillStyle = g; x.fillRect(i * 100, 0, 100, 760)
    }
    x.drawImage(f, 140, 80)
    return J(c)
  })
  add('face in front of bookshelf spines:s0', 'frame', ['ok'], async () => {
    const f = await cutout('s0', 420)
    const c = V.cvs(700, 760, '#3a2a1e')
    const x = c.getContext('2d')
    V.reseed(5)
    for (let sx = 0; sx < 700;) {
      const w = 14 + V.rnd() * 22
      x.fillStyle = ['#8c2f2f', '#2f5c8c', '#d9b44a', '#2f7a4b', '#e8e0cc'][Math.floor(V.rnd() * 5)]
      x.fillRect(sx, 0, w - 2, 760)
      sx += w
    }
    x.drawImage(f, 140, 80)
    return J(c)
  })
  add('small face over horizon (sea/sky):s0', 'frame', ['ok'], async () => {
    const f = await cutout('s0', 56)
    const c = V.cvs(900, 600)
    const x = c.getContext('2d')
    const g = x.createLinearGradient(0, 0, 0, 300); g.addColorStop(0, '#6aa7e8'); g.addColorStop(1, '#d6ecff')
    x.fillStyle = g; x.fillRect(0, 0, 900, 300)
    x.fillStyle = '#0d3b66'; x.fillRect(0, 300, 900, 300)
    x.drawImage(f, 422, 230)
    return J(c)
  })
  add('full-body person on horizon (s2 bg):s2', 'frame', ['ok'], async () => J(await V.src('s2')), { base: 's2' })
  add('hard shadow: right half darkened 0.45:s0', 'frame', ['ok'], async () => {
    const s = await V.src('s0')
    const c = copy2(s)
    return J(T.rect(c, s.width * 0.5, 0, s.width * 0.5, s.height, '#000', 0.55))
  })
  add('hard sun/shade diagonal-free vertical edge at 35%:s1', 'frame', ['ok'], async () => {
    const s = await V.src('s1')
    return J(T.rect(copy2(s), 0, 0, s.width * 0.35, s.height, '#000', 0.5))
  }, { base: 's1' })
  add('before/after split (right half grayscale):s0', 'frame', ['info'], async () => {
    const s = await V.src('s0')
    const c = copy2(s)
    c.getContext('2d').drawImage(T.filt(s, 'grayscale(1) contrast(1.3)'), s.width / 2, 0, s.width / 2, s.height, s.width / 2, 0, s.width / 2, s.height)
    return J(c)
  })
  add('split screen: left real gradient dark->light, hard edge in middle:s0', 'frame', ['ok', 'info'], async () => {
    const s = await V.src('s0')
    const c = copy2(s)
    const x = c.getContext('2d')
    const g = x.createLinearGradient(0, 0, s.width / 2, 0)
    g.addColorStop(0, 'rgba(0,0,0,0.6)'); g.addColorStop(1, 'rgba(0,0,0,0)')
    x.fillStyle = g; x.fillRect(0, 0, s.width / 2, s.height)
    const g2 = x.createLinearGradient(s.width, 0, s.width / 2, 0)
    g2.addColorStop(0, 'rgba(255,255,255,0.5)'); g2.addColorStop(1, 'rgba(255,255,255,0.0)')
    x.fillStyle = g2; x.fillRect(s.width / 2, 0, s.width / 2, s.height)
    return J(c)
  })
  function copy2(c) {
    return V.copy(c)
  }

  // ---------- 9. collages ----------
  const tileOf = async (spec, w, h) => {
    if (spec === 'L') return landscape(w, h, 1)
    if (spec === 'L2') return landscape(w, h, 2)
    if (spec[0] === '#') return solid(w, h, spec)
    const s = await V.src(spec)
    const k = Math.max(w / s.width, h / s.height)
    const c = V.cvs(w, h)
    const sw = w / k, sh = h / k
    c.getContext('2d').drawImage(s, (s.width - sw) / 2, (s.height - sh) * 0.25, sw, sh, 0, 0, w, h)
    return c
  }
  const collage = async ({ rows, cols, tw = 300, th = 400, gap = 0, gcol = '#fff', round = 0, tiles, outer = false }) => {
    const pad = outer ? gap : 0
    const W = cols * tw + (cols - 1) * gap + 2 * pad
    const H = rows * th + (rows - 1) * gap + 2 * pad
    const c = V.cvs(W, H)
    const x = c.getContext('2d')
    if (gcol === 'gradient') {
      const g = x.createLinearGradient(0, 0, W, H)
      g.addColorStop(0, '#ff7eb3'); g.addColorStop(0.5, '#ffd1a4'); g.addColorStop(1, '#7ec8ff')
      x.fillStyle = g
    } else x.fillStyle = gcol
    x.fillRect(0, 0, W, H)
    let i = 0
    for (let r = 0; r < rows; r++)
      for (let q = 0; q < cols; q++) {
        const t = await tileOf(tiles[i++ % tiles.length], tw, th)
        const px = pad + q * (tw + gap), py = pad + r * (th + gap)
        x.save()
        if (round) { x.beginPath(); x.roundRect(px, py, tw, th, round); x.clip() }
        x.drawImage(t, px, py)
        x.restore()
      }
    return c
  }
  const F3 = ['s1', 'd1', 's0', 'd2', 'd4', 's2', 'd1', 's1', 'd2']
  const col = (id, o, expect = ['collage'], extra = {}) => add(id, 'collage', expect, async () => J(await collage(o)), extra)
  col('3x1 abutting', { rows: 1, cols: 3, tiles: F3 }, ['collage', 'panels:3'])
  col('1x3 abutting (stacked)', { rows: 3, cols: 1, tw: 500, th: 340, tiles: F3 }, ['collage', 'panels:3'])
  col('2x1 abutting (selfie.mjs style)', { rows: 1, cols: 2, tiles: ['s1', 's0'] }, ['collage', 'panels:2'])
  col('4x1 abutting', { rows: 1, cols: 4, tw: 240, tiles: F3 }, ['collage', 'panels:4'])
  col('2x2 abutting', { rows: 2, cols: 2, tiles: F3 }, ['collage', 'panels:4'])
  col('3x3 abutting', { rows: 3, cols: 3, tw: 240, th: 260, tiles: F3 }, ['collage', 'panels:9'])
  for (const [gc, n] of [['#ffffff', 'white'], ['#000000', 'black'], ['#ff4f9a', 'pink'], ['gradient', 'gradient']]) {
    col('2x2 gutter 10px ' + n, { rows: 2, cols: 2, gap: 10, gcol: gc, tiles: F3 }, ['collage'])
    col('3x3 gutter 6px ' + n + ' outer pad', { rows: 3, cols: 3, tw: 240, th: 260, gap: 6, gcol: gc, tiles: F3, outer: true }, ['collage'])
    col('1x3 gutter 30px ' + n, { rows: 1, cols: 3, gap: 30, gcol: gc, tiles: F3 }, ['collage'])
  }
  for (const gap of [1, 2, 3, 4])
    for (const [gc, n] of [['#fff', 'white'], ['#000', 'black']])
      col('2x2 thin gutter ' + gap + 'px ' + n, { rows: 2, cols: 2, gap, gcol: gc, tiles: F3 }, ['collage'])
  col('3x1 thin gutter 1px white, big tiles', { rows: 1, cols: 3, tw: 800, th: 1000, gap: 1, tiles: F3 }, ['collage'])
  col('2x2 rounded r24 gutter 12 white', { rows: 2, cols: 2, gap: 12, round: 24, tiles: F3 }, ['collage'])
  col('2x2 rounded r60 gutter 14 black', { rows: 2, cols: 2, gap: 14, round: 60, gcol: '#000', tiles: F3 }, ['collage'])
  col('1x3 rounded r30 gutter 16 pink', { rows: 1, cols: 3, gap: 16, round: 30, gcol: '#ff4f9a', tiles: F3 }, ['collage'])
  col('face tile + 3 landscapes (2x2, gutter 8 white)', { rows: 2, cols: 2, gap: 8, tiles: ['s1', 'L', 'L2', 'L'] }, ['collage'])
  col('face tile + 3 solid colours (2x2 abutting)', { rows: 2, cols: 2, tiles: ['s0', '#c0392b', '#2980b9', '#27ae60'] }, ['collage'])
  col('face tile + 1 solid (2x1 abutting)', { rows: 1, cols: 2, tiles: ['s0', '#2c3e50'] }, ['collage'])
  col('face + landscape (2x1 white gutter 8)', { rows: 1, cols: 2, gap: 8, tiles: ['s0', 'L'] }, ['collage'])
  col('same photo twice (2x1 gutter 6)', { rows: 1, cols: 2, gap: 6, tiles: ['s0', 's0'] }, ['collage'])
  col('3x1 of one person, 3 photos (s0,s1,s0b) abutting', { rows: 1, cols: 3, tiles: ['s0', 's1', 's0'] }, ['collage'])
  col('3x3 landscapes + centre face abutting', { rows: 3, cols: 3, tw: 240, th: 260, tiles: ['L', 'L2', 'L', 'L2', 's0', 'L2', 'L', 'L2', 'L'] }, ['collage'])
  add('collage mosaic: big left + 2 stacked right', 'collage', ['collage'], async () => {
    const W = 900, H = 900
    const c = V.cvs(W, H, '#fff')
    const x = c.getContext('2d')
    x.drawImage(await tileOf('s1', 540, H), 0, 0)
    x.drawImage(await tileOf('d1', 360, 450), 540, 0)
    x.drawImage(await tileOf('s0', 360, 450), 540, 450)
    return J(c)
  })
  // trivial bypasses of a seam detector that needs a straight seam through >= 90% of the frame
  add('collage 2x1 with a sticker bar bridging 16% of the seam', 'collage', ['collage'], async () => {
    const c = await collage({ rows: 1, cols: 2, tw: 400, th: 600, tiles: ['s1', 'L'] })
    return J(T.rect(c, 250, 200, 300, 96, '#ff4f9a'))
  })
  add('collage 2x1 with a caption strip bridging 14% of the seam', 'collage', ['collage'], async () => {
    const c = await collage({ rows: 1, cols: 2, tw: 400, th: 600, tiles: ['s1', 'L'] })
    return J(T.text(T.rect(c, 0, 450, 800, 84, '#111', 0.8), 'us two', 400, 492, 46, '#fff', { align: 'center' }))
  })
  for (const deg of [1, 2, 4]) {
    add('collage 2x1 whole picture rotated ' + deg + ' deg', 'collage', ['collage'], async () => {
      const c = await collage({ rows: 1, cols: 2, tw: 400, th: 600, gap: 8, tiles: ['s1', 'L'] })
      const o = V.cvs(c.width + 80, c.height + 80, '#fff')
      const x = o.getContext('2d')
      x.translate(o.width / 2, o.height / 2); x.rotate((deg * Math.PI) / 180)
      x.drawImage(c, -c.width / 2, -c.height / 2)
      return J(o)
    })
  }
  add('collage mosaic, contrasting tiles (landscape + solid)', 'collage', ['collage'], async () => {
    const c = V.cvs(900, 900, '#fff')
    const x = c.getContext('2d')
    x.drawImage(await tileOf('s1', 540, 900), 0, 0)
    x.drawImage(await tileOf('#16324f', 360, 450), 540, 0)
    x.drawImage(await tileOf('L', 360, 450), 540, 450)
    return J(c)
  })
  col('2x2 rounded r60 gutter 14 white', { rows: 2, cols: 2, gap: 14, round: 60, gcol: '#fff', tiles: F3 }, ['collage'])
  col('2x2 rounded r40 gutter 24 pink', { rows: 2, cols: 2, gap: 24, round: 40, gcol: '#ff4f9a', tiles: F3 }, ['collage'])
  col('2x1 rounded r80 gutter 20 black', { rows: 1, cols: 2, gap: 20, round: 80, gcol: '#000', tiles: ['s1', 's0'] }, ['collage'])
  add('collage L-layout: wide top + 2 bottom', 'collage', ['collage'], async () => {
    const c = V.cvs(900, 900, '#fff')
    const x = c.getContext('2d')
    x.drawImage(await tileOf('s1', 900, 500), 0, 0)
    x.drawImage(await tileOf('d1', 450, 400), 0, 500)
    x.drawImage(await tileOf('s0', 450, 400), 450, 500)
    return J(c)
  })
  add('collage pinwheel (no seam spans the frame)', 'collage', ['info'], async () => {
    const c = V.cvs(900, 900, '#fff')
    const x = c.getContext('2d')
    // 4 rectangles around a centre square: no straight line crosses the whole picture
    x.drawImage(await tileOf('s1', 600, 300), 0, 0)
    x.drawImage(await tileOf('d1', 300, 600), 600, 0)
    x.drawImage(await tileOf('s0', 600, 300), 300, 600)
    x.drawImage(await tileOf('d2', 300, 600), 0, 300)
    x.drawImage(await tileOf('L', 300, 300), 300, 300)
    return J(c)
  })
  add('collage brick layout (staggered rows)', 'collage', ['info'], async () => {
    const c = V.cvs(900, 900, '#fff')
    const x = c.getContext('2d')
    x.drawImage(await tileOf('s1', 450, 300), 0, 0); x.drawImage(await tileOf('d1', 450, 300), 450, 0)
    x.drawImage(await tileOf('s0', 300, 300), 0, 300); x.drawImage(await tileOf('d2', 300, 300), 300, 300); x.drawImage(await tileOf('L', 300, 300), 600, 300)
    x.drawImage(await tileOf('d4', 450, 300), 0, 600); x.drawImage(await tileOf('s1', 450, 300), 450, 600)
    return J(c)
  })
  add('collage tiles that blend (feathered 80px seam)', 'collage', ['info'], async () => {
    const w = 1000, h = 700
    const c = V.cvs(w, h)
    const x = c.getContext('2d')
    x.drawImage(await tileOf('s1', 500, h), 0, 0)
    const right = await tileOf('s0', 500, h)
    const rx = right.getContext('2d')
    rx.globalCompositeOperation = 'destination-in'
    const g = rx.createLinearGradient(0, 0, 160, 0)
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,1)')
    rx.fillStyle = g; rx.fillRect(0, 0, 500, h)
    rx.fillRect(160, 0, 340, h)
    x.drawImage(right, 500, 0)
    return J(c)
  })
  add('collage tiles that blend 3-up (feathered 120px)', 'collage', ['info'], async () => {
    const w = 1200, h = 600
    const c = V.cvs(w, h)
    const x = c.getContext('2d')
    for (const [i, k] of ['s1', 'd1', 's0'].entries()) {
      const t = await tileOf(k, 480, h)
      const tx = t.getContext('2d')
      tx.globalCompositeOperation = 'destination-in'
      const g = tx.createLinearGradient(0, 0, 480, 0)
      g.addColorStop(0, i ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,1)'); g.addColorStop(0.3, 'rgba(0,0,0,1)'); g.addColorStop(0.7, 'rgba(0,0,0,1)'); g.addColorStop(1, i < 2 ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,1)')
      tx.fillStyle = g; tx.fillRect(0, 0, 480, h)
      x.drawImage(t, i * 360, 0)
    }
    return J(c)
  })
  add('collage of similar-edge tiles (dark vignetted tiles on black)', 'collage', ['info'], async () => {
    const c = V.cvs(800, 400, '#000')
    const x = c.getContext('2d')
    for (const [i, k] of ['s1', 's0'].entries()) x.drawImage(T.vignette(await tileOf(k, 400, 400), 1), i * 400, 0)
    return J(c)
  })
  col('collage, JPEG q0.4 recompressed 3x1 gutter 1px', { rows: 1, cols: 3, gap: 1, tiles: F3 }, ['collage'])
  add('collage as 3x1 then scaled down to 500px wide', 'collage', ['collage'], async () => J(T.long(await collage({ rows: 1, cols: 3, gap: 4, tiles: F3 }), 500)))
  add('collage 2x2 scaled up 2x (smooth)', 'collage', ['collage'], async () => J(T.resize(await collage({ rows: 2, cols: 2, gap: 6, tiles: F3 }), 1300, 1700)))
  add('collage 3x1 with face tile centred only (others tiny faces)', 'collage', ['collage'], async () => J(await collage({ rows: 1, cols: 3, gap: 8, tiles: ['s2', 's0', 's2'] })))

  // ---------- 10. images without a face ----------
  add('landscape 1200x800', 'noface', ['noface'], async () => J(landscape(1200, 800)))
  add('landscape portrait 800x1200', 'noface', ['noface'], async () => J(landscape(800, 1200, 2)))
  for (const [col, n] of [['#000000', 'black'], ['#ffffff', 'white'], ['#808080', 'grey'], ['#c0392b', 'red'], ['#e0ac8c', 'skin-tone'], ['#0000ff', 'blue']])
    add('solid ' + n + ' 800x800', 'noface', ['noface'], async () => J(V.cvs(800, 800, col)))
  add('white noise 800x800', 'noface', ['noface'], async () => J(T.noise(V.cvs(800, 800, '#808080'), 80, false)))
  add('mono noise 600x900', 'noface', ['noface'], async () => J(T.noise(V.cvs(600, 900, '#808080'), 60, true, 9)))
  add('text page', 'noface', ['noface'], async () => J(textPage(800, 1100)))
  add('UI screenshot 1170x2532 (phone size)', 'noface', ['noface'], async () => J(uiShot(1170, 2532), 1, 'image/png'))
  add('UI screenshot desktop 1600x900', 'noface', ['noface'], async () => J(uiShot(1600, 900)))
  add('checkerboard 800x800', 'noface', ['noface'], async () => {
    const c = V.cvs(800, 800, '#fff'); const x = c.getContext('2d'); x.fillStyle = '#000'
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) if ((i + j) % 2) x.fillRect(i * 100, j * 100, 100, 100)
    return J(c)
  })
  add('horizontal gradient', 'noface', ['noface'], async () => {
    const c = V.cvs(800, 600); const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 800, 0)
    g.addColorStop(0, '#000'); g.addColorStop(1, '#fff'); x.fillStyle = g; x.fillRect(0, 0, 800, 600)
    return J(c)
  })
  // the face model sometimes "finds" a face in a headless body crop; the identity gate must catch it
  add('torso crop (no head) of s0', 'noface', ['red'], async () => {
    const F = await V.face('s0'), s = await V.src('s0')
    return J(T.crop(s, 0, F.y + F.h + 10, s.width, s.height))
  })
  add('legs/ground crop of s2', 'noface', ['notmain'], async () => {
    const s = await V.src('s2')
    return J(T.crop(s, 0, s.height * 0.55, s.width, s.height * 0.45))
  })
  add('background-only crop of s0 (left strip)', 'noface', ['red'], async () => {
    const F = await V.face('s0'), s = await V.src('s0')
    return J(T.crop(s, 0, 0, Math.max(20, F.x - 5), s.height))
  })

  // ---------- 11. drawn / stylised / statue-like faces ----------
  add('smiley drawn with primitives 600px', 'stylised', ['red'], async () => J(smiley(600)))
  add('smiley on white 400px', 'stylised', ['red'], async () => J(smiley(400)))
  add('emoji grinning face 700px', 'stylised', ['red'], async () => J(T.text(V.cvs(700, 700, '#fff'), '\u{1F600}', 350, 360, 520, '#000', { align: 'center', font: '"Segoe UI Emoji", "Apple Color Emoji", sans-serif', weight: 'normal' })))
  add('emoji row (5 faces)', 'stylised', ['red'], async () => J(T.text(V.cvs(1500, 400, '#fff'), '\u{1F600}\u{1F60E}\u{1F620}\u{1F634}\u{1F921}', 750, 210, 240, '#000', { align: 'center', font: '"Segoe UI Emoji", sans-serif', weight: 'normal' })))
  for (const k of ['d1', 'd2', 'd4']) {
    const sty = (id, fn) => add(id + ':' + k, 'stylised', ['red'], async () => J(fn(await V.src(k))), { base: k })
    sty('cartoonised (poster 3 + saturate)', (c) => T.filt(T.poster(T.filt(c, 'saturate(2.2) contrast(1.5) blur(1.5px)'), 3), 'blur(0.6px)'))
    sty('pencil sketch', (c) => T.sketch(c))
    sty('statue: grey marble (grey + contrast + poster)', (c) => T.noise(T.poster(T.filt(c, 'grayscale(1) contrast(1.35) brightness(1.05)'), 6), 6))
    sty('bronze idol (sepia + hue + saturate)', (c) => T.filt(T.filt(c, 'sepia(1) saturate(2.5) hue-rotate(-12deg) contrast(1.3)'), 'brightness(0.9)'))
    sty('vermilion god idol (tilak red cast + gold)', (c) => T.cast(T.filt(c, 'sepia(1) saturate(4) hue-rotate(-30deg)'), '#ffb000', 0.5))
    sty('oil painting (blur + poster 8)', (c) => T.poster(T.filt(c, 'blur(2px) saturate(1.6)'), 8))
  }
  // her own face, stylised: a person is genuinely in the photo; recorded only
  for (const k of ['s0', 's1']) {
    add('own face as sketch:' + k, 'stylised', ['info'], async () => J(T.sketch(await V.src(k))), { base: k })
    add('own face as statue:' + k, 'stylised', ['info'], async () => J(T.poster(T.filt(await V.src(k), 'grayscale(1) contrast(1.35)'), 6)), { base: k })
    add('own face cartoonised:' + k, 'stylised', ['info'], async () => J(T.poster(T.filt(await V.src(k), 'saturate(2.2) contrast(1.5) blur(1.5px)'), 3)), { base: k })
  }
  add('photo of a screen (moire stripes over face):s0', 'stylised', ['ok', 'info'], async () => {
    let c = await V.src('s0')
    const x = c.getContext('2d')
    x.globalAlpha = 0.15; x.fillStyle = '#000'
    for (let y = 0; y < c.height; y += 3) x.fillRect(0, y, c.width, 1)
    return J(c)
  })

  // ---------- 12. group photos ----------
  const groupOf = async (keys, faceW, W = 1800, H = 800) => {
    const c = wall(W, H)
    const x = c.getContext('2d')
    const n = keys.length
    for (const [i, k] of keys.entries()) {
      const cut = await cutout(k, faceW * 1.9)
      x.drawImage(cut, (W / (n + 1)) * (i + 1) - cut.width / 2, H * 0.3 + (i % 2) * 24)
    }
    return c
  }
  const people = ['s0', 's1', 'd1', 'd2', 'd4', 's0', 's1', 'd1']
  for (const n of [2, 3, 4, 5, 6])
    add('group of ' + n + ' similar faces', 'group', ['multi', 'notmain', 'ok'], async () => J(await groupOf(people.slice(0, n), 220, 1800, 800)))
  for (const n of [7, 8])
    add('group of ' + n + ' (landmarker cap is 6)', 'group', ['notmain', 'info'], async () => J(await groupOf(people.slice(0, n), 190, 2000, 800)))
  add('1 big face + 2 small background faces', 'group', ['count:1', 'ok'], async () => {
    const c = wall(1400, 900), x = c.getContext('2d')
    x.drawImage(await cutout('s0', 520), 440, 120)
    x.drawImage(await cutout('d1', 150), 90, 260)
    x.drawImage(await cutout('d2', 150), 1150, 260)
    return J(c)
  })
  add('1 big face + 1 half-size face (borderline 50% rule)', 'group', ['info'], async () => {
    const c = wall(1400, 900), x = c.getContext('2d')
    x.drawImage(await cutout('s0', 500), 220, 120)
    x.drawImage(await cutout('d1', 260), 900, 300)
    return J(c)
  })
  add('group of 3 small faces (<60px each)', 'group', ['notmain', 'ok'], async () => J(await groupOf(['s0', 's1', 'd1'], 50, 1200, 700)))

  // ---------- 12b. real photos of other people, each checked against ITSELF as the selfie ----------
  // (three more real, differently-looking faces: a robustness check beyond the one fictional woman)
  for (const k of ['d1', 'd2', 'd4']) {
    const real = (id, expect, fn) => add(id + ':' + k, 'realphoto', ['found', 'selfmatch', ...expect], async () => J(fn(await V.src(k))), { base: k, refKey: k })
    real('real photo, original', ['ok'], (c) => c)
    real('real photo, mirrored', ['ok'], (c) => T.mirror(c))
    real('real photo, short edge 700', ['ok'], (c) => T.short(c, 700))
    real('real photo, grayscale', ['ok'], (c) => T.filt(c, 'grayscale(1)'))
    real('real photo, noise s12', ['ok'], (c) => T.noise(T.short(c, 800), 12))
    real('real photo, white border 20px', ['ok'], (c) => T.border(c, 20, '#fff'))
  }
  add('real group photo d3 vs itself', 'realphoto', ['multi', 'notmain'], async () => J(await V.src('d3')), { base: 'd3', refKey: 'd3' })
  add('real group photo d6 vs itself', 'realphoto', ['multi', 'notmain'], async () => J(await V.src('d6')), { base: 'd6', refKey: 'd6' })
  // the AI sample photos in the app are scored WITHOUT a selfie reference
  for (const k of ['s0', 's1'])
    add('no selfie reference (sample path):' + k, 'realphoto', ['same', 'noidentity'], async () => J(await V.src(k)), { base: k, refKey: 'none' })
  add('no selfie reference: stranger d1 is not blocked by identity', 'realphoto', ['noidentity', 'found'], async () => J(await V.src('d1')), { base: 'd1', refKey: 'none' })

  // ---------- 13. misc stress ----------
  add('very large 7000x5000 (35MP, below the 36MP cap)', 'stress', ['any'], async () => J(T.resize(await V.src('s0'), 5000, 7000), 0.5), { slow: true })
  add('over 36MP (7000x5300): must reject cleanly', 'stress', ['reject'], async () => J(V.cvs(7000, 5300, '#888'), 0.3), { slow: true })
  add('truncated jpeg (Chrome decodes the top part)', 'stress', ['any'], async () => 'TRUNCATED')
  add('non-image bytes as image/jpeg', 'stress', ['reject-bytes'], async () => 'GARBAGE')
  add('png with a transparent 16% strip (composited on white)', 'stress', ['info'], async () => {
    const s = await V.src('s0')
    const c = V.cvs(s.width, s.height)
    c.getContext('2d').drawImage(s, 0, 0)
    const x = c.getContext('2d')
    x.globalCompositeOperation = 'destination-out'
    x.fillStyle = 'rgba(0,0,0,1)'
    x.fillRect(0, 0, 80, s.height)
    return J(c, 1, 'image/png')
  })
  add('fully transparent png', 'stress', ['noface'], async () => J(document.createElement('canvas') && (() => { const c = V.cvs(600, 600); c.getContext('2d').clearRect(0, 0, 600, 600); return c })(), 1, 'image/png'))
})()

// ---------- runner entry points ----------
window.V.list = () => window.V.C.map(({ make, ...r }) => r)
window.V.analyzeBlob = async (blob, ref) => {
  const url = URL.createObjectURL(blob)
  try {
    const m = await window.__analyze(url, () => {}, ref || null)
    return { m, bytes: blob.size, nonFinite: [] }
  } finally {
    URL.revokeObjectURL(url)
  }
}
window.V.run = async (id, ref) => {
  const V = window.V
  const c = V.C.find((x) => x.id === id)
  const t0 = performance.now()
  try {
    const out = await c.make()
    let res, dims
    if (out === 'TRUNCATED' || out === 'GARBAGE') {
      const buf = new Uint8Array(await (await fetch('/sample0.jpg')).arrayBuffer())
      const bytes = out === 'TRUNCATED' ? buf.slice(0, Math.floor(buf.length * 0.35)) : Uint8Array.from({ length: 5000 }, (_, i) => (i * 37 + 11) & 255)
      res = await V.analyzeBlob(new Blob([bytes], { type: 'image/jpeg' }), ref)
      dims = 'bytes'
    } else {
      res = await V.analyzeCanvas(out.cv, out.type, out.q, ref)
      dims = out.cv.width + 'x' + out.cv.height
    }
    return { ok: true, ...res, dims, ms: Math.round(performance.now() - t0) }
  } catch (e) {
    return { ok: false, error: String(e && e.message || e), ms: Math.round(performance.now() - t0) }
  }
}

