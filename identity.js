// Identity binding: "is the person in this photo the person who verified live?"
//
// At sign-up the user takes a LIVE selfie (camera only, no file upload) and
// passes a short liveness challenge. We keep only 128 numbers per selfie (a face
// descriptor), never the selfie itself. Every photo they later upload is turned
// into the same kind of descriptor and compared with the stored ones.
//
// This is what stops idols, posters, celebrities, AI portraits and other
// people's photos from becoming a profile: none of them can match a live face.
//
// Model: the dlib-style ResNet face descriptor shipped with @vladmandic/face-api
// (6.4 MB, served from /models, so there are still zero external requests).
// MediaPipe finds and aligns the face, this model turns the aligned crop into
// 128 numbers. Distance is plain Euclidean; policy thresholds live in score.js.
const KEY = 'datepe.identity.v2'
const SIDE = 150
// Where the eyes sit inside the 150px aligned chip (fractions of SIDE).
// Tuned on repeat photos of the same faces (shrunk, recompressed, darkened,
// rotated: all stayed within 0.27) against different faces (mostly >= 0.5).
export const CHIP = { eyeGap: 0.36, eyeY: 0.36 }

let api
async function recogniser() {
  api ??= import('@vladmandic/face-api').then(async (faceapi) => {
    await faceapi.nets.faceRecognitionNet.loadFromUri(
      import.meta.env.BASE_URL + 'models',
    )
    return faceapi
  })
  return api
}

// Upright, scaled and centred crop of one face, from MediaPipe landmarks.
// `source` is any drawable, (w, h) its pixel size, `pts` normalised landmarks.
export function chip(source, w, h, pts, geo = CHIP) {
  const el = document.createElement('canvas')
  el.width = el.height = SIDE
  const ctx = el.getContext('2d', { willReadFrequently: true })
  const P = (i) => ({ x: pts[i].x * w, y: pts[i].y * h })
  const a = P(468), // eye centres (iris), image-left first
    b = P(473)
  const mx = (a.x + b.x) / 2,
    my = (a.y + b.y) / 2
  const gap = Math.hypot(b.x - a.x, b.y - a.y) || 1
  const theta = Math.atan2(b.y - a.y, b.x - a.x)
  const s = (SIDE * geo.eyeGap) / gap
  ctx.fillStyle = '#808080'
  ctx.fillRect(0, 0, SIDE, SIDE)
  ctx.translate(SIDE / 2, SIDE * geo.eyeY)
  ctx.rotate(-theta)
  ctx.scale(s, s)
  ctx.translate(-mx, -my)
  ctx.drawImage(source, 0, 0, w, h)
  return el
}

// The same chip flipped left to right.
export function mirror(src) {
  const el = document.createElement('canvas')
  el.width = src.width
  el.height = src.height
  const ctx = el.getContext('2d', { willReadFrequently: true })
  ctx.translate(src.width, 0)
  ctx.scale(-1, 1)
  ctx.drawImage(src, 0, 0)
  return el
}

// Mean of several descriptors of the same face (less noise than any one frame).
export function average(list) {
  const n = list.length
  return list[0].map((_, i) => list.reduce((s, d) => s + d[i], 0) / n)
}

// 128 numbers describing a face chip.
export async function embed(chipCanvas) {
  const faceapi = await recogniser()
  const d =
    await faceapi.nets.faceRecognitionNet.computeFaceDescriptor(chipCanvas)
  return Array.from(d, (v) => Math.round(v * 1e4) / 1e4)
}

const SIZE = 128 // numbers in one descriptor
const MAX_REFERENCES = 4
const isDescriptor = (v) =>
  Array.isArray(v) &&
  v.length === SIZE &&
  v.every((x) => typeof x === 'number' && Number.isFinite(x))

// Euclidean distance. Anything that is not two same-length lists of finite
// numbers is "no comparison possible": Infinity, never a small number.
export function distance(a, b) {
  if (
    !Array.isArray(a) ||
    !Array.isArray(b) ||
    !a.length ||
    a.length !== b.length
  )
    return Infinity
  let s = 0
  for (let i = 0; i < a.length; i++) {
    if (typeof a[i] !== 'number' || typeof b[i] !== 'number') return Infinity
    s += (a[i] - b[i]) ** 2
  }
  return Number.isFinite(s) ? Math.sqrt(s) : Infinity
}
// Smallest distance between any face in the photo and any stored selfie.
// Pairs that cannot be compared are skipped; null when no pair could be.
export function closest(faces, references) {
  let best = null
  for (const f of faces)
    for (const r of references) {
      const d = distance(f, r)
      if (!Number.isFinite(d)) continue
      if (best === null || d < best) best = d
    }
  return best
}

// ---- storage -------------------------------------------------------------
// Prototype: kept in this browser. A live service stores the descriptors on the
// server, bound to the account, and does the comparison there.
function forget() {
  try {
    clearReference()
  } catch {
    /* storage unavailable: nothing to clear */
  }
}
export function loadReference() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY))
    const d = v?.descriptors
    if (
      Array.isArray(d) &&
      d.length &&
      d.length <= MAX_REFERENCES &&
      d.every(isDescriptor)
    )
      return d
    // A stored reference that is not 1-4 descriptors of 128 finite numbers is
    // never trusted: drop it so the user is asked to verify again.
    if (v != null) forget()
  } catch {
    /* corrupt entry: treated as "not verified" */
    forget()
  }
  return null
}
export function saveReference(descriptors) {
  localStorage.setItem(
    KEY,
    JSON.stringify({ descriptors, at: new Date().toISOString() }),
  )
}
export function clearReference() {
  localStorage.removeItem(KEY)
}
