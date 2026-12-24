// Measurement only. Turns pixels into numbers. No opinions live here: see score.js.
// Two independent detectors run on every photo and are cross-checked:
//   1. MediaPipe FaceLandmarker (478-point mesh, blendshapes, head-pose matrix)
//   2. MediaPipe BlazeFace (a different, lighter detector)
// Nothing here recognises or identifies a person, and no skin colour, age,
// gender or hair measurement is taken.
import {
  FaceDetector,
  FaceLandmarker,
  FilesetResolver,
} from '@mediapipe/tasks-vision'
import { chip, embed, closest, mirror } from './identity.js'

// Where the app is served from ('/' locally, a sub-path on GitHub Pages).
const BASE = import.meta.env.BASE_URL
let models
async function init() {
  const wasm = await FilesetResolver.forVisionTasks(BASE + 'wasm')
  const [landmarker, blaze] = await Promise.all([
    FaceLandmarker.createFromOptions(wasm, {
      baseOptions: { modelAssetPath: BASE + 'face_landmarker.task' },
      numFaces: 6,
      minFaceDetectionConfidence: 0.5,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    }),
    FaceDetector.createFromOptions(wasm, {
      baseOptions: { modelAssetPath: BASE + 'face.tflite' },
      minDetectionConfidence: 0.55,
    }),
  ])
  return { landmarker, blaze }
}
function canvas(w, h) {
  const el = document.createElement('canvas')
  el.width = Math.max(1, Math.round(w))
  el.height = Math.max(1, Math.round(h))
  const ctx = el.getContext('2d', { willReadFrequently: true })
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, el.width, el.height)
  return ctx
}
const lum = (d, i) => 0.213 * d[i] + 0.715 * d[i + 1] + 0.072 * d[i + 2]
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const pct = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
const deg = (r) => (r * 180) / Math.PI

// ---------- EXIF: camera, software and capture date (JPEG only) ----------
async function readExif(blob) {
  const out = {}
  try {
    const buf = await blob.slice(0, 131072).arrayBuffer()
    const v = new DataView(buf)
    if (v.getUint16(0) !== 0xffd8) return out
    let p = 2
    while (p < v.byteLength - 4) {
      const marker = v.getUint16(p),
        len = v.getUint16(p + 2)
      if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) {
        const t = p + 10,
          le = v.getUint16(t) === 0x4949
        const u16 = (o) => v.getUint16(t + o, le),
          u32 = (o) => v.getUint32(t + o, le)
        const str = (o, n) => {
          let s = ''
          // a hostile count must not return a huge string: cap what is read
          for (let i = 0; i < Math.min(n - 1, 256); i++) {
            const c = v.getUint8(t + o + i)
            if (!c) break
            s += String.fromCharCode(c)
          }
          return s.trim()
        }
        const ifd = (off, tags) => {
          const n = u16(off)
          for (let i = 0; i < n; i++) {
            const e = off + 2 + i * 12,
              tag = u16(e),
              count = u32(e + 4)
            const at = count > 4 ? u32(e + 8) : e + 8
            try {
              if (tags[tag]) tags[tag](at, count, u32(e + 8))
            } catch {
              /* one corrupt tag must not discard the others */
            }
          }
        }
        let sub = 0
        ifd(u32(4), {
          0x010f: (a, c) => (out.make = str(a, c)),
          0x0110: (a, c) => (out.model = str(a, c)),
          0x0131: (a, c) => (out.software = str(a, c)),
          0x0132: (a, c) => (out.date ??= str(a, c)),
          0x8769: (a, c, raw) => (sub = raw),
        })
        if (sub) ifd(sub, { 0x9003: (a, c) => (out.date = str(a, c)) })
        break
      }
      p += 2 + len
    }
    const year = Number((out.date || '').slice(0, 4))
    if (year > 1990) {
      const mo = Number(out.date.slice(5, 7)),
        da = Number(out.date.slice(8, 10))
      const d = new Date(
        year,
        Number.isInteger(mo) && mo >= 1 && mo <= 12 ? mo - 1 : 0,
        Number.isInteger(da) && da >= 1 && da <= 31 ? da : 1,
      )
      const age = (Date.now() - d) / 3.156e10
      if (Number.isFinite(age)) out.ageYears = age
      out.year = year
    }
  } catch {
    /* unreadable EXIF is treated as "unknown", never as a penalty */
  }
  return out
}

