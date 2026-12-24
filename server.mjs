// DatePe scoring API. Node only, no dependencies.
//
// Why a backend at all? The browser measures the photo (the image never leaves
// the device), but the VERDICT must not be decided by code the user controls: a
// cheater could edit a client-side score. This server receives only numbers
// (never pixels), re-runs the same policy in score.js, and returns the verdict.
// A live service would add auth, a reverse-image-search call and an audit log
// at exactly this point.
//
//   POST /api/score   { items: [{ id, metrics, flags }] }  ->  { results, order, why }
//   GET  /api/health
//
// Run: node server.mjs
//   PORT        default 8787
//   HOST        default 127.0.0.1 (set 0.0.0.0 on a host that routes to it)
//   TRUST_PROXY default off. Set to the number of reverse proxies in front of
//               this process (1 on most hosts) to rate-limit by the client
//               address in X-Forwarded-For instead of the proxy's own address.
//               Never set it when the server is reachable directly: the header
//               would be client-controlled and the limit trivially evaded.
//   DIST_DIR    folder to serve, default ./dist next to this file
import http from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { evaluate, rank, compare } from './score.js'

const MAX_BODY = 256 * 1024
const MAX_ITEMS = 3

// A validation failure the client caused. Anything else is a bug of ours and is
// answered with a generic 500 so internal messages never leak.
class ClientError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
const bad = (message, status) => {
  throw new ClientError(message, status)
}

// [min, max, integer?] for every number the client may send. The bounds are
// deliberately wide (they only have to rule out nonsense such as negative sizes
// or 1e308, which would otherwise be echoed into user-facing text), and fail
// closed: a value outside them is a 400, never a silent clamp.
const R = {
  count: [0, 50, true],
  bgPeople: [0, 50, true],
  panels: [0, 64, true],
  width: [1, 20000, true],
  height: [1, 20000, true],
  size: [0, 10],
  cx: [-1, 2],
  cy: [-1, 2],
  eyeY: [-1, 2],
  offset: [0, 1],
  yaw: [0, 360],
  pitch: [0, 360],
  roll: [0, 360],
  smile: [0, 1],
  blink: [0, 1],
  frown: [0, 1],
  jaw: [0, 1],
  gazeH: [-10, 10],
  gazeV: [-10, 10],
  eyeRatio: [0, 1000],
  hi: [0, 256],
  range: [0, 256],
  clipped: [0, 1],
  balance: [0, 10],
  detail: [0, 10000],
  cheekDetail: [0, 10000],
  busy: [0, 1],
  bgShare: [0, 1],
  confidence: [0, 1],
}
// Sent for every photo. A photo with no face has only these (see analysis.js).
const ALWAYS = [
  'count',
  'size',
  'offset',
  'cx',
  'cy',
  'eyeY',
  'hi',
  'range',
  'clipped',
  'balance',
  'detail',
  'busy',
  'confidence',
]
// Sent only when at least one face was found. Optional when none was.
const WITH_FACE = [
  'yaw',
  'pitch',
  'roll',
  'smile',
  'blink',
  'frown',
  'jaw',
  'gazeH',
  'gazeV',
  'eyeRatio',
  'cheekDetail',
  'bgShare',
]
const FLAGS = ['cover', 'old', 'unsafe']
const unit = (x) => Math.min(1, Math.max(0, Number(x) || 0))
const clampTo = (x, lo, hi) => Math.min(hi, Math.max(lo, x))