// ---------- AI-content markers written into the file header ----------
// Many generators label their output: IPTC "trainedAlgorithmicMedia" in XMP,
// C2PA/Content Credentials, or generation settings in PNG text chunks. Only the
// header segments are read (never the compressed pixel data, which can contain
// any byte pattern by chance). A missing marker proves nothing: metadata is
// stripped by every screenshot and most chat apps.
// Whole words and specific tokens only: bare substrings would flag ordinary
// names and captions ("Randall Ellis", "Vista dalle Dolomiti"). DALL-E needs a
// separator between DALL and E (a UTF-8 middle dot arrives as two bytes).
const AI_MARK =
  /trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|\bSteps: \d+, Sampler|Negative prompt:|"class_type"|\bmidjourney\b|\bstable[ _-]?diffusion\b|\bdall[^a-z0-9\s]{1,3}e(?![a-z])|\bdall[ _]e[ _-]?\d|\badobe[ _-]?firefly\b|\bmade with google ai\b|\bgenerated by ai\b/i
async function readMarks(blob) {
  try {
    const u = new Uint8Array(await blob.slice(0, 262144).arrayBuffer())
    const text = (a, b) => {
      let s = ''
      for (let i = a; i < Math.min(b, u.length); i++)
        s += String.fromCharCode(u[i])
      return s
    }
    // Each header segment is matched on its own, so text from two unrelated
    // segments can never join up into a marker.
    const parts = []
    if (u[0] === 0xff && u[1] === 0xd8) {
      let p = 2
      while (p + 4 < u.length && u[p] === 0xff) {
        const mk = u[p + 1],
          len = (u[p + 2] << 8) | u[p + 3]
        if (mk === 0xda || mk === 0xd9) break // pixel data starts here
        if (mk === 0xe1 || mk === 0xeb || mk === 0xed || mk === 0xfe)
          parts.push(text(p + 4, p + 2 + len))
        p += 2 + len
      }
    } else if (u[0] === 0x89 && u[1] === 0x50) {
      let p = 8 // PNG: walk chunks until the image data
      while (p + 8 < u.length) {
        const len =
          ((u[p] << 24) | (u[p + 1] << 16) | (u[p + 2] << 8) | u[p + 3]) >>> 0
        const type = text(p + 4, p + 8)
        if (type === 'IDAT') break
        if (['tEXt', 'iTXt', 'caBX'].includes(type))
          parts.push(text(p + 8, p + 8 + len))
        p += 12 + len
      }
    } else if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') {
      let p = 12 // WebP: walk RIFF chunks, read XMP and EXIF
      while (p + 8 < u.length) {
        const type = text(p, p + 4),
          // unsigned: a length with the top bit set must not move the cursor back
          len =
            (u[p + 4] |
              (u[p + 5] << 8) |
              (u[p + 6] << 16) |
              (u[p + 7] << 24)) >>>
            0
        if (type === 'XMP ' || type === 'EXIF')
          parts.push(text(p + 8, p + 8 + len))
        const next = p + 8 + len + (len & 1)
        if (next <= p) break // the cursor must always move forward
        p = next
      }
    }
    for (const part of parts) {
      const m = part.match(AI_MARK)
      if (m) return m[0].slice(0, 40)
    }
    return ''
  } catch {
    return ''
  }
}

// ---------- collage detection ----------
// A collage has straight seams: a column (or row) where almost every pixel
// differs sharply from its neighbour across the whole frame. Photographs almost
// never do. A seam only counts when it separates real pictures: flat bars
// (letterbox, pillarbox, a plain frame) and slivers narrower than 20% of the
// frame are borders, not panels. Returns how many panels the picture is split
// into (1 = none).
function panelsOf(px, w, h) {
  const strong = (a, b) =>
    Math.abs(px[a] - px[b]) +
      Math.abs(px[a + 1] - px[b + 1]) +
      Math.abs(px[a + 2] - px[b + 2]) >
    60
  const lumAt = (i) => 0.213 * px[i] + 0.715 * px[i + 1] + 0.072 * px[i + 2]
  // len: size along the axis being cut, span: size across it,
  // idx(i, j): pixel offset of position i along the axis and j across it.
  const axisPanels = (len, span, idx) => {
    const cuts = [] // [first, last] hit of each seam; adjacent hits are one seam
    for (
      let i = Math.max(2, Math.floor(len * 0.12));
      i < Math.min(len - 2, len * 0.88);
      i++
    ) {
      let n = 0
      for (let j = 0; j < span; j++)
        if (strong(idx(i - 2, j), idx(i + 2, j))) n++
      if (n / span < 0.9) continue
      const last = cuts[cuts.length - 1]
      if (last && i - last[1] <= len * 0.06) last[1] = i
      else cuts.push([i, i])
    }
    // a run of hits much wider than a seam is texture or noise, not a seam
    const seams = cuts.filter((c) => c[1] - c[0] <= len * 0.12)
    const segs = []
    let from = 0
    for (const [a, b] of seams) {
      segs.push([from, a - 2])
      from = b + 3
    }
    segs.push([from, len])
    const wide = segs.filter(([s, e]) => e - s >= len * 0.2)
    const textured = ([s, e]) => {
      let n = 0,
        sum = 0,
        sq = 0
      for (let i = s; i < e; i += 2)
        for (let j = 0; j < span; j += 2) {
          const v = lumAt(idx(i, j))
          sum += v
          sq += v * v
          n++
        }
      const mean = n ? sum / n : 0
      return n > 0 && Math.sqrt(Math.max(0, sq / n - mean * mean)) >= 8
    }
    const rich = wide.filter(textured)
    return Math.max(1, rich.length || wide.length)
  }
  const v = axisPanels(w, h, (x, y) => (y * w + x) * 4)
  const hz = axisPanels(h, w, (y, x) => (y * w + x) * 4)
  return v * hz
}

// ---------- pose, gaze, expression from the landmarker ----------
function pose(matrix, pts) {
  const d = matrix?.data
  let yaw, pitch, roll
  if (d && d.length >= 16) {
    const n = Math.hypot(d[0], d[1], d[2]) || 1
    const r = (row, col) => d[col * 4 + row] / n // column-major
    yaw = deg(Math.asin(clamp(-r(2, 0), -1, 1)))
    pitch = deg(Math.atan2(r(2, 1), r(2, 2)))
    roll = deg(Math.atan2(r(1, 0), r(0, 0)))
  }
  // Independent landmark-only estimate. Used to sanity-check the matrix.
  const nose = pts[1],
    cheekR = pts[234],
    cheekL = pts[454]
  const dl = Math.hypot(nose.x - cheekR.x, nose.y - cheekR.y),
    dr = Math.hypot(nose.x - cheekL.x, nose.y - cheekL.y)
  const yawLm = deg(Math.asin(clamp((dl - dr) / (dl + dr + 1e-6), -1, 1)) * 1.6)
  return { yaw, pitch, roll, yawLm }
}
const bs = (cats) => {
  const m = {}
  for (const c of cats || []) m[c.categoryName] = c.score
  return m
}

// Perceptual difference hash (64 bits). Used only to spot the SAME file or a
// re-save of it inside one upload. It is not face recognition.
function dhash(cv) {
  const c = canvas(9, 8)
  c.drawImage(cv, 0, 0, 9, 8)
  const d = c.getImageData(0, 0, 9, 8).data
  let bits = ''
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++)
      bits += lum(d, (y * 9 + x) * 4) > lum(d, (y * 9 + x + 1) * 4) ? '1' : '0'
  return bits
}
// Explicit-content screen (NSFWJS / MobileNetV2, runs locally, lazy loaded).
// Returns null if the model could not load, so callers never assume "safe".
let nsfw
async function moderate(cv) {
  try {
    nsfw ??= await import('nsfwjs').then((m) => m.load('MobileNetV2'))
    const out = await nsfw.classify(cv)
    const p = Object.fromEntries(out.map((o) => [o.className, o.probability]))
    return { explicit: (p.Porn || 0) + (p.Hentai || 0), sexy: p.Sexy || 0 }
  } catch (e) {
    console.warn('moderation unavailable', e)
    return null
  }
}
export async function ready() {
  models ??= await init()
  return models
}