// Returns a cleaned copy of the client's numbers, or throws. Allow-list only.
// `index` is the photo's position in the request, used when it has no usable id.
export function clean(item, index = 0) {
  const m = item?.metrics
  if (!m || typeof m !== 'object') bad('metrics missing')
  const has = (k) => Object.hasOwn(m, k)
  const out = {}
  for (const k of Object.keys(R)) {
    if (!has(k) || m[k] === undefined) continue
    const [lo, hi, int] = R[k]
    const v = m[k]
    if (
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < lo ||
      v > hi ||
      (int && !Number.isInteger(v))
    )
      bad('bad value for ' + k)
    out[k] = v
  }
  if (!out.width || !out.height) bad('bad image size')
  for (const k of ALWAYS) if (out[k] === undefined) bad('missing metric ' + k)
  if (out.count > 0)
    for (const k of WITH_FACE)
      if (out[k] === undefined) bad('missing metric ' + k)
  out.hasLm = m.hasLm === true
  out.shot = typeof m.shot === 'string' && m.shot ? m.shot.slice(0, 16) : 'wide'
  out.cut = m.cut === true
  out.mime = typeof m.mime === 'string' ? m.mime.slice(0, 32) : ''
  // Index of the photo this one duplicates; only ever printed as "Photo N".
  if (Number.isInteger(m.dup)) out.dup = clampTo(m.dup, 0, 9999)
  if (typeof m.aiMark === 'string' && m.aiMark)
    out.aiMark = m.aiMark.slice(0, 40)
  // Distance to the live selfie. null = "could not compare". Absent = no selfie
  // on file (sample photos). Computed in the browser, so see the note above.
  if (m.identity && typeof m.identity === 'object') {
    const d = m.identity.distance
    out.identity = {
      distance: typeof d === 'number' && Number.isFinite(d) ? d : null,
      faces: Number.isInteger(m.identity.faces) ? m.identity.faces : 0,
      unreadable: m.identity.unreadable === true,
      ...(m.identity.skipped === true && { skipped: true }),
    }
  }
  // Confidences are probabilities. Out-of-range values are clamped, which keeps
  // the strict direction: anything huge counts as certain.
  if (m.mod && typeof m.mod === 'object')
    out.mod = { explicit: unit(m.mod.explicit), sexy: unit(m.mod.sexy) }
  const e = m.exif && typeof m.exif === 'object' ? m.exif : {}
  out.exif = {}
  for (const k of ['make', 'model', 'software', 'date'])
    if (typeof e[k] === 'string') out.exif[k] = e[k].slice(0, 80)
  for (const [k, lo, hi] of [
    ['year', 1800, 2200],
    ['ageYears', 0, 200],
  ])
    if (typeof e[k] === 'number' && Number.isFinite(e[k]))
      out.exif[k] = clampTo(e[k], lo, hi)
  // The "taken N years ago (YEAR)" text needs both; never print "undefined".
  if (out.exif.ageYears !== undefined && out.exif.year === undefined)
    out.exif.year = new Date().getFullYear() - Math.round(out.exif.ageYears)
  const flags = {}
  for (const f of FLAGS) flags[f] = item.flags?.[f] === true
  // Ids tie each result back to a photo, so they must be unique safe integers.
  // Anything else falls back to the photo's position; duplicates are refused.
  const raw = item.id
  const id =
    (typeof raw === 'number' ||
      (typeof raw === 'string' && /^-?\d+$/.test(raw))) &&
    Number.isSafeInteger(Number(raw))
      ? Number(raw) + 0
      : index
  return { id, metrics: out, flags }
}

export function score(body) {
  if (
    !Array.isArray(body?.items) ||
    !body.items.length ||
    body.items.length > MAX_ITEMS
  )
    bad('send 1 to ' + MAX_ITEMS + ' items')
  const cleaned = body.items.map((item, i) => clean(item, i))
  if (new Set(cleaned.map((c) => c.id)).size !== cleaned.length)
    bad('duplicate id')
  const items = cleaned.map((c) => ({
    id: c.id,
    ...evaluate(c.metrics, c.flags),
  }))
  // Backstop: never let a NaN verdict out (JSON would turn it into null).
  if (items.some((i) => !Number.isFinite(i.score))) bad('could not score photo')
  return {
    results: items,
    order: rank(items).map((i) => i.id),
    why: compare(items),
    engine: 'datepe-score@1',
  }
}

// ---- rate limit: 60 accepted requests per minute per client address ----
const hits = new Map()
function sweep(now = Date.now()) {
  for (const [ip, list] of hits)
    if (!list.length || now - list[list.length - 1] >= 60000) hits.delete(ip)
}
// Returns 0 if the request may go ahead, else the seconds until it may retry.
// Rejected requests are NOT recorded, so a client that waits is let back in.
function limited(ip) {
  const now = Date.now()
  if (hits.size > 10000) sweep(now)
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000)
  const ok = list.length < 60
  if (ok) list.push(now)
  hits.set(ip, list)
  return ok ? 0 : Math.max(1, Math.ceil((list[0] + 60000 - now) / 1000))
}
// TRUST_PROXY=N: the client is the Nth address from the right of
// X-Forwarded-For (each trusted proxy appends the address it saw). Unset or
// invalid: ignore the header entirely, since a client can send anything in it.
const clientIp = (req) => {
  const hops = Number.parseInt(process.env.TRUST_PROXY, 10)
  if (hops > 0) {
    const parts = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (parts.length)
      return parts[Math.max(0, parts.length - hops)].slice(0, 64)
  }
  return req.socket.remoteAddress || 'unknown'
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.tflite': 'application/octet-stream',
  '.task': 'application/octet-stream',
  '.bin': 'application/octet-stream',
}
const send = (res, code, obj, extra = {}) => {
  res.writeHead(code, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extra,
  })
  res.end(JSON.stringify(obj))
}