// One look at a live camera frame, for the selfie check. Returns the pose and
// expression cues the liveness challenges need, and (optionally) a face print.
export async function inspect(cv, wantPrint = false) {
  const { landmarker } = await ready()
  const lm = landmarker.detect(cv)
  if (lm.faceLandmarks.length !== 1) return { count: lm.faceLandmarks.length }
  const pts = lm.faceLandmarks[0]
  const xs = pts.map((p) => p.x),
    ys = pts.map((p) => p.y)
  const ps = pose(lm.facialTransformationMatrixes?.[0], pts)
  const shapes = bs(lm.faceBlendshapes?.[0]?.categories)
  const small = canvas(24, 24)
  small.drawImage(cv, 0, 0, 24, 24)
  const d = small.getImageData(0, 0, 24, 24).data
  let light = 0
  for (let i = 0; i < 24 * 24; i++) light += lum(d, i * 4)
  return {
    count: 1,
    size: Math.max(...xs) - Math.min(...xs),
    yaw: ps.yaw ?? ps.yawLm,
    pitch: ps.pitch ?? 0,
    blink: ((shapes.eyeBlinkLeft || 0) + (shapes.eyeBlinkRight || 0)) / 2,
    smile: ((shapes.mouthSmileLeft || 0) + (shapes.mouthSmileRight || 0)) / 2,
    light: light / (24 * 24),
    centre: [
      (Math.min(...xs) + Math.max(...xs)) / 2,
      (Math.min(...ys) + Math.max(...ys)) / 2,
    ],
    print: wantPrint
      ? await embed(chip(cv, cv.width, cv.height, pts))
      : undefined,
  }
}

// Face prints for every face >= 60 px wide in an image (calibration and tests).
export async function prints(src, geo) {
  const { landmarker } = await ready()
  const image = new Image()
  image.src = src
  await image.decode()
  const { naturalWidth: width, naturalHeight: height } = image
  const k = Math.min(1, 1280 / Math.max(width, height))
  const ctx = canvas(width * k, height * k)
  ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height)
  const out = []
  for (const pts of landmarker.detect(ctx.canvas).faceLandmarks) {
    const xs = pts.map((p) => p.x)
    if ((Math.max(...xs) - Math.min(...xs)) * width < 60) continue
    out.push(await embed(chip(image, width, height, pts, geo)))
  }
  return out
}

// `reference`: the descriptors stored at the live-selfie check. When given, the
// photo's faces are compared with them and the closest distance is reported.
export async function analyze(src, step = () => {}, reference = null) {
  step('Reading the photo')
  const image = new Image()
  image.src = src
  await image.decode().catch(() => {
    throw Error('Could not read this image. Try another JPEG, PNG or WebP.')
  })
  const { naturalWidth: width, naturalHeight: height } = image
  if (width * height > 36000000)
    throw Error('Please resize this photo to 36 megapixels or less.')
  const blob = await fetch(src)
    .then((r) => r.blob())
    .catch(() => null)
  const exif = blob ? await readExif(blob) : {}
  const aiMark = blob ? await readMarks(blob) : ''
  const mime = blob?.type || ''
  const scale = Math.min(1, 720 / Math.max(width, height))
  const ctx = canvas(width * scale, height * scale)
  const { width: w, height: h } = ctx.canvas
  ctx.drawImage(image, 0, 0, w, h)

  step('Loading vision models')
  models ??= await init()
  const hash = dhash(ctx.canvas)
  step('Checking for explicit content')
  const mod = await moderate(ctx.canvas)
  step('Finding faces, pose and gaze')
  const shortEdge = Math.min(w, h)
  const faces = [],
    blazeFaces = []
  // Scan one view of the image. (u0,v0,uw,vh) is the view in normalised
  // image coordinates, so landmarks map straight back to the full frame.
  function scan(cv, u0, v0, uw, vh) {
    const lm = models.landmarker.detect(cv)
    lm.faceLandmarks.forEach((raw, i) => {
      const pts = raw.map((p) => ({
        x: u0 + p.x * uw,
        y: v0 + p.y * vh,
        z: p.z,
      }))
      const xs = pts.map((p) => p.x * w),
        ys = pts.map((p) => p.y * h)
      const x0 = Math.min(...xs),
        x1 = Math.max(...xs),
        y0 = Math.min(...ys),
        y1 = Math.max(...ys)
      faces.push({
        pts,
        x0,
        x1,
        y0,
        y1,
        fw: x1 - x0,
        fh: y1 - y0,
        matrix: lm.facialTransformationMatrixes?.[i],
        blends: lm.faceBlendshapes?.[i]?.categories,
      })
    })
    for (const d of models.blaze.detect(cv).detections) {
      const b = d.boundingBox
      blazeFaces.push({
        originX: (u0 + (b.originX / cv.width) * uw) * w,
        originY: (v0 + (b.originY / cv.height) * vh) * h,
        width: (b.width / cv.width) * uw * w,
        height: (b.height / cv.height) * vh * h,
      })
    }
  }
  scan(ctx.canvas, 0, 0, 1, 1)
  let tiled = false
  // Small or distant subjects (full-body shots): rescan overlapping zoomed tiles.
  if (!faces.length && !blazeFaces.length) {
    tiled = true
    step('Zooming in to look for a small face')
    const side = 0.5 * Math.min(width, height)
    const uw = side / width,
      vh = side / height
    const tile = canvas(320, 320)
    // Tiles overlap by half. Count them per axis, then cap the total so a very
    // wide or tall image cannot freeze the page: with the cap the tiles are
    // spread further apart (and may skip some of the picture) instead.
    const MAX_TILES = 24
    let nu = Math.max(1, Math.floor((1 - uw) / (uw / 2) + 0.001) + 1),
      nv = Math.max(1, Math.floor((1 - vh) / (vh / 2) + 0.001) + 1)
    while (nu * nv > MAX_TILES) {
      if (nu >= nv) nu--
      else nv--
    }
    for (let iv = 0; iv < nv; iv++)
      for (let iu = 0; iu < nu; iu++) {
        const u = nu > 1 ? (iu * (1 - uw)) / (nu - 1) : (1 - uw) / 2,
          v = nv > 1 ? (iv * (1 - vh)) / (nv - 1) : (1 - vh) / 2
        tile.drawImage(image, u * width, v * height, side, side, 0, 0, 320, 320)
        scan(tile.canvas, u, v, uw, vh)
      }
    // overlapping tiles see the same face twice: keep the largest of each cluster
    const dedupe = (list, cx, cy, wd) => {
      list.sort((a, b) => wd(b) - wd(a))
      const keep = []
      for (const f of list)
        if (
          !keep.some(
            (k) => Math.hypot(cx(k) - cx(f), cy(k) - cy(f)) < wd(k) * 0.6,
          )
        )
          keep.push(f)
      return keep
    }
    const fk = dedupe(
      faces.splice(0),
      (f) => (f.x0 + f.x1) / 2,
      (f) => (f.y0 + f.y1) / 2,
      (f) => f.fw,
    )
    faces.push(...fk)
    const bk = dedupe(
      blazeFaces.splice(0),
      (b) => b.originX + b.width / 2,
      (b) => b.originY + b.height / 2,
      (b) => b.width,
    )
    blazeFaces.push(...bk)
  }
  faces.sort((a, b) => b.fw - a.fw)
  blazeFaces.sort((a, b) => b.width - a.width)
  // A face counts as "the subject group" if at least half as wide as the biggest.
  // Smaller faces are background people: noted, not treated as a group photo.
  const main = faces.filter((f) => f.fw >= faces[0].fw * 0.5)
  const bgPeople = faces.length - main.length
  const blazeMain = blazeFaces.filter(
    (b) => b.width >= (blazeFaces[0]?.width || 0) * 0.5,
  )
  let count = main.length
  let source = 'landmarker'
  let face = faces[0]
  if (!count && blazeMain.length) {
    // Landmarker missed but the second model sees someone: keep going with a
    // box only. Pose, gaze and expression are then reported as unmeasured.
    count = blazeMain.length
    source = 'blaze-only'
    const b = blazeMain[0]
    face = {
      pts: null,
      x0: b.originX,
      x1: b.originX + b.width,
      y0: b.originY,
      y1: b.originY + b.height,
      fw: b.width,
      fh: b.height,
    }
  }
  const agree = source === 'landmarker' ? blazeMain.length === count : false

  // ----- who is in the photo? compare with the live selfie -----
  let identity
  if (reference?.length) {
    step('Comparing with your live selfie')
    // faces under ~60 px wide give unreliable descriptors, so they are skipped
    const usable =
      source === 'landmarker'
        ? main.slice(0, 4).filter((f) => (f.fw / w) * width >= 60)
        : []
    // Each face is compared as seen and mirrored (a photo may be a selfie flipped
    // by the phone); the closer of the two counts.
    const prints = []
    for (const f of usable) {
      const c = chip(image, width, height, f.pts)
      prints.push(await embed(c), await embed(mirror(c)))
    }
    // Why there is nothing to compare: the face is too small, or it is big
    // enough yet the face-mesh model cannot read it as a human face (a statue,
    // an idol, a painting, a mask or a covered face).
    const bigFace = Math.max(
      ...faces.map((f) => (f.fw / w) * width),
      ...blazeFaces.map((b) => (b.width / w) * width),
      0,
    )
    identity = {
      distance: prints.length ? closest(prints, reference) : null,
      faces: usable.length,
      // only when the mesh model read no face at all: if it did read one that is
      // merely below the 60 px floor, the photo is "unchecked", not "unreadable"
      unreadable:
        !prints.length && count > 0 && bigFace >= 60 && source !== 'landmarker',
    }
  }
  const pixels = ctx.getImageData(0, 0, w, h).data
  const base = {
    width,
    height,
    count,
    bgPeople,
    agree,
    source,
    exif,
    aiMark,
    mime,
    hash,
    mod,
    identity,
    panels: panelsOf(pixels, w, h),
    detectors: { landmarker: main.length, blaze: blazeMain.length },
    tiled,
  }

  // Whole-frame light read (used when no face is found).
  const vals = new Float32Array(w * h)
  for (let i = 0; i < vals.length; i++) vals[i] = lum(pixels, i * 4)

  if (!count) {
    const sorted = Array.from(vals).sort((a, b) => a - b)
    return {
      ...base,
      size: 0,
      offset: 0,
      cx: 0.5,
      cy: 0.5,
      eyeY: 0.5,
      hasLm: false,
      range: pct(sorted, 0.95) - pct(sorted, 0.05),
      hi: pct(sorted, 0.95),
      clipped: 0,
      shadow: 0,
      balance: 0,
      detail: 0,
      busy: 0,
      overlay: { zones: [] },
      confidence: 0.3,
    }
  }

  // ----- geometry -----
  const cx = (face.x0 + face.x1) / 2,
    cy = (face.y0 + face.y1) / 2
  const size = face.fw / shortEdge
  const fx = face.x0 / w,
    fy = face.y0 / h
  const cut =
    face.x0 < w * 0.01 ||
    face.x1 > w * 0.99 ||
    face.y0 < h * 0.005 ||
    face.y1 > h * 0.995
  const headroom = fy
  const shot =
    size >= 0.5
      ? 'close-up'
      : size >= 0.22
        ? 'portrait'
        : size >= 0.1
          ? 'half-body'
          : 'full-body'

  // ----- pose / gaze / expression -----
  let ps = {},
    shapes = {},
    eyeRatio = 1,
    eyeLine = null,
    iris = null,
    hasLm = false
  const tone = (rect) => {
    let s = 0,
      s2 = 0,
      n = 0
    const [x0, y0, x1, y1] = rect.map(Math.round)
    for (let y = Math.max(0, y0); y < Math.min(h, y1); y++)
      for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
        const v = vals[y * w + x]
        s += v
        s2 += v * v
        n++
      }
    const mean = n ? s / n : 0
    return { mean, std: n ? Math.sqrt(Math.max(0, s2 / n - mean * mean)) : 0 }
  }
  if (face.pts && source === 'landmarker') {
    hasLm = true
    const pts = face.pts
    ps = pose(face.matrix, pts)
    shapes = bs(face.blends)
    const P = (k) => ({ x: pts[k].x * w, y: pts[k].y * h })
    const ew = Math.hypot(P(33).x - P(133).x, P(33).y - P(133).y)
    const irisR = P(468),
      irisL = P(473)
    iris = [pts[468], pts[473]]
    eyeLine = (irisR.y + irisL.y) / 2 / h
    ps.rollLm = deg(Math.atan2(irisL.y - irisR.y, irisL.x - irisR.x))
    const eyeBox = (c) => [
      c.x - ew * 0.6,
      c.y - ew * 0.32,
      c.x + ew * 0.6,
      c.y + ew * 0.32,
    ]
    const cheekBox = (k) => {
      const c = P(k)
      return [c.x - ew * 0.5, c.y - ew * 0.3, c.x + ew * 0.5, c.y + ew * 0.3]
    }
    const eyeT = [tone(eyeBox(irisR)), tone(eyeBox(irisL))]
    const cheekT = [tone(cheekBox(50)), tone(cheekBox(280))]
    const cheek = (cheekT[0].mean + cheekT[1].mean) / 2 || 1
    // Each person's own cheeks are the reference, so skin tone cancels out.
    eyeRatio = Math.max(eyeT[0].mean, eyeT[1].mean) / cheek
    shapes.eyeStd = (eyeT[0].std + eyeT[1].std) / 2
  }
  const smile =
    ((shapes.mouthSmileLeft || 0) + (shapes.mouthSmileRight || 0)) / 2
  const blink = ((shapes.eyeBlinkLeft || 0) + (shapes.eyeBlinkRight || 0)) / 2
  const frown =
    ((shapes.mouthFrownLeft || 0) + (shapes.mouthFrownRight || 0)) / 2
  const gazeH =
    ((shapes.eyeLookOutLeft || 0) +
      (shapes.eyeLookInRight || 0) -
      ((shapes.eyeLookInLeft || 0) + (shapes.eyeLookOutRight || 0))) /
    2
  const gazeV =
    ((shapes.eyeLookUpLeft || 0) +
      (shapes.eyeLookUpRight || 0) -
      ((shapes.eyeLookDownLeft || 0) + (shapes.eyeLookDownRight || 0))) /
    2

  // ----- light on the face (ellipse inside the face box) -----
  const rx = face.fw * 0.42,
    ry = face.fh * 0.5
  const faceVals = [],
    leftV = [],
    rightV = []
  for (
    let y = Math.max(1, Math.floor(cy - ry));
    y < Math.min(h - 1, cy + ry);
    y++
  )
    for (
      let x = Math.max(1, Math.floor(cx - rx));
      x < Math.min(w - 1, cx + rx);
      x++
    ) {
      const dx = (x - cx) / rx,
        dy = (y - cy) / ry
      if (dx * dx + dy * dy > 1) continue
      const v = vals[y * w + x]
      faceVals.push(v)
      ;(x < cx ? leftV : rightV).push(v)
    }
  faceVals.sort((a, b) => a - b)
  const nF = faceVals.length || 1
  const avg = (a) => a.reduce((s, v) => s + v, 0) / (a.length || 1)
  const hi = pct(faceVals, 0.95)
  const range = hi - pct(faceVals, 0.05)
  const clipped = faceVals.filter((v) => v > 249).length / nF
  const shadow = faceVals.filter((v) => v < 8).length / nF
  const mL = avg(leftV),
    mR = avg(rightV)
  const balance = Math.abs(mL - mR) / ((mL + mR) / 2 || 1)

  // ----- sharpness: face crop re-sampled from the ORIGINAL pixels -----
  const sx = (face.x0 / w) * width,
    sy = (face.y0 / h) * height,
    sw = (face.fw / w) * width,
    sh = (face.fh / h) * height
  const FW = 192,
    FH = Math.max(16, Math.round((FW * sh) / sw))
  const fc = canvas(FW, FH)
  fc.drawImage(
    image,
    clamp(sx, 0, width - 1),
    clamp(sy, 0, height - 1),
    Math.min(sw, width - sx),
    Math.min(sh, height - sy),
    0,
    0,
    FW,
    FH,
  )
  const fd = fc.getImageData(0, 0, FW, FH).data
  const fv = new Float32Array(FW * FH)
  for (let i = 0; i < fv.length; i++) fv[i] = lum(fd, i * 4)
  let lap = 0,
    n = 0,
    cheekLap = 0,
    cheekN = 0
  for (let y = 1; y < FH - 1; y++)
    for (let x = 1; x < FW - 1; x++) {
      const i = y * FW + x
      const l = Math.abs(
        4 * fv[i] - fv[i - 1] - fv[i + 1] - fv[i - FW] - fv[i + FW],
      )
      // central band of the crop: eyes, nose, mouth
      if (x > FW * 0.2 && x < FW * 0.8 && y > FH * 0.25 && y < FH * 0.8) {
        lap += l
        n++
      }
      // lower cheeks only: skin texture without eyes, brows, lips or hair
      if (
        y > FH * 0.5 &&
        y < FH * 0.7 &&
        ((x > FW * 0.15 && x < FW * 0.32) || (x > FW * 0.68 && x < FW * 0.85))
      ) {
        cheekLap += l
        cheekN++
      }
    }
  const detail = n ? lap / n : 0
  const cheekDetail = cheekN ? cheekLap / cheekN : 0

  // ----- background: edge density outside the subject zone -----
  const zx0 = cx - face.fw * 1.5,
    zx1 = cx + face.fw * 1.5,
    zy0 = face.y0 - face.fh * 0.3
  let outer = 0,
    edges = 0
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      if (x > zx0 && x < zx1 && y > zy0) continue
      outer++
      const i = y * w + x
      if (
        Math.abs(vals[i] - vals[i - 1]) + Math.abs(vals[i] - vals[i - w]) >
        32
      )
        edges++
    }
  const bgShare = outer / (w * h)

  // ----- confidence: do two models and the geometry agree? -----
  let confidence = 1
  if (source === 'blaze-only') confidence -= 0.45
  else if (!agree) confidence -= 0.25
  if (size < 0.1) confidence -= 0.2
  if (Math.abs(ps.yaw ?? 0) > 40) confidence -= 0.15
  if (ps.yaw != null && Math.abs(ps.yaw - ps.yawLm) > 25) confidence -= 0.1
  if (Math.min(width, height) < 400) confidence -= 0.1

  const nx = (v) => v / w,
    ny = (v) => v / h
  return {
    ...base,
    shot,
    size,
    cx: cx / w,
    cy: cy / h,
    eyeY: eyeLine ?? cy / h,
    headroom,
    cut,
    offset: Math.abs(cx / w - 0.5),
    hasLm,
    yaw: Math.abs(ps.yaw ?? ps.yawLm ?? 0),
    pitch: Math.abs(ps.pitch ?? 0),
    roll: Math.abs(ps.roll ?? ps.rollLm ?? 0),
    yawLm: Math.abs(ps.yawLm ?? 0),
    smile,
    blink,
    frown,
    jaw: shapes.jawOpen || 0,
    gazeH,
    gazeV,
    eyeRatio,
    eyeStd: shapes.eyeStd || 0,
    range,
    hi,
    clipped,
    shadow,
    balance,
    detail,
    cheekDetail,
    busy: bgShare < 0.04 ? 0 : edges / (outer || 1),
    bgShare,
    confidence: clamp(confidence, 0.2, 1),
    overlay: {
      box: [nx(face.x0), ny(face.y0), nx(face.fw), ny(face.fh)],
      iris: iris && iris.map((p) => [p.x, p.y]),
      zone: [
        nx(Math.max(0, zx0)),
        ny(Math.max(0, zy0)),
        nx(Math.min(w, zx1) - Math.max(0, zx0)),
        ny(h - Math.max(0, zy0)),
      ],
    },
  }
}