async function readBody(req) {
  let size = 0
  const chunks = []
  for await (const c of req) {
    size += c.length
    if (size > MAX_BODY) bad('too large (send numbers, not photos)', 413)
    chunks.push(c)
  }
  return Buffer.concat(chunks).toString()
}

// Static files. Returns after the response is started or finished.
async function serveStatic(req, res, pathname, root) {
  if (req.method !== 'GET' && req.method !== 'HEAD')
    return send(res, 405, { error: 'GET only' }, { allow: 'GET, HEAD' })
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return send(res, 400, { error: 'bad path' })
  }
  if (decoded === '/') decoded = '/index.html'
  const parts = decoded.split('/').slice(1)
  // Refuse anything that is not a plain file name: empty segments (directory
  // requests, "//"), dotfiles and dot segments, backslashes, NUL, ':' (drive
  // letters, NTFS streams), and the trailing dot or space and 8.3 "~1" forms
  // that Windows treats as another name for the same file.
  if (parts.some((p) => !p || p.startsWith('.') || /[\\:\0]|[. ]$|~\d/.test(p)))
    return send(res, 404, { error: 'not found' })
  const file = join(root, ...parts)
  const rel = relative(root, file)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    return send(res, 404, { error: 'not found' })
  let info
  try {
    info = await stat(file)
  } catch {
    return send(res, 404, { error: 'not found' })
  }
  if (!info.isFile()) return send(res, 404, { error: 'not found' })
  const web = '/' + parts.join('/')
  const headers = {
    'content-type':
      TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
    'content-length': info.size,
    'x-content-type-options': 'nosniff',
    // Vite names everything in /assets/ by content hash, so it never changes.
    'cache-control': web.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : web.endsWith('.html')
        ? 'no-cache'
        : 'public, max-age=3600',
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, headers)
    return res.end()
  }
  const stream = createReadStream(file)
  stream.once('open', () => {
    res.writeHead(200, headers)
    pipeline(stream, res, () => {})
  })
  stream.once('error', () => {
    if (!res.headersSent) send(res, 404, { error: 'not found' })
    else res.destroy()
  })
}

async function handle(req, res, root) {
  let url
  try {
    url = new URL(req.url, 'http://x')
  } catch {
    return send(res, 400, { error: 'bad request' })
  }
  const { pathname } = url
  if (pathname === '/api/health') return send(res, 200, { ok: true })
  if (pathname === '/api/score') {
    if (req.method !== 'POST')
      return send(res, 405, { error: 'POST only' }, { allow: 'POST' })
    const wait = limited(clientIp(req))
    if (wait)
      return send(
        res,
        429,
        { error: 'slow down' },
        { 'retry-after': String(wait) },
      )
    // application/json only: other types can be sent by any web page without a
    // CORS preflight.
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || ''))
      return send(res, 415, { error: 'send application/json' })
    try {
      const text = await readBody(req)
      let body
      try {
        body = JSON.parse(text)
      } catch {
        bad('invalid JSON')
      }
      return send(res, 200, score(body))
    } catch (e) {
      if (e instanceof ClientError)
        return send(res, e.status, { error: e.message })
      // The client went away mid-upload: nobody is left to answer.
      if (req.destroyed || req.aborted || res.destroyed) return res.destroy()
      console.error('score failed', e)
      return send(res, 500, { error: 'internal error' })
    }
  }
  if (pathname === '/api' || pathname.startsWith('/api/'))
    return send(res, 404, { error: 'not found' })
  // static files for a production-style run
  return serveStatic(req, res, pathname, root)
}

export function createServer() {
  // Resolved from this file, not the shell's working directory.
  const root = resolve(
    process.env.DIST_DIR || fileURLToPath(new URL('./dist', import.meta.url)),
  )
  const server = http.createServer(
    // A 256 KiB body should not hold a socket for Node's default five minutes.
    { requestTimeout: 30000, headersTimeout: 20000 },
    (req, res) => {
      handle(req, res, root).catch((e) => {
        console.error('request failed', e)
        if (!res.headersSent) send(res, 500, { error: 'internal error' })
        else res.destroy()
      })
    },
  )
  const timer = setInterval(sweep, 60000)
  timer.unref()
  server.on('close', () => clearInterval(timer))
  return server
}

if (
  (process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href) ||
  process.argv[1]?.endsWith('server.mjs')
) {
  // Backstops so one bad request can never take the service down.
  process.on('unhandledRejection', (e) => console.error('unhandled', e))
  process.on('uncaughtException', (e) => {
    console.error('uncaught', e)
    process.exit(1)
  })
  const port = Number(process.env.PORT) || 8787
  const host = process.env.HOST || '127.0.0.1'
  createServer().listen(port, host, () =>
    console.log('DatePe API on http://' + host + ':' + port),
  )
}
